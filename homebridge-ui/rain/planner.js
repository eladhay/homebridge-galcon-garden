'use strict'
// What-if calculations only. No persistent records, timers, transport or valve commands.
const WeeklyPreview=(()=>{
  const MIN=60000, DAY=1440*MIN
  const pad=x=>String(x).padStart(2,'0')
  const stamp=x=>new Date(x).toISOString().slice(0,10)
  function calendar(zone,now){
    if(typeof zone!=='string'||!(/^(?:UTC|[a-zA-Z_]+(?:\/[a-zA-Z0-9_+-]+){1,2})$/.test(zone)))throw Error('zone')
    const fmt=new Intl.DateTimeFormat('en-GB-u-ca-iso8601-nu-latn',{
      timeZone:zone,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'
    })
    // Represent a civil minute as a number for arithmetic only. It is never sent to a device.
    function wall(ms){
      const f={}
      for(const p of fmt.formatToParts(ms))if(p.type!=='literal')f[p.type]=Number(p.value)
      return Date.UTC(f.year,f.month-1,f.day,f.hour,f.minute)
    }
    const local=wall(now)
    // A rollback can put an earlier wall time (even yesterday) ahead of us.
    // Use tomorrow's offset to widen the search, then check the actual instants.
    const earliest=Math.min(local,wall(now+DAY)-DAY)
    function resolve(civil){
      const candidates=new Set()
      for(const h of [-36,-24,-12,0,12,24,36]){
        const probe=civil+h*60*MIN
        const projected=civil-(wall(probe)-probe)
        if(wall(projected)===civil)candidates.add(projected)
      }
      if(!candidates.size)return civil>local?{reason:'gap'}:null
      if(Math.max(...candidates)<=now)return null
      // Retain the warning through the first occurrence. Never pick either one.
      if(candidates.size>1)return {reason:'repeat'}
      return {utc:[...candidates][0]}
    }
    return {wall,resolve,local,earliest}
  }
  const validTime=t=>typeof t==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(t)
  function bounds(now,minutes,count,maxMinutes=180){
    if(!Number.isSafeInteger(now)||now<Date.UTC(2000,0,1)||now>=Date.UTC(2100,0,1))throw Error('clock')
    if(!Number.isInteger(count)||count<1||count>12)throw Error('count')
    if(!Number.isInteger(minutes)||minutes<1||minutes>maxMinutes)throw Error('minutes')
  }
  function slot(clock,zone,civil,minutes){
    const r=clock.resolve(civil)
    if(!r)return null
    const start=new Date(civil),date=stamp(civil),at=start.toISOString().slice(11,16)
    const row={date,weekday:start.getUTCDay(),at,minutes,zone}
    if(r.reason)row.reason=r.reason
    else{
      row.utc=r.utc
      const x=clock.wall(r.utc+minutes*MIN),finish=new Date(x)
      row.finish=pad(finish.getUTCHours())+':'+pad(finish.getUTCMinutes())
      row.nextDay=stamp(x)!==date
      if(x!==civil+minutes*MIN)row.reason='shift'
    }
    return Object.freeze(row)
  }
  function dates({zone,days,at,minutes,now,count=3}){
    bounds(now,minutes,count)
    if(!Array.isArray(days)||!days.length||days.length>7||
       Array.from(days).some(d=>!Number.isInteger(d)||d<0||d>6)||new Set(days).size!==days.length)throw Error('days')
    if(!validTime(at))throw Error('time')
    const [hh,mm]=at.split(':').map(Number),clock=calendar(zone,now)
    const first=clock.earliest-clock.earliest%DAY
    const list=[]
    for(let i=0;i<count*7+2&&list.length<count;i++){
      const date=first+i*DAY, weekday=new Date(date).getUTCDay()
      if(!days.includes(weekday))continue
      const civil=date+(60*hh+mm)*MIN
      if(civil<=clock.earliest)continue
      const row=slot(clock,zone,civil,minutes)
      if(row)list.push(row)
    }
    return list
  }
  function weekly({starts,days,zone,minutes,now,count=3}){
    if(!Array.isArray(starts)||starts.length!==4||Array.from(starts).some(v=>v!==null&&!validTime(v)))throw Error('starts')
    if(starts.every(v=>v===null))throw Error('starts')
    const rows=[],week=[]
    for(const [index,at] of starts.entries()){
      if(at===null)continue
      for(const item of dates({zone,days,minutes,now,count,at})){
        rows.push(Object.freeze({...item,number:index+1}))
      }
      const [h,m]=at.split(':').map(Number)
      for(const day of days)week.push(day*1440+h*60+m)
    }
    // Compare the last start to the first one in the following week too.
    week.sort((a,b)=>a-b)
    week.push(week[0]+7*1440)
    if(week.some((value,i)=>i>0&&value-week[i-1]<minutes))throw Error('overlap')
    return rows.sort((a,b)=>a.date.localeCompare(b.date)||a.at.localeCompare(b.at)).slice(0,count)
  }
  function localDate(zone,now){
    bounds(now,1,1)
    return stamp(calendar(zone,now).local)
  }
  // A delay sets a calendar date once. Do not slide it forward when a draft is reopened.
  function civilDate(day){
    if(typeof day!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(day))throw Error('anchor')
    const value=Date.parse(day+'T00:00:00Z')
    if(!Number.isFinite(value)||stamp(value)!==day)throw Error('anchor')
    return value
  }
  function firstDay(zone,now,delay){
    if(!Number.isSafeInteger(delay)||delay<0)throw Error('delay')
    const result=civilDate(localDate(zone,now))+delay*DAY
    if(result>=Date.UTC(2100,0,1))throw Error('delay')
    return stamp(result)
  }
  function startInDays(zone,now,first){
    return (civilDate(first)-civilDate(localDate(zone,now)))/DAY
  }
  // This is a civil-time preview. The firmware's interval rules remain unknown.
  function cyclic({first,at,unit,every,zone,minutes,now,count=3}){
    // Only the cyclic draft can show a full-day picker. No change to manual watering.
    bounds(now,minutes,count,1439)
    if(!validTime(at))throw Error('anchor')
    const [hour,minute]=at.split(':').map(Number)
    const anchor=civilDate(first)+(60*hour+minute)*MIN
    if(!['hours','days'].includes(unit)||!Number.isInteger(every)||every<1||every>(unit==='hours'?24:30))throw Error('interval')
    const stride=every*(unit==='hours'?60*MIN:DAY)
    if(stride<=minutes*MIN)throw Error('overlap')
    const clock=calendar(zone,now),rows=[]
    const after=time=>Math.max(0,Math.floor((time-anchor)/stride)+1)
    const end=after(clock.local)+count+2
    for(let i=after(clock.earliest);i<end&&rows.length<count;i++){
      const item=slot(clock,zone,anchor+i*stride,minutes)
      if(item)rows.push(item)
    }
    return rows
  }
  // A local expiry names one exact minute in the draft zone. Parse the
  // calendar fields independently of the browser and never roll an expired
  // date into tomorrow. A date without a time cannot establish resumption.
  function fixedEnd(clock,until){
    if(until.length!==16||until[10]!=='T'||!validTime(until.slice(11)))return
    const [hour,minute]=until.slice(11).split(':').map(Number)
    let day
    try{day=civilDate(until.slice(0,10))}catch{return}
    return clock.resolve(day+(hour*60+minute)*MIN)?.utc
  }
  // A forecast concerns one slot. A pause can include many more, even if
  // the weather preview shows only three. No controller expiry is assumed.
  function pauseImpact({mode,plan,zone,minutes},now,length){
    const fixed=typeof length==='string'&&!/^\d+$/.test(length)
    if(!['weekly','cyclic'].includes(mode)||(!fixed&&![6,12,24,48,72].includes(length)))throw Error('pause')
    bounds(now,minutes,1,mode==='weekly'?180:1439)
    const clock=calendar(zone,now)
    const end=fixed?fixedEnd(clock,length):now+length*60*MIN
    if(!Number.isSafeInteger(end)||end<=now||end-now>3*DAY)return {reason:'expiry'}
    return startsInRange({mode,plan,zone,minutes},clock,now,end,false)
  }
  // A day count has no verified release minute. List two calendar dates in
  // the garden zone without choosing an expiry or predicting a skipped run.
  function draftCalendar(value,now,latest=now){
    const {mode,minutes,zone}=value
    if(!['weekly','cyclic'].includes(mode))throw Error('draft')
    bounds(now,minutes,1,mode==='weekly'?180:1439)
    const clock=calendar(zone,now)
    const day=clock.local-clock.local%DAY
    if(!Number.isSafeInteger(latest)||latest<now||latest-now>=DAY||
        stamp(clock.wall(latest))!==stamp(day))return {reason:'clock'}
    const end=clock.resolve(day+2*DAY)?.utc
    if(!end||end<=latest||end>=Date.UTC(2100,0,1))return {reason:'clock'}
    const range=startsInRange(value,clock,now,end,true)
    if(range.reason)return range
    if(range.rows[0]?.utc<=latest)return {reason:'underway'}
    return {days:[stamp(day),stamp(day+DAY)].map(date=>({
      date,times:range.rows.filter(r=>r.date===date).map(r=>r.at)
    }))}
  }
  function startsInRange({mode,plan,zone,minutes},clock,now,end,calendarOnly){
    const generate=mode==='weekly'?weekly:cyclic
    const options={...plan,zone,minutes}
    // Look back far enough to include any run that may still be underway.
    let cursor=now-minutes*MIN
    const offset=t=>clock.wall(t)-Math.floor(t/MIN)*MIN
    const current=offset(now)
    let page=generate({...options,now:cursor,count:12})
    for(let t=cursor;t<end;t+=6*60*MIN)if(offset(t)!==current)return {reason:'clock'}
    if(offset(end)!==current)return {reason:'clock'}
    const endMinute=Math.floor(end/MIN)*MIN,rows=[]
    // Six dozen hourly starts plus one possible current run and the
    // following start. The planner returns at most twelve rows per page.
    for(let i=0;i<7;i++){
      if(i)page=generate({...options,now:cursor,count:12})
      for(const row of page){
        if(row.reason){
          // A warning on a later day need not invalidate today's count.
          const civil=Date.parse(row.date+'T'+row.at+':00Z')
          if(!(civil>endMinute+current))return {reason:'clock'}
        }else{
          if(!Number.isSafeInteger(row.utc)||row.utc<=cursor)throw Error('clock')
          if(row.utc<=now)return {reason:'underway'}
          // The next midnight is outside the calendar. An actual pause ending
          // in a start minute still requires a timing review.
          if(row.utc===endMinute&&!calendarOnly)return {reason:'boundary'}
          if(row.utc<endMinute){
            rows.push(row)
            cursor=row.utc
            continue
          }
        }
        return {start:now,end,rows,totalMinutes:minutes*rows.length,next:row}
      }
    }
    throw Error('clock')
  }
  // A shorter draft comparison must fit strictly between two occurrences.
  // Check the exact local minute through the same path as a typed expiry.
  function firstPauseEnd(value,impact){
    const {start,rows,next}=impact
    if(impact.reason||!rows||rows.length<2||!next||next.reason)return
    const [first,second]=rows
    const end=first.utc+(value.minutes+1)*MIN
    if(!(first.utc>start&&end<second.utc))return
    const local=calendar(value.zone,start).wall(end)
    const until=new Date(local).toISOString().slice(0,16)
    const trial=pauseImpact(value,start,until)
    if(trial.end===end&&trial.rows?.length===1&&trial.rows[0].utc===first.utc&&
       !trial.next.reason&&trial.next.utc===second.utc)return until
  }
  function assess(row,context){
    // The result is a UI message, never an instruction or command.
    if(!row||!context||row.reason||!Number.isSafeInteger(row.utc))return row?.reason||'unknown'
    if(context.enabled!==true)return 'disabled'
    if(context.synced!==true||context.zone!==row.zone)return 'clock'
    if(!Number.isSafeInteger(context.at)||context.at<row.utc||context.at-row.utc>=15000)return 'late'
    if(context.seen!==false)return 'duplicate'
    if(context.conflicts!==false)return 'conflict'
    if(context.rainHold!==false)return 'rain'
    if(context.ready!==true)return 'offline'
    if(context.mode!=='idle'||context.seconds!==0)return 'busy'
    if(!Number.isSafeInteger(context.observed)||context.observed>context.at||context.at-context.observed>=1500)return 'stale'
    return 'example'
  }
  return Object.freeze({dates,assess,weekly,cyclic,localDate,firstDay,startInDays,pauseImpact,firstPauseEnd,draftCalendar})
})()
if(typeof module!=='undefined')module.exports=WeeklyPreview
