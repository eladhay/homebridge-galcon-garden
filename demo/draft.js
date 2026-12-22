'use strict'
// Offline drafts contain one program and a rain policy. They carry no device state.
const GardenDraft=(()=>{
  const invalid=()=>{throw Error('draft')}
  function fields(value,names,array=false){
    if(!value||typeof value!=='object'||Object.getPrototypeOf(value)!==(array?Array.prototype:Object.prototype)||
       Reflect.ownKeys(value).length!==names.length+(array?1:0))invalid()
    for(const name of names){
      const field=Object.getOwnPropertyDescriptor(value,name)
      if(!field?.enumerable||!Object.hasOwn(field,'value'))invalid()
    }
  }
  function list(value,min,max){
    if(!Array.isArray(value)||value.length<min||value.length>max)invalid()
    fields(value,Array.from({length:value.length},(_,i)=>i),true)
  }
  function check(value,Plan,now){
    fields(value,['version','mode','zone','minutes','plan','rain'])
    const {version,mode,zone,minutes,plan,rain}=value
    if(version!==1||typeof zone!=='string'||zone.length>64)invalid()
    fields(rain,['enabled','chance','minimum'])
    if(typeof rain.enabled!=='boolean'||![40,60,80,90].includes(rain.chance)||
       ![1,2,3,5].includes(rain.minimum))invalid()
    // Use the preview's own clock, calendar, duration and overlap checks.
    if(mode==='weekly'){
      fields(plan,['days','starts'])
      list(plan.days,1,7)
      list(plan.starts,4,4)
      Plan.weekly({...plan,zone,minutes,now,count:1})
    }else if(mode==='cyclic'){
      fields(plan,['first','at','unit','every'])
      Plan.cyclic({...plan,zone,minutes,now,count:1})
      if(minutes>=plan.every*(plan.unit==='hours'?60:1440))throw Error('overlap')
    }else invalid()
    return value
  }
  function encode(value,Plan,now){
    return JSON.stringify(check(value,Plan,now))
  }
  function decode(text,Plan,now){
    if(typeof text!=='string'||text.length>2048)invalid()
    const value=check(JSON.parse(text),Plan,now)
    // JSON.parse keeps only the last spelling of a repeated key.
    const count=text.replace(/"(?:[^"\\]|\\.)*"/g,'').split(':').length-1
    if(count!==Object.keys(value).length+Object.keys(value.plan).length+Object.keys(value.rain).length)invalid()
    return value
  }
  // Only the helper's human-readable schedule line belongs here. The binding,
  // original samples, clock, timer identity and verification state stay out.
  function estimate(text,zone,Plan,now){
    if(typeof text!=='string'||text.length>128)invalid()
    const match=/^Garden Weekly estimate \| ([A-Za-z ]{3,27}) \| Start ([1-4]) \| ((?:[01]\d|2[0-3]):[0-5]\d) \| ([1-9]|[1-5]\d) min$/.exec(text.trim())
    if(!match)invalid()
    const names=['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
    const days=match[1].split(' ').map(d=>names.indexOf(d))
    if(days.some((day,i)=>day<0||(i&&day<=days[i-1])))invalid()
    const starts=[null,null,null,null]
    starts[Number(match[2])-1]=match[3]
    return encode({version:1,mode:'weekly',zone,minutes:Number(match[4]),plan:{days,starts},
      rain:{enabled:false,chance:60,minimum:2}},Plan,now)
  }
  // A human-readable prediction, never a device command or host setting.
  function weeklyReview(reference,preview,Plan,now){
    function snapshot(value){
      const {mode,zone,plan,minutes,rain}=check(value,Plan,now)
      if(mode!=='weekly'||plan.starts[3]===null||plan.starts.slice(0,3).some(t=>t!==null))throw Error('row')
      if(minutes>59)throw Error('length')
      if(rain.enabled)throw Error('rain')
      // With just Start 4 enabled, one full week covers every selected day.
      const count=Math.max(3,plan.days.length)
      const rows=Plan.weekly({...plan,zone,minutes,now,count})
      if(rows.length!==count||rows.some(r=>r.reason))throw Error('clock')
      const days=[...plan.days].sort().map(d=>['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d]).join(' ')
      return {zone,days,time:plan.starts[3],minutes}
    }
    const a=snapshot(reference),b=snapshot(preview)
    if(a.zone!==b.zone)throw Error('zone')
    if(a.time.slice(0,2)!==b.time.slice(0,2))throw Error('hour')
    const fields=[['minutes','Duration'],['days','Weekdays'],['time','Start 4 minute']]
      .filter(([key])=>a[key]!==b[key])
    if(fields.length!==1)throw Error('single')
    const show=v=>v.days+' '+v.time+' '+v.minutes+' min'
    return {field:fields[0][1],line:'Garden Weekly v1 | '+a.zone+' | Start 4 | From '+show(a)+' | To '+show(b)}
  }
  // Serialize only the two checked plans, with stable field order. No review
  // result, live estimate, active rain policy or location travels with them.
  function pairText(reference,preview){
    if(reference.rain.chance!==preview.rain.chance||reference.rain.minimum!==preview.rain.minimum)
      throw Error('thresholds')
    const snapshot=({zone,mode,minutes,plan:p,rain:{chance,minimum}})=>({
      version:1,mode,zone,minutes,plan:mode==='weekly'?
        {days:[...p.days].sort(),starts:[...p.starts]}:{first:p.first,at:p.at,unit:p.unit,every:p.every},
      rain:{enabled:false,chance,minimum}
    })
    return JSON.stringify({format:'garden-'+reference.mode+'-v1',reference:snapshot(reference),preview:snapshot(preview)})
  }
  function encodeWeeklyPair(reference,preview,Plan,now){
    weeklyReview(reference,preview,Plan,now)
    return pairText(reference,preview)
  }
  function decodePair(text,Plan,now,serialize){
    if(typeof text!=='string'||text.length>2048)invalid()
    const pair=JSON.parse(text)
    // Round-trip against the only representation we export, including both
    // complete plans. Reject duplicate keys, reordered days and extra data.
    if(text!==serialize(pair.reference,pair.preview,Plan,now))invalid()
    return pair
  }
  function decodeWeeklyPair(text,Plan,now){
    return decodePair(text,Plan,now,encodeWeeklyPair)
  }
  // The labelled day trial varied only Every. Keep this narrower check
  // separate from ordinary previews, which also support hourly drafts.
  function cyclicInputs(reference,preview,Plan,now){
    const a=check(reference,Plan,now),b=check(preview,Plan,now)
    if([a,b].some(d=>d.mode!=='cyclic'||d.plan.unit!=='days'||![3,4,6].includes(d.plan.every)))throw Error('interval')
    if(a.zone!==b.zone)throw Error('zone')
    if(a.rain.enabled||b.rain.enabled)throw Error('rain')
    const {zone,minutes,plan:{first,at}}=a
    if(a.plan.every===b.plan.every||minutes!==b.minutes||first!==b.plan.first||at!==b.plan.at)throw Error('single')
    if(minutes>59)throw Error('length')
    if(!at.endsWith(':00'))throw Error('hour')
    return {zone,minutes,first,at,delay:Plan.startInDays(zone,now,first)}
  }
  function cyclicReview(reference,preview,Plan,now){
    const {zone,minutes,first,at,delay}=cyclicInputs(reference,preview,Plan,now)
    if(delay!==1)throw Error('delay')
    // A change before tomorrow can leave both projected starts unambiguous.
    const clock=new Intl.DateTimeFormat('en-GB',{timeZone:zone,timeZoneName:'longOffset'})
    const offset=ms=>clock.formatToParts(ms).find(part=>part.type==='timeZoneName')?.value
    const today=offset(now)
    function project({plan}){
      const [start,next]=Plan.cyclic({...plan,zone,minutes,now,count:2})
      // Exclude a clock change between the starts even if both wall times exist.
      if(!start||!next||start.reason||next.reason||start.date!==first||!today||offset(start.utc)!==today||
         next.utc-start.utc!==plan.every*86400000)throw Error('clock')
      return {every:plan.every,following:next.date}
    }
    return {zone,delay,first,at,minutes,reference:project(reference),preview:project(preview)}
  }
  function encodeCyclicPair(reference,preview,Plan,now){
    cyclicReview(reference,preview,Plan,now)
    return pairText(reference,preview)
  }
  function decodeCyclicPair(text,Plan,now){
    return decodePair(text,Plan,now,(reference,preview)=>{
      // Reopen older drafts for comparison without ever rolling their fixed
      // first day forward. A fresh review and export still require tomorrow.
      const {delay}=cyclicInputs(reference,preview,Plan,now)
      if(delay>=1)return encodeCyclicPair(reference,preview,Plan,now)
      return pairText(reference,preview)
    })
  }
  return Object.freeze({encode,decode,estimate,weeklyReview,encodeWeeklyPair,decodeWeeklyPair,
    cyclicReview,encodeCyclicPair,decodeCyclicPair})
})()
if(typeof module!=='undefined')module.exports=GardenDraft
