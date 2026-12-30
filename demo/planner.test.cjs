'use strict'
const test=require('node:test')
const {strict:a}=require('node:assert')
const {dates,assess}=require('./planner')
const {pauseImpact,firstPauseEnd}=require('./planner')
const at=t=>Date.parse(t+'Z')
// Synthetic civil times. None of these plans comes from a timer.
const normal={now:at('2027-01-08T08:00'),days:[1,4],at:'18:34',minutes:3,zone:'Europe/Helsinki'}
const next=patch=>dates({...normal,...patch})[0]
test('weekly dates use the explicit zone even on a UTC bridge',()=>{
 const items=dates(normal)
 a.deepEqual(items.map(x=>x.date),['2027-01-11','2027-01-14','2027-01-18'])
 a.equal(items[0].utc,at('2027-01-11T16:34'))
 a.equal(items[0].finish,'18:37')
 a.equal(next({zone:'UTC'}).utc,at('2027-01-11T18:34'))
 a.equal(next({zone:'Asia/Kathmandu'}).utc,at('2027-01-11T12:49'))
})
test('ignores a past or already started slot and allows midnight rollover',()=>{
 const now=at('2027-01-11T16:34')
 a.equal(next({now}).date,'2027-01-14')
 a.equal(next({now:now+45000}).date,'2027-01-14')
 const t=next({at:'23:59',minutes:5})
 a.equal(t.finish,'00:04');a.equal(t.nextDay,true)
 a.equal(next({now:at('2026-12-31T23:59'),days:[5],zone:'UTC'}).date,'2027-01-01')
})
test('missing and repeated local times are both skipped in multiple time zones',()=>{
 const ny={days:[0],zone:'America/New_York'}
 a.equal(next({...ny,now:at('2026-03-07T14:00'),at:'02:15'}).reason,'gap')
 a.equal(next({...ny,now:at('2026-11-01T00:00'),at:'01:05'}).reason,'repeat')
 a.equal(next({...ny,now:at('2026-03-07T14:00'),at:'01:58'}).reason,'shift')
 const helsinki={days:[0],now:at('2026-03-28T05:00'),at:'03:20'}
 a.equal(next(helsinki).reason,'gap')
 a.equal(next({days:[0],now:at('2026-10-24T05:00'),at:'03:30'}).reason,'repeat')
 a.equal(next({zone:'Australia/Lord_Howe',days:[0],now:at('2026-04-03T12:00'),at:'01:45'}).reason,'repeat')
})
test('rejects malformed or oversized plans',()=>{
 a.throws(()=>next({days:Array(1)}),/days/)
 for(const patch of [{days:[]},{days:[0,0]},{days:[null]},{days:[7]},{days:['1']},{days:[-1]},{days:[2.1]},{at:'00:60'},{at:'24:00'},{at:'1:00'},{at:'12:30:45'},{minutes:'1'},{minutes:0},{minutes:181},{minutes:1.5},{count:100},{now:NaN},{zone:undefined},{zone:'wrong/City'}])a.throws(()=>next(patch))
})
test('a complete positive example requires an explicit decision on every guard',()=>{
 const row=next({})
 const ctx={enabled:true,zone:row.zone,synced:true,at:row.utc+500,observed:row.utc+200,seen:false,conflicts:false,rainHold:false,ready:true,mode:'idle',seconds:0}
 a.equal(assess(row,ctx),'example')
 for(const key of Object.keys(ctx)){
   const copy={...ctx};delete copy[key]
   a.notEqual(assess(row,copy),'example',key)
 }
 for(const [key,value,reason] of [['mode','program','busy'],['seconds',1,'busy'],['observed',row.utc-1000,'stale'],['observed',row.utc+501,'stale'],['at',row.utc-1,'late'],['at',row.utc+15000,'late'],['enabled',false,'disabled'],['zone','UTC','clock'],['ready',false,'offline'],['seen',true,'duplicate'],['conflicts',true,'conflict'],['rainHold',true,'rain']])a.equal(assess(row,{...ctx,[key]:value}),reason)
 a.equal(assess({...row,reason:'gap'},ctx),'gap')
})
test('a three-hour example crosses midnight once',()=>{
 const row=next({at:'21:42',minutes:180})
 a.equal(row.nextDay,true)
 a.equal(row.finish,'00:42')
})

const {weekly,cyclic,localDate}=require('./planner')
const base={zone:'UTC',now:at('2027-01-01T00:00'),minutes:18}
const daily={...base,days:[0,1,2,3,4,5,6]}
const interval={...base,first:'2027-01-01',unit:'hours',every:8,at:'00:00'}
for(const mode of ['weekly','cyclic'])test(mode+' keeps one blocked row until the last repeated start',()=>{
  for(const [zone,date,time,first,between,last,tomorrow] of [
    ['Europe/Berlin','2026-10-25','02:15','2026-10-25T00:15','2026-10-25T00:45','2026-10-25T01:15','2026-10-26'],
    ['Australia/Lord_Howe','2026-04-05','01:40','2026-04-04T14:40','2026-04-04T14:55','2026-04-04T15:10','2026-04-06']
  ]){
    const preview=now=>mode==='weekly'?
      weekly({...daily,now,zone,starts:[null,time,null,null]}):
      cyclic({...base,now,zone,first:'2000-01-01',at:time,unit:'days',every:1})
    for(const now of [at(between),at(first)-1,at(first),at(last)-1]){
      const [row,next]=preview(now)
      a.equal(row.date,date,zone)
      a.equal(row.at,time)
      a.equal(row.reason,'repeat')
      a.equal(row.utc,undefined)
      a.equal(assess(row,{}),'repeat')
      a.equal(next.date,tomorrow)
    }
    for(const now of [at(last),at(last)+1])a.equal(preview(now)[0].date,tomorrow)
  }
})
test('a multi-hour rollback can repeat yesterday without backfilling earlier runs',()=>{
  // Casey moved from Friday 02:00 to Thursday 23:00 in March 2010.
  const visit={zone:'Antarctica/Casey',now:at('2010-03-04T14:40'),minutes:5}
  const weeklyRows=weekly({...visit,days:[4],starts:['22:10','23:10',null,null],count:2})
  a.deepEqual(weeklyRows.map(r=>[r.date,r.number,r.reason]),[
    ['2010-03-04',2,'repeat'],['2010-03-11',1,undefined]])
  const rows=cyclic({...visit,first:'2000-01-01',unit:'hours',every:1,at:'00:10',count:4})
  a.deepEqual(rows.map(r=>[r.date,r.at,r.reason]),[
    ['2010-03-04','23:10','repeat'],['2010-03-05','00:10','repeat'],
    ['2010-03-05','01:10','repeat'],['2010-03-05','02:10',undefined]])
  a.equal(rows[3].utc,at('2010-03-04T18:10'))
})
test('Start in uses the chosen calendar day, with zero separate from the repeat interval',()=>{
  const {firstDay,startInDays}=require('./planner')
  for(const [zone,when,delay,day] of [
    ['America/New_York','2027-01-01T00:00',0,'2026-12-31'],
    ['America/New_York','2027-03-14T04:45',1,'2027-03-14'],
    ['America/New_York','2027-11-07T04:15',1,'2027-11-08'],
    ['Pacific/Kiritimati','2028-02-27T11:00',1,'2028-02-29'],
    ['UTC','2027-12-31T23:58',2,'2028-01-02']
  ]){
    a.equal(firstDay(zone,at(when),delay),day)
    a.equal(startInDays(zone,at(when),day),delay)
  }
  a.equal(startInDays('UTC',base.now,'2026-12-30'),-2)
  for(const bad of [-1,1.5,'0','',false,NaN,Infinity,1e20,36525])
    a.throws(()=>firstDay('UTC',base.now,bad),/delay/)
  for(const date of ['','2027-02-29','2100-01-01',false])
    a.throws(()=>startInDays('UTC',base.now,date),/anchor/)
  a.throws(()=>firstDay('UTC',at('2099-12-31T23:00'),1),/delay/)
})
test('four weekly starts retain row numbers when sorted',()=>{
  const times=['13:17','19:50','05:05','09:37']
  const rows=weekly({...daily,starts:times,count:5})
  a.deepEqual(rows.map(r=>r.number),[3,4,1,2,3])
  a.equal(rows[4].date,'2027-01-02')
  a.equal(rows[0].finish,'05:23')
  a.equal(weekly({...daily,starts:[null,null,null,'08:11']})[0].number,4)
})
test('same-day and cross-week collisions are rejected, touching is allowed',()=>{
  for(const starts of [['05:00','05:00'],['06:01','06:18'],['23:53','00:01']])
    a.throws(()=>weekly({...daily,days:[0,6],starts:[...starts,null,null]}),/overlap/)
  a.equal(weekly({...daily,days:[0,6],starts:['23:53','00:11',null,null]}).length,3)
  a.equal(weekly({...daily,days:[2,4],starts:['23:53','00:01',null,null]}).length,3)
})
test('no defaults for disabled, missing or invalid rows',()=>{
  for(const starts of [[],['06:30'],Array(4),Array(4).fill(null),[null,null,null,'03:75']])
    a.throws(()=>weekly({...daily,starts}),/starts/)
})
test('cyclic previews start in the future and preserve their phase',()=>{
  a.deepEqual(cyclic(interval).map(x=>x.at),['08:00','16:00','00:00'])
  const rows=cyclic({...interval,unit:'days',every:3,first:'2024-01-01',at:'23:51',minutes:15})
  a.equal(rows[0].date,'2027-01-03')
  a.equal(rows[0].finish,'00:06')
  a.equal(rows[0].nextDay,true)
  a.equal(cyclic({...interval,first:'2027-03-17'})[0].date,'2027-03-17')
  a.equal(localDate('America/New_York',base.now),'2026-12-31')
})
test('cyclic gaps, folds and overlaps cannot create extra starts',()=>{
  const p={...interval,unit:'days',every:1,zone:'America/New_York'}
  a.equal(cyclic({...p,first:'2027-03-14',at:'02:05'})[0].reason,'gap')
  a.equal(cyclic({...p,first:'2027-11-07',at:'01:05'})[0].reason,'repeat')
  a.throws(()=>cyclic({...interval,every:1,minutes:61}),/overlap/)
  a.throws(()=>cyclic({...interval,every:3,minutes:180}),/overlap/)
  a.equal(cyclic({...interval,every:3,minutes:179}).length,3)
})
test('cyclic bad dates and invalid intervals are refused',()=>{
  for(const options of [{first:'2027-02-29'},{first:'bad'},{unit:'hour'},{every:0},{every:25},{every:2.1},{every:'2'},{at:'25:00'},{unit:'days',every:31}])
    a.throws(()=>cyclic({...interval,...options}))
})

const weekPlan={mode:'weekly',zone:'UTC',minutes:15,
  plan:{days:[0,1,2,3,4,5,6],starts:[null,null,null,'21:17']}}
const cyclePlan={mode:'cyclic',zone:'UTC',minutes:7,
  plan:{first:'2026-01-01',at:'00:20',every:1,unit:'hours'}}
test('a pause counts starts, not watered minutes or weather windows',()=>{
  const now=at('2027-02-28T21:07')
  const one=pauseImpact(weekPlan,now,24)
  a.equal(one.rows.length,1)
  a.equal(one.rows[0].number,4)
  a.equal(one.totalMinutes,15)
  a.equal(one.next.date,'2027-03-01')
  a.equal(one.next.at,'21:17')
  const split={...weekPlan,minutes:51,plan:{days:[0,1],starts:['23:51','01:08',null,'21:17']}}
  const result=pauseImpact(split,now,6)
  a.deepEqual(result.rows.map(r=>r.number),[4,1,2])
  a.equal(result.totalMinutes,153)
  a.equal(result.next.utc,at('2027-03-01T21:17'))
  const crossing=pauseImpact(split,at('2027-02-28T22:57'),24)
  a.equal(crossing.rows.at(-1).at,'21:17')
})
test('short cycles can affect all 72 starts across pages, including when the anchor is in the past',()=>{
  const now=at('2027-01-31T23:59')+44990
  for(const hours of [6,12,24,48,72]){
    const result=pauseImpact(cyclePlan,now,hours)
    a.equal(result.rows.length,hours)
    a.equal(result.totalMinutes,hours*7)
    a.equal(result.next.utc,at('2027-02-01T00:20')+hours*3600000)
    a.equal(result.start,now)
    a.equal(result.end,now+hours*3600000)
  }
  const later={...cyclePlan,plan:{...cyclePlan.plan,first:'2027-02-06',unit:'days',every:3}}
  const empty=pauseImpact(later,now,72)
  a.equal(empty.rows.length,0)
  a.equal(empty.next.date,'2027-02-06')
})
test('a run already in progress or a start in the end minute requires review',()=>{
  for(const time of ['21:17','21:19','21:31']){
    const item=pauseImpact(weekPlan,at('2027-03-01T'+time),12)
    a.equal(item.reason,'underway')
    a.equal(item.rows,undefined)
  }
  a.equal(pauseImpact(weekPlan,at('2027-03-01T21:32'),12).rows.length,0)
  for(const ms of [0,53720,59999]){
    const ambiguous=pauseImpact(weekPlan,at('2027-03-01T09:17')+ms,12)
    a.equal(ambiguous.reason,'boundary')
    a.equal(ambiguous.rows,undefined)
  }
  a.equal(pauseImpact(weekPlan,at('2027-03-01T09:16:59'),12).rows.length,0)
  a.equal(pauseImpact(weekPlan,at('2027-03-01T09:18'),12).rows.length,1)
  const cross={...weekPlan,plan:{days:[0],starts:['23:55',null,null,null]}}
  a.equal(pauseImpact(cross,at('2027-03-01T00:05'),6).reason,'underway')
})
test('pause checks avoid guessing through a change of offset or a skipped civil date',()=>{
  for(const [zone,from] of [['Europe/Berlin','2027-03-27T13:00'],['Europe/Berlin','2027-10-30T13:00'],
      ['Australia/Lord_Howe','2027-04-03T03:21'],['Pacific/Apia','2011-12-29T13:55']]){
    const item=pauseImpact({...weekPlan,zone},at(from),24)
    a.equal(item.reason,'clock',zone)
    a.equal(item.rows,undefined)
  }
  const ktm=pauseImpact({...weekPlan,zone:'Asia/Kathmandu'},at('2027-01-01T15:12'),6)
  a.equal(ktm.rows[0].utc,at('2027-01-01T15:32'))
})
test('a transition matters even when no start or duration itself hits the missing hour',()=>{
  const value={...cyclePlan,zone:'America/New_York',plan:{...cyclePlan.plan,at:'00:30',every:3}}
  const now=at('2027-03-14T05:00')
  const visible=cyclic({...value.plan,zone:value.zone,minutes:7,now,count:3})
  a.ok(visible.every(row=>!row.reason&&row.utc<now+6*3600000))
  a.equal(pauseImpact(value,now,6).reason,'clock')
  const future={...weekPlan,zone:value.zone,plan:{days:[0],starts:[null,'02:30',null,null]}}
  const before=pauseImpact(future,now-86400000,6)
  a.equal(before.rows.length,0)
  a.equal(before.next.reason,'gap')
})
test('pause covers only bounded calendar inputs and never treats missing data as no starts',()=>{
  const now=at('2027-02-28T21:07')
  for(const h of [0,-1,6.1,23,'24',NaN,null])a.throws(()=>pauseImpact(weekPlan,now,h))
  for(const item of [null,{}, {...weekPlan,mode:'other'},{...weekPlan,minutes:0},
     {...weekPlan,zone:'bad'},{...weekPlan,plan:{days:[1],starts:['19:51',null,'20:00',null]}}])
    a.throws(()=>pauseImpact(item,now,24))
  a.throws(()=>pauseImpact(weekPlan,NaN,6))
})

test('a fixed pause end stays in the draft zone while the request waits',()=>{
  const plan={...weekPlan,zone:'Asia/Kathmandu',plan:{...weekPlan.plan,starts:['07:00','10:00',null,null]}}
  const start=at('2027-03-01T00:15')
  const fixed='2027-03-01T08:00'
  for(const now of [start,start+59*60000+59999]){
    const r=pauseImpact(plan,now,fixed)
    a.equal(r.start,now)
    a.equal(r.end,at('2027-03-01T02:15'))
    a.deepEqual(r.rows.map(row=>row.at),['07:00'])
    a.equal(r.totalMinutes,15)
    a.equal(r.next.at,'10:00')
  }
  a.equal(pauseImpact(plan,start,6).rows.length,2)
  a.equal(pauseImpact(plan,start,'2027-03-01T10:00').reason,'boundary')
  a.equal(pauseImpact(plan,start+3600000,fixed).reason,'underway')
  a.equal(pauseImpact(plan,start+7200000,fixed).reason,'expiry')
  a.equal(pauseImpact(cyclePlan,start,'2027-03-04T00:15').rows.length,72)
})

test('first-only comparison selects the chronological occurrence in the draft zone across midnight',()=>{
  const now=at('2027-01-01T17:30')
  const plan={...weekPlan,zone:'Asia/Kathmandu',plan:{days:weekPlan.plan.days,starts:['01:00',null,null,'23:55']}}
  const full=pauseImpact(plan,now,6)
  a.deepEqual(full.rows.map(row=>row.at),['23:55','01:00'])
  const until=firstPauseEnd(plan,full)
  a.equal(until,'2027-01-02T00:11')
  const replay=pauseImpact(plan,now,until)
  a.deepEqual(replay.rows,[full.rows[0]])
  a.deepEqual(replay.next,full.rows[1])
  a.equal(replay.end,at('2027-01-01T18:26'))
})
test('first-only comparison needs room before the following start and a complete original list',()=>{
  const now=at('2027-02-01T00:19')
  for(const minutes of [1,7,58,59]){
    const plan={...cyclePlan,minutes}
    const full=pauseImpact(plan,now,72)
    a.equal(full.rows.length,72)
    const until=firstPauseEnd(plan,full)
    if(minutes===59){
      a.equal(until,undefined)
      a.equal(pauseImpact(plan,now,'2027-02-01T01:19').rows.length,1)
    }else{
      a.equal(pauseImpact(plan,now,until).end,full.rows[0].utc+(minutes+1)*60000)
    }
  }
  for(const hours of [6,24])a.equal(firstPauseEnd(weekPlan,pauseImpact(weekPlan,now,hours)),undefined)
  const overlap=pauseImpact(cyclePlan,at('2027-02-01T00:21'),6)
  a.equal(firstPauseEnd(cyclePlan,overlap),undefined)
  const dst={...cyclePlan,zone:'Europe/Berlin'}
  a.equal(firstPauseEnd(dst,pauseImpact(dst,at('2027-03-27T21:50'),6)),undefined)
  const full=pauseImpact(cyclePlan,now,6)
  a.equal(firstPauseEnd({...cyclePlan,plan:{...cyclePlan.plan,every:2}},full),undefined)
  a.equal(firstPauseEnd(cyclePlan,{...full,next:{reason:'repeat'}}),undefined)
  a.equal(firstPauseEnd(cyclePlan,{...full,start:full.rows[0].utc}),undefined)
})

test('an exact pause end must name a single real future minute within 72 hours',()=>{
  const now=at('2027-02-28T21:00')
  for(const label of ['2027-02-28','2027-02-28T21:00','2027-02-28T20:59','2027-02-29T00:00',
      '2027-02-28T24:00','2027-02-28T22:60','2027-03-03T21:01','2027-03-01T00:00Z',
      '2027-03-01 00:00','2027-03-01T00:00:00','2027-03-01T00:00\n']){
    a.deepEqual(pauseImpact(weekPlan,now,label),{reason:'expiry'},label)
  }
  const plan={...weekPlan,zone:'Europe/Berlin'}
  for(const day of ['2027-03-28','2027-10-31']){
    a.deepEqual(pauseImpact(plan,at(day+'T00:01'),day+'T02:30'),{reason:'expiry'})
    a.deepEqual(pauseImpact(plan,at(day+'T00:01'),day+'T04:00'),{reason:'clock'})
  }
  a.deepEqual(pauseImpact(plan,at('2027-10-31T00:51'),'2027-10-31T02:30'),{reason:'expiry'})
})

const {draftCalendar}=require('./planner')
test('day-only advice groups remaining starts by the garden date, independently of UTC',()=>{
  const value={mode:'weekly',minutes:4,zone:'Asia/Kathmandu',
    plan:{days:[5,6,0],starts:['23:05','00:00','19:25','10:00']}}
  const now=at('2027-01-01T19:00')
  a.deepEqual(draftCalendar(value,now),{days:[
    {date:'2027-01-02',times:['10:00','19:25','23:05']},
    {date:'2027-01-03',times:['00:00','10:00','19:25','23:05']}
  ]})
  value.plan.days=[1]
  a.deepEqual(draftCalendar(value,now),{days:[
    {date:'2027-01-02',times:[]},{date:'2027-01-03',times:[]}
  ]})
})
test('an hourly Cyclic draft shows every remaining start and never includes the next midnight',()=>{
  const value={mode:'cyclic',minutes:5,zone:'UTC',
    plan:{first:'2027-01-01',at:'00:00',unit:'hours',every:1}}
  const {days}=draftCalendar(value,at('2027-01-01T00:06'))
  a.deepEqual(days.map(d=>d.times.length),[23,24])
  a.equal(days[0].times[0],'01:00')
  a.equal(days[1].times[0],'00:00')
  a.equal(days[1].times[23],'23:00')
  value.plan={first:'2027-01-02',at:'07:15',unit:'days',every:3}
  a.deepEqual(draftCalendar(value,at('2027-01-01T23:59')).days.map(d=>d.times),[[],['07:15']])
})
test('calendar withholds partial results across starts, date changes, clock conflicts and an active run',()=>{
  const value={mode:'weekly',minutes:6,zone:'UTC',
    plan:{days:[0,1,2,3,4,5,6],starts:[null,'08:00',null,null]}}
  const run=at('2027-01-02T08:00')
  for(const [now,end] of [[run,run],[run-1,run],[run+359999,run+359999]])
    a.deepEqual(draftCalendar(value,now,end),{reason:'underway'})
  a.deepEqual(draftCalendar(value,run+360000).days.map(d=>d.times),[[],['08:00']])
  const night=at('2027-01-03T00:00')
  for(const [now,end] of [[night-1,night],[night,night-1],[night,Infinity]])
    a.deepEqual(draftCalendar(value,now,end),{reason:'clock'})
  for(const now of ['2027-03-13T18:00','2027-11-06T18:00'])
    a.deepEqual(draftCalendar({...value,zone:'America/New_York'},at(now)),{reason:'clock'})
})

// Use known winter offsets to distinguish UTC midnight from the date
// change in each garden. The host can run in yet another zone.
for(const [zone,offset] of [['Europe/Helsinki',120],['Asia/Kathmandu',345],['America/Phoenix',-420]]){
  for(const mode of ['weekly','cyclic'])test(mode+' rain calendar respects the year boundary in '+zone,()=>{
    const utc=Date.UTC(2031,0,1),midnight=utc-offset*60000
    const plan=mode==='weekly'?{days:[3,4],starts:['07:35',null,null,null]}:
      {at:'07:35',every:3,unit:'days',first:'2030-12-29'}
    const value={mode,plan,zone,minutes:7}
    const start={date:'2031-01-01',times:['07:35']}
    const before={days:[{date:'2030-12-31',times:[]},start]}
    const after={days:[start,{date:'2031-01-02',times:mode==='weekly'?['07:35']:[]}]}
    a.deepEqual(draftCalendar(value,midnight-1),before)
    a.deepEqual(draftCalendar(value,midnight-1,midnight),{reason:'clock'})
    a.deepEqual(draftCalendar(value,midnight),after)
    a.deepEqual(draftCalendar(value,utc-1,utc+1),offset>0?after:before)
  })
}
