'use strict'

// Host rehearsal only. No default transport, Homebridge integration or command.
// The host owns the key, clock, fetch implementation, current editor revision and
// independent native evidence. Nothing from an imported forecast is accepted.
const {isProxy}=require('node:util/types')
const {isDeepStrictEqual:same}=require('node:util')
const {snapshotEvidence}=require('./rain-window.cjs')
const Draft = require('../demo/draft')
const Rain = require('../demo/rain')
const Plan = require('../demo/planner')
const Provider = require('../tools/forecast-client')
const {openRainHistory} = require('./rain-history.cjs')
const freeze=Object.freeze
const blocked=reason=>freeze({decision:'blocked',reason})
const limit=8000

// Track both extremes from the first sample. Restarting at the end of
// storage can put an observation on the wrong side of a start or expiry.
function advance(previous,origin,at,tick) {
  if (!Number.isSafeInteger(at)||at<0||!Number.isFinite(tick)||tick<0||
      (previous&&!Rain.clockOK(previous.at,previous.tick,at,tick))||
      (origin&&!Rain.clockOK(origin.at,origin.tick,at,tick))) throw Error('Clock unavailable')
  if (!previous) return {at,tick,earliest:at,latest:at}
  const elapsed=tick-previous.tick
  const earliest=Math.min(at,previous.earliest+Math.floor(elapsed))
  const latest=Math.max(at,previous.latest+Math.ceil(elapsed))
  // Reject accumulated uncertainty even if each individual step passed.
  if (latest-earliest>2000) throw Error('Clock uncertainty')
  return {at,tick,earliest,latest}
}

// A future trusted reader must supply the actual request start on both
// clocks and independent controller data. A planner cannot supply these.
// This records point observations only. Gaps cannot establish continuous
// suppression, physical flow or why a hold ended.
function observePeriod(binding,{mode,zone,minutes,plan},summary,anchor,onRelease) {
  const {targets,until,following}=summary
  const program={mode,zone,minutes,plan}
  const duration=minutes*60000
  // For the single-run study, remember the first and last elapsed marks
  // in each period. A later clock shift can widen an earlier request.
  const edges=[summary.from,targets[0],targets[0]+duration,until]
  const periods=[]
  let previous=anchor, extraHeld
  let before=false, observed=0

  return function compare(reading,receipt) {
    const {at,tick}=reading
    if (!(at>previous.at&&tick>previous.tick)) return blocked('clock')
    const start=advance(previous,anchor,at,tick)
    previous=advance(start,anchor,receipt.at,receipt.tick)
    const began=start.earliest, latest=previous.latest
    if (Math.max(receipt.at-at,Math.ceil(receipt.tick-tick))>=1500) return blocked('stale')
    const held=began<until
    if (began<summary.from||latest>=(held?until:following)) return blocked('boundary')
    const status={synced:true,enabled:true,mode:'idle',seconds:0,rainHold:held}
    if (!same(reading,{binding,at,tick,verified:true,program,status,
        until:held?until:null,next:following})) return blocked('evidence')

    // A reading must fit entirely before the first start, inside one run,
    // in a gap, or after release. Never credit two adjacent runs at once.
    if (latest<targets[0]) before=true
    else if (!before||began<targets[0]) return blocked('gap')
    if (observed<targets.length && latest>=targets[observed]+duration) return blocked('gap')
    for (const start of targets) {
      if ((began<start&&latest>=start)||(began<start+duration&&latest>=start+duration))
        return blocked('boundary')
    }
    // Keep an additional observation only after every run has its sample.
    // The final sample itself cannot also supply the stricter expiry check.
    if (held && targets.length===1) {
      const i=began<edges[1]?0:began<edges[2]?1:2
      periods[i]??={start:tick}
      periods[i].end=receipt.tick
      if (observed===1) extraHeld={start:tick,end:receipt.tick}
    }
    if (observed<targets.length && began>=targets[observed]) observed++
    const result=freeze({decision:held?'held':'unheld',observed})
    if (!held) {
      // Use both extremes through the final receipt, rounding outwards.
      const from=t=>previous.earliest-Math.ceil(previous.tick-t)
      const through=t=>latest-Math.floor(previous.tick-t)
      const ambiguous=periods.some(({start,end},i)=>from(start)<edges[i] || through(end)>=edges[i+1])
      const pair=extraHeld && {began:from(extraHeld.start),latest:through(extraHeld.end)}
      onRelease({result,latest,began:from(tick),extraHeld:pair,ambiguous})
    }
    return result
  }
}

function prepareRainReview({root,key,clock,get,draft,latitude,longitude,from,hours,localUntil}) {
  let state='ready',initial,last,stop,report,forecast,first
  let compare,release,observing=false
  function sample() {
    const {at,tick}=clock()
    if (state==='closed') throw Error('Closed')
    last=advance(last,initial,at,tick)
    if (first!==undefined && last.latest>=first) throw Error('Start reached')
    return last
  }
  initial=sample()
  const program=Draft.decode(draft,Plan,initial.at)
  const fixed=localUntil!==undefined
  if (!program.rain.enabled || typeof get!=='function' ||
      (fixed ? typeof localUntil!=='string'||hours!==undefined : !Number.isInteger(hours)) ||
      !Number.isFinite(latitude)||Math.abs(latitude)>90||
      !Number.isFinite(longitude)||Math.abs(longitude)>180||
      !Number.isSafeInteger(from)||from<initial.at||from-initial.at>Rain.maxAge)
    throw Error('Review unavailable')
  // Carry the user's civil minute through review. Converting it to elapsed
  // hours loses both the zone check and the distinction from a preset.
  const endpoint=fixed ? {localUntil} : {}
  const {rows,next,end:until}=Plan.pauseImpact(program,from,fixed?localUntil:hours)
  if (!rows?.length||next?.reason||!(next?.utc>until)||rows[0].utc<=from||
      rows.at(-1).utc+program.minutes*60000>until) throw Error('Review unavailable')
  first=rows[0].utc
  const history=openRainHistory({root,key,clock:sample})
  const {binding}=history
  const summary=freeze({latitude:latitude.toFixed(1),longitude:longitude.toFixed(1),
    mode:program.mode,zone:program.zone,minutes:program.minutes,policy:freeze(program.rain),
    from,until,...endpoint,targets:freeze(rows.map(row=>row.utc)),following:next.utc})

  function cancel() {
    state='closed'
    compare=undefined
    release=undefined
    stop?.()
  }
  async function request(seen,currentDraft,shareArea) {
    if (state!=='ready') return blocked('closed')
    state='reading'
    let timer
    try {
      if (seen!==summary||currentDraft!==draft||shareArea!==true) return blocked('consent')
      const began=sample()
      if (last.latest>from) return blocked('window')
      const request=Provider.forecastUrl({latitude,longitude,consent:shareArea},true)
      const control=new AbortController()
      const interrupted=new Promise((_,reject)=>{
        stop=()=>{
          reject(Error('Cancelled'))
          control.abort()
        }
        timer=setTimeout(stop,limit)
      })
      const payload=await Promise.race([Provider.download(request,get,control.signal),interrupted])
      const {at:received,tick}=sample()
      if (last.latest>from||Math.max(received-began.at,tick-began.tick)>=limit||
          control.signal.aborted) return blocked('late')
      const text=Rain.encodeForecast({received,payload})
      forecast=freeze({binding,source:'provider',text,tick})
      const results=summary.targets.map(at=>freeze({at,...Rain.assess({
        ...program.rain,kind:'garden',at,asOf:received,received,payload})}))
      report=freeze({summary,received,results:freeze(results),credit:Provider.credit})
      state='reviewed'
      return report
    } catch { return blocked(state==='closed'?'closed':'forecast') }
    finally {
      clearTimeout(timer)
      stop=undefined
      if (state!=='reviewed') state='closed'
    }
  }

  // Area sharing and selecting every run are two independent decisions.
  // A terminal result, including failure after a disk write, ends this review.
  function reserve(seen,currentDraft,approvedStarts,native) {
    if (state!=='reviewed') return blocked('closed')
    state='spending'
    try {
      if (seen!==report||currentDraft!==draft) return blocked('consent')
      // A reading from another review might be recent but predate this
      // forecast. Inspect only data properties, without running caller code.
      if (!native||typeof native!=='object'||isProxy(native)) return blocked('program')
      const at=Object.getOwnPropertyDescriptor(native,'at')?.value
      const tick=Object.getOwnPropertyDescriptor(native,'tick')?.value
      if (!Number.isSafeInteger(at)||!Number.isFinite(tick)||
          at<report.received||tick<forecast.tick) return blocked('stale')
      try { last=advance(last,initial,at,tick) }
      catch { return blocked('stale') }
      const approval={enabled:true,binding,draft,from,until,...endpoint,targets:approvedStarts}
      const result=history.reserve({draft,approval,native,forecast})
      if (result.decision==='reserved' && state==='spending')
        compare=observePeriod(binding,program,summary,last,reading=>{release=reading})
      return result
    } finally { state='closed' }
  }

  // One in-memory sequence per successful reservation. Cancellation, loss
  // of evidence and completion close it without touching the disk record.
  function observe(reading) {
    // A further observation cannot be silently skipped in a later comparison.
    release=undefined
    if (observing) compare=undefined
    if (!compare) return blocked('closed')
    observing=true
    let keep=false
    try {
      const fixed=snapshotEvidence(reading)
      if (!fixed) return blocked('evidence')
      const {at,tick}=clock()
      if (!compare || !same(fixed,snapshotEvidence(reading))) return blocked('changed')
      const result=compare(fixed,{at,tick})
      keep=result.decision==='held'
      return result
    } catch { return blocked('clock') }
    finally {
      observing=false
      if (!keep) compare=undefined
    }
  }

  // One in-memory handoff to rain_following.py. A reservation or a copy of
  // an 'unheld' result cannot reconstruct an expired review. The trusted
  // collector independently attributes the following trace to this binding.
  function takeFollowing(seen,source,near) {
    const accepted=release
    release=undefined
    if (!accepted||seen!==accepted.result||source!==binding) return blocked('release')
    const {mode,zone,minutes,plan}=program
    if (mode!=='weekly'||minutes!==15||plan.starts.filter(t=>t!==null).length!==1||
        summary.targets.length!==1) return blocked('unsupported')
    const scope={program:{mode,zone,minutes,plan},target:summary.targets[0],
      until:summary.until,releasedBy:accepted.latest,following:summary.following}
    if (!near) return snapshotEvidence(scope)

    // Study tolerances only. Include the clock uncertainty for each complete
    // request. The ordinary handoff still accepts more widely spaced readings.
    if (!accepted.extraHeld) return blocked('missing-held')
    const {began:heldFrom,latest:heldThrough}=accepted.extraHeld
    const {began:unheldFrom,latest:unheldThrough}=accepted
    if (heldThrough-heldFrom>=1500 || unheldThrough-unheldFrom>=1500)
      return blocked('uncertainty')
    if (unheldFrom<scope.until || unheldThrough>=scope.until+60000) return blocked('unheld-window')
    if (heldFrom<scope.until-60000 || heldThrough>=scope.until) return blocked('held-window')
    if (accepted.ambiguous) return blocked('boundary')
    return snapshotEvidence({scope,heldFrom,heldThrough,unheldFrom,unheldThrough})
  }
  const following=(seen,source)=>takeFollowing(seen,source,false)
  const nearExpiry=(seen,source)=>takeFollowing(seen,source,true)
  return freeze({binding,summary,request,reserve,observe,following,nearExpiry,cancel})
}
module.exports={prepareRainReview}
