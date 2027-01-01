'use strict'
const { Valve, durationSettings, MAX_MANUAL_SECONDS, HOME_REPLY_MS, MANUAL_END_TOLERANCE_MS } = require('./valve')
const ID = 'homebridge-galcon-garden'
const ALIAS = 'GalconGarden'
const FAULT_RECHECK_MS = 15000
// Match the HAP slow-read warning. A controller may stop waiting sooner
// than our own deadline. Only a verified sample can refresh the tile.
const SLOW_OPEN_MS = 3000
const SETTING_HISTORY_MS = 2500
const LOG_INTERVAL_MS = 60000
const EVENT_MARGIN_MS = 750

// Some hosts use asynchronous loggers. Neither a throw nor a rejected
// logging promise should change the result returned to Home.
async function report(log,level,message) {
  try { await log[level]?.(message) }
  catch { /* The host logger is unavailable. */ }
}

// A rejected status is evidence about the reply, never about water flow.
// Retain neither the payload nor the error text in Homebridge logs.
function statusIssue(read) {
  if (read?.kind!=='read' || read.controller.signal.aborted) return ''
  if (read.statusIssue==='unknown-state') return 'Timer state unrecognized.'
  if (read.statusIssue==='check-rain') return 'Timer may be paused. Check Rain off in Galcon BT.'
  if (read.statusIssue==='status-format') return 'Timer status malformed.'
  return ''
}

// Only the adapter can identify a failed opening. Never infer a stage
// from an exception message, elapsed time, or the absence of a reply.
function openingIssue(io,error) {
  try {
    switch (io.openingIssue?.(error)) {
      case 'connect': return 'Connection failed before discovery.'
      case 'deadline': return 'Connection deadline reached.'
      case 'denied': return 'Profile read refused.'
      case 'profile': return 'Bluetooth profile mismatch.'
      case 'account': return 'Worker account check failed.'
    }
  } catch { /* Optional diagnostics must not affect the read. */ }
  return ''
}

function diagnostics(log,valve) {
  // Only fixed categories, local to this valve. No history of devices,
  // readings or errors. Never use this state to answer Home or allow a tap.
  const recent=new Map(),missedStops=new WeakSet(),uncertain=new WeakSet()
  const lostAtStop=new WeakSet()
  const due=key=>{
    const now=valve.clock(),last=recent.get(key)
    if (last!==undefined && now>=last && now-last<LOG_INTERVAL_MS) return false
    recent.set(key,now)
    return true
  }
  function later(level,message) {
    setImmediate(()=>{if (!valve.closed) void report(log,level,message)})
  }
  let active,observedOnly,manualDeadline,lostAt,outage=false,lossDuringRun=false
  function failedStartup() {
    if (active!==undefined || outage) return
    outage=true
    later('warn','Bluetooth startup failed. Open Garden details to request a fresh reading.')
  }
  function status(sample) {
    if (!sample) {
      // A dispatched command has a distinct uncertainty warning. A lost
      // reading before dispatch still matters during a confirmed run.
      if (valve.pending?.dispatched) return
      if (active) {
        if (!lossDuringRun) {
          // Let this exact Stop share the warning only if it fails before
          // dispatch in the same turn. Never wait for a pending command.
          const stop=valve.stopWaiting || (valve.pending?.kind==='stop' && valve.pending.result)
          if (stop) lostAtStop.add(stop)
          const wasCountdown=observedOnly
          setImmediate(()=>{
            if ((!stop || lostAtStop.delete(stop)) && !valve.closed)
              void report(log,'warn',wasCountdown ?
                'Lost the timer countdown. Check actual flow and use the local shutoff if needed.' :
                'Lost status while watering. Check actual flow and use the local shutoff if needed.')
          })
        }
        lossDuringRun=true
        return
      }
      if (valve.pending && valve.pending.kind!=='read') return
      const issue=statusIssue(valve.pending)
      // A possible pause is actionable even on a warm link. Keep the
      // existing higher-priority warnings for lost activity or commands.
      if (issue && valve.pending.statusIssue==='check-rain') {
        if (due('check-rain')) later('warn',issue)
        outage=true
        return
      }
      const advice=issue && issue+' Check the timer in Galcon BT.'
      if (active===undefined && !outage) {
        outage=true
        later('warn',advice || 'No verified first reading from the timer. Check Bluetooth range.')
        return
      }
      const now=valve.clock()
      lostAt??=now
      if (!outage && now-lostAt>=LOG_INTERVAL_MS) {
        outage=true
        later('warn',advice || 'Still waiting for a fresh reading from the timer. Check Bluetooth range.')
      }
      return
    }
    // The idle preflight for a new Start may have been the only reading
    // between two runs. It is private to that command, never an idle event.
    const started=sample.active && valve.pending?.kind==='start' && valve.pending.dispatched
    // A run can change outside Home without an idle event. Compare only
    // published countdowns against a fixed reference. Small variations
    // must never move the reference or renew a warning on every tick.
    const deadline=sample.mode==='manual' ? valve.deadline : undefined
    const replaced=deadline!==manualDeadline && (deadline===undefined || manualDeadline===undefined ||
      Math.abs(deadline-manualDeadline)>MANUAL_END_TOLERANCE_MS)
    if (sample.active && (!active || started || replaced)) {
      manualDeadline=deadline
      lossDuringRun=false
      recent.delete('check-stop')
      recent.delete('busy-stop')
    }
    if (sample.mode==='rain') {
      if (due('check-rain')) later('warn','Timer reports no watering. Check Rain off in Galcon BT.')
      active=false
      observedOnly=false
      lostAt=undefined
      outage=false
      return
    }
    const countdown=sample.mode==='countdown'
    if (active!==sample.active || outage || started || countdown!==observedOnly)
      later('info',countdown ? 'Timer reports a countdown. Check the timer before controlling it.' :
        sample.active?'Timer reports watering.':'Timer reports idle. Bluetooth connected.')
    observedOnly=countdown
    active=sample.active
    lostAt=undefined
    outage=false
  }
  function warn(message) {
    setImmediate(()=>{void report(log,'warn',message)})
  }
  function unknown(operation,error) {
    if (operation && uncertain.has(operation)) return
    if (operation) uncertain.add(operation)
    if (error?.beforeDispatch==='start') {
      if (!active && due('check-start')) warn('Timer check failed before Start. Check actual flow before trying again.')
      return
    }
    if (error?.beforeDispatch==='stop') {
      if (lostAtStop.delete(operation)) {
        recent.set('check-stop',valve.clock())
        warn('Lost status while watering. Stop was not sent. Check actual flow and use the local shutoff if needed.')
      } else if (due('check-stop')) warn('Timer check failed before Stop. Check actual flow and use the local shutoff if needed.')
      return
    }
    warn('Control result unknown. Check actual water flow. Do not repeat Start. Use the local shutoff if needed.')
  }
  function missedStop(operation) {
    if (missedStops.has(operation)) return
    missedStops.add(operation)
    warn('Stop missed the Home deadline. Check actual flow and use the local shutoff if needed.')
    // Only observe the original promise. Even when every tap timed out,
    // report a later failure once. Never issue another command here.
    operation.catch(error=>{if (error?.message!=='busy') unknown(operation,error)})
  }
  return {status,due,warn,failedStartup,unknown,missedStop}
}

function bind(api, accessory, io, preferences, clock, log, persist, restored) {
  const { duration, maximumDuration } = preferences
  const { Characteristic: C, Service, HAPStatus: H, HapStatusError } = api.hap
  const service = accessory.getService(Service.Valve) || accessory.addService(Service.Valve, accessory.displayName)
  const ch = key => service.getCharacteristic(C[key])
  ch('ValveType').updateValue(C.ValveType.IRRIGATION)
  // Home renders this optional field as Enable Zone. Only new Garden
  // starts are gated. Never use this setting to stop or edit a timer.
  const hadZone = service.testCharacteristic(C.IsConfigured)
  const zone = ch('IsConfigured')
  const initial = accessory.context.gardenZoneEnabled
  let enabled = initial===undefined ? (!hadZone || zone.value===1) : initial===true
  zone.updateValue(Number(enabled))
  const active = ch('Active'), used = ch('InUse'), left = ch('RemainingDuration'), fault = ch('StatusFault')
  // HAP defaults RemainingDuration to 3600. A manual run started in the app
  // can also exceed the local Start limit. Preserve its full remaining time.
  left.setProps({ minValue: 0, maxValue: MAX_MANUAL_SECONDS, minStep: 1 })
  let published, faultCheckAfter=0
  let cold, coldBegan, retryFrom, missedDisplay, displayTimedOut
  let lastTap, coldEvidence, activityWaiting
  const expiredActivity=new Map()
  const pendingActivity=new Map()
  let secondRead
  const lateFields=new Set()
  const timedStops=new WeakMap()
  let readReply,faultReading
  const missed=new Set()
  const offered=new Map()
  function publish(characteristic,value) {
    // HAP filters out an unchanged value even when the last GET failed.
    // Give subscribers one recovery event, only for the affected fields.
    const repeat=missed.delete(characteristic) && !offered.has(characteristic)
    const same=characteristic.value===value
    if (repeat || !same) offered.set(characteristic,{value})
    if (repeat && same) characteristic.sendEventNotification(value)
    else characteristic.updateValue(value)
  }
  // HAP batches notifications. Near the end of a known manual countdown a
  // valid one-second GET can reach other listeners after that second expires.
  // Keep the local value, but don't enqueue this last tick without the same
  // delivery margin used for late subscribers. Never mute a state transition,
  // correction or command result.
  function finalTickTooLate(sample) {
    return io.homeSession && ['manual','countdown'].includes(sample?.mode) && sample.seconds===1 &&
      published?.mode===sample.mode && left.value>1 && active.value===1 && used.value===1 &&
      fault.value===C.StatusFault.NO_FAULT && !missed.size &&
      !left.statusCode && !active.statusCode && !used.statusCode && !fault.statusCode &&
      !valve.stopWaiting && (!valve.pending || valve.pending.kind==='read') && !valve.snapshot(EVENT_MARGIN_MS)
  }
  function changed(sample) {
    // Never enqueue an initial activity event or recover an earlier fault
    // if a new observation could expire in the HomeKit event batch.
    if (['countdown','rain'].includes(sample?.mode) && !valve.snapshot(EVENT_MARGIN_MS))
      throw Error('Status unavailable')
    const quietTick=finalTickTooLate(sample)
    const evidence=sample ? valve.latest : undefined
    nextIdle(sample,evidence)
    forget()
    lateFields.clear()
    readReply=valve.pending?.kind==='read' && !valve.stopWaiting ? sample : undefined
    // An overlapping GET may clear the cache before or after HAP stores
    // an older GET's fault. Follow this verified reading through either
    // order, independent of whether the cached bit actually changed.
    faultReading=readReply && io.homeSession && io.child && typeof io.child==='object' ?
      {value:C.StatusFault.NO_FAULT,worker:new WeakRef(io.child)} : undefined
    if (evidence!==published) offered.clear()
    published=evidence
    // A failed operation must stay visible to the next fault query. A
    // deliberate visit to the valve details can still check status sooner.
    if (io.homeSession) faultCheckAfter=sample ? 0 : valve.clock()+FAULT_RECHECK_MS
    if (io.homeSession) messages.status(sample)
    if (sample) publish(fault,C.StatusFault.NO_FAULT)
    else fault.updateValue(C.StatusFault.GENERAL_FAULT)
    if (!sample) {
      // A failed command can leave an Active-only listener without a
      // correction when the next observation matches the old value.
      // Record the gap, never the requested state. Only a later verified
      // sample can publish it. A refused tap did not dispatch a command.
      if (io.homeSession && valve.pending?.dispatched) missed.add(active)
      return
    }
    // A slow but successful GET can reach the reader without notifying
    // a separate listener. Confirm both activity fields once on this
    // opening. Subsequent warm samples of the same idle state stay silent.
    // A replacement can also finish directly on the original read.
    const read=valve.pending
    const displayBegan=read?.reconnect ? read.began : read?.displayBegan
    const refresh=cold ? missedDisplay===cold || valve.clock()-coldBegan>=SLOW_OPEN_MS
      : displayBegan!==undefined && valve.clock()-displayBegan>=SLOW_OPEN_MS
    if (refresh && (sample.mode==='idle' || sample.mode==='rain') && read?.kind==='read' &&
        !valve.stopWaiting && !valve.closed) {
      missed.add(used)
      missed.add(active)
    }
    publish(used,Number(sample.active))
    publish(active,Number(sample.active))
    if (quietTick) left.updateValue(1,undefined,{omitEventUpdate:true})
    else publish(left,sample.seconds)
    // Only a dispatched Stop with a confirmed idle readback can repair
    // its writer's subscription gap. A queued Stop owns the outer promise.
    if (sample.mode==='idle' && read?.kind==='stop' && read.dispatched && io.child) {
      const operation=valve.stopWaiting || read.result
      const stopped=timedStops.get(operation)
      timedStops.delete(operation)
      if (stopped && stopped.tap===lastTap) {
        for (const {key,visit,prior} of stopped.listeners) watch(key,visit,prior)
      }
    }
  }
  const valve = new Valve(io, duration, changed, clock, io.limit, maximumDuration, restored)
  const messages=diagnostics(log,valve)
  const current=()=>valve.snapshot() || valve.displayIdle()
  // A Stop can complete while a failed opening is waiting to retry. Do
  // not attach later readers to that older failure. A previous worker's
  // display lease can never supersede an opening.
  const waitingDisplay=()=>cold && published && published!==coldEvidence &&
    published===valve.latest && valve.snapshot() ? undefined : cold
  const pending=()=>valve.stopWaiting || valve.pending?.result || waitingDisplay()
  const displayBudget=Math.min(HOME_REPLY_MS,io.coldDisplayLimit ?? valve.limit)
  // Timers may run after the worker's promise when the event loop stalls.
  // A late result still belongs to the valve and any later readers.
  async function byDeadline(operation,until) {
    let timer
    try {
      const result=await Promise.race([operation,new Promise(resolve=>{
        // The host timer can wake just before performance.now() reaches
        // the deadline. Keep that last fraction for the original reader.
        function expire() {
          const left=until-performance.now()
          if (left>0) timer=setTimeout(expire,Math.ceil(left))
          else resolve()
        }
        expire()
      })])
      return performance.now()<until ? result : undefined
    } finally { clearTimeout(timer) }
  }
  const fieldValue=(key,sample)=>key===fault ? C.StatusFault.NO_FAULT :
    key===left ? sample.seconds : Number(sample.active)
  // HAP fires 'subscribe' only for the first listener. An existing hub
  // can mask a second subscription after a timed-out GET. Check only the
  // requesting socket for a short time. Never repeat the broadcast.
  const listening=new Set(),waiting=new Map()
  // StatusFault is a separate GET. Only the requesting connection may
  // recover its missed clearance. Never count it as an activity listener,
  // wake Bluetooth or broadcast merely because a new reader subscribed.
  const trackable=key=>key===fault || listening.has(key)
  const correction=key=>key===fault ? faultReading : offered.get(key)
  const requests=new WeakMap()
  const canReoffer=sample=>['idle','manual','countdown','rain'].includes(sample?.mode)
  // A deferred activity event needs a live source and time for HAP
  // batching within the observed lifetime of both the sample and the run.
  const listenerSample=()=>io.homeSession && (!io.ready || io.sampledWorker===false)
    ? null : valve.snapshot(EVENT_MARGIN_MS)
  let retryCheck,rounds
  // A reader may come back after the first idle has expired. It gets
  // one chance on the next scheduled idle refresh. Never retain that
  // value, keep a socket open or initiate radio work for a listener.
  const delayed=new Set()
  const MAX_RETURN_MS=15000
  function deferIdle(key,visit,{connection,aid,iid},at=valve.clock()) {
    if (!io.child || typeof io.child!=='object' || io.ready!==true || io.sampledWorker!==true ||
        !Number.isFinite(io.holdUntil) || !valve.watcher) return
    let row=[...delayed].find(entry=>entry.socket.deref()===connection)
    if (!row) {
      if (delayed.size>=4) return
      row={socket:new WeakRef(connection),worker:new WeakRef(io.child),
        hold:io.holdUntil,at,keys:new Map()}
      delayed.add(row)
    }
    row.keys.set(key,{id:visit.id,aid,iid})
  }
  function cancelIdle(key,peer,broadcast=false) {
    for (const row of delayed) {
      const connection=row.socket.deref()
      if (peer && connection!==peer) continue
      if (broadcast && connection && row.keys.has(key)) {
        const {aid,iid}=row.keys.get(key)
        try { if (connection.hasEventNotifications(aid,iid)===false) continue }
        catch { /* Discard uncertain listeners. */ }
      }
      row.keys.delete(key)
      if (!row.keys.size) delayed.delete(row)
    }
  }
  function nextIdle(sample,evidence) {
    if (!delayed.size) return
    const op=valve.pending
    if (!op?.idleRefresh || op.kind!=='read' || valve.stopWaiting || sample?.mode!=='idle') {
      delayed.clear()
      return
    }
    const due=[...delayed],tap=lastTap
    op.result.then(()=>{
      for (const row of due) {
        if (!delayed.delete(row)) continue
        const connection=row.socket.deref()
        if (!connection) continue
        for (const [key,{id,aid,iid}] of row.keys) {
          try {
            const current=()=>requests.get(connection)?.get(key)===id
            const target=subscription(key,{connection,current})
            if (!target?.subscribed || target.aid!==aid || target.iid!==iid ||
                // HAP can hold its batch while preparing an HTTP reply.
                connection.handlingRequest!==false || published!==evidence || tap!==lastTap ||
                valve.latest!==evidence || pending() || valve.closed ||
                io.ready!==true || io.sampledWorker!==true || !io.child || io.child!==row.worker.deref() ||
                io.holdUntil!==row.hold || offered.has(key) || missed.has(key) || key.statusCode ||
                key.value!==0 || fault.statusCode || fault.value!==C.StatusFault.NO_FAULT) continue
            const now=valve.clock(),fresh=listenerSample()
            if (now>=row.at && now<row.at+MAX_RETURN_MS && now<row.hold && fresh?.mode==='idle')
              connection.sendEvent(aid,iid,fieldValue(key,fresh))
          } catch { /* A closed reader cannot affect other controllers. */ }
        }
      }
    },()=>{})
  }
  function ticket(key,connection) {
    if (!io.homeSession || !connection || typeof connection!=='object') return
    if (!requests.has(connection)) requests.set(connection,new Map())
    const client=requests.get(connection)
    const id={},previous=client.get(key)
    cancelIdle(key,connection)
    client.set(key,id)
    waiting.get(connection)?.delete(key)
    return {connection,id,previous,current:()=>client.get(key)===id}
  }
  function forget() {
    clearTimeout(retryCheck)
    retryCheck=undefined
    waiting.clear()
  }
  function subscription(key,visit,allowEmpty=false) {
    try {
      if (!visit?.current()) return
      const {connection}=visit
      const aid=accessory._associatedHAPAccessory?.aid,iid=key.iid
      const Connection=api.hap.HAPConnection
      if ((!allowEmpty && !trackable(key)) ||
          !Number.isSafeInteger(aid) || aid<1 || !Number.isSafeInteger(iid) || iid<1 ||
          typeof Connection!=='function' || !(connection instanceof Connection) ||
          connection.isAuthenticated()!==true) return
      const subscribed=connection.hasEventNotifications(aid,iid)
      if (typeof subscribed!=='boolean') return
      return {connection,aid,iid,subscribed}
    } catch { /* A closed reader cannot request more work. */ }
  }
  function watch(key,visit,prior) {
    try {
      const offer=correction(key)
      if (!offer || (key===fault && (!io.child || offer.worker.deref()!==io.child))) return
      const idle=!prior && readReply?.mode==='idle'
      const listener=subscription(key,visit,!!prior || idle)
      if (!listener) return
      const {connection,aid,iid,subscribed}=listener
      if (idle && !subscribed) deferIdle(key,visit,listener)
      if (!prior && !trackable(key)) return
      // A Stop writer must have listened at the tap and missed this
      // actual offer. It may have been the only listener on this field.
      if (prior && (subscribed || prior.aid!==aid || prior.iid!==iid)) return
      if (!waiting.has(connection)) {
        if (waiting.size>=4) {
          // A known missed offer takes priority over a possible gap.
          if (subscribed) return
          const optional=[...waiting].find(([,keys])=>[...keys.values()].every(k=>k.batchUntil))
          if (!optional) return
          waiting.delete(optional[0])
        }
        waiting.set(connection,new Map())
      }
      // HAP checks the subscription again when draining a batch. For a
      // reader listening now, require an observed absence on both sides
      // of the usual 250 ms delay. A quick return can get the first event.
      const batchUntil=subscribed ? performance.now()+250 : 0
      const initial=idle && subscribed && valve.watcher ?
        {id:visit.id,at:valve.clock(),hold:io.holdUntil} : undefined
      waiting.get(connection).set(key,{aid,iid,offer,worker:io.child,batchUntil,stop:!!prior,initial})
      if (!retryCheck) {
        rounds=12
        retryCheck=setTimeout(checkListener,150).unref()
      }
    } catch { /* Older hosts retain the normal first-listener path. */ }
  }
  function checkListener(beforeDrain=false) {
    retryCheck=undefined
    let checkAgain=false
    const sample=listenerSample()
    if (!canReoffer(sample) || valve.closed || pending() || published!==valve.latest ||
        io.ready!==true || io.sampledWorker!==true || fault.value!==C.StatusFault.NO_FAULT) return forget()
    for (const [connection,keys] of waiting) {
      for (const [key,entry] of keys) {
        if (beforeDrain && !entry.recheck) continue
        const {aid,iid,offer,worker,batchUntil}=entry
        try {
          // The resident listener got the original value. Validate that
          // offer, but send the joining reader the time left now.
          if ((entry.stop || (trackable(key) && lateFields.has(key))) && correction(key)===offer &&
              io.child===worker && !key.statusCode && key.value===offer.value && key.iid===iid &&
              accessory._associatedHAPAccessory.aid===aid && connection.isAuthenticated()===true) {
            const subscribed=connection.hasEventNotifications(aid,iid)
            // A reader present at 150 ms can leave before HAP drains at
            // about 250 ms. Split the next interval once for those fields.
            // A second offer still requires absence on both sides.
            if (subscribed===true && rounds===12 && !beforeDrain && batchUntil>performance.now()+75) {
              entry.recheck=true
              checkAgain=true
              continue
            }
            if (subscribed===false) {
              if (!batchUntil) continue
              if (performance.now()<batchUntil) entry.sawGap=true
              else if (entry.sawGap) {
                entry.batchUntil=0
                // The reader was present at publication, then absent on both
                // sides of the drain. Let it use the same scheduled refresh
                // as a reader absent from the start, with the original clock.
                const initial=entry.initial
                if (initial && initial.hold===io.holdUntil && sample.mode==='idle')
                  deferIdle(key,initial,{connection,aid,iid},initial.at)
              }
              if (entry.sawGap) continue
            }
            if (subscribed===true && trackable(key) && !batchUntil) {
              if (key===fault && connection.handlingRequest!==false) continue
              cancelIdle(key,connection)
              connection.sendEvent(aid,iid,fieldValue(key,sample))
            }
          }
        } catch { /* A closed controller cannot affect other readers. */ }
        keys.delete(key)
      }
      if (!keys.size) waiting.delete(connection)
    }
    if (waiting.size && checkAgain) retryCheck=setTimeout(()=>checkListener(true),75).unref()
    else if (waiting.size && --rounds>0) retryCheck=setTimeout(checkListener,beforeDrain?75:150).unref()
    else forget()
  }
  function lateReply(key,tap,reply,visit) {
    if (reply && reply===readReply && tap===lastTap && !valve.closed) {
      lateFields.add(key)
      if (!canReoffer(reply) || !visit || (!trackable(key) && reply.mode!=='idle')) return
      if (correction(key)) watch(key,visit)
      else {
        // A handler that loses a deadline in the same turn can publish
        // its first offer in afterReply. Wait for that repair to settle.
        queueMicrotask(()=>setImmediate(()=>{
          if (reply===readReply && tap===lastTap && lateFields.has(key) && !valve.closed) watch(key,visit)
        }))
      }
    }
  }
  // A listener may have left before HAP drained its event queue. An
  // earlier offer cannot tell us whether that listener received it.
  // HAP signals only the transition from zero listeners to one. Give that
  // listener one chance per timed-out field, without opening Bluetooth.
  if (io.homeSession) for (const key of [active,used,left]) {
    let delivery
    const cancel=()=>{clearImmediate(delivery);delivery=undefined}
    const unsubscribe=()=>{
      cancelIdle(key)
      listening.delete(key)
      if (!listening.size) valve.activityListener(false)
      expiredActivity.delete(key)
      pendingActivity.delete(key)
      // The last hub may leave while the Stop writer is still away.
      // Keep only that writer's bounded, socket-specific check.
      for (const keys of waiting.values()) if (!keys.get(key)?.stop) keys.delete(key)
      cancel()
    }
    const subscribe=()=>{
      listening.add(key)
      valve.activityListener(true)
      const evidence=published
      if (!evidence || !readReply) return
      const prior=offered.get(key)
      cancel()
      // A single PUT can subscribe and operate the valve. Let the entire
      // request run before considering a correction for the old reading.
      delivery=setImmediate(()=>{
        delivery=undefined
        if (published!==evidence || !lateFields.delete(key) || valve.closed ||
            valve.latest!==evidence || pending() || key.statusCode) return
        // A deferred repair already offered the field to this listener.
        if (offered.get(key)!==prior) return
        const sample=listenerSample()
        if (!canReoffer(sample) || fault.value!==C.StatusFault.NO_FAULT) return
        cancelIdle(key,undefined,true)
        try { key.sendEventNotification(fieldValue(key,sample)) }
        catch {
          if (messages.due('listener')) messages.warn('Garden could not send a status update to Home. Check the valve details.')
        }
      })
    }
    key.on('subscribe',subscribe)
    key.on('unsubscribe',unsubscribe)
    api.once('shutdown',()=>{
      forget()
      unsubscribe()
      key.removeListener('subscribe',subscribe)
      key.removeListener('unsubscribe',unsubscribe)
    })
  }
  // HAP commits a handler's error or fault after it returns. A verified
  // update delivered in that same turn can otherwise be overwritten.
  // Never repair from a preflight, a display-only lease or a retired run.
  function afterReply(key) {
    const evidence=published,tap=lastTap
    if (!evidence || evidence!==valve.latest || valve.closed) return
    setImmediate(()=>{
      if (published!==evidence || valve.latest!==evidence || pending() ||
          (key===active && tap!==lastTap)) return
      const sample=key===fault ? valve.snapshot() : listenerSample()
      if (!sample) return
      if (key===fault) {
        if (fault.value!==C.StatusFault.NO_FAULT) fault.updateValue(C.StatusFault.NO_FAULT)
      } else if (missed.has(key) || key.statusCode) publish(key,fieldValue(key,sample))
    })
  }
  const coldRead=()=>io.homeSession && io.withReadyWorker && !valve.closed &&
    !valve.stopWaiting && !valve.pending && (waitingDisplay() || (io.ready===false && !current()))
  // Measure an opportunity before considering earlier radio work. HAP
  // connections are opaque weak keys. No client ID, setting or timer value
  // is recorded. Reading a setting must never start Bluetooth.
  let settingTimes
  const localSetting=value=>(_context,connection)=>{
    if (io.homeSession && connection && typeof connection==='object' &&
        io.ready===false && !io.child && !io.opening && !valve.closed &&
        !pending() && !current()) {
      const entry={at:valve.clock(),earlier:false}
      // A stall inside a synchronous HAP batch creates no extra time.
      queueMicrotask(()=>{entry.earlier=true})
      settingTimes??=new WeakMap()
      const prior=settingTimes.get(connection)??[]
      // Bound repeated reads and retain a second opportunity if the first
      // ages out while Home is still opening.
      settingTimes.set(connection,[...prior.slice(-7),entry])
    }
    return value()
  }
  function earlierSetting(connection) {
    if (!connection || typeof connection!=='object') return
    const history=settingTimes?.get(connection)
    if (!history) return 0
    const now=valve.clock()
    const start=history.find(({at,earlier})=>earlier && now-at>=1 && now-at<SETTING_HISTORY_MS)
    return start===undefined ? 0 : Math.floor(now-start.at)
  }
  // Homebridge dispatches the fields of one read together. Give that batch
  // its own marker. A later request must not hide this read's timeout.
  let batch,lastBatch
  function displayBatch() {
    if (!batch) {
      lastBatch={}
      batch={fault:false,marker:lastBatch}
      queueMicrotask(()=>{batch=undefined})
    }
    return batch
  }
  function openDisplay(previous,began,until,activity,lead,measuredFrom=began) {
    // A fault query may lead the other fields by one or more turns.
    // A real activity GET joining before the loss can use the same
    // single recovery. Its deadline cannot be extended by a join.
    if (activity) activityWaiting=true
    if (!cold) {
      let readyMs,stages,reading,failed=false,openingFailure=''
      const measure=!previous && lead!==undefined && !io.opening && !io.child && io.ready===false
      settingTimes=undefined
      const before=lastTap,prior=published
      // A failed display read can hide a run which the valve still knows
      // about. A watcher timeout during discovery must not erase that fact.
      const hadRun=prior?.active || valve.latest?.active
      coldEvidence=prior
      const unchanged=()=>activityWaiting && !previous && before===lastTap &&
        !valve.closed && !valve.pending && !valve.stopWaiting &&
        !valve.latest?.active && !valve.programVeto
      const mayReopen=()=>unchanged() && !displayTimedOut && performance.now()<until
      // Only a new GET can receive a fresh reply budget.
      // The timed-out GET remains failed. Stop can use the radio throughout
      // the pause, and invalidates this request even if it finishes early.
      // One overview may read both activity fields and then wait solely
      // for events. The expired GETs stay failed. A single replacement
      // must still have the same subscribed owner on both fields.
      let eventsOnly=false
      const waitingForEvents=worker=>{
        if (!worker || !activity?.connection || displayBudget!==HOME_REPLY_MS ||
            activity.group.marker!==lastBatch || secondRead) return false
        const connection=activity.connection
        try {
          if (connection.handlingRequest!==false) return false
          for (const field of [active,used]) {
            const done=expiredActivity.get(field),read=pendingActivity.get(field)
            if (done?.worker!==worker || done.connection!==connection ||
                read?.worker!==worker || read.group!==activity.group || read.next ||
                read.visit?.connection!==connection ||
                subscription(field,read.visit)?.subscribed!==true) return false
          }
          return true
        } catch { return false }
      }
      const stillWaiting=(worker,limit)=>{
        if (!worker || !unchanged() || !displayTimedOut ||
            hadRun || published!==prior) return false
        const now=valve.clock()
        if (valve.manualVeto>now || valve.localVeto>now) return false
        // Do not switch from the event-only case to a newer request
        // during the transport pause or worker startup.
        if (eventsOnly) return waitingForEvents(worker)
        const eligible=read=>{
          const {field,visit,until}=read
          const remaining=until-performance.now()
          const first=expiredActivity.get(field)
          const pending=pendingActivity.get(field)
          const same=first?.worker===worker && first.connection===visit.connection
          const overlap=pending?.expired && pending.worker===worker && pending.next===read
          return (same || overlap) &&
            remaining<=HOME_REPLY_MS && remaining>=HOME_REPLY_MS-limit &&
            subscription(field,visit)?.subscribed===true
        }
        // Prefer the explicit read after a timeout. Otherwise pin a
        // qualifying overlap at loss. Never switch during the pause.
        if (secondRead) return eligible(secondRead)
        for (const {next,expired} of pendingActivity.values()) if (expired && eligible(next)) {
          secondRead=next
          return true
        }
        if (!waitingForEvents(worker)) return false
        eventsOnly=true
        return true
      }
      // A slow opening may leave too little time for a direct answer.
      // Pin one authenticated listener from the original GET batch at
      // loss. Neither a later read nor a different hub may take its place.
      let recipient
      const originalReader=(worker,reserve)=>{
        const now=valve.clock()
        if (!worker || !activity?.connection || hadRun || published!==prior || displayBudget!==HOME_REPLY_MS ||
            valve.manualVeto>now || valve.localVeto>now || until-performance.now()<reserve) return false
        if (recipient) return pendingActivity.get(recipient.field)===recipient.read &&
          subscription(recipient.field,recipient.read.visit)?.subscribed===true
        for (const [field,read] of pendingActivity) {
          if (read.worker!==worker || read.group!==activity.group || read.visit.connection!==activity.connection ||
              subscription(field,read.visit)?.subscribed!==true) continue
          recipient={field,read}
          return true
        }
        return false
      }
      // For a later loss only, require a second way to offer a verified
      // result if it misses the GET. This listener could be a different hub.
      const canNotify=reserve=> (listening.has(active) || listening.has(used)) &&
        until-performance.now()>=reserve
      retryFrom=previous
      coldBegan=measuredFrom
      displayTimedOut=false
      cold=io.withReadyWorker(times=>{
        if (valve.closed) throw Error('Closed')
        readyMs=Math.ceil(valve.clock()-measuredFrom)
        stages=times
        // Discovery already used the cold attempt. Never use a warm
        // socket's quick retry to launch a second worker on a late failure.
        const reply=valve.readOnOpen()
        // A concurrent Stop or a different refresh can also settle here.
        // Only attribute an issue to the operation that served this opening.
        if (valve.pending?.result===reply) reading=valve.pending
        return reply
      },mayReopen,canNotify,stillWaiting,originalReader).catch(error=>{
        failed=true
        if (readyMs===undefined) openingFailure=openingIssue(io,error)
        // A concurrent Stop may already have confirmed a newer result.
        if (readyMs===undefined && published===prior && !valve.closed &&
            !valve.pending && !valve.stopWaiting) changed(null)
        throw error
      }).finally(()=>{
        const late=displayTimedOut || performance.now()>=until
        cold=undefined;coldBegan=undefined;retryFrom=undefined;missedDisplay=undefined;coldEvidence=undefined
        activityWaiting=false
        expiredActivity.clear()
        pendingActivity.clear()
        secondRead=undefined
        // One timing line for the shared opening. No device values, reader
        // identity or inference about what reached the phone. Keep log I/O
        // out of the reply path, including failures of a custom logger.
        if (!valve.closed) {
          const worker=readyMs===undefined?'unavailable':'ready at '+readyMs+' ms'
          const outcome=failed?'unavailable':late?'verified after a timeout':'verified'
          if (!messages.due(outcome)) return
          const issue=openingFailure || (failed && statusIssue(reading))
          const total=Math.ceil(valve.clock()-measuredFrom)
          setImmediate(async()=>{
            if (valve.closed) return
            try {
              let detail=''
              if (stages) {
                const {linkMs,profileMs,otherMs}=stages
                if ([linkMs,profileMs,otherMs].every(n=>Number.isSafeInteger(n) && n>=0) &&
                    linkMs+profileMs+otherMs<=readyMs) {
                  detail=' Last attempt took '+linkMs+' ms to connect, '+profileMs+' ms to check the profile and '+otherMs+' ms for other work.'
                }
              }
              if (measure) detail+=lead>0 ?
                ' Same connection read a setting '+lead+' ms earlier.' :
                ' No earlier cold setting read recorded on this connection.'
              if (issue) detail+=' '+issue+(late?' First display budget elapsed.':'')
              await log.debug?.('Garden display. Worker '+worker+'. Result '+outcome+' at '+total+' ms.'+detail)
            }
            catch { /* Diagnostics cannot affect Home. */ }
          })
        }
      })
    }
    return cold
  }
  function markMissedDisplay(group,timedOut) {
    // Only this opening, including a handoff from a dropped idle link,
    // may repeat an unchanged activity value. Never carry it to a new visit.
    if (!cold || !group.opening || (group.opening!==cold && group.opening!==retryFrom) || valve.closed) return
    // A queued Stop suppresses extra events, not the record of a timeout.
    if (timedOut) displayTimedOut=true
    if (!valve.stopWaiting) missedDisplay=cold
  }
  async function readDisplay(group,until,field,lead,measuredFrom,visit) {
    // Cold visits, a lost idle link and queued Stop all have two phases.
    // Give each GET its own deadline while the underlying work finishes.
    const queuedStop=io.homeSession && valve.stopWaiting
    if (!queuedStop && !(io.homeSession && io.withReadyWorker)) return valve.readForHome()
    // A ready link may drop and spend most of the wait finding its
    // replacement before the display can take over the new connection.
    const began=valve.clock()
    const tap=lastTap
    const activity=field && {group,connection:visit?.connection}
    const open=previous=>openDisplay(previous,began,until,activity,lead,measuredFrom)
    const operation=queuedStop || (coldRead()?open():valve.readForHome(open,measuredFrom??began))
    if (!queuedStop) {
      group.opening=cold || operation
      group.display=operation
    }
    const worker=operation===cold && io.opening && !io.ready &&
      (field===active || field===used) && io.child
    const subscribed=worker && subscription(field,visit)?.subscribed
    if (subscribed && !secondRead) {
      const first=expiredActivity.get(field)
      const pending=pendingActivity.get(field)
      if (first?.worker===worker && first.connection===visit.connection) {
        secondRead={field,visit,until}
      } else if (!pending) {
        pendingActivity.set(field,{worker,group,id:visit.id,visit})
      } else if (pending.worker===worker && pending.group!==group && pending.id===visit.previous) {
        // Tickets are per socket and field. Only the immediate successor
        // can overlap this read. It cannot fund a retry before timeout.
        pending.next={field,visit,until}
      }
    }
    const result=await byDeadline(operation,until)
    if (result) return result
    // Reserve one overlap per activity field independently of the usual
    // timeout. Another socket can still qualify after its own timeout.
    if (subscribed && !secondRead && operation===cold && io.child===worker && io.opening && !io.ready &&
        performance.now()>=until) {
      const pending=pendingActivity.get(field)
      const next=pending?.id===visit.id && pending.next
      if (next && subscription(field,next.visit)?.subscribed) {
        pending.expired=true
      } else if ((!pending?.expired || pending.next.visit.connection!==visit.connection) &&
          subscription(field,visit)?.subscribed) {
        expiredActivity.set(field,{worker,connection:visit.connection})
      }
    }
    if (!queuedStop) {
      markMissedDisplay(group,true)
      // Require the exact reply of this read, including a late timer
      // callback. A later refresh or a command cannot supply its evidence.
      if (field) operation.then(reply=>lateReply(field,tap,reply,visit),()=>{})
    }
    // A partial read may omit StatusFault entirely. The old clear bit
    // must not survive the deadline in cached accessory snapshots.
    // A full batch already reports the error through the fault GET.
    if (!group.fault && !queuedStop && !valve.closed && !current() &&
        fault.value===C.StatusFault.NO_FAULT) fault.updateValue(C.StatusFault.GENERAL_FAULT)
    throw Error('Status unavailable')
  }
  if (typeof io.warm==='function') io.onReady = () => {
    if (valve.closed || pending() || io.ready===false || io.sampledWorker===true) return
    // A quick replacement can still see the previous worker's idle.
    // Its old monitor belongs to a different connection and will retire.
    const recent=valve.snapshot()
    const refresh=io.homeSession && recent?.mode==='idle' && io.ready===true && io.sampledWorker===false
    if (!recent || refresh) valve.read({refresh}).catch(()=>{})
  }
  fault.updateValue(C.StatusFault.GENERAL_FAULT)
  if (io.homeSession) io.warm().catch(()=>{
    if (!valve.closed) {
      faultCheckAfter=valve.clock()+FAULT_RECHECK_MS
      messages.failedStartup()
    }
  })
  // HAP dispatches fields of a multi-write synchronously, in either order.
  // Keep only a veto token on the admitted operation. Never retain a client,
  // wait to pin a tap, or let a later settings change join an earlier Start.
  let edits
  function editGroup() {
    if (!edits) {
      edits={intent:{}}
      queueMicrotask(()=>{ edits=undefined })
    }
    return edits
  }
  function joinEdit(key,connection) {
    const group=editGroup()
    const intent=group.intent
    if (group[key]) {
      group.duplicate=true
      if (key==='duration' || group.duration) intent.veto=true
      throw Error('busy')
    }
    if ((group.start || group.duration) &&
        (group.duplicate || !connection || group.connection!==connection)) intent.veto=true
    if (intent.veto && key==='start') throw Error('busy')
    group[key]=true
    group.connection=connection
    return intent
  }
  const wrap = action => async (...args) => {
    try { return await action(...args) }
    catch (error) {
      const status = error.message === 'busy' ? H.RESOURCE_BUSY :
        error.message === 'invalid' ? H.INVALID_VALUE_IN_REQUEST : H.SERVICE_COMMUNICATION_FAILURE
      if (typeof HapStatusError === 'function') throw new HapStatusError(status)
      throw status
    }
  }
  zone.onGet(localSetting(() => Number(enabled))).onSet(wrap(async value => {
    settingTimes=undefined
    if (value!==0 && value!==1) throw new Error('invalid')
    if (valve.closed) throw new Error('Disabled')
    if (value===Number(enabled)) return
    editGroup().intent.veto=true
    if (valve.stopWaiting || valve.pending?.kind==='start' || valve.pending?.kind==='stop' ||
        valve.latest?.active) throw new Error('busy')
    const prior=enabled
    enabled=value===1
    accessory.context.gardenZoneEnabled=enabled
    zone.updateValue(value)
    try { api.updatePlatformAccessories([accessory]) }
    catch {
      // If persistence is unavailable, do not grant a new permission.
      enabled=prior && enabled
      accessory.context.gardenZoneEnabled=enabled
      zone.updateValue(Number(enabled))
      throw new Error('Disabled')
    }
  }))
  const display = characteristic => wrap(async (_context,connection) => {
    const visit=ticket(characteristic,connection)
    const previous=published,tap=lastTap
    try {
      const until=performance.now()+displayBudget
      const sample=await readDisplay(displayBatch(),until,characteristic,earlierSetting(connection),undefined,visit)
      // Recheck the display lease and countdown at delivery. A snapshot
      // may have expired or changed mode while this handler was waiting.
      let fresh=current()
      // HAP compares the cache after this handler. A cached GET can age to
      // one second without a new sample. Recheck expiry and the reply budget
      // after updating the local value, since change listeners run inline.
      if (characteristic===left && fresh?.mode===sample.mode && finalTickTooLate(fresh)) {
        if (performance.now()<until && valve.snapshot()?.seconds===1)
          left.updateValue(1,undefined,{omitEventUpdate:true})
        fresh=current()
      }
      // Home can skip StatusFault. A value can expire after readDisplay
      // returned but before HAP takes this field. Mark the parent cache
      // once, without publishing a guessed Off or competing with a new read.
      if (!fresh && io.homeSession && !valve.closed && !pending() &&
          published===valve.latest && fault.value===C.StatusFault.NO_FAULT) {
        fault.updateValue(C.StatusFault.GENERAL_FAULT)
      }
      if (!fresh || fresh.mode!==sample.mode) throw Error('Status unavailable')
      if (performance.now()>=until) {
        if (io.homeSession) lateReply(characteristic,tap,sample,visit)
        throw Error('Status unavailable')
      }
      return fieldValue(characteristic,fresh)
    } catch (error) {
      if (io.homeSession && !valve.closed) {
        // A GET answers one client. Only an event can cover the other
        // listeners. Keep a missing field through a concurrent success or
        // Stop, unless this read has already seen a new offer for it.
        if (previous===published || !offered.has(characteristic)) missed.add(characteristic)
        afterReply(characteristic)
      }
      throw error
    }
  })
  active.onGet(display(active)).onSet(wrap(async (value,_context,connection) => {
    settingTimes=undefined
    const tap=lastTap={}
    delayed.clear()
    forget()
    lateFields.clear()
    if (value===0) editGroup().intent.veto=true
    if (io.binding?.control === false || (value===1 && !enabled)) throw new Error('Disabled')
    if (value===1 && (cold || valve.pending?.allowStart===false || !durationGuard())) throw new Error('busy')
    const intent=value===1 ? joinEdit('start',connection) : undefined
    let operation, start
    try {
      const until=performance.now()+HOME_REPLY_MS
      operation=valve.setActive(value,intent)
      if (!io.homeSession) {
        await operation
        return
      }
      if (value===1) {
        // A verified Start can finish inside the worker budget and then
        // stall in publication. HAP writes On when the setter succeeds.
        // Check the actual countdown again, even for a duplicate tap.
        start=valve.pending
        const sample=await byDeadline(operation,until)
        const fresh=valve.snapshot()
        if (sample?.mode==='manual' && fresh?.mode==='manual' && performance.now()<until) return
        if (!valve.closed) {
          // Start wraps the valve promise. Only its own operation may be
          // marked in flight. A newer Stop owns its own reply and repair.
          const waiting=start?.intent===intent && start===valve.pending
          const currentPublished=published && published===valve.latest
          const unverified=waiting && start.dispatched && !currentPublished
          if ((unverified || (currentPublished && !fresh)) && fault.value===C.StatusFault.NO_FAULT)
            fault.updateValue(C.StatusFault.GENERAL_FAULT)
          if (tap===lastTap && !valve.stopWaiting && (start?.dispatched || !waiting)) {
            missed.add(active)
            // HAP can record the error just after a simultaneous readback
            // has updated Active. Reconcile only that original completion.
            if (waiting) operation.then(()=>{
              if (tap===lastTap && !valve.stopWaiting) afterReply(active)
            },()=>{})
            else afterReply(active)
          }
        }
        throw Error('start-unconfirmed')
      }
      const listeners=[]
      for (const key of [active,used,left]) {
        const visit=ticket(key,connection)
        const prior=subscription(key,visit)
        if (prior?.subscribed) listeners.push({key,visit,prior})
      }
      // A queued Stop can wait behind a read. Even a direct Stop can miss
      // the reply deadline if the host stalls while publishing the result.
      // Only the Home reply expires. Another tap still joins a pending Stop.
      const sample=await byDeadline(operation,until)
      if (sample?.mode==='idle' && !sample.active && performance.now()<until) return
      if (!valve.closed) {
        missed.add(active)
        if (valve.stopWaiting===operation || valve.pending?.result===operation) {
          if (lastTap===tap && listeners.length) timedStops.set(operation,{tap,listeners})
          if (fault.value===C.StatusFault.NO_FAULT) fault.updateValue(C.StatusFault.GENERAL_FAULT)
        } else afterReply(active)
      }
      throw Error('stop-pending')
    }
    catch(error) {
      if (error.message==='start-unconfirmed') {
        if (start?.dispatched || messages.due('start-unconfirmed'))
          messages.warn('Start confirmation expired. Check actual flow. Do not repeat Start.')
      } else if (error.message==='stop-pending') {
        messages.missedStop(operation)
      } else if (value===1 && error.unsent) {
        if (error.limitMismatch) {
          if (messages.due('manual-limit')) messages.warn('The Bluetooth worker could not confirm the manual limit. Start was not sent. Check the installed plugin and restart the bridge.')
        } else if (messages.due('unsent')) messages.warn('The timer reported idle too late for this tap. Start was not sent.')
        setImmediate(()=>{
          const current=valve.snapshot()
          if (!valve.closed && !valve.pending && !valve.stopWaiting && current?.mode==='idle') changed(current)
        })
      } else if (error.message==='busy') {
        if (messages.due(value===0?'busy-stop':'busy-start')) messages.warn('The timer is busy. Check its current state before controlling it.')
      } else {
        messages.unknown(operation,error)
      }
      throw error
    }
  }))
  used.onGet(display(used))
  left.onGet(display(left))
  fault.onGet(async (_context,connection) => {
    const visit=ticket(fault,connection),tap=lastTap
    let faultRead
    const original=settingTimes
    const lead=earlierSetting(connection)
    const previous=published
    const group=displayBatch()
    group.fault=true
    // Home reads these characteristics together, in any order. A fresh
    // result that is still arriving is not evidence of a fault.
    const opening=io.homeSession && io.opening
    const wasPending=!!pending()
    const joiningCold=coldRead()
    // A queued Stop can finish between the ordinary operation limit and
    // the display deadline. Do not report a fault alongside verified idle.
    const budget=io.homeSession && (io.withReadyWorker || valve.stopWaiting) ? displayBudget : valve.limit
    const until=performance.now()+budget
    const entered=io.homeSession ? valve.clock() : undefined
    const deadline=io.homeSession && entered+budget
    const readFault=()=>{
      const result=readDisplay(group,until,undefined,original===settingTimes?lead:undefined,entered)
      faultRead=group.display
      return result
    }
    const join=async()=>{
      const immediate=(opening && joiningCold) || valve.openingStop
      if (!immediate) {
        // Let the rest of this HAP batch and any tap go first. An
        // eligible cold overview can then start discovery before the
        // next event-loop turn. Recheck state and deadlines below.
        if (joiningCold && !wasPending && !io.child && entered>=faultCheckAfter)
          await new Promise(resolve=>queueMicrotask(resolve))
        else await new Promise(resolve=>setImmediate(resolve))
      }
      // A refused cold Start can start a status-only opening while this
      // reader yields. Join it as a display read so the verified sample
      // can notify listeners. The refused tap never joins the read.
      const warmingNow=joiningCold && !wasPending && io.opening && !pending() && coldRead()
      if (immediate || warmingNow || (joiningCold && valve.openingStop)) {
        // A Stop can also start discovery. Keep this GET on its display
        // path with its original clock.
        await readFault()
        return current() ? C.StatusFault.NO_FAULT : C.StatusFault.GENERAL_FAULT
      }
      const warming=opening || (io.homeSession && io.opening)
      if (warming && !valve.closed && !pending() && !current()) {
        // warm() queues onReady on the next turn. Join the read it
        // already scheduled without opening another Bluetooth link.
        await warming
        await new Promise(resolve=>setImmediate(resolve))
      }
      // A fault-first batch yields. Stay with the opening its
      // activity fields already joined, unless a queued Stop superseded it.
      const first=cold && group.display===cold && waitingDisplay()
      const operation=valve.stopWaiting || first || pending()
      if (operation) {
        // A different batch can open the same connection while this
        // reader yields. Count its full wait only if it joins that read.
        if (joiningCold && operation===cold && entered<coldBegan) coldBegan=entered
        group.opening=cold || operation
        faultRead=operation
        await operation
      } else if (io.homeSession && !warming && !wasPending && !valve.closed && !current()) {
        // The overview may request only StatusFault. Share one ordinary
        // display read with details even when they arrive on a later turn.
        const now=valve.clock()
        if (now>=faultCheckAfter && now<deadline && performance.now()<until) await readFault()
      }
      return current() ? C.StatusFault.NO_FAULT : C.StatusFault.GENERAL_FAULT
    }
    const unavailable=(timedOut=false)=>{
      markMissedDisplay(group,timedOut)
      if (timedOut || previous!==published) afterReply(fault)
      // Only the exact read that missed this GET can supply a correction.
      // A newer tap, command preflight or different read cannot attest to it.
      if (timedOut && visit && faultRead)
        faultRead.then(reply=>lateReply(fault,tap,reply,visit),()=>{})
      return C.StatusFault.GENERAL_FAULT
    }
    try {
      const result=await byDeadline(join(),until)
      if (result===undefined || performance.now()>=until) return unavailable(true)
      return result===C.StatusFault.NO_FAULT && !current() ? unavailable() : result
    } catch { return unavailable(performance.now()>=until) }
  })
  // HAP 0.11 validates its existing zero immediately when the minimum changes.
  const setting=ch('SetDuration').updateValue(60).setProps({ minValue: 60, minStep: 60, maxValue: maximumDuration })
    .updateValue(valve.duration)
    .onGet(localSetting(() => valve.duration)).onSet(wrap((value,_context,connection) => {
      settingTimes=undefined
      const intent=joinEdit('duration',connection)
      try { valve.setDuration(value,intent) }
      catch (error) { intent.veto=true; throw error }
    }))
  const durationGuard=observeDuration(setting,editGroup,api)
  if (!durationGuard()) void report(log,'warn','Duration validation unavailable. Start is disabled.')
  if (persist && !saveCache(api,accessory,log) && io.binding?.control===true) {
    // Refuse Start without disturbing status and a permitted early Stop.
    enabled=false
    accessory.context.gardenZoneEnabled=false
    zone.updateValue(0)
  }
  return valve
}

// HAP rejects out-of-range values before the public setter sees them.
// Observe entry on this characteristic alone. Forward exactly once, preserving
// host validation, return value and errors. If the setter wasn't reached,
// block a companion Start synchronously, before its preflight can finish.
function observeDuration(setting,editGroup,api) {
  const original=setting.handleSetRequest
  if (typeof original!=='function' || Object.hasOwn(setting,'handleSetRequest') ||
      !Object.isExtensible(setting)) return ()=>false
  function observed(...args) {
    const group=editGroup()
    if (group.attempted) group.intent.veto=true
    group.attempted=true
    try { return Reflect.apply(original,this,args) }
    finally { if (!group.duration) group.intent.veto=true }
  }
  Object.defineProperty(setting,'handleSetRequest',{value:observed,configurable:true,writable:true})
  const installed=()=>setting.handleSetRequest===observed
  api.once('shutdown',()=>{ if (installed()) delete setting.handleSetRequest })
  return installed
}

// A host can save its old configuration even when this editor never
// submitted it. Remember observed revocation in the accessory cache, outside
// that form. This history can close the zone, never open it. An initial
// status-only link still permits the ordinary first manual grant.
function rememberAccess(accessory,manual,restored) {
  const context=accessory.context
  const previous=context.gardenManualAccess
  const next=manual?'manual':(!restored || previous==='status')?'status':'revoked'
  if (next===previous) return false
  // A pre-upgrade cache has no history. Keep an existing manual installation
  // working, but treat a disabled permission observed on it as revoked.
  if (manual && restored && previous!==undefined && previous!=='status')
    context.gardenZoneEnabled=false
  context.gardenManualAccess=next
  return true
}

function saveCache(api,accessory,log) {
  try {
    api.updatePlatformAccessories([accessory])
    return true
  } catch {
    void report(log,'warn','Garden could not save the valve cache. Check manual access and Enable Zone after restart.')
    return false
  }
}

function register(api, connect, clock) {
  class GardenPlatform {
    constructor(log, config) {
      this.cached = []
      api.on('shutdown', () => this.valve?.close())
      api.once('didFinishLaunching', () => {
        // Keep the cached identity even when the owner disables the plugin.
        // Never let a stale cached switch simulate success while disabled.
        const { Characteristic: C, Service: S, HAPStatus, HapStatusError } = api.hap
        const unavailable = async () => {
          const code = HAPStatus.SERVICE_COMMUNICATION_FAILURE
          if (typeof HapStatusError === 'function') throw new HapStatusError(code)
          throw code
        }
        const prior=this.cached.length===1 ? this.cached[0] : null
        let inactive=config?.enabled!==true || config?.enableControl!==true
        try {
          for (const cached of this.cached) {
            const svc = cached.getService(S.Valve)
            if (!svc) continue
            if (svc.testCharacteristic(C.IsConfigured)) {
              svc.getCharacteristic(C.IsConfigured).onGet(unavailable).onSet(unavailable)
            }
            for (const key of ['Active', 'InUse', 'RemainingDuration', 'SetDuration']) {
              const c = svc.getCharacteristic(C[key]).onGet(unavailable)
              if (key === 'Active' || key === 'SetDuration') c.onSet(unavailable)
            }
            svc.getCharacteristic(C.StatusFault).updateValue(C.StatusFault.GENERAL_FAULT)
              .onGet(async () => C.StatusFault.GENERAL_FAULT)
          }
          if (!config || typeof config.name !== 'string' || !config.name.trim()) return
          if (config.name.length>48 || /[\x00-\x1f\x7f]/.test(config.name)) throw Error('Name')
          const preferences = durationSettings(config)
          if (typeof connect !== 'function') {
            void report(log,'warn','Galcon preview is inactive. A verified hardware adapter is required.')
            return
          }
          const io = connect(config)
          if (io === null) {
            inactive=true
            return
          }
          if (!io || !io.identity || typeof io.sample !== 'function' || typeof io.request !== 'function') {
            throw new Error('Controller unavailable')
          }
          const key = api.hap.uuid.generate(ID + ':' + io.identity)
          if (this.cached.length > 1 || this.cached.some(a => a.UUID !== key)) throw new Error('Different timer')
          const accessory = this.cached[0] || new api.platformAccessory(config.name, key, api.hap.Categories.SPRINKLER)
          const Service = S
          accessory.getService(Service.AccessoryInformation)
            .setCharacteristic(C.Manufacturer, 'Galcon')
            .setCharacteristic(C.Model, 'GL7001A')
            .setCharacteristic(C.SerialNumber, key.slice(0, 8))
          const cachedService=accessory.getService(S.Valve)
          const limitsChanged=!cachedService || !cachedService.testCharacteristic(C.IsConfigured) ||
            !cachedService.testCharacteristic(C.SetDuration) ||
            !cachedService.testCharacteristic(C.RemainingDuration) ||
            cachedService.getCharacteristic(C.SetDuration).props.maxValue!==preferences.maximumDuration ||
            cachedService.getCharacteristic(C.RemainingDuration).props.maxValue!==MAX_MANUAL_SECONDS
          const accessChanged=typeof io.binding?.control==='boolean' &&
            rememberAccess(accessory,io.binding.control,!!prior)
          this.valve = bind(api,accessory,io,preferences,clock,log,!!prior && (limitsChanged || accessChanged),!!prior)
          if (!prior) api.registerPlatformAccessories(ID, ALIAS, [accessory])
        } catch {
          this.valve?.close()
          void report(log,'error','Galcon initialization failed. Check the adapter, timer identity and duration.')
        } finally {
          // An invalid name, duration or binding can prevent normal startup.
          // Still record a denial on the sole cached valve. Never grant here.
          if (!this.valve && inactive && prior && rememberAccess(prior,false,true))
            saveCache(api,prior,log)
        }
      })
    }
    configureAccessory(accessory) { this.cached.push(accessory) }
  }
  api.registerPlatform(ID, ALIAS, GardenPlatform)
}
module.exports = { register }
