'use strict'
// One supplied forecast, for three upcoming starts or every start in a draft pause.
const Draft=require('../demo/draft')
const Plan=require('../demo/planner')
const Rain=require('../demo/rain')
const {isDeepStrictEqual:same}=require('node:util')
const {covered}=require('../demo/rain-window')(Plan,Draft,Rain)
const review=reason=>({decision:'review',reason,slots:[]})

function schedule(draft,now,length,previous){
  try{
    if(previous&&now<previous.now)return review('clock')
    const value=typeof draft==='string'?Draft.decode(draft,Plan,now):JSON.parse(Draft.encode(draft,Plan,now))
    const {mode,plan,zone,minutes,rain}=value
    if(!rain.enabled)return {decision:'off',slots:[]}
    if(length===undefined){
      if(previous?.pause)return review('changed')
      const rows=Plan[mode]({...plan,zone,minutes,now,count:3})
      // Retain all three original occurrences, including local clock
      // warnings that have no unique UTC instant to compare.
      if(previous&&(!same(previous.rows,rows)||!same(previous.rain,rain)))return review('changed')
      return {now,rows,rain}
    }
    const fixed=typeof length==='string'
    if(fixed&&!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(length))return review('expiry')
    const {rows,next,end,totalMinutes,reason}=Plan.pauseImpact(value,now,length)
    if(reason)return review(reason)
    if(!rows.length)return review('empty')
    if(next.reason||!(next.utc>end))return review('clock')
    if(rows.at(-1).utc+minutes*60000>end)return review('partial')
    // The beginning advances while the user waits. Only elapsed hours move the end.
    if(previous&&((previous.pause.localUntil??previous.pause.hours)!==length||
       (fixed&&previous.pause.until!==end)||previous.pause.next.utc!==next.utc||
       previous.rows.length!==rows.length||
       rows.some((row,i)=>row.utc!==previous.rows[i].utc)))return review('changed')
    const span=fixed?{localUntil:length}:{hours:length}
    return {now,rows,rain,pause:{...span,zone,from:now,until:end,totalMinutes,next}}
  }catch(error){
    return review(error.message==='clock'?'clock':'draft')
  }
}
// The seven-day limit belongs to the optional request. A supplied forecast
// is checked against its actual hours. Keep partially useful draft results.
function preflight(draft,now,length,previous){
  const plan=schedule(draft,now,length,previous)
  if(plan.rows&&!plan.rows.some(row=>covered(row,now)))return review('coverage')
  return plan
}
function advice(options){
  if(options?.consent!==true)return {decision:'off',slots:[]}
  const {draft,now,pauseHours,pauseUntil,previous}=options
  if(pauseUntil!==undefined&&(typeof pauseUntil!=='string'||pauseHours!==undefined))return review('expiry')
  if(typeof pauseHours==='string')return review('draft')
  const plan=schedule(draft,now,pauseUntil??pauseHours,previous)
  if(plan.decision)return plan
  const {rows,rain,pause}=plan
  const {received,payload}=options
  const slots=rows.map(row=>{
    if(row.reason)return {...row,decision:'review'}
    // Check receipt age against the actual evaluation clock, never the future start.
    const weather=Rain.assess({...rain,kind:'garden',asOf:now,at:row.utc,received,ageNow:options.ageNow,payload})
    if(pause&&weather.refreshBeforeStart)return {...row,...weather,decision:'review',reason:'stale'}
    return {...row,...weather}
  })
  if(!pause)return {decision:slots.some(s=>s.decision==='review')?'review':'preview',slots}
  const counts={skip:0,clear:0,review:0}
  for(const slot of slots)counts[slot.decision]++
  const first=slots.find(slot=>slot.decision!=='skip')
  const result={decision:first?'review':'preview',pause:{...pause,counts},slots}
  if(first)result.reason=first.decision==='clear'?'threshold':first.reason==='stale'?'stale':'forecast'
  return result
}
module.exports={advice,preflight}
