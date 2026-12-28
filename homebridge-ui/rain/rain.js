'use strict'
// A decision for a proposed Garden run only. No I/O and no timer controls.
const RainCheck=(()=>{
  const HOUR=3600000
  const maxAge=2*HOUR
  const leads=Object.freeze([5,10,15,30,45,60,90])
  const clockTolerance=2000
  const fields=['time','rain','showers','precipitation_probability']
  const units={time:'unixtime',rain:'mm',showers:'mm',precipitation_probability:'%'}
  const valid=(x,lo,hi)=>Number.isFinite(x)&&x>=lo&&x<=hi
  const question=reason=>({decision:'review',reason})
  // Compare time spent waiting with the wall clock used for selecting starts.
  // A long wait is fine when both clocks agree.
  function clockOK(began,tick,now,elapsed,last=began){
    return Number.isSafeInteger(began)&&Number.isFinite(tick)&&
      Number.isSafeInteger(now)&&Number.isFinite(elapsed)&&
      now>=last&&last>=began&&elapsed>=tick&&Math.abs((now-began)-(elapsed-tick))<=clockTolerance
  }
  // Once either clock reaches a start, clearing a request or replacing a
  // file must not revive it. Keep this clock for the life of the page. A
  // large correction invalidates active work via clockOK, but its old date
  // must not block a new check indefinitely.
  function pageClock(){
    let anchor,latest
    return (now,tick,began=now,origin=tick)=>{
      if(!Number.isSafeInteger(now)||!Number.isFinite(tick))return now
      // The older page reference can drift out of tolerance while a newer
      // file read or request still gives a valid elapsed measurement.
      if(!anchor||tick<anchor.tick||Math.abs((now-anchor.at)-(tick-anchor.tick))>clockTolerance)
        anchor=clockOK(began,origin,now,tick)?{at:began,tick:origin}:{at:now,tick}
      if(latest>now+clockTolerance)latest=now
      // Only move the anchor when wall time catches up. Rounding every
      // individual elapsed interval would add time on each repaint.
      const projected=anchor.at+Math.ceil(tick-anchor.tick)
      if(now>=projected)anchor={at:now,tick}
      return latest=Math.max(now,projected,latest??now)
    }
  }
  // Advice for future starts uses today's clock. A simulated due check uses
  // the planner's bounded decision time, leaving the original window intact.
  function assess(options={}){
    return evaluate(options,false)
  }
  function atStart(Plan,row,context,options={}){
    if(options.enabled!==true||options.kind!=='garden')return {decision:'off'}
    const status=Plan.assess(row,context)
    if(status!=='example')return question(status)
    return evaluate({...options,at:row.utc,asOf:context.at},true)
  }
  function evaluate({enabled,kind,at,asOf=at,received,ageNow=0,payload,chance=60,minimum=2},due){
    if(enabled!==true||kind!=='garden')return {decision:'off'}
    if(!valid(chance,1,100)||!valid(minimum,0.1,100))return question('policy')
    if(!Number.isSafeInteger(at)||at<0||!Number.isSafeInteger(received)||
        !Number.isSafeInteger(asOf)||asOf<0||(!due&&asOf>at)||received<0||received>asOf||
        !Number.isSafeInteger(ageNow)||ageNow<0)return question('stale')
    // An elapsed clock may advance slightly faster than local time. Use
    // the older age both now and at each start, keeping the receipt intact.
    const age=Math.max(asOf-received,ageNow)
    if(age>maxAge)return question('stale')
    // A start can still be in the future on the wall clock but already
    // reached on the elapsed clock. Never advise either way in that gap.
    if(!due&&asOf<at&&age>=at-received)return question('started')
    const f=payload?.hourly,u=payload?.hourly_units
    if(payload?.utc_offset_seconds!==0||!fields.every(k=>u?.[k]===units[k]))return question('units')
    if(!f||!fields.every(k=>Array.isArray(f[k])&&f[k].length===f.time.length)||
        f.time.length<12||f.time.length>500)return question('data')
    // Data is for the preceding hour. Use twelve *complete* hours after the slot.
    const first=(Math.ceil(at/HOUR)+1)*3600
    if(!f.time.every((t,i)=>Number.isSafeInteger(t)&&t%3600===0&&(!i||t>f.time[i-1])))return question('order')
    const start=f.time.indexOf(first)
    if(start<0)return question('coverage')
    let total=0,peak=0
    for(let n=0;n<12;n++){
      const i=start+n
      if(f.time[i]!==first+n*3600)return question('coverage')
      const p=f.precipitation_probability[i],rain=f.rain[i],showers=f.showers[i]
      if(!valid(p,0,100)||!valid(rain,0,1000)||!valid(showers,0,1000))return question('data')
      peak=Math.max(peak,p)
      if(p>=chance)total+=rain+showers
    }
    const mm=Math.round(total*1e6)/1e6
    const advice={decision:mm>=minimum?'skip':'clear',mm,peak}
    if(at-asOf>maxAge-age)advice.refreshBeforeStart=true
    return advice
  }
  function example(at,scenario,anchor){
    const end=(Math.ceil(at/HOUR)+1)*3600
    const hours=Array.from({length:12},(_,n)=>end+n*3600)
    // A mixed example has one two-hour shower. Every window sees the
    // same amount and chance at each UTC hour, even across midnight.
    const offset=anchor===undefined?0:Math.ceil(at/HOUR)-Math.ceil(anchor/HOUR)
    const hourly={time:hours,rain:[],showers:[],precipitation_probability:[]}
    for(let i=0;i<12;i++){
      const n=i+offset
      const wet=scenario==='rain'||(scenario==='mixed'&&n>=0&&n<12)
      const position=((n%12)+12)%12
      const first=wet&&anchor!==undefined?0:2
      hourly.rain.push(wet&&position===first?1.8:0)
      hourly.showers.push(position===first+1?(wet?1.4:0.2):0)
      hourly.precipitation_probability.push(position===first||position===first+1?(wet?80:25):10)
    }
    const hourly_units={time:'unixtime',rain:'mm',showers:'mm',precipitation_probability:'%'}
    return {received:at-(scenario==='stale'?3*HOUR:15*60000),payload:{hourly,hourly_units,utc_offset_seconds:0}}
  }
  // Format 1 fixes UTC epoch seconds, millimetres and percentages. Only these
  // four arrays and our receipt time may leave the optional local CLI.
  const invalid=()=>{throw Error('forecast')}
  const maxChars=65536
  function copyHours(hourly){
    const length=hourly?.time?.length
    if(!Number.isInteger(length)||length<12||length>500)invalid()
    const copy={}
    for(const k of fields){
      const input=hourly[k]
      if(!Array.isArray(input)||input.length!==length)invalid()
      const values=[]
      for(let i=0;i<length;i++){
        const value=Object.getOwnPropertyDescriptor(input,i)?.value
        if(k==='time'){
          if(!Number.isSafeInteger(value)||value<0||value%3600!==0||
              (i&&value!==values[i-1]+3600))invalid()
        }else if(!valid(value,0,k==='precipitation_probability'?100:1000))invalid()
        values.push(value)
      }
      copy[k]=values
    }
    return copy
  }
  function validate(received,hourly){
    if(!Number.isSafeInteger(received)||received<0||received>8640000000000000)invalid()
    const payload={utc_offset_seconds:0,hourly_units:{...units},hourly:copyHours(hourly)}
    // Even a well-formed file needs coverage at the time it was produced.
    if(assess({kind:'garden',enabled:true,at:received,received,payload}).decision==='review')invalid()
    return {received,payload}
  }
  function encodeForecast({received,payload}={}){
    if(payload?.utc_offset_seconds!==0||!fields.every(k=>payload.hourly_units?.[k]===units[k]))invalid()
    const clean=validate(received,payload.hourly)
    const text=JSON.stringify({version:1,received,...clean.payload.hourly})
    if(text.length>maxChars)invalid()
    return text
  }
  function decodeForecast(text,now){
    // The export is flat and numeric. Reject duplicate keys (including escaped
    // spellings), unexpected metadata, oversized text and non-ASCII input.
    if(typeof text!=='string'||text.length>maxChars||/[^\x09\x0a\x0d\x20-\x7e]/.test(text)||
       text.split(':').length!==fields.length+3)invalid()
    let data
    try{data=JSON.parse(text)}catch{invalid()}
    if(data?.version!==1||Object.keys(data).length!==fields.length+2||
       !['received',...fields].every(k=>Object.hasOwn(data,k)))invalid()
    const value=validate(data.received,data)
    if(!Number.isSafeInteger(now)||now<value.received||now-value.received>maxAge)throw Error('stale')
    return value
  }
  return Object.freeze({assess,atStart,example,encodeForecast,decodeForecast,maxAge,leads,clockOK,pageClock})
})()
if(typeof module!=='undefined')module.exports=RainCheck
