'use strict'

// Source-only policy. No current reader establishes the native evidence below.
// A candidate means the inputs agreed. It cannot authorize or confirm an action.
const {isDeepStrictEqual: same,types:{isProxy}} = require('node:util')
const Draft = require('../demo/draft')
const Plan = require('../demo/planner')
const Rain = require('../demo/rain')
const blocked = reason => ({decision:'blocked', reason})
const timestamp = x => Number.isSafeInteger(x) && x >= 0
const elapsed = x => Number.isFinite(x) && x >= 0

// Copy only plain records and dense arrays, without invoking caller code.
// Symbols are preserved by identity. Forecast and draft are already strings,
// so even the planner's longest possible list of starts fits this bound.
function snapshotEvidence(input) {
  function requireOK(ok) { if (!ok) throw Error('Invalid evidence') }
  let remaining=256
  function copy(value) {
    requireOK(typeof value!=='function' && !isProxy(value))
    if (value===null || typeof value!=='object') return value
    const array=Array.isArray(value), keys=Reflect.ownKeys(value)
    remaining-=keys.length
    requireOK(remaining>=0 && Object.getPrototypeOf(value)===(array ? Array.prototype : Object.prototype))
    if (array) requireOK(keys.pop()==='length' && keys.length===value.length)
    const result=array ? [] : {}
    for (let i=0;i<keys.length;i++) {
      const key=keys[i], field=Object.getOwnPropertyDescriptor(value,key)
      requireOK(typeof key==='string' && key!=='__proto__' && (!array || key===String(i)) &&
        field.enumerable && Object.hasOwn(field,'value'))
      result[key]=copy(field.value)
    }
    return Object.freeze(result)
  }
  try { return copy(input) } catch { return null }
}

function evidenceChange(fixed,input) {
  const live=snapshotEvidence(input)
  if (!fixed || !live) return 'changed'
  if (fixed.draft!==live.draft || !same(fixed.approval,live.approval)) return 'consent'
  if (!same(fixed,live)) return 'changed'
}

// All times are milliseconds. The trusted caller supplies wall time (at) and
// monotonic time (tick) on a common clock for receipts and both decision reads.
function age(at, tick, now) {
  if (!timestamp(at) || !elapsed(tick) || !Rain.clockOK(at,tick,now.at,now.tick)) return Infinity
  return Math.max(now.at-at, Math.ceil(now.tick-tick))
}

// Use one instance per timer. The caller binds approval, the verified native
// reading and the provider receipt to the same timer and approved weather area
// with a private Symbol. A saved draft or forecast file cannot establish this.
// Supply the last accepted expiry on recreation (0 only for known empty history).
function createRainWindow({binding, clock, previousEnd, checkpoint}) {
  if (typeof binding!=='symbol' || typeof clock!=='function' || !timestamp(previousEnd))
    throw Error('Missing binding, clock or history')
  let last, clockFault=false
  function read() {
    const {at,tick} = clock()
    if (!timestamp(at) || !elapsed(tick) || (last && !Rain.clockOK(last.at,last.tick,at,tick)))
      clockFault=true
    if (!clockFault) return last={at,tick}
  }

  return function check(input) {
    let reason='clock'
    try {
      // Either clock callback can replace an approval. Capture data before
      // the first call and check again after each sample, as in history.
      const initial=snapshotEvidence(input)
      const now=read()
      if (!now) return blocked('clock')
      const firstChange=evidenceChange(initial,input)
      if (firstChange) return blocked(firstChange)
      reason='consent'
      const {approval,native,forecast,draft}=initial
      if (approval?.enabled!==true || approval.binding!==binding || approval.draft!==draft)
        return blocked('consent')
      const {mode,zone,minutes,plan,rain}=Draft.decode(draft,Plan,now.at)
      if (!rain.enabled) return blocked('consent')
      const {from,until,targets}=approval
      if (!timestamp(from) || !timestamp(until) || from>now.at || until<=now.at) return blocked('window')
      if (from<previousEnd) return blocked('replay')

      // Compare the entire active schedule, including disabled slots and days
      // outside this period. Neither a weekly estimate nor idle alone suffices.
      reason='program'
      const program={mode,zone,minutes,plan}
      const status={synced:true,enabled:true,mode:'idle',seconds:0,rainHold:false}
      if (native?.binding!==binding || native.verified!==true ||
          !same(native.program,program) || !same(native.status,status)) return blocked('program')
      const {at,tick}=native
      if (at>from || age(at,tick,now)>=1500) return blocked('stale')

      // Never derive an end time from a day label. Both endpoints must be
      // independently supported, and the planner must cover that exact span.
      reason='window'
      const window={from,until,preservesProgram:true,suppressesStarts:true,
        resumesOffline:true,cancellable:true}
      if (!same(native.window,window)) return blocked('window')
      const fixed=Object.hasOwn(approval,'localUntil')
      const length=fixed ? approval.localUntil : (until-from)/3600000
      if (fixed && typeof length!=='string') return blocked('window')
      const {rows,next,end}=Plan.pauseImpact(program,from,length)
      if (end!==until || !rows?.length || next?.reason || !(next?.utc>until) ||
          rows[0].utc<=now.at || rows.at(-1).utc+minutes*60000>until) return blocked('window')
      if (native.next!==rows[0].utc || native.following!==next.utc) return blocked('program')
      const starts=rows.map(row=>row.utc)
      if (!same(targets,starts)) return blocked('targets')

      reason='forecast'
      if (forecast?.binding!==binding || forecast.source!=='provider') return blocked('forecast')
      const {text,tick:receiptTick}=forecast
      const {received,payload}=Rain.decodeForecast(text,now.at)
      const ageNow=age(received,receiptTick,now)
      // Even a fresh controller reading can predate the forecast it must follow.
      if (ageNow>Rain.maxAge || !Rain.clockOK(received,receiptTick,at,tick)) return blocked('stale')
      for (const row of rows) {
        const result=Rain.assess({...rain,kind:'garden',at:row.utc,asOf:now.at,ageNow,received,payload})
        if (result.refreshBeforeStart) return blocked('stale')
        if (result.decision==='clear') return blocked('threshold')
        if (result.decision!=='skip') return blocked('forecast')
      }

      // Account for time spent validating. The final start is the worst case
      // for projected age because every row uses the same provider receipt.
      reason='clock'
      const finish=read()
      if (!finish) return blocked('clock')
      // The clocks may drift within tolerance. The first run must still be
      // ahead of every usable projection, including time spent in this check.
      // Keep the larger elapsed interval on each leg. The wall clock can
      // advance first and the monotonic clock can catch up during storage.
      // Recomputing age from just the two endpoints loses the first lead.
      const middle=checkpoint===undefined ? now : snapshotEvidence(checkpoint)
      if (!middle) return blocked('clock')
      const spent=age(now.at,now.tick,middle)+age(middle.at,middle.tick,finish)
      const nativeAge=Math.max(age(at,tick,finish),age(at,tick,now)+spent)
      const weatherAge=Math.max(age(received,receiptTick,finish),
        ageNow+spent,age(received,receiptTick,{at,tick})+nativeAge)
      const latest=Math.max(at+nativeAge,received+weatherAge,now.at+spent)
      if (latest>=starts[0] || nativeAge>=1500 ||
          weatherAge+(starts.at(-1)-finish.at)>Rain.maxAge)
        return blocked('stale')
      // The injected clock is a caller boundary. Check for revocation,
      // superseded evidence or a nested decision before consuming the period.
      reason='consent'
      const finalChange=evidenceChange(initial,input)
      if (finalChange) return blocked(finalChange)
      const consent={enabled:true,binding,draft,from,until,targets:starts}
      if (fixed) consent.localUntil=length
      if (!same(approval,consent)) return blocked('consent')
      reason='changed'
      if (!same(native,{binding,at,tick,verified:true,program,status,window,
          next:starts[0],following:next.utc}) ||
          !same(forecast,{binding,source:'provider',text,tick:receiptTick})) return blocked('changed')
      if (from<previousEnd) return blocked('replay')
      previousEnd=until
      return {decision:'candidate',count:rows.length,until}
    } catch {
      if (reason==='clock') clockFault=true
      return blocked(reason)
    }
  }
}

module.exports={createRainWindow,snapshotEvidence,evidenceChange}
