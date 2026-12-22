'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {createRainWindow} = require('../diagnostics/rain-window.cjs')
const Rain = require('../demo/rain')

const hour = 3600000, minute = 60000, day = 24*hour
const dawn = Date.UTC(2027,0,1,6)
const weekly = () => ({mode:'weekly', zone:'UTC', minutes:10,
  plan:{days:[0,1,2,3,4,5,6], starts:['07:00',null,null,null]}})

// Private in-memory fixtures only. No current decoder supplies this evidence.
function weather(received, wetHours=[2], length=24) {
  const time = Array.from({length}, (_,i) => (Math.floor(received/hour)+1+i)*3600)
  const hourly = {time, rain:time.map((_,i)=>wetHours.includes(i+1) ? 2 : 0),
    showers:time.map(()=>0), precipitation_probability:time.map(()=>60)}
  return Rain.encodeForecast({received, payload:{hourly,utc_offset_seconds:0,
    hourly_units:{time:'unixtime', rain:'mm', showers:'mm', precipitation_probability:'%'}}})
}
function fixture({program=weekly(), from=dawn, hours=6, targets=[from+hour],
    following=from+day+hour, previousEnd=0, rain=true}={}) {
  const binding = Symbol(), tick = 3*hour, until = from+hours*hour
  const draft = JSON.stringify({version:1,...program,rain:{enabled:rain,minimum:2,chance:60}})
  const approval = {enabled:true,binding,draft,from,until,targets}
  const native = {binding,at:from,tick,verified:true,program,next:targets[0],following,
    status:{synced:true,enabled:true,mode:'idle',seconds:0,rainHold:false},
    window:{from,until,preservesProgram:true,suppressesStarts:true,resumesOffline:true,cancellable:true}}
  const forecast = {binding,source:'provider',text:weather(from),tick}
  const input = {draft,approval,native,forecast}
  const clock = {at:from,tick}
  const check = createRainWindow({binding,clock:()=>({...clock}),previousEnd})
  return {input,clock,check,run:()=>check(input),binding}
}
const blocked = reason => ({decision:'blocked',reason})

test('only an explicit matching local end admits a non-preset window',()=>{
  const {input,run}=fixture({hours:1.25})
  assert.deepEqual(run(),blocked('window'))
  for(const localUntil of [1.25,'2027-01-01T07:14','2027-01-01T07:16','2027-01-01T07:15Z']){
    input.approval.localUntil=localUntil
    assert.deepEqual(run(),blocked('window'))
  }
  input.approval.localUntil='2027-01-01T07:15'
  assert.deepEqual(run(),{decision:'candidate',count:1,until:dawn+75*minute})
})

test('a fixed end is bound to consent even if it lands on an elapsed preset',()=>{
  for(const when of [1,2]){
    const {input,binding,clock}=fixture()
    let reads=0
    input.approval.localUntil='2027-01-01T12:00'
    const check=createRainWindow({binding,previousEnd:0,clock:()=>{
      if(++reads===when)delete input.approval.localUntil
      return clock
    }})
    assert.deepEqual(check(input),blocked('consent'))
    assert.equal(check(input).decision,'candidate')
  }
})

test('the initial clock sample cannot replace an inconsistent end with an elapsed preset',()=>{
  const {input,binding,clock}=fixture()
  input.approval.localUntil='2027-01-01T12:01'
  const check=createRainWindow({binding,previousEnd:0,clock:()=>{
    delete input.approval.localUntil
    return clock
  }})
  assert.equal(check(input).decision,'blocked')
  assert.equal(check(input).decision,'candidate')
})

test('a first-read revocation ends the review before a second callback can undo it',()=>{
  for (const [edit,reason] of [
    [(x,active)=>x.approval.enabled=active,'consent'],
    [(x,active)=>x.approval.localUntil=active?'2027-01-01T12:00':'2027-01-01T12:01','consent'],
    [(x,active)=>x.native.status.rainHold=!active,'changed']
  ]){
    const {input,binding,clock}=fixture()
    input.approval.localUntil='2027-01-01T12:00'
    let calls=0
    const check=createRainWindow({binding,previousEnd:0,clock:()=>{
      edit(input,++calls===2)
      return clock
    }})
    assert.deepEqual(check(input),blocked(reason))
    assert.equal(calls,1)
  }
})

test('a replacement approval accessor cannot execute during validation',()=>{
  for(const when of [1,2]){
    const {input,binding,clock}=fixture()
    let calls=0,reads=0
    const check=createRainWindow({binding,previousEnd:0,clock:()=>{
      if (++reads===when)Object.defineProperty(input,'approval',{get(){calls++;return null}})
      return clock
    }})
    assert.equal(check(input).decision,'blocked')
    assert.equal(calls,0)
  }
})

test('consecutive receipts must agree on elapsed time before a period can be spent',()=>{
  for(const diff of [3900,2502,2501]){
    const {input,run}=fixture()
    input.forecast.text=weather(dawn-2000,[3],26)
    input.forecast.tick-=diff
    input.native.at-=1499
    if(diff>2501){
      assert.deepEqual(run(),blocked('stale'))
      input.forecast.tick+=diff-2501
    }
    assert.equal(run().decision,'candidate')
  }
})

test('alternating clocks cannot reset native or projected weather age during validation',()=>{
  for(const [time,elapsed,decision] of [['07:00',599,'candidate'],['07:00',600,'blocked'],
      ['07:00',900,'blocked'],['08:00',0,'candidate'],['08:00',1,'blocked']]){
    const program=weekly(), target=dawn+(time==='07:00'?1:2)*hour
    program.plan.starts[0]=time
    const {input,clock,binding}=fixture({program,targets:[target],following:target+day})
    input.forecast.text=weather(dawn,[3],26)
    let reads=0
    const check=createRainWindow({binding,previousEnd:0,clock:()=>({
      at:clock.at+900,tick:clock.tick+(++reads===1?0:elapsed)})})
    const result=check(input)
    if(decision==='blocked')assert.deepEqual(result,blocked('stale'))
    else assert.equal(result.decision,decision)
  }
})

test('an eligible window is a one-use candidate, with no claim of a timer action',()=>{
  const {run,input} = fixture()
  const result = run()
  assert.deepEqual(result,{decision:'candidate',count:1,until:dawn+6*hour})
  assert.deepEqual(run(),blocked('replay'))
  input.approval={...input.approval,targets:[dawn+hour]}
  assert.deepEqual(run(),blocked('replay'))
  assert.deepEqual(fixture({previousEnd:result.until}).run(),blocked('replay'))
  assert.equal(fixture({previousEnd:dawn}).run().decision,'candidate')
})

test('advice, a file, or approval for a different plan or binding cannot opt in',()=>{
  assert.deepEqual(fixture({rain:false}).run(),blocked('consent'))
  for (const edit of [
    x=>delete x.approval, x=>x.approval.enabled='true', x=>x.approval.enabled=false,
    x=>x.approval.draft=x.draft.replace('"minimum":2','"minimum":1'),
    x=>x.draft=x.draft.replace('"minimum":2','"minimum":1'),
    x=>x.approval.binding=Symbol(), x=>x.native.binding=Symbol(), x=>x.forecast.binding=Symbol(),
    x=>delete x.forecast.binding, x=>x.forecast.source='import', x=>x.forecast.source='sample',
    x=>x.approval.draft=x.draft=x.draft.replace('"minimum":2','"minimum":1,"minimum":2')
  ]) {
    const {input,run}=fixture()
    edit(input)
    assert.equal(run().decision,'blocked',String(edit))
  }
})

test('reject a matching first start when the rest of the native program or state differs',()=>{
  for (const edit of [
    n=>delete n.verified, n=>delete n.program, n=>n.program.minutes++,
    n=>n.program.plan.days.pop(), n=>n.program.plan.starts[3]='20:00',
    n=>n.program.plan.starts.reverse(), n=>n.program.zone='Europe/London',
    n=>n.program.mode='cyclic', n=>n.program.unknown=1, n=>n.next++, n=>n.following++,
    n=>n.status.synced=false, n=>n.status.enabled=false, n=>n.status.seconds=1,
    n=>n.status.mode='manual', n=>delete n.status.rainHold, n=>n.status.rainHold=true,
    n=>delete n.window, n=>n.window.from++, n=>n.window.until--,
    n=>delete n.window.preservesProgram, n=>n.window.suppressesStarts=false,
    n=>n.window.resumesOffline=false, n=>delete n.window.cancellable
  ]) {
    const {input,run}=fixture()
    edit(input.native)
    assert.equal(run().decision,'blocked',String(edit))
  }
})

test('approval covers exactly the ordered occurrences, including a dry fourth start',()=>{
  const program=weekly()
  program.plan.starts=['06:40','06:50','07:00','07:10']
  const targets=[40,50,60,70].map(n=>dawn+n*minute)
  const following=targets[0]+day
  for (const approved of [[],targets.slice(0,3),targets.slice(1),targets.concat(dawn+2*hour),
    [...targets].reverse(),[targets[0],targets[0],targets[2],targets[3]]]) {
    const {run,input}=fixture({program,targets,following})
    input.approval.targets=approved
    assert.deepEqual(run(),blocked('targets'))
  }
  const {run,input}=fixture({program,targets,following})
  // The shower ending at 08:00 counts for the first three starts only.
  assert.deepEqual(run(),blocked('threshold'))
  input.forecast.text=weather(dawn,[3])
  assert.deepEqual(run(),{decision:'candidate',count:4,until:dawn+6*hour})
})

test('a later Cyclic start cannot silently inherit the first rain decision',()=>{
  const program={mode:'cyclic',zone:'UTC',minutes:10,
    plan:{first:'2027-01-01',at:'07:00',every:3,unit:'hours'}}
  const {input,run}=fixture({program,following:dawn+7*hour})
  input.forecast.text=weather(dawn,[5])
  assert.deepEqual(run(),blocked('targets'))
  input.approval.targets.push(dawn+4*hour)
  assert.deepEqual(run(),blocked('stale'))
  input.native.program.plan.every=4
  assert.deepEqual(run(),blocked('program'))
  const daily={...program,plan:{...program.plan,every:3,unit:'days'}}
  assert.equal(fixture({program:daily,hours:24,following:dawn+3*day+hour}).run().decision,'candidate')
})

test('a later target needs all twelve hours and a fresh forecast through its own start',()=>{
  const program=weekly()
  program.plan.starts[1]='08:00'
  const {input,run}=fixture({program,targets:[dawn+hour,dawn+2*hour]})
  input.forecast.text=weather(dawn,[3],13)
  assert.deepEqual(run(),blocked('forecast'))
  input.forecast.text=weather(dawn,[3])
  input.forecast.tick--
  assert.deepEqual(run(),blocked('stale'))
  input.forecast.tick++
  assert.equal(run().decision,'candidate')
})

test('missing history, clock rollback and delayed revocation cannot create a new candidate',()=>{
  const {input,clock,binding}=fixture()
  assert.throws(()=>createRainWindow({binding,clock:()=>clock}),/history/)
  const check=createRainWindow({binding,clock:()=>clock,previousEnd:0})
  assert.deepEqual(check({...input,approval:null}),blocked('consent'))
  clock.at--
  assert.deepEqual(check(input),blocked('clock'))
  clock.at++
  assert.deepEqual(check(input),blocked('clock'))
  let reads=0
  const revoke=createRainWindow({binding,previousEnd:0,clock:()=>{
    if (++reads===2) input.approval.enabled=false
    return clock
  }})
  assert.deepEqual(revoke(input),blocked('consent'))
})

test('a crossed start is too late even while the status is still fresh',()=>{
  const from=dawn+hour-1
  const {input,clock,binding}=fixture({from,targets:[dawn+hour],following:dawn+day+hour})
  let reads=0
  const check=createRainWindow({binding,previousEnd:0,clock:()=>++reads===1 ? clock :
    {at:clock.at+1,tick:clock.tick+1}})
  assert.deepEqual(check(input),blocked('stale'))
})

test('a start reached on either clock blocks the whole pause, including equality',()=>{
  for (const [gap,wall,ticks] of [[900,80,1050],[1000,996,1000],[990,991,88],[900,10,899.5]]) {
    const from=dawn+hour-gap
    const {input,clock,binding}=fixture({from,targets:[dawn+hour],following:dawn+day+hour})
    let calls=0
    const check=createRainWindow({binding,previousEnd:0,clock:()=>++calls===1 ? clock :
      {at:clock.at+wall,tick:clock.tick+ticks}})
    assert.deepEqual(check(input),blocked('stale'),String([gap,wall,ticks]))
  }
  const {input,clock,binding}=fixture({from:dawn+hour-1000,targets:[dawn+hour],following:dawn+day+hour})
  let calls=0
  const check=createRainWindow({binding,previousEnd:0,clock:()=>({
    at:clock.at+500,tick:clock.tick+(++calls===1?0:501)})})
  assert.deepEqual(check(input),blocked('stale'))
})

test('a superseded forecast, program change or nested decision invalidates the outer check',()=>{
  for (const edit of [x=>x.forecast.text=weather(dawn,[]), x=>x.native.program.minutes++]) {
    const {input,clock,binding}=fixture()
    let reads=0
    const check=createRainWindow({binding,previousEnd:0,clock:()=>{
      if (++reads===2) edit(input)
      return clock
    }})
    assert.deepEqual(check(input),blocked('changed'))
  }
  const {input,clock,binding}=fixture()
  let reads=0, nested
  const check=createRainWindow({binding,previousEnd:0,clock:()=>{
    if (++reads===2) nested=check(input)
    return clock
  }})
  assert.deepEqual(check(input),blocked('replay'))
  assert.equal(nested.decision,'candidate')
})

test('reject malformed, future, expired, and incomplete evidence without consuming the window',()=>{
  for (const edit of [
    x=>x.forecast.text='{', x=>x.forecast.text=weather(dawn+1),
    x=>x.forecast.text=weather(dawn-2*hour-1), x=>x.forecast.tick++,
    x=>x.forecast.text=x.forecast.text.replace('"version":1','"version":1,"version":1'),
    x=>delete x.native.tick, x=>x.native.at++, x=>x.native.tick-=1500,
    x=>x.approval.from++, x=>x.approval.until++, x=>delete x.approval.targets
  ]) {
    const {input,run,check}=fixture()
    const changed={...input,native:{...input.native},approval:{...input.approval},forecast:{...input.forecast}}
    edit(changed)
    assert.equal(check(changed).decision,'blocked',String(edit))
    assert.equal(run().decision,'candidate')
  }
})

test('the full period excludes underway runs, ambiguous expiry, unsupported lengths and DST',()=>{
  for (const time of ['05:59','06:00','11:55','12:00']) {
    const program=weekly()
    program.plan.starts[1]=time
    const {run,input}=fixture({program})
    if (time==='11:55') input.approval.targets.push(dawn+355*minute)
    assert.deepEqual(run(),blocked('window'),time)
  }
  assert.deepEqual(fixture({hours:5}).run(),blocked('window'))
  const program=weekly()
  program.zone='Europe/Berlin'
  program.plan.starts[0]='01:30'
  const from=Date.UTC(2027,2,28,0)
  assert.deepEqual(fixture({program,from,targets:[from+30*minute]}).run(),blocked('window'))
})

test('recheck both clocks at return, including elapsed age, a stale status and a crossed start',()=>{
  const program=weekly()
  program.plan.starts[0]='08:00'
  for (const [ms,ticks] of [[0,1],[1500,1500],[-1,0],[0,-1],[1,2500],[hour*2,hour*2]]) {
    const {input,clock,binding}=fixture({program,targets:[dawn+2*hour],following:dawn+day+2*hour})
    let reads=0
    const check=createRainWindow({binding,previousEnd:0,clock:()=>++reads===1 ? clock :
      {at:clock.at+ms,tick:clock.tick+ticks}})
    assert.equal(check(input).decision,'blocked',[ms,ticks].join('/'))
  }
  const {clock,run}=fixture()
  clock.tick+=1499
  clock.at+=1499
  assert.equal(run().decision,'candidate')
})
