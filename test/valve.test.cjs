'use strict'
const assert = require('node:assert/strict')
const {test} = require('node:test')
const {join} = require('node:path')
const {pathToFileURL} = require('node:url')
const {existsSync} = require('node:fs')
const {exercise} = require('./smoke.cjs')
const {Valve} = require('../valve')
test('Homebridge API and HAP handlers', async () => {
  const root = process.env.HOMEBRIDGE_ROOT || '/usr/local/lib/node_modules/homebridge'
  const file = ['dist/api.js','lib/api.js'].map(f => join(root,f)).find(existsSync)
  assert.ok(file, 'Set HOMEBRIDGE_ROOT to an installed Homebridge package')
  const { HomebridgeAPI } = await import(pathToFileURL(file))
  const api = new HomebridgeAPI()
  const tests = await exercise(HomebridgeAPI)
  assert.equal(tests.length,20)
  console.log(api.serverVersion,tests.join(', '))
})
function fixture() {
  let seq=0
  const sent=[],samples=[]
  const io={localCountdown:true,confirmsManualLimit:()=>true,async sample(){
    return {verified:true,mode:'idle',sequence:++seq,at:1000,seconds:0,active:false}
  },async request(op){sent.push(op)}}
  return {v:new Valve(io,60,x => samples.push(x),() => 1000,50),sent,io,samples}
}
test('duration and activation validation',async()=>{
  const {v,sent}=fixture()
  for (const value of [0,-1,1,59,119,299,301,3600,3601,0.5,NaN,'60',true,null]) assert.throws(()=>v.setDuration(value))
  for (const value of [2,-1,'1',true,null]) await assert.rejects(v.setActive(value))
  assert.equal(sent.length,0)
})
test('the default five-minute cap holds in config and at the last step before sending',async()=>{
  const {v,sent}=fixture()
  assert.equal(require('../config.schema.json').schema.properties.duration.maximum,10800)
  v.setDuration(300)
  assert.equal(v.duration,300)
  assert.throws(()=>v.setDuration(301))
  v.duration=301
  await assert.rejects(v.setActive(1),/invalid/)
  assert.deepEqual(sent,[])
})
test('a failed or stale observation cannot enable watering',async()=>{
  for (const change of [{verified:false},{seconds:7},{mode:'maybe'},{active:true},{at:1001},{at:999},{sequence:-1}]){
    const {v,io,sent}=fixture()
    const original=io.sample
    io.sample=async()=>({...await original(),...change})
    await assert.rejects(v.setActive(1))
    assert.equal(sent.length,0)
  }
})
test('controller-local expiry is required for starting',async()=>{
  const {v,sent,io}=fixture()
  io.localCountdown=false
  await assert.rejects(v.setActive(1))
  assert.equal(sent.length,0)
})
test('unconfirmed start is a fault and never retried',async()=>{
  const {v,sent,samples}=fixture()
  await assert.rejects(v.setActive(1))
  assert.equal(sent.length,1)
  assert.equal(samples.at(-1),null)
})
test('an unreadable command reply leaves Start and Stop uncertain with no replay',async()=>{
  for(const active of [1,0]){
    const {v,io,sent,samples}=fixture()
    let n=0
    io.followManual=true
    io.sample=async()=>{
      if(++n!==1)throw Error('status-format')
      return {verified:true,sequence:n,at:1000,active:!active,
        mode:active?'idle':'manual',seconds:active?0:9}
    }
    try{
      await assert.rejects(v.setActive(active),/unknown/)
      assert.equal(n,2)
      assert.deepEqual(sent,[active?{action:'start',seconds:60}:{action:'stop'}])
      assert.equal(v.snapshot(),null)
      assert.equal(samples.at(-1),null)
      assert.equal(v.watcher,undefined)
    }finally{v.close()}
  }
})
test('a delivery margin can only shorten the display window and leaves the original sample intact',async()=>{
  let now=0
  const io={async sample(){
    now=600
    return {verified:true,sequence:1,at:now,deliveryAgeMs:200,active:true,mode:'manual',seconds:2}
  }}
  const v=new Valve(io,60,()=>{},()=>now)
  try{
    await v.read()
    const evidence=v.latest
    for (const margin of [-1,NaN,Infinity,'750',null])assert.equal(v.snapshot(margin),null)
    now+=1049
    assert.equal(v.snapshot(750).seconds,1)
    now++
    assert.equal(v.snapshot(750),null)
    assert.equal(v.snapshot().seconds,1)
    now+=750
    assert.equal(v.snapshot(),null)
    assert.equal(v.latest,evidence)
    assert.equal(v.latest.seconds,2)
  }finally{v.close()}
})
test('a host tick between validation and publication cannot renew or freeze the timer',async()=>{
  for(const [seconds,age,expected] of [[1,999,null],[0,2999,null],[60,999,59],[60,2999,null],[0,2998,0]]){
    let now=0
    const events=[]
    const io={homeSession:true,async sample(){
      now+=1450+age
      return {verified:true,sequence:1,at:now,deliveryAgeMs:age,
        active:seconds>0,mode:seconds?'manual':'idle',seconds}
    }}
    const v=new Valve(io,60,x=>events.push(x),()=>now)
    const observe=v.observe.bind(v)
    v.observe=signal=>{
      const result=observe(signal)
      result.then(()=>{now++},()=>{})
      return result
    }
    try{
      const read=v.read()
      if(expected===null)await assert.rejects(read)
      else assert.equal((await read).seconds,expected)
      assert.deepEqual(events.map(x=>x?.seconds??null),[expected])
      assert.equal(v.snapshot()?.seconds??null,expected)
      if(expected===null)assert.equal(v.displayIdle(),null)
      if(seconds)assert.ok(v.manualVeto>now)
    }finally{v.close()}
  }
})
test('expiry after the preflight blocks dispatch, even when the exchange met its deadline',async()=>{
  for(const value of [0,1]){
    let now=0
    const commands=[]
    const io={localCountdown:true,confirmsManualLimit:()=>true,async request(op){commands.push(op)},async sample(){
      now=value?2999:999
      return {verified:true,sequence:1,at:now,deliveryAgeMs:now,
        active:!value,mode:value?'idle':'manual',seconds:value?0:1}
    }}
    const v=new Valve(io,60,()=>{},()=>now,8500)
    const observe=v.observe.bind(v)
    v.observe=signal=>{
      const result=observe(signal)
      result.then(()=>{now++},()=>{})
      return result
    }
    try{
      await assert.rejects(v.setActive(value))
      assert.deepEqual(commands,[])
      assert.equal(v.snapshot(),null)
    }finally{v.close()}
  }
})
test('timeout aborts and ignores late samples',async()=>{
  const {v,io,sent}=fixture()
  const original=io.sample
  let finish
  io.sample=()=>new Promise(resolve=>{finish=()=>resolve(original())})
  await assert.rejects(v.setActive(1))
  finish()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(sent.length,0)
  assert.equal(v.snapshot(),null)
})
test('the total operation deadline survives a delayed timeout callback',async()=>{
  for(const phase of ['read','start','stop','ack','readback','just inside']){
    const {v,io,sent,samples}=fixture()
    let now=500,seq=0,live=phase==='stop'
    v.clock=()=>now
    v.limit=8500
    io.sample=async()=>{
      // Advance the clock without letting a setTimeout callback run.
      now+=phase==='just inside'?8499:phase==='ack'||phase==='readback'?
        (seq?4500:4000):8500
      return {verified:true,sequence:++seq,at:now,mode:live?'manual':'idle',active:live,seconds:live?60:0}
    }
    io.request=async op=>{
      sent.push(op.action)
      live=op.action==='start'
      if(phase==='ack')now+=4500
    }
    try{
      const result=phase==='read'||phase==='just inside'?v.read():v.setActive(Number(phase!=='stop'))
      const joined=v.read()
      if(phase==='just inside'){
        assert.equal((await result).mode,'idle')
        assert.equal((await joined).mode,'idle')
        continue
      }
      const outcomes=await Promise.allSettled([result,joined])
      assert.ok(outcomes.every(r=>r.status==='rejected'),phase)
      assert.deepEqual(samples,[null])
      assert.equal(v.snapshot(),null)
      assert.deepEqual(sent,phase==='ack'||phase==='readback'?['start']:[])
      assert.equal(seq,phase==='readback'?2:1)
    }finally{v.close()}
  }
})
test('simultaneous reads merge and conflicting writes fail',async()=>{
  const {v}=fixture()
  const a=v.read(), b=v.read()
  assert.equal(a,b)
  await assert.rejects(v.setActive(1),/busy/)
  await a
  v.close()
  await assert.rejects(v.read())
})
test('a command comparison or a quiet subscription is never proof of valve state',async()=>{
  // Only redacted measurements. A matching echo would still not prove flow.
  for(const evidence of [
    { size:7, matches_two_minutes:false },
    { size:7, matches_two_minutes:true },
    { sample_size:7, sample_zero:true, notifications:0, restored:true },
    { verified:false, possibleManual:true, possibleSeconds:116 }
  ]) {
    const {v,io,sent,samples}=fixture()
    io.sample=async()=>evidence
    await assert.rejects(v.read(),/unknown/)
    await assert.rejects(v.setActive(1),/unknown/)
    await assert.rejects(v.setActive(0),/unknown/)
    assert.deepEqual(sent,[])
    assert.deepEqual(samples,[null,null,null])
  }
})
test('a lost stop response leaves the state unknown until a fresh reading',async()=>{
  const {v,io,sent,samples}=fixture()
  const idle=io.sample
  let running=true
  io.sample=async()=>{
    const x=await idle()
    return running?{...x,active:true,mode:'manual',seconds:45}:x
  }
  io.request=async op=>{
    sent.push(op)
    throw new Error('lost after stop')
  }
  await assert.rejects(v.setActive(0),/unknown/)
  assert.equal(v.snapshot(),null)
  assert.equal(samples.at(-1),null)
  assert.equal((await v.read()).active,true)
  running=false
  v.clock=()=>5000
  io.sample=async()=>({...await idle(),at:5000})
  assert.deepEqual(await v.read(),{ active:false, seconds:0, mode:'idle' })
  assert.deepEqual(sent,[{action:'stop'}])
})
test('a fresh transport sequence cannot make a frozen 1:56 into a live reading',async()=>{
  const {v,io,sent}=fixture()
  const frames=[[97,116],[7068,116],[15112,116],[22112,109],[30112,0]]
  let i=0
  v.clock=()=>frames[i][0]
  io.sample=async()=>({verified:true,sequence:i,at:frames[i][0],seconds:frames[i][1],
    mode:frames[i][1]?'manual':'idle',active:Boolean(frames[i][1])})
  assert.equal((await v.read()).seconds,116)
  for(i=1;i<=2;i++){
    await assert.rejects(v.read(),/unknown/)
    assert.equal(v.snapshot(),null)
  }
  assert.equal((await v.read()).seconds,109)
  i++
  assert.equal((await v.read()).active,false)
  assert.deepEqual(sent,[])
})
function clockedManual(){
  const {v,sent,io,samples}=fixture()
  let now=0,seconds=60,sequence=0
  v.clock=()=>now
  io.ready=true
  io.sample=async()=>({verified:true,sequence:++sequence,at:now,seconds,
    mode:seconds?'manual':'idle',active:seconds>0})
  io.request=async op=>{sent.push(op.action);seconds=op.seconds||0}
  const at=(ms,left)=>{now=ms;seconds=left;return v}
  return {at,v,sent,samples}
}
test('a stationary or rising manual value between plausible finish estimates is unavailable',async()=>{
  for(const [when,left] of [[13500,47],[13500,49],[15500,47]]){
    const {v,at,sent,samples}=clockedManual()
    await v.readForHome()
    await at(10500,47).readForHome()
    // Both ends fit within 2.5 s of the first. No progress in 3–5 s.
    await assert.rejects(at(when,left).readForHome(),/unknown/)
    assert.equal(v.snapshot(),null)
    assert.equal(samples.at(-1),null)
    assert.equal((await at(19000,41).readForHome()).seconds,41)
    assert.deepEqual(sent,[])
    v.close()
  }
})
test('a quick duplicate cannot restart the progress clock or make an existing Stop less available',async()=>{
  const {v,at,sent}=clockedManual()
  await v.read()
  await at(10500,47).read()
  await at(11600,47).setActive(1)
  await at(12900,47).setActive(1)
  await assert.rejects(at(13500,47).setActive(1),/unknown/)
  assert.deepEqual(sent,[])
  assert.equal((await v.setActive(0)).mode,'idle')
  assert.deepEqual(sent,['stop'])
  v.close()
})
test('decreasing seconds remain valid when the first end estimate is between two later estimates',async()=>{
  const {v,at,sent}=clockedManual()
  await v.read()
  await at(10000,48).read()
  assert.equal((await at(14000,47).read()).seconds,47)
  assert.equal((await v.setActive(0)).mode,'idle')
  assert.deepEqual(sent,['stop'])
  v.close()
})
test('a corroborated shorter run replaces the old estimate but cannot cancel a local Start guard',async()=>{
  for(const local of [false,true]){
    const {v,at,sent}=clockedManual()
    v.setDuration(300)
    if(local)await at(0,0).setActive(1)
    else await at(0,300).read()
    await assert.rejects(at(10000,20).read(),/unknown/)
    assert.equal((await at(13000,17).read()).seconds,17)
    assert.deepEqual(sent,local?['start']:[])
    const tap=at(70000,0).setActive(1)
    if(local)await assert.rejects(tap,e=>e.message==='busy'&&e.unsent===true)
    else assert.equal((await tap).seconds,300)
    assert.deepEqual(sent,['start'])
    v.close()
  }
})
test('a discarded countdown still blocks direct and joined Start across the last possible expiry',async()=>{
  for(const joined of [false,true]){
    const {v,at,sent}=clockedManual()
    await v.read()
    await at(10000,48).read()
    await assert.rejects(at(13000,49).readForHome(),/unknown/)
    at(60500,0)
    const read=joined&&v.readForHome()
    await assert.rejects(v.setActive(1),e=>e.message==='busy'&&e.unsent===true)
    if(read)assert.equal((await read).mode,'idle')
    assert.deepEqual(sent,[])
    // An independent, later request following confirmed idle still works.
    assert.equal((await at(61100,0).setActive(1)).seconds,60)
    assert.equal((await at(61600,60).setActive(0)).seconds,0)
    assert.deepEqual(sent,['start','stop'])
    v.close()
  }
})
test('continually identical active readings fail even when polled quickly',async()=>{
  const {v,io,sent}=fixture()
  let ms=1,seq=0
  v.clock=()=>ms
  io.sample=async()=>({verified:true,sequence:++seq,at:ms,seconds:60,mode:'manual',active:true})
  await v.read()
  for (ms=501;ms<=2501;ms+=500) await v.setActive(1)
  await assert.rejects(v.setActive(1),/unknown/)
  assert.deepEqual(sent,[])
})
for(const path of ['direct','joined read','failed refresh']){
  test('a duplicate Start crossing expiry cannot start another countdown · '+path,async()=>{
    const {v,io,sent,samples}=fixture()
    let now=100,until=0,sequence=0,delay=0,drop=false
    v.clock=()=>now
    v.limit=8500
    io.ready=io.homeSession=io.followManual=true
    io.sample=async()=>{
      if(drop)throw Error('link-transient')
      now+=delay
      delay=0
      const seconds=Math.max(0,Math.ceil((until-now)/1000))
      return {verified:true,at:now,sequence:++sequence,active:seconds>0,seconds,mode:seconds?'manual':'idle'}
    }
    io.request=async op=>{
      sent.push(op.action)
      until=op.action==='start'?now+op.seconds*1000:now
    }
    try{
      await v.setActive(1)
      now=path==='direct'?59200:56000
      if(path==='failed refresh'){
        drop=true
        await assert.rejects(v.read(),/unknown/)
        drop=false
      }else await v.read()
      now=59200
      assert.equal(until-now,900)
      assert.equal(v.snapshot()?.seconds,path==='direct'?1:undefined)
      delay=1100
      const read=path==='joined read'&&v.readForHome()
      const start=v.setActive(1)
      await assert.rejects(start,e=>e.message==='busy'&&e.unsent===true)
      if(read)assert.deepEqual(await read,{active:false,mode:'idle',seconds:0})
      assert.deepEqual(sent,['start'])
      assert.deepEqual(samples.at(-1),{active:false,mode:'idle',seconds:0})
      assert.equal(v.watchUntil,undefined)
      // The next deliberate tap still needs a fresh preflight and readback.
      const previous=sequence
      assert.equal((await v.setActive(1)).seconds,60)
      assert.equal(sequence,previous+2)
      assert.equal((await v.setActive(0)).mode,'idle')
      assert.deepEqual(sent,['start','start','stop'])
    }finally{v.close()}
  })
}
test('stop can cancel a start before it reaches the adapter',async()=>{
  const {v,sent}=fixture()
  const start=v.setActive(1)
  const stop=v.setActive(0)
  assert.equal(v.setActive(0),stop)
  assert.throws(()=>v.setDuration(2),/busy/)
  await assert.rejects(start,/busy/)
  assert.equal((await stop).active,false)
  assert.deepEqual(sent,[])
})
test('stop waits for an outstanding status query, checks again, and protects programs',async()=>{
  for(const protection of [true,false]){
    const {v,io,sent}=fixture()
    const idle=io.sample
    let calls=0
    io.sample=async()=>{
      const x=await idle()
      calls++
      return sent.length?x:{...x,active:true,seconds:25,mode:protection && calls>1?'program':'manual'}
    }
    const poll=v.read()
    const stop=v.setActive(0)
    assert.equal(v.setActive(0),stop)
    assert.equal((await poll).active,true)
    if(protection){
      await assert.rejects(stop,/busy/)
      assert.equal(calls,2)
      assert.deepEqual(sent,[])
    } else {
      assert.equal((await stop).active,false)
      assert.equal(calls,3)
      assert.deepEqual(sent,[{action:'stop'}])
    }
  }
})
test('stop during an in-flight start survives a lost start reply without duplicating either command',async()=>{
  const {v,io,sent}=fixture()
  const idle=io.sample
  let release,started
  const sentStart=new Promise(r=>{started=r})
  io.sample=async()=>{
    const x=await idle()
    return sent.length===1?{...x,active:true,mode:'manual',seconds:60}:x
  }
  io.request=async op=>{
    sent.push(op)
    if(op.action==='start'){
      started()
      await new Promise(r=>{release=r})
      throw Error('no reply')
    }
  }
  const go=v.setActive(1)
  await sentStart
  const stop=v.setActive(0)
  assert.equal(v.setActive(0),stop)
  await assert.rejects(v.setActive(1),/busy/)
  release()
  await assert.rejects(go,/unknown/)
  assert.equal((await stop).active,false)
  assert.deepEqual(sent,[{action:'start',seconds:60},{action:'stop'}])
})
test('stop cannot report success after an unresolved timeout or shutdown',async()=>{
  for(const closing of [false,true]){
    const {v,io,sent}=fixture()
    let release,started
    const sentStart=new Promise(r=>{started=r})
    io.request=async op=>{
      sent.push(op)
      started()
      await new Promise(r=>{release=r})
    }
    const go=v.setActive(1)
    await sentStart
    const stop=v.setActive(0)
    if(closing)v.close()
    await Promise.all([assert.rejects(go,/unknown/),assert.rejects(stop,/unknown/)])
    release()
    await new Promise(r=>setImmediate(r))
    assert.equal(v.snapshot(),null)
    assert.deepEqual(sent,[{action:'start',seconds:60}])
  }
})
test('only a confirmed start arms refreshes and an independent stop cancels them',async()=>{
  const {v,io,sent}=fixture()
  const original=io.sample
  io.followManual=true
  io.sample=async()=>{
    const x=await original()
    return sent.length===1?{...x,active:true,mode:'manual',seconds:59}:x
  }
  await v.read()
  assert.equal(v.watcher,undefined)
  await v.setActive(1)
  assert.ok(v.watcher)
  assert.equal(v.watcher.hasRef(),false)
  await v.setActive(0)
  assert.equal(v.watcher,undefined)
  assert.equal(v.watchUntil,undefined)
  assert.deepEqual(sent,[{action:'start',seconds:60},{action:'stop'}])
  v.close()
})
test('an ambiguous reading at expiry faults, then a single status refresh may prove idle',async()=>{
  for (const failure of ['unknown-state','status-format','att-denied','transport','link-transient']){
    const {v,io,sent,samples}=fixture()
    io.followManual=true
    let t=53000,n=0
    v.clock=()=>t
    v.watchUntil=67500
    v.latest={active:true,seconds:9,mode:'manual',at:52941}
    v.deadline=61941
    io.sample=async()=>{
      if(++n===1)throw Error(failure)
      return {active:false,verified:true,seconds:0,mode:'idle',sequence:2,at:t}
    }
    t=61430
    await assert.rejects(v.read(),/unknown/)
    assert.equal(samples.at(-1),null)
    assert.equal(v.snapshot(),null)
    if(failure==='att-denied'||failure==='transport'){
      assert.equal(v.watcher,undefined)
      assert.equal(n,1)
    }else{
      assert.ok(v.watcher)
      const pending=v.watcher
      const resolve=pending._onTimeout
      clearTimeout(pending)
      t=66201
      resolve()
      await v.pending.result
      assert.equal(v.snapshot().active,false)
      assert.equal(v.watcher,undefined)
      assert.equal(n,2)
    }
    assert.deepEqual(sent,[])
    v.close()
  }
})
test('two unreadable statuses at expiry stay unknown without another check or command',async()=>{
  const {v,io,samples,sent}=fixture()
  let now=61430,count=0
  v.clock=()=>now
  v.watchUntil=67500
  v.latest={active:true,seconds:9,mode:'manual',at:52941}
  v.deadline=61941
  io.followManual=true
  io.sample=async()=>{count++;throw Error('status-format')}
  try {
    await assert.rejects(v.read(),/unknown/)
    const pending=v.watcher
    assert.ok(pending)
    const fire=pending._onTimeout
    clearTimeout(pending)
    now+=1900
    fire()
    await assert.rejects(v.pending.result,/unknown/)
    assert.deepEqual(samples,[null,null])
    assert.equal(v.snapshot(),null)
    assert.equal(v.watcher,undefined)
    assert.equal(count,2)
    assert.deepEqual(sent,[])
  }finally{v.close()}
})
test('an expiry retry that confirms the same active countdown keeps its original final check',async()=>{
  for(const recovery of ['timer','Home']){
    const {v,io,sent,samples}=fixture()
    let now=45000,n=0
    const until=61500
    v.clock=()=>now
    io.followManual=true
    v.watchUntil=until
    io.sample=async()=>{
      if(++n===2)throw Error('link-transient')
      const seconds=n===1?11:n===3?2:0
      return {verified:true,sequence:n,at:now,active:seconds>0,mode:seconds?'manual':'idle',seconds}
    }
    function fire(){
      const callback=v.watcher._onTimeout
      clearTimeout(v.watcher)
      callback()
      return v.pending.result
    }
    try{
      await v.read()
      now=52000
      await assert.rejects(fire(),/unknown/)
      assert.equal(samples.at(-1),null)
      now=53900
      await (recovery==='timer'?fire():v.readForHome())
      assert.equal(v.snapshot().seconds,2)
      assert.equal(v.watchUntil,until)
      assert.ok(v.watcher)
      now=57200
      await fire()
      assert.equal(samples.at(-1).mode,'idle')
      assert.equal(v.watcher,undefined)
      assert.equal(v.watchUntil,undefined)
      assert.equal(n,4)
      assert.deepEqual(sent,[])
    }finally{v.close()}
  }
})
test('expiry recovery cannot adopt a different manual countdown',async()=>{
  const {v,io,sent}=fixture()
  let now=52000
  v.clock=()=>now
  io.followManual=true
  v.watchUntil=61500
  v.deadline=56000
  v.latest={active:true,seconds:11,mode:'manual',at:45000}
  io.sample=async()=>({verified:true,active:true,mode:'manual',seconds:now===52000?50:46,
    sequence:now,at:now})
  try{
    await assert.rejects(v.read(),/unknown/)
    now=56000
    assert.equal((await v.read()).seconds,46)
    assert.equal(v.watcher,undefined)
    assert.equal(v.watchUntil,undefined)
    assert.deepEqual(sent,[])
  }finally{v.close()}
})
test('a second unknown expiry sample never becomes a zero or another retry',async()=>{
  const {v,io,sent}=fixture()
  io.followManual=true
  v.watchUntil=67700
  v.latest={active:true,seconds:9,mode:'manual',at:52941}
  v.clock=()=>61430
  io.sample=async()=>{throw Error('unknown-state')}
  await assert.rejects(v.read())
  const attempt=v.watcher._onTimeout
  clearTimeout(v.watcher)
  attempt()
  await assert.rejects(v.pending.result)
  assert.equal(v.snapshot(),null)
  assert.equal(v.watcher,undefined)
  assert.deepEqual(sent,[])
  v.close()
})
test('only a live Home session keeps idle status current within one fixed window',async()=>{
  const {v,io,sent}=fixture()
  let now=1000,sequence=0
  io.ready=true
  io.homeSession=true
  io.holdUntil=now+120000
  v.clock=()=>now
  io.sample=async()=>({verified:true,mode:'idle',sequence:++sequence,at:now,seconds:0,active:false})
  try {
    await v.read()
    assert.equal(v.watcher?._idleTimeout,9500)
    const first=v.watcher
    clearTimeout(first)
    now+=9500
    first._onTimeout?.()
    await v.read()
    assert.equal(sequence,2)
    assert.ok(v.watcher)
    now=io.holdUntil-8000
    await v.read()
    assert.equal(v.watcher,undefined)
    now+=10000
    await v.read()
    assert.equal(v.watcher,undefined)
    assert.deepEqual(sent,[])
  } finally {v.close()}
})
test('an idle refresh cannot reopen a dropped link or run after closure',async()=>{
  for(const drop of ['expired','drop','close','pending']){
    const {v,io,sent}=fixture()
    let n=0
    const sample=io.sample
    io.sample=async()=>{n++;return sample()}
    Object.assign(io,{ready:true,homeSession:true,holdUntil:109000})
    await v.read()
    const task=v.watcher?._onTimeout
    assert.equal(typeof task,'function')
    clearTimeout(v.watcher)
    v.clock=()=>12000
    if(drop==='expired')v.clock=()=>111111
    if(drop==='drop')io.ready=false
    if(drop==='close')v.close()
    if(drop==='pending')v.stopWaiting=Promise.resolve()
    task()
    await new Promise(done=>setImmediate(done))
    assert.equal(n,1)
    assert.deepEqual(sent,[])
    v.close()
  }
})
