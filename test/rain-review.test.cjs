'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const {join} = require('node:path')
const {tmpdir} = require('node:os')
const {provisionRainHistory}=require('../diagnostics/rain-history.cjs')
const {prepareRainReview}=require('../diagnostics/rain-review.cjs')
const consent=Object.freeze({checkTimer:true,shareArea:true})
const readIndicator=()=>({state:'rain-indicator',indicator:0})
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
  const open=opts=>prepareRainReview({readIndicator,root,key,draft,latitude:12.3456,longitude:45.6789,
    from,hours:6,clock:()=>now,get:async (...args)=>{calls.push(args);return response()},...opts})
  function proof({binding}) {
    const days=program.plan.unit==='days', isWeekly=program.mode==='weekly'
    const next=isWeekly?targets[0]:from+hour
    return {binding,at:from,tick:30000,verified:true,program,
      next,following:next+(isWeekly?day:days?3*day:6*hour),
      status:{synced:true,enabled:true,mode:'idle',seconds:0,rainHold:false},
      window:{from,until,preservesProgram:true,suppressesStarts:true,resumesOffline:true,cancellable:true}}
  }
  return {root,key,open,proof,calls,now,draft,arrive:()=>Object.assign(now,{at:from,tick:30000})}
}
test('a separate area decision precedes exactly one rounded request, and reservation survives reopening',async t=>{
  const {open,proof,calls,draft,arrive}=session(t)
  const run=open(), seen=run.summary
  assert.deepEqual(seen,{latitude:'12.3',longitude:'45.7',zone:'UTC',mode:'weekly',
    minutes:10,from,until,policy:{enabled:true,chance:60,minimum:2},targets,following:targets[0]+day})
  assert.equal(calls.length,0)
  const report=await run.request(seen,draft,consent)
  assert.equal(calls.length,1)
  const [[url,options]]=calls
  assert.equal(url.origin,'https://api.open-meteo.com')
  assert.equal(url.searchParams.get('latitude'),seen.latitude)
  assert.equal(url.searchParams.get('longitude'),seen.longitude)
  assert.equal(options.credentials,'omit')
  assert.equal(options.redirect,'error')
  assert.equal(url.href,'https://api.open-meteo.com/v1/forecast?latitude=12.3&longitude=45.7'+
    '&forecast_days=7&timeformat=unixtime&timezone=GMT&hourly=precipitation_probability%2Crain%2Cshowers&precipitation_unit=mm')
  assert.ok(options.signal instanceof AbortSignal)
  assert.deepEqual(options,{signal:options.signal,redirect:'error',credentials:'omit',
    referrerPolicy:'no-referrer',cache:'no-store',headers:{Accept:'application/json'}})
  assert.equal(calls[0].length,2)
  assert.equal(report.summary,seen)
  assert.match(report.credit,/Open-Meteo/)
  assert.deepEqual(report.results,targets.map(at=>({at,mm:2,peak:60,decision:'skip'})))
  assert.doesNotMatch(JSON.stringify(report),/12\.3456|45\.6789|hourly/)
  for(const x of [run,report,report.results,...report.results,seen,seen.targets,seen.policy])
    assert.ok(Object.isFrozen(x))
  assert.deepEqual(await run.request(seen,draft,consent),blocked('closed'))
  assert.equal(calls.length,1)
  arrive()
  assert.deepEqual(run.reserve(report,draft,targets,proof(run)),{decision:'reserved',from,until,count:4,targets})
  assert.deepEqual(run.reserve(report,draft,targets,proof(run)),blocked('closed'))
  const again=open()
  const fresh=await again.request(again.summary,draft,consent)
  assert.equal(calls.length,1,'overlap should skip the second forecast')
  assert.deepEqual(fresh,blocked('replay'))
  assert.deepEqual(again.reserve(fresh,draft,targets,proof(again)),blocked('closed'))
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
  const all=await longer.request(longer.summary,draft,consent)
  assert.deepEqual(all.results.map(x=>x.decision),['skip','clear'])
  const run=open({hours:undefined,localUntil,get:wet})
  const {pause,rows}=require('../tools/advice.cjs').preflight(draft,from,localUntil)
  assert.equal(pause.until,end)
  assert.equal(run.summary.localUntil,pause.localUntil)
  assert.equal(run.summary.until,pause.until)
  assert.equal(run.summary.following,pause.next.utc)
  assert.equal(run.summary.following,following)
  assert.deepEqual(run.summary.targets,rows.map(x=>x.utc))
  const report=await run.request(run.summary,draft,consent)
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
  const fresh=await again.request(again.summary,draft,consent)
  assert.deepEqual(fresh,blocked('replay'))
  assert.deepEqual(again.reserve(fresh,draft,[first],evidence(again)),blocked('closed'))
})

test('an exact Cyclic end must match native expiry and the next unaffected start',async t=>{
  const {open,proof,draft,arrive}=session(t,cyclic('hours'))
  const end=from+2*hour, next=from+hour, following=next+3*hour
  for(const [delta,shift,expected] of [[1,0,'window'],[0,1,'program'],[0,0,null]]){
    const run=open({hours:undefined,localUntil:'2027-01-01T08:00'})
    assert.equal(run.summary.following,following)
    const report=await run.request(run.summary,draft,consent)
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
  for (const options of [{get:undefined},{readStored:readIndicator,current(){}},
    {readIndicator:undefined,readStored:readIndicator,current(){}},
    {latitude:91},{longitude:-181},{latitude:'1'},{hours:2},{hours:'2027-01-01T12:00'},
    {from:from-20000},{from:from+3*hour},{from:from+45*minute},
    {draft:draft.replace('true','false')},{draft:draft.replace(/0[67]:[0-9]{2}/g,'18:00')}])
    assert.throws(()=>open(options))
  for(const args of [(s)=>[s,draft,false],(s)=>[s,draft,1],(s)=>[s,draft+' ',consent],
    (s)=>[{...s},draft,consent]]){
    const run=open()
    assert.deepEqual(await run.request(...args(run.summary)),blocked('consent'))
    assert.deepEqual(await run.request(run.summary,draft,consent),blocked('closed'))
  }
  assert.equal(calls.length,0)
})

test('every affected start needs consent, a threshold match and fresh weather',async t=>{
  const {open,proof,draft,arrive}=session(t)
  for(const [config,expected] of [[{wetHour:8},'threshold'],[{count:14},'forecast']]){
    const run=open({get:()=>response(config)})
    const result=await run.request(run.summary,draft,consent)
    assert.deepEqual(result.results.map(x=>x.decision),['skip','skip','skip',expected==='threshold'?'clear':'review'])
    arrive()
    assert.deepEqual(run.reserve(result,draft,targets,proof(run)),blocked(expected))
  }
  const run=open()
  const review=await run.request(run.summary,draft,consent)
  assert.deepEqual(run.reserve(review,draft,targets.slice(0,3),proof(run)),blocked('targets'))
})

test('a later Cyclic hours start needs a refresh and Cyclic days needs its own following occurrence',async t=>{
  for (const unit of ['hours','days']) {
    const {open,proof,draft,arrive}=session(t,cyclic(unit))
    const run=open(),review=await run.request(run.summary,draft,consent)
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
  const other=open(),old=await other.request(other.summary,draft,consent)
  arrive()
  for (const edit of ['clone','draft','other','timer','cancel','unknown']){
    const run=open(),result=await run.request(run.summary,draft,consent)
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
    const run=open(),report=await run.request(run.summary,draft,consent),native=proof(run)
    native[field]-=1000
    assert.deepEqual(run.reserve(report,draft,targets,native),blocked('stale'))
  }
})

test('a concurrent request cannot duplicate a download, cancellation interrupts even an uncooperative transport',async t=>{
  const {open,draft,proof}=session(t)
  let calls=0,signal
  const run=open({get:(_,options)=>{calls++;signal=options.signal;return new Promise(()=>{})}})
  const pending=run.request(run.summary,draft,consent)
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(await run.request(run.summary,draft,consent),blocked('closed'))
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
    const result=await run.request(run.summary,draft,consent)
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
    const seen=await run.request(run.summary,draft,consent)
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
    const report=await run.request(run.summary,draft,consent)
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
  const report=await run.request(summary,draft,consent)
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
  const seen=await run.request(run.summary,draft,consent)
  assert.equal(seen.received,from-6000)
  Object.assign(now,{at:from,tick:28000})
  const native={...proof(run),tick:26501}
  assert.deepEqual(run.reserve(seen,draft,targets,native),blocked('stale'))
  assert.deepEqual(run.observe(),blocked('closed'))
})

test('uncertainty from the forecast, controller and disk checks follows the entire comparison',async t=>{
  for (const lead of ['storage','native','forecast','release','accumulated','early']){
    const {open,proof,draft,arrive,now}=session(t)
    // Distort only the second reservation clock sample. Counting from the
    // start of a forecast would move this into an earlier phase on a new read.
    let spending=false,reading=0
    const run=open({clock:()=>{
      if(spending && ++reading===2 && ['storage','release'].includes(lead)) now.at+=900
      return now
    }})
    if(lead==='forecast') now.tick+=900
    const seen=await run.request(run.summary,draft,consent)
    arrive()
    if(lead==='forecast') now.tick+=900
    const native=proof(run)
    if(lead==='native'||lead==='early') native.tick-=900
    if(lead==='early') now.tick-=900
    if(lead==='forecast') native.tick+=900
    spending=true
    const result=run.reserve(seen,draft,targets,native)
    spending=false
    assert.ok(reading>=2)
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
  const report=await fresh.request(fresh.summary,draft,consent)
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

const {bindRainIndicator}=require('../diagnostics/rain-review.cjs')
const {reader}=require('../homebridge-ui/weekly')
const clear={state:'rain-indicator',indicator:0}
function pending() {
  let resolve
  const result=new Promise(done=>{resolve=done})
  return {result,resolve}
}
function journal(root) {
  const dir=join(root,fs.readdirSync(root).find(n=>n.startsWith('rain-')))
  return {head:join(dir,'head'),marker:join(dir,'pending')}
}

test('each permission must be explicit and current before either service runs',async t=>{
  const {open,draft,calls}=session(t)
  let reads=0
  for(const permission of [undefined,true,1,{},null,{checkTimer:true},{shareArea:true},
    {checkTimer:1,shareArea:true},{checkTimer:true,shareArea:1},{...consent,clear:true},
    Object.create(consent),new Proxy(consent,{}),{get checkTimer(){reads++;return true},shareArea:true}]){
    const r=open({readIndicator(){reads++;return clear}})
    assert.deepEqual(await r.request(r.summary,draft,permission),blocked('consent'))
    assert.deepEqual(await r.request(r.summary,draft,consent),blocked('closed'))
  }
  assert.equal(reads,0)
  assert.equal(calls.length,0)
})

test('every nonzero value vetoes sharing without reserving, inferring days or assuming ownership',async t=>{
  const {open,root,calls,draft}=session(t)
  const {head}=journal(root), initial=fs.readFileSync(head)
  let reads=0
  for(let indicator=1;indicator<=255;indicator++){
    const r=open({readIndicator(){reads++;return {...clear,indicator}}})
    assert.deepEqual(await r.request(r.summary,draft,consent),blocked('possible-pause'))
    assert.deepEqual(r.reserve(null,draft,targets),blocked('closed'))
  }
  assert.equal(reads,255)
  assert.equal(calls.length,0)
  assert.deepEqual(fs.readFileSync(head),initial)
})

test('malformed, unverified, missing and failed checks cannot share an area',async t=>{
  const {open,draft,calls}=session(t)
  let touched=false
  const fail=()=>{throw Error('private')}
  const tries=[undefined,fail,async()=>fail(),...[
    null,undefined,{},0,'0',false,{state:'busy'},{state:'idle',indicator:0},
    {state:'unavailable'},{state:'configuration'},{...clear,days:0},
    {get indicator(){touched=true;return 0},state:'rain-indicator'},
    ...[NaN,Infinity,-1,-0,false,null,'0',256,3.14].map(indicator=>({...clear,indicator}))
  ].map(value=>()=>value)]
  for(const readIndicator of tries){
    const r=open({readIndicator})
    assert.deepEqual(await r.request(r.summary,draft,consent),blocked('indicator'))
  }
  assert.equal(touched,false)
  assert.equal(calls.length,0)
})

test('cancelling the only read ends the session even if the helper ignores cancellation',async t=>{
  const {open,draft,calls}=session(t)
  const result=pending()
  let signal,reads=0
  const r=open({readIndicator(s){reads++;signal=s;return result.result}})
  const waiting=r.request(r.summary,draft,consent)
  assert.deepEqual(await r.request(r.summary,draft,consent),blocked('closed'))
  r.cancel()
  assert.equal(signal.aborted,true)
  assert.deepEqual(await waiting,blocked('closed'))
  result.resolve(clear)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,0)
  assert.equal(reads,1)
})

test('synchronous revocation and a failed reader settle once',async t=>{
  const {open,draft,calls}=session(t)
  const r=open({readIndicator(){r.cancel();throw Error('private')}})
  assert.deepEqual(await r.request(r.summary,draft,consent),blocked('closed'))
  assert.equal(calls.length,0)
})

test('withdrawal during either phase and a lost connection cannot yield an approval',async t=>{
  for(const key of ['checkTimer','shareArea'])for(const stage of ['indicator','forecast']){
    const {open,draft,proof}=session(t)
    const permission={...consent}
    let downloads=0
    const r=open({
      readIndicator(){if(stage==='indicator')permission[key]=false;return clear},
      get(){downloads++;permission[key]=false;return response()}
    })
    const seen=await r.request(r.summary,draft,permission)
    assert.deepEqual(seen,blocked('consent'))
    assert.equal(downloads,stage==='forecast'?1:0)
    assert.deepEqual(r.reserve(seen,draft,targets,proof(r)),blocked('closed'))
  }
})

test('expired or shifted clocks after a read never open the provider',async t=>{
  for(const [wall,tick] of [[10001,10001],[9999,10001],[10001,9999],[-1,1],[100,2300],[50000,50000]]){
    const {open,draft,now,calls}=session(t)
    if(wall===50000){now.at-=60000;now.tick+=60000}
    const r=open({readIndicator(){now.at+=wall;now.tick+=tick;return clear}})
    assert.equal((await r.request(r.summary,draft,consent)).decision,'blocked')
    assert.equal(calls.length,0)
  }
})

test('damaged history and a pending write block the first read and the forecast',async t=>{
  for(const when of ['opening','after'])for(const damage of ['head','pending']){
    const {open,root,draft,calls}=session(t)
    const {head,marker}=journal(root)
    function disturb(){
      if(damage==='head')fs.appendFileSync(head,'!')
      else fs.writeFileSync(marker,'',{flag:'wx',mode:0o600})
    }
    let reads=0
    const r=open({readIndicator(){reads++;disturb();return clear}})
    if(when==='opening')disturb()
    assert.deepEqual(await r.request(r.summary,draft,consent),blocked('history'))
    assert.equal(reads,when==='opening'?0:1)
    assert.equal(calls.length,0)
    assert.ok(damage==='head'?fs.readFileSync(head,'utf8').endsWith('!'):fs.existsSync(marker))
  }
})

test('a competing reservation wins before the read, during the read or during the forecast',async t=>{
  for(const stage of ['first','indicator','forecast','reserve']){
    const {open,draft,proof,arrive}=session(t)
    const first=open()
    const report=await first.request(first.summary,draft,consent)
    arrive()
    let reads=0,downloads=0,winner
    const spend=()=>{winner=first.reserve(report,draft,targets,proof(first))}
    const next=open({
      readIndicator(){reads++;if(stage==='indicator')spend();return clear},
      get(){downloads++;if(stage==='forecast')spend();return response()}
    })
    if(stage==='first')spend()
    const result=await next.request(next.summary,draft,consent)
    if(stage==='reserve'){
      assert.equal(result.results.length,4)
      spend()
      assert.deepEqual(next.reserve(result,draft,targets,proof(next)),blocked('replay'))
    }else assert.deepEqual(result,blocked('replay'))
    assert.equal(winner.decision,'reserved')
    assert.equal(reads,stage==='first'?0:1)
    assert.equal(downloads,['forecast','reserve'].includes(stage)?1:0)
  }
})

test('a zero from the screen never substitutes for native evidence or cancels another pause',async t=>{
  for(const program of [weekly,cyclic('days')]){
    for(const change of [null,'held','window']){
      const {open,draft,proof,arrive,root}=session(t,program)
      const {head}=journal(root), initial=fs.readFileSync(head)
      const r=open()
      const report=await r.request(r.summary,draft,consent)
      assert.ok(report.results.every(x=>x.decision==='skip'))
      arrive()
      const native=proof(r)
      if(change==='held')native.status.rainHold=true
      if(change==='window')delete native.window
      const result=r.reserve(report,draft,r.summary.targets,change?native:clear)
      assert.equal(result.decision,'blocked')
      assert.deepEqual(fs.readFileSync(head),initial)
    }
  }
})

for(const enableControl of [false,true]){
  test('saved UI X '+(enableControl?'manual':'status-only')+' link checks precede a single weather request',async t=>{
    let mono=0
    t.mock.method(performance,'now',()=>mono)
    for(const kind of ['zero','possible','other-link','other-mode','changed','short']){
      const {root,draft,open,calls}=session(t,enableControl?cyclic('days'):weekly)
      const file=join(root,'config.json')
      const saved={name:'Sample Garden',platform:'GalconGarden',enabled:true,enableControl,
        address:'C2:01:02:03:04:05',addressType:'random'}
      const bytes=JSON.stringify({platforms:[saved]})
      fs.writeFileSync(file,bytes,{mode:0o600})
      const actions=[]
      const handlers=reader(file,{allowed:()=>true,probe:async(peer,signal,command)=>{
        actions.push(command)
        mono+=kind==='short'?1799:1800
        if(kind==='changed')fs.writeFileSync(file,bytes+' ')
        return {indicator:kind==='possible'?255:0}
      }})
      const source={...saved}
      if(kind==='other-link')source.address='C2:01:02:03:04:06'
      if(kind==='other-mode')source.enableControl=!enableControl
      const r=open({readIndicator:bindRainIndicator(handlers,source)})
      const result=await r.request(r.summary,draft,consent)
      if(kind==='zero'){
        assert.equal(result.summary,r.summary)
        assert.deepEqual(calls.map(([u])=>u.origin),['https://api.open-meteo.com'])
        assert.doesNotMatch(calls[0][0].href,/C2|Sample|Garden|address|every|days=3/)
      }else{
        assert.deepEqual(result,blocked(kind==='possible'?'possible-pause':'indicator'))
        assert.equal(calls.length,0)
      }
      assert.deepEqual(actions,kind.startsWith('other-')?[]:['rain-status'])
      assert.equal(fs.readFileSync(file,'utf8'),kind==='changed'?bytes+' ':bytes)
      handlers.close()
    }
  })
}

for (const phase of [1,2,3]){
  test('slow history cannot carry a rain check past the deadline at step '+phase,async t=>{
    const {open,draft,now}=session(t)
    now.at=from-2000
    let local=0,downloads=0,heads=0
    function advance(ms){now.at+=ms;now.tick+=ms}
    const run=open({
      readIndicator(){local++;advance(1999);return clear},
      get(){downloads++;return response()}
    })
    const read=fs.readFileSync
    const mock=t.mock.method(fs,'readFileSync',(...args)=>{
      const value=read(...args)
      if(typeof args[0]==='number'&&++heads===phase)advance(phase===1?2001:5)
      return value
    })
    let outcome
    try{outcome=await run.request(run.summary,draft,consent)}
    finally{mock.mock.restore()}
    assert.equal(local,phase===1?0:1)
    assert.equal(downloads,phase===3?1:0)
    assert.deepEqual(outcome,blocked(phase===1?'window':'late'))
  })
}
