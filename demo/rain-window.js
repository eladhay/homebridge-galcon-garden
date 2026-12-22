'use strict'
// A single, explicit browser request. No retries or background task.
function makeRainWindow(Plan,Draft,Rain,Provider) {
  // This choice belongs to one request. It is never part of a draft,
  // a provider URL or the two-hour lifetime of a forecast.
  const {leads}=Rain
  const leadMinutes=value=>leads.find(n=>String(n)===value)??null
  // Bind the local draft to the lifetime of the check. This comparison
  // says nothing about the program on a timer. Never send the snapshot.
  const approved=new WeakMap()
  function preview(draft,now){
    const snapshot=Draft.encode(draft,Plan,now)
    const {mode,plan,zone,minutes}=draft
    return {snapshot,rows:Plan[mode]({...plan,zone,minutes,now,count:3})}
  }
  function slots(draft,now){
    return preview(draft,now).rows
  }
  function coordinates(input){
    if(typeof input!=='string'||input.length>44)return null
    const m=/^\s*([+-]?\d{1,3}(?:\.\d+)?)\s*,\s*([+-]?\d{1,3}(?:\.\d+)?)\s*$/.exec(input)
    if(!m||Math.abs(+m[1])>90||Math.abs(+m[2])>180)return null
    return {latitude:+m[1],longitude:+m[2]}
  }
  function covered(row,now){
    // Seven UTC days begin at today's 00:00. The last forecast entry ends
    // at 23:00 UTC on day seven. All twelve hour-end labels must fit.
    const hour=3600000
    return !!row&&!row.reason&&Number.isSafeInteger(row.utc)&&row.utc>now&&
      Math.ceil(row.utc/hour)+12<Math.floor(now/(24*hour))*24+168
  }
  function start({draft,area,consent,later,now,tick=0,lead=30}){
    if(!draft?.rain?.enabled||consent!==true)throw Error('off')
    if(later&&!leads.includes(lead))throw Error('lead')
    const {snapshot,rows}=preview(draft,now)
    const row=rows[0]
    if(!row||row.reason||!Number.isSafeInteger(row.utc)||row.utc<=now)throw Error('clock')
    const at=later?row.utc-lead*60000:now
    if(at<now||at-now>86400000)throw Error('window')
    if(!covered(row,at))throw Error('coverage')
    const url=Provider.forecastUrl({...coordinates(area),consent},true).href
    const job=Object.freeze({at,slot:row.utc,url,began:now,tick})
    approved.set(job,snapshot)
    return job
  }
  function matches(job,draft,now){
    if(!approved.has(job))return false
    try{
      const {snapshot,rows}=preview(draft,now)
      return approved.get(job)===snapshot&&!rows[0].reason&&rows[0].utc===job.slot
    }catch{return false}
  }
  function inWindow(job,now){
    return !!job&&Number.isSafeInteger(now)&&now>=job.at&&now-job.at<60000&&
      now<job.slot
  }
  function permitted(job,draft,now){
    return inWindow(job,now)&&matches(job,draft,now)
  }
  // Only a newly loaded or edited plan starts another fictional storm.
  // A clock refresh or a threshold edit keeps the original timeline.
  const examples=new WeakMap()
  function analysis(draft,now,forecast,ageNow,latest=now){
    const sample=forecast===null
    const rows=slots(draft,now)
    const data=sample?null:Rain.decodeForecast(forecast,now)
    let anchor
    if(sample){
      const key=JSON.stringify([draft.zone,draft.mode,draft.plan])
      const saved=examples.get(draft)
      anchor=saved?.key===key?saved.anchor:rows.find(r=>!r.reason)?.utc
      if(anchor!==undefined)examples.set(draft,{key,anchor})
    }
    function check(row){
      if(row.reason)return {result:{decision:'review',reason:row.reason}}
      if(row.utc<=latest)return {result:{decision:'review',reason:'started'}}
      const {payload,received}=data||Rain.example(row.utc,'mixed',anchor)
      const result=Rain.assess({...draft.rain,enabled:sample||draft.rain.enabled,at:row.utc,kind:'garden',
        asOf:sample?row.utc:now,ageNow:sample?undefined:ageNow,payload,received})
      return {result,payload}
    }
    const report=rows.map(row=>{
      if(row.reason)return {...row,decision:'review'}
      const firstHour=Math.ceil(row.utc/3600000)
      const {result,payload}=check(row)
      if(!['skip','clear'].includes(result.decision))return {...row,...result}
      const hourly=payload.hourly
      const offset=hourly.time.indexOf((firstHour+1)*3600)
      const bars=Array.from({length:12},(_,h)=>{
        const j=offset+h
        return {from:hourly.time[j]*1000-3600000,mm:hourly.rain[j]+hourly.showers[j],
          chance:hourly.precipitation_probability[j]}
      })
      return {...row,...result,bars}
    })
    return {rows:report, check:row=>check(row).result}
  }
  const report=(...args)=>analysis(...args).rows
  return Object.freeze({slots,coordinates,leads,leadMinutes,start,matches,inWindow,permitted,report,analysis,covered,clockOK:Rain.clockOK})
}
if(typeof module!=='undefined')module.exports=makeRainWindow
