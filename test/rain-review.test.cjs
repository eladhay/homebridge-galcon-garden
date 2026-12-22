'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const {join} = require('node:path')
const {tmpdir} = require('node:os')
const {provisionRainHistory}=require('../diagnostics/rain-history.cjs')
const {prepareRainReview}=require('../diagnostics/rain-review.cjs')
const minute=60000, hour=60*minute, day=24*hour
const from=Date.UTC(2027,0,1,6), until=from+6*hour
const weekly={mode:'weekly',zone:'UTC',minutes:10,
  plan:{days:[0,1,2,3,4,5,6],starts:['06:40','06:50','07:00','07:10']}}
const cyclic=unit=>({mode:'cyclic',zone:'UTC',minutes:10,
  plan:{first:'2027-01-01',at:'07:00',every:3,unit}})
const targets=[40,50,60,70].map(n=>from+n*minute)
const blocked=reason=>({decision:'blocked',reason})

// Only synthetic data. A storm ending at 08:00 misses the fourth Weekly start.
function response({wetHour=9,latitude=12.3,count=25}={}) {
  const time=Array.from({length:count},(_,i)=>(from/hour+i)*3600)
  const hourly={time,rain:time.map((_,i)=>i+6===wetHour?2:0),
    showers:time.map(()=>0),precipitation_probability:time.map(()=>60)}
  return new Response(JSON.stringify({latitude,longitude:45.7,hourly,utc_offset_seconds:0,
    hourly_units:{time:'unixtime',rain:'mm',showers:'mm',precipitation_probability:'%'}}),
    {headers:{'content-type':'application/json'}})
}
function session(t,program=weekly) {
  const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'garden-forecast-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const key='4'.repeat(32)
  provisionRainHistory({root,key})
  const rain={enabled:true,minimum:2,chance:60}
  const draft=JSON.stringify({version:1,...program,rain})
  const calls=[],now={at:from-10000,tick:20000}
  const open=opts=>prepareRainReview({root,key,draft,latitude:12.3456,longitude:45.6789,
    from,hours:6,clock:()=>now,get:async (...args)=>{calls.push(args);return response()},...opts})
  function proof({binding}) {
    const days=program.plan.unit==='days', isWeekly=program.mode==='weekly'
    const next=isWeekly?targets[0]:from+hour
    return {binding,at:from,tick:30000,verified:true,program,
      next,following:next+(isWeekly?day:days?3*day:6*hour),
      status:{synced:true,enabled:true,mode:'idle',seconds:0,rainHold:false},
      window:{from,until,preservesProgram:true,suppressesStarts:true,resumesOffline:true,cancellable:true}}
  }
  return {open,proof,calls,now,draft,arrive:()=>Object.assign(now,{at:from,tick:30000})}
}
test('a separate area decision precedes exactly one rounded request, and reservation survives reopening',async t=>{
  const {open,proof,calls,draft,arrive}=session(t)
  const run=open(), seen=run.summary
  assert.deepEqual(seen,{latitude:'12.3',longitude:'45.7',zone:'UTC',mode:'weekly',
    minutes:10,from,until,policy:{enabled:true,chance:60,minimum:2},targets,following:targets[0]+day})
  assert.equal(calls.length,0)
  const report=await run.request(seen,draft,true)
  assert.equal(calls.length,1)
  const [[url,options]]=calls
  assert.equal(url.origin,'https://api.open-meteo.com')
  assert.equal(url.searchParams.get('latitude'),seen.latitude)
  assert.equal(url.searchParams.get('longitude'),seen.longitude)
  assert.equal(options.credentials,'omit')
  assert.equal(options.redirect,'error')
  assert.equal(report.summary,seen)
  assert.match(report.credit,/Open-Meteo/)
  assert.deepEqual(report.results,targets.map(at=>({at,mm:2,peak:60,decision:'skip'})))
  assert.doesNotMatch(JSON.stringify(report),/12\.3456|45\.6789|hourly/)
  for(const x of [run,report,report.results,...report.results,seen,seen.targets,seen.policy])
    assert.ok(Object.isFrozen(x))
  assert.deepEqual(await run.request(seen,draft,true),blocked('closed'))
  assert.equal(calls.length,1)
  arrive()
  assert.deepEqual(run.reserve(report,draft,targets,proof(run)),{decision:'reserved',from,until,count:4,targets})
  assert.deepEqual(run.reserve(report,draft,targets,proof(run)),blocked('closed'))
  const again=open()
  const fresh=await again.request(again.summary,draft,true)
  assert.deepEqual(again.reserve(fresh,draft,targets,proof(again)),blocked('replay'))
})

test('an exact end protects a later dry Weekly start from consent through a restart',async t=>{
  // 06:00 UTC is 11:45 in the program zone. Rain ending at 08:00 UTC
  // counts for 12:45 local but misses the following 13:00 start.
  const program={...weekly,zone:'Asia/Kathmandu',
    plan:{...weekly.plan,starts:['12:45',null,'13:00',null]}}
  const {open,proof,draft,arrive}=session(t,program)
  const localUntil='2027-01-01T12:57', end=from+72*minute
  const first=from+hour, following=first+15*minute
  const wet=()=>response({wetHour:8})
  const longer=open({get:wet})
  const all=await longer.request(longer.summary,draft,true)
  assert.deepEqual(all.results.map(x=>x.decision),['skip','clear'])
  const run=open({hours:undefined,localUntil,get:wet})
  const {pause,rows}=require('../tools/advice.cjs').preflight(draft,from,localUntil)
  assert.equal(pause.until,end)
  assert.equal(run.summary.localUntil,pause.localUntil)
  assert.equal(run.summary.until,pause.until)
  assert.equal(run.summary.following,pause.next.utc)
  assert.equal(run.summary.following,following)
  assert.deepEqual(run.summary.targets,rows.map(x=>x.utc))
  const report=await run.request(run.summary,draft,true)
  assert.deepEqual(report.results.map(x=>x.decision),['skip'])
  arrive()
  const evidence=r=>{
    const n=proof(r)
    n.next=first
    n.following=following
    n.window.until=end
    return n
  }
  assert.deepEqual(run.reserve(report,draft,[first],evidence(run)),
    {decision:'reserved',from,until:end,count:1,targets:[first]})
  const again=open({hours:undefined,localUntil,get:wet})
  const fresh=await again.request(again.summary,draft,true)
  assert.deepEqual(again.reserve(fresh,draft,[first],evidence(again)),blocked('replay'))
})

test('an exact Cyclic end must match native expiry and the next unaffected start',async t=>{
  const {open,proof,draft,arrive}=session(t,cyclic('hours'))
  const end=from+2*hour, next=from+hour, following=next+3*hour
  for(const [delta,shift,expected] of [[1,0,'window'],[0,1,'program'],[0,0,null]]){
    const run=open({hours:undefined,localUntil:'2027-01-01T08:00'})
    assert.equal(run.summary.following,following)
    const report=await run.request(run.summary,draft,true)
    arrive()
    const n=proof(run)
    n.window.until=end+delta
    n.following=following+shift
    assert.deepEqual(run.reserve(report,draft,[next],n),expected?blocked(expected):
      {decision:'reserved',from,until:end,count:1,targets:[next]})
  }
})

test('a fixed end rejects a simultaneous length, invalid date, overlap or partial run before sharing',t=>{
  const {open,calls}=session(t)
  const valid='2027-01-01T08:00'
  assert.throws(()=>open({localUntil:valid}))
  for(const localUntil of [null,6,'6','','2027-01-01',valid+'Z',valid+':00','2027-02-30T08:00',
    '2027-01-01T05:59','2027-01-01T06:39','2027-01-01T06:48','2027-01-01T07:10',
    '2027-01-04T06:01'])assert.throws(()=>open({hours:undefined,localUntil}))
  assert.equal(calls.length,0)
})

test('a missing, repeated or clock-changing end stops review before any forecast request',t=>{
  const program={...weekly,zone:'Europe/Berlin',plan:{...weekly.plan,starts:['01:30',null,null,null]}}
  const {open,calls}=session(t,program)
  for(const [date,utc] of [['2027-03-28','2027-03-28T00:00Z'],['2027-10-31','2027-10-30T23:00Z']]){
    const at=Date.parse(utc), opts={hours:undefined,from:at,clock:()=>({at,tick:1})}
    assert.equal(open({...opts,localUntil:date+'T01:50'}).summary.until,at+50*minute)
    for(const when of ['02:30','03:30'])assert.throws(()=>open({...opts,localUntil:date+'T'+when}))
  }
  assert.equal(calls.length,0)
})

test('no disabled, incomplete, past or out-of-scope request and no default network transport',async t=>{
  const {open,draft,calls}=session(t)
  for (const options of [{get:undefined},{latitude:91},{longitude:-181},{latitude:'1'},{hours:2},{hours:'2027-01-01T12:00'},
    {from:from-20000},{from:from+3*hour},{from:from+45*minute},
    {draft:draft.replace('true','false')},{draft:draft.replace(/0[67]:[0-9]{2}/g,'18:00')}])
    assert.throws(()=>open(options))
  for(const args of [(s)=>[s,draft,false],(s)=>[s,draft,1],(s)=>[s,draft+' ',true],
    (s)=>[{...s},draft,true]]){
    const run=open()
    assert.deepEqual(await run.request(...args(run.summary)),blocked('consent'))
    assert.deepEqual(await run.request(run.summary,draft,true),blocked('closed'))
  }
  assert.equal(calls.length,0)
})

test('every affected start needs consent, a threshold match and fresh weather',async t=>{
  const {open,proof,draft,arrive}=session(t)
  for(const [config,expected] of [[{wetHour:8},'threshold'],[{count:14},'forecast']]){
    const run=open({get:()=>response(config)})
    const result=await run.request(run.summary,draft,true)
    assert.deepEqual(result.results.map(x=>x.decision),['skip','skip','skip',expected==='threshold'?'clear':'review'])
    arrive()
    assert.deepEqual(run.reserve(result,draft,targets,proof(run)),blocked(expected))
  }
  const run=open()
  const review=await run.request(run.summary,draft,true)
  assert.deepEqual(run.reserve(review,draft,targets.slice(0,3),proof(run)),blocked('targets'))
})

test('a later Cyclic hours start needs a refresh and Cyclic days needs its own following occurrence',async t=>{
  for (const unit of ['hours','days']) {
    const {open,proof,draft,arrive}=session(t,cyclic(unit))
    const run=open(),review=await run.request(run.summary,draft,true)
    const list=run.summary.targets
    assert.equal(run.summary.following,proof(run).following)
    arrive()
    if(unit==='hours'){
      assert.equal(review.results.at(-1).refreshBeforeStart,true)
      assert.deepEqual(run.reserve(review,draft,list,proof(run)),blocked('stale'))
    }else{
      assert.deepEqual(run.reserve(review,draft,list,proof(run)),{decision:'reserved',from,until,targets:[from+hour],count:1})
    }
  }
})

test('a report cannot be imported, transferred, used after edits or spent after cancellation',async t=>{
  const {open,proof,draft,arrive}=session(t)
  const other=open(),old=await other.request(other.summary,draft,true)
  arrive()
  for (const edit of ['clone','draft','other','timer','cancel','unknown']){
    const run=open(),result=await run.request(run.summary,draft,true)
    if (edit==='cancel') run.cancel()
    const seen=edit==='other'?old:edit==='clone'?JSON.parse(JSON.stringify(result)):result
    const input=edit==='unknown'?undefined:proof(edit==='timer'?other:run)
    const decision=run.reserve(seen,edit==='draft'?draft+' ':draft,targets,input)
    assert.equal(decision.decision,'blocked',edit)
    assert.deepEqual(run.reserve(result,draft,targets,proof(run)),blocked('closed'))
  }
})

test('even a recent controller report must come after the forecast on both clocks',async t=>{
  const {open,draft,proof,arrive}=session(t)
  arrive()
  for (const field of ['at','tick']) {
    const run=open(),report=await run.request(run.summary,draft,true),native=proof(run)
    native[field]-=1000
    assert.deepEqual(run.reserve(report,draft,targets,native),blocked('stale'))
  }
})

test('a concurrent request cannot duplicate a download, cancellation interrupts even an uncooperative transport',async t=>{
  const {open,draft,proof}=session(t)
  let calls=0,signal
  const run=open({get:(_,options)=>{calls++;signal=options.signal;return new Promise(()=>{})}})
  const pending=run.request(run.summary,draft,true)
  assert.deepEqual(await run.request(run.summary,draft,true),blocked('closed'))
  run.cancel()
  assert.equal(calls,1)
  assert.equal(signal.aborted,true)
  assert.deepEqual(await pending,blocked('closed'))
  assert.deepEqual(run.reserve(undefined,draft,targets,proof(run)),blocked('closed'))
})

test('wrong area, malformed body, transport failure or late response leaves no usable receipt',async t=>{
  const {open,draft,proof,now}=session(t)
  for(const get of [()=>response({latitude:20}),()=>new Response('{}'),
    ()=>{throw Error('private')},()=>{now.at+=8000;now.tick+=8000;return response()}]){
    const run=open({get})
    const result=await run.request(run.summary,draft,true)
    assert.equal(result.decision,'blocked')
    assert.deepEqual(run.reserve(result,draft,targets,proof(run)),blocked('closed'))
  }
})

test('both clocks are checked across review, including cancellation after reservation begins',async t=>{
  for(const condition of ['rollback','drift','revoke']){
    const {open,draft,proof,now,arrive}=session(t)
    let committing=false,reads=0
    const run=open({clock:()=>{
      if (committing && ++reads===3 && condition==='revoke') run.cancel()
      return now
    }})
    const seen=await run.request(run.summary,draft,true)
    arrive()
    if(condition==='rollback')now.tick=1
    if(condition==='drift')now.at+=2500
    committing=true
    assert.equal(run.reserve(seen,draft,targets,proof(run)).decision,'blocked')
  }
})

test('a slow wall clock cannot hide a missed start before sharing, on receipt or after persistence',async t=>{
  for(const phase of ['share','receive','persist']) {
    const {open,draft,now,proof}=session(t,cyclic('days'))
    const start=from+hour, boundary=start-900
    now.at=boundary
    let spending=false,n=0,calls=0
    const run=open({from:boundary,clock:()=>{
      if (spending && ++n===3 && phase==='persist') now.tick+=900
      return now
    },get:()=>{
      calls++
      if(phase==='receive') now.tick+=900
      return response()
    }})
    if (phase==='share') now.tick+=900
    const report=await run.request(run.summary,draft,true)
    assert.equal(calls,phase==='share'?0:1)
    if (phase!=='persist') assert.equal(report.decision,'blocked')
    else {
      const native=proof(run)
      Object.assign(native,{at:boundary,tick:now.tick})
      Object.assign(native.window,{from:boundary,until:boundary+6*hour})
      spending=true
      assert.equal(run.reserve(report,draft,[start],native).decision,'blocked')
      assert.equal(n,3)
    }
  }
})

async function reserved(t,program=weekly,options={}) {
  const {open,proof,calls,now,draft,arrive}=session(t,program)
  let interleave
  const clock=()=>{interleave?.();return {...now}}
  const run=open({...options,clock}), {summary}=run
  const report=await run.request(summary,draft,true)
  arrive()
  const native=proof(run)
  native.window.until=summary.until
  if(program.plan.unit==='hours') native.following=native.next+3*hour
  assert.equal(run.reserve(report,draft,summary.targets,native).decision,'reserved')
  // The simulated controller reads a held-until register. Its next run
  // stays independent of the timestamps passed to the observer.
  const tick=at=>30000+at-from
  function frame(at,held=at<summary.until,delay=50) {
    Object.assign(now,{at:at+delay,tick:tick(at+delay)})
    return {binding:native.binding,at,tick:tick(at),verified:true,
      program:structuredClone(native.program),status:{...native.status,rainHold:held},
      until:held?native.window.until:null,next:native.following}
  }
  const sample=(...args)=>run.observe(frame(...args))
  return {run,summary,calls,frame,sample,now,interrupt:f=>{interleave=f}}
}

test('a reserved pause can record a held reading before and during each start, then one without a hold',async t=>{
  const {run,sample,calls}=await reserved(t)
  const progress=observed=>({decision:'held',observed})
  const before=sample(from+1)
  assert.deepEqual(before,progress(0))
  assert.ok(Object.isFrozen(before))
  let n=0
  for(const start of targets){
    assert.deepEqual(sample(start),progress(++n))
    assert.deepEqual(sample(start+minute),progress(n))
  }
  assert.deepEqual(sample(until-minute),progress(4))
  const after=sample(until)
  assert.ok(Object.isFrozen(after))
  assert.deepEqual(after,{decision:'unheld',observed:4})
  assert.deepEqual(run.observe(),blocked('closed'))
  assert.equal(calls.length,1)
})

test('Cyclic hours with a civil end and Cyclic days compare the independent next occurrence',async t=>{
  for(const unit of ['hours','days']){
    const opts=unit==='hours'?{hours:undefined,localUntil:'2027-01-01T07:15'}:{}
    const {sample,summary}=await reserved(t,cyclic(unit),opts)
    assert.equal(summary.following,from+hour+(unit==='hours'?3*hour:3*day))
    assert.deepEqual(sample(from+minute),{decision:'held',observed:0})
    assert.deepEqual(sample(from+hour+minute),{decision:'held',observed:1})
    assert.deepEqual(sample(summary.until+minute),{decision:'unheld',observed:1})
  }
})

test('a clock, an idle value, a changed program or a different timer cannot stand in for a pause',async t=>{
  for(const edit of [
    r=>delete r.verified,r=>r.binding=Symbol(),r=>r.status.rainHold=false,
    r=>delete r.status.rainHold,r=>r.status.mode='manual',r=>r.status.seconds=1,
    r=>r.status.synced=false,r=>r.status.enabled=false,r=>r.until++,r=>delete r.until,
    r=>r.next++,r=>r.program.minutes++,r=>r.program.plan.days.pop(),
    r=>r.program.plan.starts.reverse(),r=>r.extra=true
  ]){
    const {frame,run,sample}=await reserved(t)
    const row=frame(from+minute)
    edit(row)
    assert.deepEqual(run.observe(row),blocked('evidence'),String(edit))
    assert.deepEqual(sample(from+2*minute),blocked('closed'))
  }
})

test('missing a start, missing the initial check or straddling a boundary leaves the period unverified',async t=>{
  for(const attempt of [
    sample=>sample(targets[0]),
    sample=>sample(targets[0]-1),
    sample=>{sample(from+minute);return sample(targets[1])},
    sample=>{sample(from+minute);return sample(targets[1]-1)},
    sample=>{sample(from+minute);sample(targets[0]);return sample(targets[2])},
    sample=>{sample(from+minute);return sample(until)},
  ]){
    const {sample}=await reserved(t)
    assert.equal(attempt(sample).decision,'blocked')
    assert.deepEqual(sample(until+minute),blocked('closed'))
  }
})

test('a native sample can disagree with the first clock even when each adjacent pair agrees',async t=>{
  const {open,proof,draft,now}=session(t)
  const run=open({get:async ()=>{
    Object.assign(now,{at:from-6000,tick:22000})
    return response()
  }})
  const seen=await run.request(run.summary,draft,true)
  assert.equal(seen.received,from-6000)
  Object.assign(now,{at:from,tick:28000})
  const native={...proof(run),tick:26501}
  assert.deepEqual(run.reserve(seen,draft,targets,native),blocked('stale'))
  assert.deepEqual(run.observe(),blocked('closed'))
})

test('uncertainty from the forecast, controller and disk checks follows the entire comparison',async t=>{
  for (const lead of ['storage','native','forecast','release','accumulated','early']){
    const {open,proof,draft,arrive,now}=session(t)
    let reading=0
    const run=open({clock:()=>{
      if(++reading===5 && ['storage','release'].includes(lead)) now.at+=900
      return now
    }})
    if(lead==='forecast') now.tick+=900
    const seen=await run.request(run.summary,draft,true)
    arrive()
    if(lead==='forecast') now.tick+=900
    const native=proof(run)
    if(lead==='native'||lead==='early') native.tick-=900
    if(lead==='early') now.tick-=900
    if(lead==='forecast') native.tick+=900
    const result=run.reserve(seen,draft,targets,native)
    assert.equal(result.decision,'reserved',lead)
    const base=now.tick-now.at
    function visit(at,held=true,skew=0){
      const tick=base+at+skew
      Object.assign(now,{at:at+50,tick:tick+50})
      return run.observe({binding:run.binding,at,tick,verified:true,program:weekly,
        status:{...native.status,rainHold:held},until:held?until:null,next:native.following})
    }
    if(lead==='early'){
      assert.equal(visit(from+1).decision,'blocked')
      continue
    }
    if(lead==='native'||lead==='forecast'){
      assert.equal(visit(targets[0]-500).decision,'blocked',lead)
      continue
    }
    assert.equal(visit(from+minute).decision,'held')
    if(lead==='accumulated'){
      assert.equal(visit(from+2*minute,true,1100).decision,'held')
      assert.equal(visit(targets[0],true,0).decision,'blocked')
    }else if(lead==='storage'){
      assert.equal(visit(targets[0]).decision,'blocked')
    }else{
      for(const start of targets)assert.equal(visit(start+minute).decision,'held')
      assert.equal(visit(until,false).decision,'blocked')
    }
  }
})

test('a reading across expiry, a late one or a changed next run cannot confirm release',async t=>{
  for(const [offset,edit] of [
    [-100,()=>{}],[-1,r=>r.tick++],[0,r=>r.tick--],[day+targets[0]-until-200,()=>{}],
    [100,r=>r.status.rainHold=true],[100,r=>r.until=until],[100,r=>r.next+=day],
    [100,r=>r.program.plan.days.pop()],[100,r=>r.status.mode='scheduled'],
    [100,r=>r.verified=false]
  ]){
    const {sample,frame,run,now}=await reserved(t)
    assert.equal(sample(from+minute).decision,'held')
    for(const at of targets)assert.equal(sample(at).decision,'held')
    const row=frame(until+offset,false,200)
    edit(row,now)
    assert.equal(run.observe(row).decision,'blocked',String([offset,edit]))
    assert.deepEqual(sample(until+minute),blocked('closed'))
  }
})

test('observations reject duplicates, stale evidence and clock changes on either clock',async t=>{
  for(const [at,delay,edit] of [
    [from,1,()=>{}],[from+1,1500,()=>{}],[from+minute,1499,(_,n)=>n.tick+=0.1],
    [from+minute,1,r=>r.tick+=2],[from+minute,1,(_,n)=>n.tick+=2001],
    [from+minute,1,r=>r.tick-=2001],[from+1,1,r=>r.tick--],
    [from+minute,1,(_,n)=>n.at=NaN],[targets[0]-1499,1498,(_,n)=>n.tick++]
  ]){
    const {frame,run,now}=await reserved(t)
    const row=frame(at,true,delay)
    edit(row,now)
    assert.equal(run.observe(row).decision,'blocked',String([at,delay,edit]))
  }
  const {frame,run}=await reserved(t)
  const row=frame(from+1,true,1499)
  assert.equal(run.observe(row).decision,'held')
  assert.equal(run.observe(row).decision,'blocked')
})

test('only the successful review can observe, and cancellation or a changed reading closes it',async t=>{
  const {open,draft,proof,arrive}=session(t)
  const fresh=open()
  assert.deepEqual(fresh.observe(),blocked('closed'))
  const report=await fresh.request(fresh.summary,draft,true)
  arrive()
  assert.deepEqual(fresh.reserve(report,draft,[],proof(fresh)),blocked('targets'))
  assert.deepEqual(fresh.observe(),blocked('closed'))
  for(const action of ['getter','cancel','change','nested','throw']){
    const {interrupt,run,frame,sample}=await reserved(t)
    const row=frame(from+minute)
    let called=false
    if(action==='getter')Object.defineProperty(row,'until',{get(){called=true;return until}})
    interrupt(()=>{
      if(action==='cancel')run.cancel()
      if(action==='change')row.next++
      if(action==='nested')run.observe(row)
      if(action==='throw')throw Error('unavailable')
    })
    assert.equal(run.observe(row).decision,'blocked',action)
    assert.equal(called,false)
    assert.deepEqual(sample(from+2*minute),blocked('closed'))
  }
})
