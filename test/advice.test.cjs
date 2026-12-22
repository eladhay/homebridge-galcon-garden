'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {advice,preflight}=require('../tools/advice.cjs')
const H=3600000,midnight=Date.UTC(2027,0,1),now=midnight+H/2
const weekly={version:1,mode:'weekly',zone:'Asia/Kathmandu',minutes:3,
  plan:{days:[5],starts:['10:00','06:15','18:45','22:15']},
  rain:{enabled:true,chance:80,minimum:3}}
const cyclic={...weekly,mode:'cyclic',zone:'UTC',
  plan:{first:'2026-12-31',at:'21:30',unit:'hours',every:8}}

function forecast(count=48,origin=midnight){
  const zeros=()=>Array(count).fill(0)
  return {utc_offset_seconds:0,
    hourly_units:{time:'unixtime',rain:'mm',showers:'mm',precipitation_probability:'%'},
    hourly:{time:Array.from({length:count},(_,n)=>(origin+n*H)/1000),
      precipitation_probability:zeros(),rain:zeros(),showers:zeros()}}
}
const sample=(patch={})=>({draft:weekly,consent:true,now,received:now-60000,payload:forecast(),...patch})

test('only explicit consent and an enabled draft allow forecast evaluation',()=>{
  for(const consent of [false,undefined,1,'true',null]){
    const result=advice({consent,get draft(){throw Error('draft read')}})
    a.deepEqual(result,{decision:'off',slots:[]})
  }
  const draft={...weekly,rain:{...weekly.rain,enabled:false}}
  a.deepEqual(advice({draft,now,consent:true,get payload(){throw Error('forecast read')}}),
    {decision:'off',slots:[]})
})
test('the same starts cannot stand in for a changed or removed fixed end',()=>{
  const pauseUntil='2027-01-01T06:00'
  const previous=preflight(cyclic,now,pauseUntil)
  a.equal(previous.rows.length,1)
  for(const changed of [{pauseUntil:'2027-01-01T06:20'},{pauseHours:6},{}]){
    const result=advice({draft:cyclic,consent:true,now,previous,...changed,
      get payload(){throw Error('forecast read')}})
    a.deepEqual(result,{decision:'review',reason:'changed',slots:[]})
  }
})
test('fresh data is evaluated at each proposed UTC start using the draft thresholds',()=>{
  const input=sample({draft:JSON.stringify(weekly)})
  const f=input.payload.hourly
  for(const [n,p,r,s] of [[5,99,20,0],[6,80,1.5,1.5],[7,79,9,0],[18,80,2,0],[29,90,1,0]]){
    f.precipitation_probability[n]=p
    f.rain[n]=r
    f.showers[n]=s
  }
  const before=structuredClone(input)
  const result=advice(input)
  a.deepEqual(input,before)
  a.equal(result.decision,'preview')
  // At 06:15 local the matching start has passed. 04:15 UTC uses ends 06:00 through 17:00.
  a.deepEqual(result.slots.map(s=>[s.number,s.at,(s.utc-midnight)/H,s.decision,s.mm,s.peak]),[
    [1,'10:00',4.25,'skip',3,80],[3,'18:45',13,'clear',2,80],[4,'22:15',16.5,'skip',3,90]])
})
test('the two-hour freshness limit uses receipt time as of now, never a future slot',()=>{
  const fresh=advice(sample({received:now-2*H}))
  a.ok(fresh.slots.every(s=>s.utc>now+2*H&&s.decision==='clear'))
  a.ok(fresh.slots.every(s=>s.refreshBeforeStart===true))
  for(const received of [now+1,now-2*H-1,undefined,NaN]){
    const result=advice(sample({received}))
    a.equal(result.decision,'review')
    a.deepEqual(result.slots.map(s=>s.reason),['stale','stale','stale'])
    a.ok(result.slots.every(s=>!Object.hasOwn(s,'refreshBeforeStart')))
  }
})
test('cyclic phase is preserved and incomplete coverage never clears the last slot',()=>{
  const result=advice(sample({draft:cyclic,payload:forecast(34)}))
  a.equal(result.decision,'review')
  a.deepEqual(result.slots.map(s=>[s.at,s.decision]),[
    ['05:30','clear'],['13:30','clear'],['21:30','review']])
  a.equal(result.slots[2].reason,'coverage')
  a.equal(advice(sample({draft:cyclic,payload:forecast(35)})).decision,'preview')
})
test('malformed data, units and timestamps require review',()=>{
  for(const mutate of [p=>p.hourly_units.time='iso8601',p=>p.hourly.time[6]=p.hourly.time[5],
    p=>p.hourly.rain.pop(),p=>p.utc_offset_seconds=30,p=>p.hourly.showers[6]=null,
    p=>p.hourly.precipitation_probability[6]=101,p=>p.hourly.time[7]++]){
    const input=sample()
    mutate(input.payload)
    const result=advice(input)
    a.equal(result.decision,'review')
    a.equal(result.slots[0].decision,'review')
  }
  a.equal(advice(sample({payload:null})).decision,'review')
})
test('missing, repeated and shifting clock slots keep their calendar warnings',()=>{
  for(const [first,at,reason] of [['2027-03-14','02:15','gap'],['2027-11-07','01:15','repeat'],
      ['2027-03-14','01:59','shift']]){
    const origin=Date.parse(first+'T00:00Z')
    const draft={...cyclic,zone:'America/New_York',plan:{first,at,unit:'hours',every:1}}
    const result=advice(sample({draft,now:origin,received:origin,payload:forecast(48,origin)}))
    // An hourly 01:59 run crosses the change. Its following 02:59 start is missing.
    const shifted=reason==='shift'
    a.deepEqual(result.slots.map(s=>s.decision),['review',shifted?'review':'clear','clear'])
    a.equal(result.slots[0].reason,reason)
    if(shifted)a.equal(result.slots[1].reason,'gap')
    else a.equal(result.slots[0].utc,undefined)
  }
})
test('invalid clocks and untrusted draft fields produce no recommendations',()=>{
  for(const draft of ['{',null,{...weekly,action:'start'},{...cyclic,minutes:'3'}])
    a.deepEqual(advice(sample({draft})),{decision:'review',reason:'draft',slots:[]})
  a.deepEqual(advice(sample({now:NaN})),{decision:'review',reason:'clock',slots:[]})
})
