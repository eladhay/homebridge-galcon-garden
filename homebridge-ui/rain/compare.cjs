'use strict'
// Read-only primitives shared by the developer study and Plugin Config.
// The caller supplies the saved peer, clocks and validity checks locally.
const {isDeepStrictEqual:same}=require('node:util')
const {reader,inspect}=require('../weekly')
const Draft=require('./draft')
const Plan=require('./planner')
const Rain=require('./rain')
const ensure=ok=>{if(!ok)throw Error('Comparison unavailable')}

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

// A small clock disagreement is enough to put a relative day count on
// tomorrow's date. Both ends of the measured interval must still agree.
function sameGardenDay(sample,zone,day) {
  return Plan.localDate(zone,sample.earliest)===day && Plan.localDate(zone,sample.latest)===day
}

// Only the dedicated --program-status helper checks idle before and after
// matching the complete records. Compare every supported stored field.
// This cannot establish clock sync, active mode, suppression or expiry.
function matchesPlan(record,{mode,zone,minutes,plan},began,now) {
  if (!record || Plan.localDate(zone,began)!==Plan.localDate(zone,now)) return false
  if (mode==='weekly') {
    if (!same(record,{state:'program',pattern:'weekly',line:record.line})) return false
    const observed=Draft.decode(Draft.estimate(record.line,zone,Plan,now),Plan,now)
    return observed.minutes===minutes && same(observed.plan,plan)
  }
  if (mode!=='cyclic'||plan.unit!=='days'||![3,4,6].includes(plan.every))return false
  const delay=Plan.startInDays(zone,now,plan.first)
  return (delay===1||delay===0&&plan.every===3) &&
    same(record,{state:'program',pattern:'cyclic',days:plan.every,delay,at:plan.at,minutes})
}

async function readStored({file,peer,manual,readerOptions,current},stop,permit){
  stop.throwIfAborted()
  // The UI X reader also parses the configuration. Gate dispatch after
  // that I/O and before starting even the first Bluetooth operation.
  const probe=readerOptions?.probe ??
    ((peer,signal,kind)=>inspect(peer,signal,readerOptions?.start,kind))
  const device=reader(file,{...readerOptions,probe(peer,signal,kind){
    ensure(kind==='program-status' && !signal.aborted && permit())
    return probe(peer,signal,kind)
  }})
  const close=()=>device?.close()
  stop.addEventListener('abort',close,{once:true})
  try{
    const action=manual?'viewProgram':'programStatus'
    const confirm=manual?'view-program':'program-status'
    const result=await device[action]({...peer,confirm})
    current()
    return result
  }finally{
    stop.removeEventListener('abort',close)
    close()
  }
}
module.exports={advance,sameGardenDay,matchesPlan,readStored}
