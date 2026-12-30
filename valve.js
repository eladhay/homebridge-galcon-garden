'use strict'

// Only an adapter with confirmed telemetry may implement sample(). Neither the
// presence of an advertisement nor seven zero bytes is a valid sample.
class ValveError extends Error {}
class LocalRefusal extends ValveError {}
const failedCheck=kind=>Object.assign(new ValveError('unknown'),{beforeDispatch:kind})
const MAX_MANUAL_SECONDS = 3 * 3600
// Leave a return margin before the 9 s read cutoff of both tested HAP hosts.
const HOME_REPLY_MS = 8750
const MANUAL_END_TOLERANCE_MS = 2500
const DEFAULT_LIMIT = 300
function boundedDuration(value) {
  if (!Number.isInteger(value) || value < 60 || value % 60 !== 0 || value > MAX_MANUAL_SECONDS) throw new ValveError('invalid')
  return value
}

function durationSettings({ duration = 60, maximumDuration = DEFAULT_LIMIT } = {}) {
  boundedDuration(maximumDuration)
  boundedDuration(duration)
  if (duration > maximumDuration) throw new ValveError('invalid')
  return { duration, maximumDuration }
}

// Keep the spread across the whole countdown. Comparing only the last
// two estimates would let a slowly drifting finish keep moving forward.
function programWindow(previous, {at, seconds}) {
  const end = at + 1000 * seconds
  const earliest = Math.min(previous?.earliest ?? end, end)
  const latest = Math.max(previous?.latest ?? end, end)
  if (previous && (at <= previous.at || seconds >= previous.seconds ||
      latest - earliest > 5000)) return null
  return { at, seconds, earliest, latest }
}

function manualDelay(seconds) {
  return seconds <= 10 ? Math.max(3100, seconds*1000+1300) : 7000
}

class Valve {
  #restored
  #listening = false
  #startup
  constructor(io, duration, onChange, clock = () => performance.now(), limit = 6000, maximumDuration = DEFAULT_LIMIT, restored = false) {
    this.#restored = restored
    this.io = io
    this.clock = clock
    this.limit = limit
    this.onChange = onChange
    this.sequence = -1
    this.maximumDuration = boundedDuration(maximumDuration)
    this.setDuration(duration)
  }
  setDuration(value,intent) {
    const op=this.pending
    const companion=intent && intent===op?.intent && op.kind==='start' &&
      !intent.veto && !op.dispatched && !op.cancelStart
    if ((op && op.kind!=='read' && !companion) || this.stopWaiting) throw new ValveError('busy')
    if (boundedDuration(value)>this.maximumDuration) throw new ValveError('invalid')
    this.duration = value
  }
  snapshot(reserveMs=0) {
    const x = this.latest
    if (!x || this.closed || !Number.isFinite(reserveMs) || reserveMs<0) return null
    const elapsed = this.clock() - x.at
    const age = elapsed + x.deliveryAgeMs
    // Reserve delivery time within both freshness and the original run.
    // Calculate the displayed countdown at that same instant, before transit.
    if (!(elapsed >= 0 && age + reserveMs < 3000)) return null
    if (x.active && age + reserveMs >= x.seconds * 1000) return null
    const seconds = x.active ? x.seconds - Math.floor(age / 1000) : 0
    return { active: x.active, seconds, mode: x.mode }
  }
  clearManual() {
    this.deadline = undefined
    this.manualVeto = undefined
    this.progress = undefined
    this.localVeto = undefined
    this.suspect = undefined
  }
  checkProgress(x) {
    const program = this.programVeto
    if (x.mode === 'program' || x.mode === 'countdown') {
      const current = programWindow(program?.current,x)
      if (!current) {
        // Another run can begin without an idle sample between runs. Two
        // falling readings pointing to a later finish may extend protection
        // only. A repeated count may be the start of another run. Remember
        // it for comparison, but never move the deadline on a freeze alone.
        const later = program.later
        const point = programWindow(null,x)
        if (point.latest > program.current.latest && x.at > program.current.at &&
            (!later || x.at > later.at)) {
          const progress = later && programWindow(later,x)
          if (progress) program.until = Math.max(program.until,progress.latest)
          program.later = progress || point
        }
        throw new ValveError('unknown')
      }
      this.programVeto = { current, later:program?.later, until:Math.max(program?.until ?? 0,current.latest) }
    } else if (program && !(x.mode === 'idle' && this.pending?.kind === 'read' &&
        this.pending.began >= program.until && x.at >= program.until)) {
      throw new ValveError('unknown')
    }
    // An intermediate idle response may still be rejected. Never release
    // duplicate protection just because the worker returned a value.
    if (x.mode !== 'manual') return
    // Compare against one deadline, so frequent identical samples cannot
    // indefinitely reset the time origin. Tolerate quantized device seconds.
    const end = x.at + 1000 * x.seconds
    const previous = this.suspect
    if (previous) {
      if (x.at - previous.at < 3000) throw new ValveError('unknown')
      if (x.seconds >= previous.seconds || Math.abs(end - previous.end) > MANUAL_END_TOLERANCE_MS) {
        this.suspect = { at:x.at, seconds:x.seconds, end }
        throw new ValveError('unknown')
      }
      this.deadline = end
      this.suspect = undefined
    } else if (this.deadline === undefined) {
      this.deadline = end
    } else if (Math.abs(end - this.deadline) > MANUAL_END_TOLERANCE_MS) {
      this.suspect = { at:x.at, seconds:x.seconds, end }
      throw new ValveError('unknown')
    }
    // Keep the later estimate across a fault solely to refuse a duplicate
    // Start. A rejected display value must never remove that protection.
    // A corroborated replacement starts a different estimate. An earlier
    // local Start still has its own independent guard until verified idle.
    this.manualVeto = previous ? end + 1000 : Math.max(this.manualVeto ?? 0, end + 1000)
    // Two estimates on opposite sides of the original deadline can both
    // pass the end check while the reported seconds stand still for 5 s.
    // Short repeats do not reset the last actual decrease. This extra
    // display check cannot take away an otherwise valid Stop preflight.
    if (previous || !this.progress || x.seconds < this.progress.seconds) {
      this.progress = { at:x.at, seconds:x.seconds }
    } else if (x.at - this.progress.at >= 3000 && this.pending?.kind !== 'stop') {
      throw new ValveError('unknown')
    }
  }
  #inTime(op,now=this.clock()) {
    const elapsed=now-(op.stopFrom??op.began)
    return elapsed>=0 && elapsed<this.limit
  }
  #useStopDeadline(op,tapped) {
    // Keep only what remains of the first tap's budget, including any
    // time already spent waiting for discovery. Duplicate taps never reset it.
    const now=this.clock(),remaining=this.limit-(now-tapped)
    if (!this.#inTime(op,now) || !(remaining>0 && remaining<=this.limit))
      throw new ValveError('unknown')
    op.stopFrom=tapped
    clearTimeout(op.timeout)
    op.timeout=setTimeout(()=>op.controller.abort(),Math.ceil(remaining))
  }
  #checkTime(signal) {
    const op=this.pending
    if (this.closed || signal.aborted || op?.controller.signal!==signal) throw new ValveError('unknown')
    // Discovery, preflight, command and readback share one operation clock.
    // No individual exchange needs to overrun for the total to expire.
    if (!this.#inTime(op)) {
      op.controller.abort()
      throw new ValveError('unknown')
    }
  }
  async observe(signal,startCheck=false,firstCountdown) {
    this.#checkTime(signal)
    const started = this.clock()
    // A replacement display link shares the operation clock with the
    // failed read and its backoff. Keep the command path unchanged.
    const op=this.pending
    const remaining=op.reconnect ? this.limit-(started-op.began) : undefined
    // A Stop can queue while the new connection is being verified.
    // Recheck at readiness. Only an uninterrupted display may transfer.
    const mayTransfer=op.reconnect && (()=>this.pending===op && op.kind==='read' &&
      !this.closed && !this.stopWaiting && !signal.aborted)
    // Only the explicit preflight may consult the manual command field.
    // Reads, Stop and all post-command confirmations stay status-only.
    const exchange = this.io.sample(signal,remaining,mayTransfer,startCheck)
    // A cold Stop starts or joins discovery synchronously. Remember only
    // that worker for a display already waiting on this preflight.
    if (op.kind==='stop' && !op.dispatched && this.io.homeSession && this.io.opening)
      op.openingWorker=this.io.child
    let x
    try { x = await exchange }
    catch (error) {
      // This label is only for the failed read's diagnostics. Preserve the
      // original rejection for recovery, control and Home's error mapping.
      if (op.kind==='read') {
        const reason=error?.message
        if (reason==='unknown-state' || reason==='status-format' || reason==='check-rain') op.statusIssue=reason
      }
      throw error
    }
    this.#checkTime(signal)
    const deliveryAgeMs=x?.deliveryAgeMs===undefined ? 0 : x.deliveryAgeMs
    if (this.io.ownsSample?.(signal)===false ||
        !x || x.verified !== true ||
        !Number.isSafeInteger(x.sequence) || x.sequence <= this.sequence ||
        !Number.isFinite(x.at) || x.at < started || x.at > this.clock() ||
        !Number.isFinite(deliveryAgeMs) || deliveryAgeMs<0 || deliveryAgeMs>x.at-started ||
        !Number.isInteger(x.seconds) || x.seconds < 0 || x.seconds > MAX_MANUAL_SECONDS ||
        typeof x.active !== 'boolean' || x.active !== (x.seconds > 0) ||
        (x.active ? !['manual','program','countdown'].includes(x.mode) : !['idle','rain'].includes(x.mode))) {
      throw new ValveError('unknown')
    }
    this.sequence = x.sequence
    if (x.mode==='rain') {
      // A matched pair is display-only. A queued tap, an unresolved run
      // or a lost confirmation still needs a separate ordinary reading.
      op.canJoin=false
      if (op.kind!=='read' || op.dispatched || startCheck || firstCountdown ||
          this.stopWaiting || this.deadline!==undefined || this.manualVeto!==undefined ||
          this.localVeto!==undefined || this.programVeto || this.latest?.active)
        throw new ValveError('unknown')
    }
    if (x.mode==='countdown') {
      // Protect this observation before yielding. No preflight, command
      // confirmation or queued tap may adopt the second refresh.
      op.canJoin=false
      this.latest=undefined
      try { this.checkProgress(x) }
      finally {
        // Python has deliberately left its original confirmation pending.
        // A future independent read must not use that command worker.
        if (op.dispatched) this.io.retireCommand?.(signal)
      }
      if (op.dispatched) throw new ValveError('unknown')
      if (op.kind!=='read' || this.stopWaiting) throw new ValveError('busy')
      if (!this.io.child || this.io.ownsSample?.(signal)!==true ||
          this.io.pinWorker?.(signal)!==true) throw new ValveError('unknown')
      if (!firstCountdown) {
        if (x.seconds<2) throw new ValveError('unknown')
        return this.observe(signal,false,{at:x.at,age:deliveryAgeMs,seconds:x.seconds,worker:this.io.child})
      }
      // Require two distinct refreshes on one worker. Include the full
      // possible delivery delay of either reading in the comparison.
      const gap=x.at-firstCountdown.at
      const drop=(firstCountdown.seconds-x.seconds)*1000
      const shortest=gap-deliveryAgeMs, longest=gap+firstCountdown.age
      if (firstCountdown.worker!==this.io.child || drop<=0 || shortest<1000 ||
          longest>5000 || longest-drop>1500 || drop-shortest>1500)
        throw new ValveError('unknown')
    } else {
      if (firstCountdown) throw new ValveError('unknown')
      this.checkProgress(x)
    }
    // Only age the display. Keep the later local receipt for the duplicate
    // Start guard, so delivery delay cannot shorten its protection.
    this.latest = { active: x.active, seconds: x.seconds, mode: x.mode, at: x.at, deliveryAgeMs }
    const now = this.snapshot()
    if (!now) throw new ValveError('unknown')
    return now
  }
  // A restored accessory can find a manual run in progress. Its first
  // reading cannot tell us who started it. Never claim local ownership.
  activityListener(present) {
    if (present === this.#listening) return
    this.#listening = present
    if (!this.#startup) return
    if (present) this.#scheduleStartup()
    else {
      clearTimeout(this.watcher)
      this.watcher = undefined
      this.#startup = undefined
    }
  }
  #stillHere(window) {
    return this.#startup === window && this.#listening && !this.closed && !this.stopWaiting &&
      this.io.ready === true && this.io.sampledWorker === true && this.io.child &&
      this.io.child === window.worker.deref() && this.deadline === window.end &&
      this.io.holdUntil === window.hold && this.clock() < window.until
  }
  #scheduleStartup() {
    const window = this.#startup
    const current = this.snapshot()
    if (!window || !current || !this.#stillHere(window)) return
    const delay = manualDelay(current.seconds)
    if (this.clock()+delay >= window.until) return
    const timer = setTimeout(() => {
      if (this.watcher !== timer) return
      this.watcher = undefined
      if (this.pending || !this.#stillHere(window)) return
      // Pin before sampling. A Start cannot adopt this observation, and a
      // queued Stop retains the existing independent preflight.
      this.run('read', signal => {
        if (!this.#stillHere(window) || this.io.pinWorker(signal) !== true)
          throw new LocalRefusal('busy')
        return this.observe(signal)
      }, {allowStart:false}).catch(()=>{})
    }, delay)
    this.watcher = timer
    timer.unref()
  }
  monitor(value, initialRead = false) {
    const startup = this.#startup
    this.#startup = undefined
    clearTimeout(this.watcher)
    this.watcher = undefined
    const recovery = this.recovery
    this.recovery = undefined
    if (!value || !value.active || value.mode !== 'manual') {
      this.watchUntil = undefined
      // Hold only an existing link, for one bounded Home visit. A new
      // connection is the only way to advance this deadline.
      const end=this.io.holdUntil
      if (this.io.homeSession && value?.mode==='idle' && !this.closed && this.io.ready &&
          this.clock()+9500<end) {
        this.watcher=setTimeout(()=>{
          this.watcher=undefined
          if (this.pending || this.stopWaiting || this.closed || !this.io.ready ||
              this.io.holdUntil!==end || this.clock()>=end) return
          const refresh=this.read()
          if (this.pending?.result===refresh) this.pending.idleRefresh=true
          refresh.catch(()=>{})
        },9500)
        this.watcher.unref()
      }
      return
    }
    if (this.io.followManual !== true || this.closed) return
    // A fresh Home reading can restore the same verified countdown after
    // a disconnect. Never adopt a different run or extend the old bound.
    if (this.watchUntil === undefined && recovery && this.deadline === recovery.deadline &&
        this.clock() <= recovery.until) this.watchUntil = recovery.until
    if (this.watchUntil === undefined) {
      // One short countdown on the original worker only. Neither a late
      // subscriber nor a second read can move the observation deadline.
      // A duplicate tap can confirm the same run. It cannot start a new window.
      const duplicate = startup && this.pending?.kind === 'start' && !this.pending.dispatched
      if ((!duplicate && this.pending?.kind !== 'read') || this.stopWaiting || !this.io.homeSession ||
          !this.io.sampledWorker || !this.io.child || typeof this.io.child !== 'object' ||
          typeof this.io.pinWorker !== 'function') return
      if (initialRead && this.latest.seconds <= 60 && Number.isFinite(this.io.holdUntil)) {
        this.#startup = {worker:new WeakRef(this.io.child), end:this.deadline, hold:this.io.holdUntil,
          until:Math.min(this.deadline+5500, this.io.holdUntil)}
      } else this.#startup = startup
      this.#scheduleStartup()
      return
    }
    if (this.clock() > this.watchUntil) {
      this.watchUntil = undefined
      this.latest = undefined
      this.onChange(null)
      return
    }
    // Issue refreshes only while our confirmed run is active. Never assume
    // expiration means a stopped valve. Do not write valve commands from a timer.
    // Avoid sampling in the same tick that the controller reaches zero.
    const next = manualDelay(value.seconds)
    this.watcher = setTimeout(() => {
      this.watcher = undefined
      if (this.pending || this.stopWaiting || this.closed) return
      this.read().catch(() => {})
    }, next)
    this.watcher.unref()
  }
  reconcileEnd() {
    // One independent status-only observation after an uncertain final read.
    // The interrupted operation stays failed. Another failure stays unknown.
    this.watcher = setTimeout(() => {
      this.watcher = undefined
      if (this.pending || this.stopWaiting || this.closed || this.latest) return
      this.read().catch(() => {})
    }, 1900)
    this.watcher.unref()
  }
  run(kind, task, {intent,allowStart=true}={}) {
    if (this.closed) return Promise.reject(new ValveError('unknown'))
    if (this.stopWaiting && kind !== 'stop') return Promise.reject(new ValveError('busy'))
    if (this.pending) return kind === 'read' && this.pending.kind === kind
      ? this.pending.result : Promise.reject(new ValveError('busy'))
    const controller = new AbortController()
    const op = { kind, controller, intent, began:this.clock(), allowStart,
      canJoin:allowStart && kind==='read' && this.io.ready===true }
    // Pin a warm tap before deferring the first sample. Losing the worker
    // must not turn that tap into a new connection. A cold Stop can still
    // open one connection and check the timer before sending anything.
    if (kind!=='read' && this.io.ready===true && this.io.pinWorker?.(controller.signal)===false) {
      return Promise.reject(new ValveError('busy'))
    }
    const initialRead = this.#restored && kind==='read'
    this.#restored = false
    this.pending = op
    const stop = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new ValveError('unknown')), { once: true })
      op.timeout = setTimeout(() => controller.abort(), this.limit)
    })
    const work = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw new ValveError('unknown')
      // No sample or command has begun. An invalid companion field must
      // not interrupt supervision of a previously confirmed run.
      if (kind==='start' && intent?.veto) throw new LocalRefusal('busy')
      return task(controller.signal)
    })
    op.result = Promise.race([work, stop]).then(observed => {
      this.#checkTime(controller.signal)
      if (this.io.ownsSample?.(controller.signal)===false) throw new ValveError('unknown')
      // A host pause can consume the last second between validating a
      // sample and offering it to subscribers. Recompute before publishing.
      const value=this.snapshot()
      if (!value || value.mode!==observed.mode) throw new ValveError('unknown')
      if (value.mode==='rain' && (op.kind!=='read' || this.stopWaiting || op.dispatched))
        throw new ValveError('unknown')
      this.onChange(value)
      this.monitor(value,initialRead)
      if (value.mode === 'idle') this.clearManual()
      if (op.kind === 'read' && value.mode === 'idle') op.releaseProgram = this.programVeto
      return value
    }).catch(err => {
      op.canJoin=false
      // The adapter rejected discovery before it sent a status request.
      // The waiting caller must check the same unsampled worker again.
      if (op.kind==='stop' && !op.dispatched && err?.message==='Late profile') op.lateStop=true
      if (err instanceof LocalRefusal && !controller.signal.aborted && !this.closed) throw err
      // Keep a pending read throughout discovery so a Stop can queue on
      // it. Only a display may follow the same late opening to its sample.
      // Never transfer control, a failed exchange or a detached worker.
      if (op.reconnect && this.pending===op && op.kind==='read' && !this.closed &&
          !this.stopWaiting && ((err?.message==='Late profile' && this.io.ready===true) ||
          (controller.signal.aborted && this.io.opening))) {
        clearTimeout(op.timeout)
        this.pending=null
        return op.reconnect(op.result)
      }
      const watched = this.watchUntil !== undefined && this.latest?.mode==='manual'
      const prior = watched ? {until:this.watchUntil,deadline:this.deadline} : this.recovery
      const retryable = ['link-transient','unknown-state','status-format','unknown'].includes(err?.message)
      const preflight = op.kind === 'start' && !op.dispatched && !op.cancelStart
      const recover = (op.kind === 'read' || preflight) && !this.closed && this.io.followManual === true &&
        prior && prior.deadline === this.deadline && this.clock() <= prior.until &&
        !this.stopWaiting && !controller.signal.aborted &&
        (retryable || ['Bluetooth worker stopped','Bluetooth timeout'].includes(err?.message))
      const ending = watched && this.latest.seconds <= 12
      this.latest = undefined
      this.monitor(null)
      if (!this.closed) this.onChange(null)
      if (recover) {
        // Mid-run loss leaves only a deadline. No polling until a fresh
        // sample arrives. Only the original final check gets a single retry.
        this.recovery = prior
        if (ending && op.kind === 'read' && retryable) this.reconcileEnd()
      }
      const failure=err instanceof ValveError ? err : new ValveError('unknown')
      // Only the owning operation knows whether it reached request().
      // This tag groups log messages only. The caller still gets a failure.
      if (!op.dispatched && (op.kind==='start' || op.kind==='stop') && failure.message==='unknown')
        throw failedCheck(op.kind)
      throw failure
    }).finally(() => {
      clearTimeout(op.timeout)
      if (this.pending === op) {
        // A microtask queued by onChange can still see the pending read.
        // Retire it and release its post-expiry veto in the same step.
        this.pending = null
        if (op.releaseProgram && op.releaseProgram === this.programVeto &&
            !this.closed && !controller.signal.aborted &&
            this.io.ownsSample?.(controller.signal)!==false) this.programVeto = undefined
      }
    })
    return op.result
  }
  displayIdle() {
    const x=this.latest
    if (this.closed || this.pending || this.stopWaiting || !this.io.homeSession ||
        x?.mode!=='idle' || x.active || x.seconds!==0) return null
    const age=this.clock()-x.at
    if (!(age>=0 && age+x.deliveryAgeMs<15000)) return null
    return {active:false,seconds:0,mode:'idle'}
  }
  get openingStop() {
    const op=this.pending
    return this.io.homeSession && !this.stopWaiting && op?.kind==='stop' &&
      !op.dispatched && (!this.io.ready || !!op.openingWorker)
  }
  readForHome(reconnect,entered) {
    if (this.openingStop) return this.readOnOpen(entered)
    const idle=this.displayIdle()
    if (!idle) return this.read({display:true,reconnect})
    // Home may show recent idle during reconnection. Control always
    // calls observe() afresh and never consults this display cache.
    if (!this.io.ready) {
      const previous=this.latest
      this.io.warm().catch(()=>{
        if (!this.closed && !this.pending && !this.stopWaiting && this.latest===previous) {
          this.latest=undefined
          this.monitor(null)
          this.onChange(null)
        }
      })
    }
    return Promise.resolve(idle)
  }
  readOnOpen(entered=this.clock()) {
    // Either the GET or Stop may open the link. Keep the tap failed when
    // discovery used up its preflight time. All waiting displays share
    // the same first observation that onReady would otherwise start.
    const op=this.pending
    if (!this.openingStop) return this.read()
    // A fault-only GET can yield before another field joins. Keep the
    // earliest display time for notifications only, never for control.
    op.displayBegan=Math.min(op.displayBegan??entered,entered)
    return op.display ??= op.result.catch(error=>{
      const held=op.controller.signal
      if (!op.lateStop || this.closed || this.pending || this.stopWaiting || this.latest ||
          held.aborted || !op.openingWorker || this.io.child!==op.openingWorker ||
          this.io.sampledWorker!==false || this.io.pinWorker?.(held)!==true) throw error
      // Recheck after the deferred task starts. Losing this connection
      // must never open another worker or transfer authority to a tap.
      return this.run('read',signal=>{
        if (this.io.sampledWorker!==false || !this.io.pinWorker(held) ||
            !this.io.pinWorker(signal)) throw new ValveError('unknown')
        this.pending.displayBegan=op.displayBegan
        return this.observe(signal)
      },{allowStart:false})
    })
  }
  read({display=false,reconnect,refresh=false}={}) {
    if (this.closed) return Promise.reject(new ValveError('unknown'))
    // A refresh arriving during control waits for the verified readback.
    // A rejected or uncertain transition must never look like a success.
    if (this.stopWaiting) return this.stopWaiting
    if (this.pending) {
      const op=this.pending
      // If the idle monitor started just before Home asked, let that
      // reader share the same one-shot recovery it would have had first.
      // Keep the first reader's deadline and the monitor's original clock.
      if (display && op.idleRefresh && op.canJoin && op.kind==='read' &&
          this.io.ready===true && this.latest?.mode==='idle' && !op.reader) {
        op.reader={reconnect}
      }
      return op.result
    }
    const now = this.snapshot()
    // A new worker can become ready inside the old idle snapshot's three
    // seconds. Its first status must come from this connection. Keep all
    // joins above and never supersede a countdown with startup work.
    if (now && !(refresh && now.mode==='idle' && this.io.ready===true &&
        this.io.sampledWorker===false)) return Promise.resolve(now)
    return this.run('read', async signal => {
      const op=this.pending
      let sample
      try {
        sample=await this.observe(signal)
      } catch (error) {
        // An idle socket can disappear just as Home opens the tile. Only
        // recover a display request, once, inside its original deadline.
        op.canJoin=false
        if (!(display || op.reader) || !this.io.homeSession || error?.message!=='link-transient' ||
            this.io.ready!==false || op.kind!=='read' || this.latest?.active ||
            this.stopWaiting || this.closed || signal.aborted || this.clock()-op.began>1200) throw error
        await new Promise(resolve=>setTimeout(resolve,180))
        if (this.stopWaiting || this.closed || signal.aborted || this.clock()-op.began>1500) throw error
        if (this.io.ready===false) op.reconnect=reconnect || op.reader?.reconnect
        sample=await this.observe(signal)
      } finally {
        op.canJoin=false
        // A tap refused by a sibling field does not own the read it
        // joined. Finish that read normally, including genuine failures.
        if (op.intent?.veto) op.kind='read'
      }
      // Stop claimed this replacement before the worker sent its first
      // request. Keep the signal, connection and original preflight clock.
      if (op.kind==='stop') return this.#applyControl(0,signal,op.began,false,sample)
      if (op.kind!=='start') return sample
      if (op.cancelStart || signal.aborted || this.closed || this.io.ready!==true) throw new ValveError('busy')
      // Already watering manually. A duplicate tap needs no command.
      if (sample.mode==='manual') return sample
      if (sample.mode!=='idle') throw new ValveError('busy')
      if (this.clock()-op.began>1800) return sample
      // Always observe again after the explicit tap. The original deadline
      // still applies. The pre-tap sample cannot authorize a Start.
      return this.#control(1,signal,op.began,op.activeAtTap)
    })
  }
  setActive(value,intent) {
    if (![0,1].includes(value)) return Promise.reject(new ValveError('invalid'))
    if (this.closed) return Promise.reject(new ValveError('unknown'))
    // Neither tap may join the read that might clear program protection.
    if (this.programVeto) return Promise.reject(new ValveError('busy'))
    if (!value && this.stopWaiting) return this.stopWaiting
    if (value && this.io.homeSession && !this.io.ready && !this.pending && !this.stopWaiting) {
      // The only work permitted after a cold tap is a status refresh.
      this.io.warm().catch(()=>{})
      return Promise.reject(new ValveError('busy'))
    }
    // An idle reply after expiry must not turn a duplicate tap into a new run.
    // A prior countdown can veto Start even after a lost refresh. It never
    // authorizes a command or supplies a display value.
    const tapped=this.clock(), prior=this.latest
    const activeAtTap=value===1 && (this.deadline>tapped || this.manualVeto>tapped || this.localVeto>tapped ||
      (prior?.active && prior.at+1000*prior.seconds>tapped))
    if (value && this.pending?.kind==='read' && this.pending.canJoin &&
        this.io.ready===true && this.io.localCountdown===true && !this.stopWaiting &&
        tapped-this.pending.began<=1800) {
      if (this.io.pinWorker?.(this.pending.controller.signal)===false) {
        return Promise.reject(new ValveError('busy'))
      }
      this.pending.kind='start'
      this.pending.intent=intent
      this.pending.activeAtTap=activeAtTap
      return this.#startResult(this.pending.result,intent)
    }
    if (!value && this.pending) {
      const op = this.pending
      if (op.kind === 'stop') return op.result
      let opening
      if (op.kind==='read' && op.reconnect && !this.io.ready && this.io.awaitingFirstSample) {
        // This opening belongs to the pending read. A lost worker must
        // never move this Stop to a third connection on rejection.
        if (!this.#inTime(op,tapped) || !this.io.awaitingFirstSample(op.controller.signal))
          return Promise.reject(failedCheck('stop'))
        opening=this.io.child
        op.kind='stop'
        op.stopTap=tapped
        op.canJoin=false
        op.allowStart=false
      }
      // A stop overtaking a start cancels the start before dispatch. If the
      // adapter is already busy, wait for it and sample again. Coalesce taps.
      if (op.kind === 'start') op.cancelStart = true
      // A warm tap behind status or an unsent Start belongs to this link.
      // A distinct Stop after Start went out still needs its own preflight
      // even if the Start acknowledgement is lost.
      const held=!op.dispatched && this.io.ready===true
      if (held && this.io.pinWorker?.(op.controller.signal)===false) return Promise.reject(new ValveError('busy'))
      const resume = () => {
        // A late worker error can settle the operation and clear its timer
        // before the overdue abort callback runs. Check the same clock
        // before giving this queued tap an independent operation budget.
        if (this.closed || op.controller.signal.aborted || !this.#inTime(op)) throw failedCheck('stop')
        if (this.programVeto) throw new ValveError('busy')
        if (held && this.io.pinWorker?.(op.controller.signal)===false) throw failedCheck('stop')
        if (!opening) return this.#transition(0)
        if (this.io.child!==opening || this.io.sampledWorker!==false ||
            this.io.pinWorker?.(op.controller.signal)!==true) throw failedCheck('stop')
        return this.run('stop',signal=>{
          this.#useStopDeadline(this.pending,tapped)
          return this.#control(0,signal,tapped,false)
        })
      }
      // If discovery finished too late to issue even the first status
      // request, retain the queued Stop on this worker alone. Never repeat
      // a failed sample or a command that might have reached the timer.
      const result=opening ? op.result.catch(error=>{
        if (!op.lateStop || op.dispatched) throw error
        return resume()
      }) : op.result.then(resume,resume)
      const queued = result.finally(() => {
        if (this.stopWaiting === queued) this.stopWaiting = null
      })
      this.stopWaiting = queued
      return queued
    }
    const result=this.#transition(value,activeAtTap,intent)
    return value ? this.#startResult(result) : result
  }
  #startResult(result,intent) {
    const op=this.pending
    // A confirmed idle preflight can satisfy simultaneous status reads, even
    // when it is too late to start. Only the tap is refused. Failed commands
    // and missing acknowledgments still reject every waiting reader.
    return result.then(sample=>{
      if (intent?.veto) throw new LocalRefusal('busy')
      if (sample.mode==='idle') throw Object.assign(new ValveError('busy'),{unsent:true,limitMismatch:op?.limitMismatch===true})
      return sample
    })
  }
  #transition(value,activeAtTap,intent) {
    return this.run(value ? 'start' : 'stop', signal => this.#control(value,signal,this.pending.began,activeAtTap),{intent})
  }
  async #control(value,signal,startAt,activeAtTap) {
    const before = await this.observe(signal,value===1)
    return this.#applyControl(value,signal,startAt,activeAtTap,before)
  }
  async #applyControl(value,signal,startAt,activeAtTap,before) {
    this.#checkTime(signal)
    if (value && this.duration>this.maximumDuration) throw new ValveError('invalid')
    if (value && (this.pending.cancelStart || this.pending.intent?.veto)) throw new ValveError('busy')
    if (!['idle','manual'].includes(before.mode)) throw new ValveError('busy')
    if (before.active === Boolean(value)) return before
    this.#checkTime(signal)
    if (this.snapshot()?.mode!==before.mode || this.io.ownsSample?.(signal)===false ||
        (value && this.io.localCountdown !== true)) throw new ValveError('unknown')
    if (value && (activeAtTap || (this.limit>3800 && this.clock()-startAt > this.limit-3800))) {
      return before
    }
    // Keep the fresh idle reading for other callers. Refuse this tap before
    // marking a command as sent or starting a local countdown.
    if (value && (typeof this.io.confirmsManualLimit!=='function' ||
        this.io.confirmsManualLimit(signal,this.maximumDuration)!==true)) {
      this.pending.limitMismatch=true
      return before
    }
    const request = Object.freeze(value ? { action: 'start', seconds: boundedDuration(this.duration) } : { action: 'stop' })
    const op=this.pending
    // A promoted read must pass its original preflight deadline before
    // the acknowledgement and idle check can use the Stop clock.
    if (!value && op.stopTap!==undefined) this.#useStopDeadline(op,op.stopTap)
    else if (op.stopFrom!==undefined) this.#checkTime(signal)
    this.latest = undefined
    // One attempt only. A missing acknowledgement can never justify another start.
    this.pending.dispatched = true
    if (value) {
      // A new run after a verified idle needs its own countdown baseline.
      this.clearManual()
      this.localVeto = this.clock()+1000*request.seconds+5500
    }
    await this.io.request(request, signal, value ? this.maximumDuration : undefined)
    const after = await this.observe(signal)
    if (after.active !== Boolean(value) || (value && (after.mode !== 'manual' || after.seconds > request.seconds))) {
      throw new ValveError('unknown')
    }
    if (value) {
      this.watchUntil = this.clock()+1000*request.seconds+5500
      // Whole seconds may round down. Through the bounded final check,
      // require a separate idle before a new tap can begin another run.
      this.localVeto = this.watchUntil
    }
    return after
  }
  close() {
    this.closed = true
    this.monitor(null)
    this.pending?.controller.abort()
    this.io.close?.()
    this.latest = undefined
  }
}
module.exports = { Valve, ValveError, MAX_MANUAL_SECONDS, HOME_REPLY_MS, MANUAL_END_TOLERANCE_MS, durationSettings }
