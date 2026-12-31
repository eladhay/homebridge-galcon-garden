'use strict'
// Source-only rehearsal of consent and recovery using a disposable Rain history.
// All external effects are fixtures. There is no device transport or Cancel operation.
const {isDeepStrictEqual:same}=require('node:util')
const {snapshotEvidence}=require('../homebridge-ui/rain/snapshot.cjs')
const {prepareRainReview}=require('../diagnostics/rain-review.cjs')
const {clockOK}=require('../homebridge-ui/rain/rain')
const freeze=Object.freeze
function rehearsal(spec,fixture) {
  const {clock,draft}=spec
  if(spec.hours!==24||typeof fixture?.inspect!=='function'||typeof fixture?.stillCurrent!=='function'||
    typeof fixture?.hypotheticalClearCheck!=='function'||typeof fixture?.receipt!=='function'||
    typeof spec.get!=='function'||typeof spec.readIndicator!=='function')throw Error('Missing fixtures')
  // The presenter can revoke either decision while the initial check is awaiting I/O.
  // Keep network dispatch behind the last live check inside the actual callback.
  let approvalCheck=()=>false
  const guard=f=>function(...args){
    if(!approvalCheck())throw Error('Visit ended')
    return f(...args)
  }
  const review=prepareRainReview({...spec,readIndicator:guard(spec.readIndicator),get:guard(spec.get)})
  const {summary,binding}=review
  if(summary.targets.length!==1)throw Error('Not a single run')
  const [at]=summary.targets
  const policy=freeze({checkTimer:true,shareArea:true,skipOne:true,at})
  let claimed=false,cancelled=false
  function revoke(){
    cancelled=true
    review.cancel()
  }
  async function run(approval){
    if(claimed||cancelled)return freeze({state:'closed'})
    claimed=true
    let checking=false,reserved=false,attempts=0
    // A failed reservation might already be on disk. The next opening must check the journal.
    const held=()=>freeze({state:attempts?'uncertain':reserved?'spent':'held',attempts,
      ...(!reserved&&checking?{reservation:'unconfirmed'}:{})})
    const active=()=>fixture.stillCurrent()===true && !cancelled && same(snapshotEvidence(approval),policy)
    approvalCheck=active
    try{
      if(!active())return held()
      const report=await review.request(summary,draft,{checkTimer:true,shareArea:true})
      if(report.decision==='blocked'&&report.reason==='replay')return freeze({state:'replay',attempts:0})
      if(!active()||report.summary!==summary||report.results?.length!==1||
          report.results[0].decision!=='skip'||report.results[0].refreshBeforeStart||
          report.results[0].at!==at)return held()
      const native=snapshotEvidence(await fixture.inspect(freeze({binding})))
      if(!native||!active())return held()
      checking=true
      const answer=review.reserve(report,draft,summary.targets,native)
      if(answer.decision!=='reserved')return held()
      reserved=true
      if(!same(answer,{decision:'reserved',from:summary.from,until:summary.until,count:1,targets:[at]}))return held()
      // Simulate a crash, revocation or replacement after the committed marker.
      fixture.intercept?.()
      if(!active()||fixture.hypotheticalClearCheck()!==true||!active())return held()
      const end=snapshotEvidence(clock())
      if(!inTime(native,end,at)||!active())return held()
      attempts++
      if(fixture.receipt()!==true)return held()
      return freeze({state:'simulated',attempts,acknowledged:true,flowProven:false})
    }catch{return held()}
    finally{approvalCheck=()=>false;review.cancel()}
  }
  return freeze({run,revoke,summary})
}
function inTime(native,end,at) {
  if(!end||!clockOK(native.at,native.tick,end.at,end.tick))return false
  const spent=Math.max(end.at-native.at,Math.ceil(end.tick-native.tick))
  return spent<1500&&native.at+spent<at
}
module.exports={rehearsal,inTime}
