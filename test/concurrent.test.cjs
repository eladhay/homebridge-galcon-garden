'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {join}=require('node:path')
const {pathToFileURL}=require('node:url')
const {existsSync}=require('node:fs')
const {register}=require('../platform')
const tick=()=>new Promise(r=>setImmediate(r))
function latch(){
  let release
  const wait=new Promise(r=>{release=r})
  return {release,wait}
}
// Only these deadline tests advance both monotonic clocks together. Keep
// real timers parked while a simulated worker reply wins the next turn.
function timedPlatform(now,timers=globalThis){
  const file=require.resolve('../platform'),mod={exports:{}}
  const load=require('node:vm').compileFunction(require('node:fs').readFileSync(file,'utf8'),
    ['module','require','performance','setTimeout','clearTimeout'],{filename:file})
  load(mod,require('node:module').createRequire(file),{now},timers.setTimeout,timers.clearTimeout)
  return mod.exports.register
}
async function fixture(extra={},debug,matchedClock=false,info,warning,timers){
  const root=process.env.HOMEBRIDGE_ROOT || '/usr/local/lib/node_modules/homebridge'
  const file=['dist/api.js','lib/api.js'].map(f=>join(root,f)).find(existsSync)
  const {HomebridgeAPI}=await import(pathToFileURL(file))
  const api=new HomebridgeAPI()
  const pause=latch(),warnings=[],writes=[]
  let now=12000,seq=0,running=false,Type,device
  api.on('registerPlatform',(n,T)=>{Type=T})
  api.on('registerPlatformAccessories',ls=>{device=ls[0]})
  const io={identity:'synthetic',limit:8500,ready:true,localCountdown:true,confirmsManualLimit:()=>true,
    async sample() {
      ++seq
      if(seq===1)await pause.wait
      if(this.broken)throw Error('link-transient')
      return {active:running,mode:running?'manual':'idle',sequence:seq,seconds:running?59:0,verified:true,at:now}
    },
    async request(op){
      writes.push(op.action)
      if(op.action==='start')assert.equal(op.seconds,60)
      if(this.uncertain)throw Error('ack')
      running=op.action==='start'
    }}
  Object.assign(io,extra)
  const clock=()=>now
  const start=matchedClock?timedPlatform(clock,timers):register
  start(api,()=>io,clock)
  const p=new Type({error(){throw Error('setup')},warn(m){warnings.push(m);return warning?.(m)},debug,info},{name:'Garden'},api)
  api.emit('didFinishLaunching')
  const ch=k=>device.getService(api.hap.Service.Valve).getCharacteristic(api.hap.Characteristic[k])
  // Capture the actual HAP notification filter in memory. No listener,
  // network, persisted pairing, phone or Bluetooth is involved.
  function notifications(){
    const hap=device._associatedHAPAccessory
    const events=[]
    const keys=['Active','InUse','RemainingDuration','StatusFault']
    assert.ok(!hap._server)
    hap.aid=2
    keys.forEach((key,index)=>{ch(key).iid=index+1})
    hap._server={sendEventNotifications(aid,iid,value){
      assert.equal(aid,2)
      events.push([keys[iid-1],value])
    }}
    return events
  }
  return {io,writes,warnings,notifications,api,device,ch,valve:p.valve,advance:t=>{now+=t},release:pause.release,reads:()=>seq,
    get:k=>ch(k).handleGetRequest(),set:v=>ch('Active').handleSetRequest(v),close:()=>api.emit('shutdown')}
}
test('a late confirmed idle reaches just the failed Home fields even if still Off',async()=>{
  for(const missed of [['Active'],['InUse','RemainingDuration'],['Active','InUse','RemainingDuration']]){
    const x=await fixture({homeSession:true,async warm(){}})
    try{
      const sent=x.notifications()
      x.release()
      assert.equal(await x.get('Active'),0)
      x.advance(15000)
      const original=x.io.sample.bind(x.io)
      x.io.sample=async()=>{throw Error('Late profile')}
      const failed=await Promise.allSettled(missed.map(x.get))
      assert.ok(failed.every(r=>r.status==='rejected'))
      assert.equal(await x.get('StatusFault'),1)
      sent.length=0
      x.io.onReady()
      await tick()
      assert.deepEqual(sent,[])
      x.io.sample=original
      x.io.onReady()
      await tick()
      assert.deepEqual(sent.sort(),[...missed,'StatusFault'].map(k=>[k,0]).sort())
      sent.length=0
      x.advance(15000)
      x.io.onReady()
      await tick()
      assert.deepEqual(sent,[])
      assert.deepEqual(x.writes,[])
    }finally{x.close()}
  }
})
test('a display joining a queued Stop has its own deadline and recovers on verified idle',async()=>{
  const fields=['Active','InUse','RemainingDuration']
  for(const slow of [false,true]){
    const x=await fixture({homeSession:true,limit:1600,coldDisplayLimit:100,async warm(){}})
    const first=latch(),second=latch()
    let timeout,stop,poll,observed,started=0
    try{
      x.release()
      assert.equal(await x.get('Active'),0)
      x.advance(16000)
      const sent=x.notifications()
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async signal=>{
        await (++started===1 ? first : second).wait
        return sample(signal)
      }
      poll=x.get('StatusFault')
      await tick()
      assert.equal(started,1)
      stop=x.set(0)
      assert.ok(x.valve.stopWaiting)
      observed=Promise.allSettled(fields.map(x.get))
      first.release()
      await tick()
      assert.equal(started,2)
      if(!slow)second.release()
      const result=await Promise.race([observed,new Promise(resolve=>{
        timeout=setTimeout(()=>resolve(null),650)
      })])
      assert.ok(result,'Home GET must not wait for two operation deadlines')
      if(slow){
        assert.ok(result.every(r=>r.status==='rejected'&&r.reason===x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE))
        assert.ok(x.valve.stopWaiting)
        assert.deepEqual(sent,[])
        second.release()
      }else assert.deepEqual(result.map(r=>r.value),[0,0,0])
      await stop
      assert.equal(await poll,0)
      assert.deepEqual(sent.sort(),slow ? fields.map(k=>[k,0]).sort() : [])
      assert.equal(started,2)
      assert.deepEqual(x.writes,[])
    }finally{
      clearTimeout(timeout)
      first.release()
      second.release()
      await Promise.allSettled([poll,stop,observed])
      x.close()
    }
  }
})
test('a queued Stop finishing inside the display deadline clears fault in the same batch',async()=>{
  const x=await fixture({homeSession:true,limit:600,coldDisplayLimit:1500,async warm(){}})
  try{
    x.release()
    assert.equal(await x.get('Active'),0)
    x.advance(16000)
    const sample=x.io.sample.bind(x.io)
    x.io.sample=async signal=>{
      await new Promise(r=>setTimeout(r,365))
      return sample(signal)
    }
    const first=x.get('Active')
    const stop=x.set(0)
    assert.ok(x.valve.stopWaiting)
    const batch=Promise.all(['StatusFault','Active','InUse','RemainingDuration'].map(x.get))
    const [,,values]=await Promise.all([first,stop,batch])
    assert.deepEqual(values,[0,0,0,0])
    assert.equal(x.reads(),3)
    assert.deepEqual(x.writes,[])
  }finally{x.close()}
})
// Real HAP request handling and notification filtering. No server constructor,
// socket, live pairing or radio. Hold the replies until the test flushes them.
async function withClients(bridged,run,{limit=8500,coldDisplayLimit=80,writes=[],opensExpected=1,matchedClock=false,info,debug,clientCount=3,timers}={}){
  const gate=latch()
  let opens=0
  const x=await fixture({homeSession:true,limit,coldDisplayLimit,async warm(){},
    async withReadyWorker(read){opens++;await gate.wait;this.ready=true;return read()}},debug&&((m)=>debug.push(m)),matchedClock,info&&((m)=>info.push(m)),undefined,timers)
  const {HAPConnection,HAPServer,EventedHTTPServer,HAPStatus,Bridge,uuid}=x.api.hap
  const keys=['Active','InUse','RemainingDuration','StatusFault']
  const device=x.device._associatedHAPAccessory
  const parent=bridged ? new Bridge('Test Bridge',uuid.generate('garden-test')) : device
  const id=key=>({aid:2,iid:keys.indexOf(key)+10})
  const clients=Array.from({length:clientCount},()=>[])
  const connections=clients.map(messages=>Object.assign(Object.create(HAPConnection.prototype),{
    registeredEvents:new Set(),queuedEvents:[],handlingRequest:true,
    writeEventNotification({characteristics}){
      for(const {aid,iid,value} of characteristics){
        assert.equal(aid,2)
        assert.ok(keys[iid-10])
        messages.push([keys[iid-10],value])
      }
    }
  }))
  const httpServer=Object.assign(Object.create(EventedHTTPServer.prototype),{connections:new Set(connections)})
  const get=(i,fields=keys)=>new Promise((resolve,reject)=>parent.handleGetCharacteristics(
    connections[i],{ids:fields.map(id)},
    (error,response)=>error?reject(error):resolve(response.characteristics.sort((a,b)=>a.iid-b.iid))))
  const listen=async(i,fields=keys,ev=true)=>{
    const characteristics=fields.map(k=>({...id(k),ev}))
    const result=await new Promise((resolve,reject)=>parent.handleSetCharacteristics(
      connections[i],{characteristics},(error,response)=>error?reject(error):resolve(response.characteristics)))
    assert.deepEqual(result.map(r=>r.status),fields.map(()=>HAPStatus.SUCCESS))
  }
  const flush=()=>{
    for(const c of connections){
      c.handlingRequest=false
      c.writeQueuedEventNotifications()
      c.handlingRequest=true
    }
  }
  try{
    x.release()
    assert.equal(await x.get('Active'),0)
    x.advance(16000)
    x.io.ready=false
    assert.ok(!device._server && !parent._server)
    if(bridged){
      parent.addBridgedAccessory(device,true)
      parent.aid=1
    }
    device.aid=2
    parent._server=Object.assign(Object.create(HAPServer.prototype),{httpServer})
    for(const key of keys)x.ch(key).iid=id(key).iid
    await run({x,gate,get,listen,flush,clients,connections,keys,parent,failure:HAPStatus.SERVICE_COMMUNICATION_FAILURE})
    assert.equal(opens,opensExpected)
    assert.deepEqual(x.writes,writes)
  }finally{
    for(const c of connections)clearTimeout(c.eventsTimer)
    gate.release()
    x.close()
  }
}

// HAP writes the result of each completed handler back into its cache.
// Check it before another GET can repair an error left by an older caller.
async function recoveredIdle(ctx,snapshot){
  // Flush on both sides of the deferred repair so HAP cannot coalesce
  // duplicate events from the same sample into one apparent delivery.
  ctx.flush()
  await tick()
  ctx.flush()
  const {x,get,keys}=ctx
  assert.deepEqual(await snapshot(2,false),[0,0,0,0])
  for(const key of keys)assert.ok(!x.ch(key).statusCode,key+' retained a HAP error')
  assert.deepEqual((await get(2)).map(r=>r.value),[0,0,0,0])
}
for(const elapsed of [8749,8750,9000]){
  test('a delayed timeout callback preserves each GET deadline at '+elapsed+' ms',async()=>{
    await withClients(true,async ctx=>{
      const {x,gate,get,failure,listen,clients}=ctx
      const snapshot=inventory(ctx),finish=latch(),sample=x.io.sample.bind(x.io)
      await listen(2,['Active','InUse'])
      let started=0
      x.io.sample=async signal=>{started++;await finish.wait;return sample(signal)}
      const first=get(0)
      try{
        await tick()
        x.advance(6800)
        gate.release()
        await tick()
        assert.equal(started,1)
        // Also exercise the expired caller alone, with no later GET to
        // overwrite its failure when the verified result is published.
        const later=elapsed===8750?null:get(1)
        await tick()
        x.advance(elapsed-6800)
        finish.release()
        assert.deepEqual((await first).map(r=>r.value??r.status),
          elapsed<8750?[0,0,0,0]:[failure,failure,failure,1])
        if(later)assert.deepEqual((await later).map(r=>r.value),[0,0,0,0])
        await recoveredIdle(ctx,snapshot)
        assert.deepEqual(clients[2].sort(),[['Active',0],['InUse',0]])
        assert.equal(x.reads(),2) // Expired initial idle and exactly one new sample.
      }finally{finish.release()}
    },{coldDisplayLimit:8750,matchedClock:true})
  })
}
// Delayed timer callbacks can put the first failure and the second
// success in the same turn, before HAP commits either GET. A successful
// GET on one connection cannot acknowledge an event on another.
for (const prior of ['idle','manual']) {
  test('a second Home reader cannot cancel recovery of '+prior+' fields',async()=>{
    for (const elapsed of [8749,8750,9400]) {
      for (const subset of [false,true]) {
        await withClients(true,async({x,gate,get,listen,flush,clients,keys,failure})=>{
          const fields=keys.slice(0,3), manual=prior==='manual'
          const requested=subset?[manual?'Active':'RemainingDuration']:fields
          const sample=x.io.sample.bind(x.io), finish=latch()
          const running=(row,seconds)=>({...row,active:true,mode:'manual',seconds})
          if (manual) {
            x.io.ready=true
            x.io.sample=async signal=>running(await sample(signal),120)
            assert.equal(await x.get('RemainingDuration'),120)
            x.advance(16000)
            x.io.ready=false
          }
          const seconds=manual?120-Math.floor((16000+elapsed)/1000):0
          const values={Active:Number(manual),InUse:Number(manual),RemainingDuration:seconds}
          x.io.sample=async signal=>{
            await finish.wait
            const row=await sample(signal)
            return manual?running(row,seconds):row
          }
          await listen(0,fields)
          await listen(2,fields)
          const first=get(0,requested)
          try{
            await tick()
            x.advance(6800)
            const second=get(1,fields)
            await tick()
            gate.release()
            await tick()
            x.advance(elapsed-6800)
            finish.release()
            const late=elapsed>=8750
            assert.deepEqual((await first).map(r=>r.value??r.status),requested.map(k=>late?failure:values[k]))
            assert.deepEqual((await second).map(r=>r.value),fields.map(k=>values[k]))
            // Flush twice to catch duplicates on either side of the repair.
            flush()
            await tick()
            flush()
            const updates=fields.filter(k=>late&&requested.includes(k) ||
              (manual ? k==='RemainingDuration' : k!=='RemainingDuration'))
              .map(k=>[k,values[k]]).sort()
            assert.deepEqual(clients.map(rows=>rows.sort()),[updates,[],updates],elapsed+' '+requested)
            for(const key of fields)assert.ok(!x.ch(key).statusCode)
            assert.equal(x.reads(),manual?3:2)
          }finally{finish.release()}
        },{coldDisplayLimit:8750,matchedClock:true})
      }
    }
  })
}

// An intervening Stop suppresses the deferred correction. Its own fresh
// observation must cover the missing field without replaying the others.
test('a Stop before deferred Home recovery carries only the missing field',async()=>{
  for (const secondReader of [true,false]) for (const failed of [false,true]) {
    await withClients(true,async({x,gate,get,listen,flush,clients,keys,failure})=>{
      const fields=keys.slice(0,3), finish=latch(), stop=latch()
      const sample=x.io.sample.bind(x.io)
      let attempts=0
      x.io.sample=async signal=>{
        const index=++attempts
        await (index===1?finish:stop).wait
        if(index===2&&failed)throw Error('link-transient')
        return sample(signal)
      }
      await listen(0,fields)
      const first=get(0,fields)
      try{
        await tick()
        x.advance(6800)
        const second=secondReader&&get(1,fields)
        gate.release()
        await tick()
        x.advance(2200)
        finish.release()
        assert.deepEqual((await first).map(r=>r.status),fields.map(()=>failure))
        if(second)assert.deepEqual((await second).map(r=>r.value),[0,0,0])
        flush()
        assert.deepEqual(clients[0].sort(),[['Active',0],['InUse',0]])
        clients[0].length=0
        const taps=Promise.allSettled([x.set(0),x.set(0)])
        await tick()
        flush()
        assert.deepEqual(clients,[[],[],[]])
        assert.equal(attempts,2)
        stop.release()
        assert.deepEqual((await taps).map(r=>r.status),Array(2).fill(failed?'rejected':'fulfilled'))
        await tick()
        flush()
        assert.deepEqual(clients,[failed?[]:[['RemainingDuration',0]],[],[]])
        assert.equal(attempts,2)
        assert.equal(x.ch('StatusFault').value,Number(failed))
      }finally{finish.release();stop.release()}
    },{coldDisplayLimit:8750,matchedClock:true})
  }
})

test('an idle display expiring during the GET cannot return cached Off',async()=>{
  const x=await fixture({homeSession:true,coldDisplayLimit:8750,async warm(){},
    async withReadyWorker(read){return read()}},undefined,true)
  try{
    x.release()
    assert.equal(await x.get('Active'),0)
    x.advance(14999)
    const fields=['Active','InUse','RemainingDuration']
    assert.deepEqual(await Promise.all(fields.map(x.get)),[0,0,0])
    const pending=Promise.allSettled(fields.map(x.get))
    x.advance(1)
    const failure=x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE
    assert.deepEqual((await pending).map(r=>r.reason),[failure,failure,failure])
    assert.equal(x.reads(),1)
    assert.equal(await x.get('Active'),0)
    assert.equal(x.reads(),2)
    assert.deepEqual(x.writes,[])
  }finally{x.close()}
})
for(const idle of [false,true])test('a delayed timeout callback preserves queued Stop recovery, idle = '+idle,async()=>{
  await withClients(true,async ctx=>{
    const {x,gate,get,failure,listen,clients,flush}=ctx
    const snapshot=inventory(ctx),sample=x.io.sample.bind(x.io)
    await listen(2,['Active'])
    const steps=[latch(),latch(),latch()]
    let started=0
    x.io.sample=async signal=>{
      const index=started++
      await steps[index].wait
      const row=await sample(signal)
      return !idle&&index<2?{...row,active:true,mode:'manual',seconds:index?58:60}:row
    }
    try{
      gate.release()
      const poll=get(0,['Active'])
      await tick()
      assert.equal(started,1)
      const stop=Promise.allSettled([x.set(0)])
      const operation=x.valve.stopWaiting
      assert.ok(operation)
      // In the idle case only the Stop may trigger recovery. No other
      // GET or repeat tap can help the listener see the unchanged value.
      const batch=idle?null:get(0)
      await tick()
      x.advance(4300)
      steps[0].release()
      assert.equal((await poll)[0].value,Number(!idle))
      await tick()
      assert.equal(started,2)
      flush()
      assert.deepEqual(clients[2],idle?[]:[['Active',1]])
      x.advance(idle?4500:1800)
      steps[1].release()
      let later
      if(!idle){
        await tick()
        assert.deepEqual(x.writes,['stop'])
        assert.equal(started,3)
        later=Promise.allSettled([x.set(0)])
        assert.equal(x.valve.stopWaiting,operation)
        x.advance(2700)
        steps[2].release()
      }
      assert.deepEqual(await stop,[{status:'rejected',reason:failure}])
      if(batch)assert.deepEqual((await batch).map(r=>r.value??r.status),[failure,failure,failure,1])
      if(later)assert.equal((await later)[0].status,'fulfilled')
      assert.equal((await operation).mode,'idle')
      await recoveredIdle(ctx,snapshot)
      assert.deepEqual(clients[2],idle?[['Active',0]]:[['Active',1],['Active',0]])
      assert.equal(started,idle?2:3)
    }finally{for(const step of steps)step.release()}
  },{coldDisplayLimit:8750,matchedClock:true,writes:idle?[]:['stop']})
})

test('an idle sample after timeout reaches both subscribers through normal HomeKit batching',async()=>{
  await withClients(true,async({x,gate,get,listen,clients,connections,keys,failure})=>{
    await listen(0)
    await listen(2)
    assert.deepEqual((await get(0)).map(v=>v.value??v.status),[failure,failure,failure,1])
    // No request in progress. Leave delivery to the library's own timer,
    // without forcing the queue to drain or opening details to issue a GET.
    for(const c of connections)c.handlingRequest=false
    gate.release()
    const until=performance.now()+2500
    const missing=()=>[0,2].some(i=>clients[i].filter(([,v])=>v===0).length<4)
    while(missing() && performance.now()<until){
      await new Promise(resolve=>setTimeout(resolve,25))
    }
    // The GET response already told its caller about the fault. The other
    // subscriber receives it by event. It must precede the clear.
    const faults=clients.map(rows=>rows.filter(([k])=>k==='StatusFault').map(([,v])=>v))
    assert.deepEqual(faults,[[0],[],[1,0]])
    const expected=keys.map(k=>[k,0]).sort()
    assert.deepEqual(clients.map(rows=>rows.filter(([,v])=>v===0).sort()),[expected,[],expected])
    assert.deepEqual(clients.map(rows=>rows.length),[4,0,5])
    assert.equal(x.reads(),2) // One expired fixture value and one new sample.
    assert.deepEqual((await get(1)).map(r=>r.value),[0,0,0,0])
    assert.equal(x.reads(),2)
  })
})

test('a failed Home batch recovers through the subscription queue only for listeners',async()=>{
  await withClients(false,async({x,gate,get,listen,flush,clients,keys,failure})=>{
    await listen(0)
    await listen(1)
    const failed=await get(0)
    assert.deepEqual(failed.slice(0,3).map(r=>r.status),[failure,failure,failure])
    assert.equal(failed[3].value,1)
    gate.release()
    await tick()
    assert.equal(x.reads(),2)
    assert.deepEqual(clients,[[],[],[]])
    await listen(1,keys,false)
    flush()
    assert.deepEqual(clients[0].sort(),keys.map(k=>[k,0]).sort())
    assert.deepEqual(clients.slice(1),[[],[]])
    assert.deepEqual((await get(0)).map(v=>v.value),[0,0,0,0])
    assert.equal(x.reads(),2)
  })
})

test('the parent bridge returns before its own timeout on a cold visit and during queued Stop',async()=>{
  // Use the actual HAP timers and the configured display budget. All I/O
  // comes from the fixture. Only read the production adapter's two limits.
  const {Adapter}=require('../transport')
  const {limit,coldDisplayLimit}=new Adapter({address:Array(6).fill('C2').join(':'),addressType:'public'},
    ()=>{throw Error('Unexpected worker')})
  async function visit(kind){
    const stopping=kind!=='cold',watering=kind==='watering'
    await withClients(true,async({x,gate,get,listen,flush,clients,keys,parent,failure})=>{
      const warnings=[]
      parent.on('characteristic-warning',w=>warnings.push(w.type))
      await listen(0)
      const first=latch(),preflight=latch(),sample=x.io.sample.bind(x.io)
      let count=0,stop,stopReply,opening
      try{
        if(stopping){
          x.io.sample=async signal=>{
            const n=++count
            if(n<=2)await (n===1?first:preflight).wait
            assert.equal(signal.aborted,false)
            const row=await sample(signal)
            return watering&&n<=2?{...row,mode:'manual',active:true,seconds:n===1?60:56}:row
          }
          gate.release()
          opening=get(1,['StatusFault'])
          for(let i=0;i<5&&!count;i++)await tick()
          assert.equal(count,1)
          stopReply=Promise.allSettled([x.set(0)])
          assert.ok(x.valve.stopWaiting)
          stop=Promise.allSettled([x.valve.stopWaiting])
        }
        const batch=get(0)
        if(stopping){
          // Each individual read is within the worker limit. The second
          // stays pending until the controller receives its display reply.
          await new Promise(r=>setTimeout(r,4550))
          x.advance(4550)
          first.release()
          assert.equal((await opening)[0].value,0)
        }
        const reply=await batch
        assert.deepEqual(reply.map(v=>v.value??v.status),[failure,failure,failure,1])
        if(stopping)assert.deepEqual(await stopReply,[{status:'rejected',reason:failure}])
        assert.ok(warnings.includes('slow-read'))
        assert.ok(!warnings.includes('timeout-read'))
        assert.deepEqual(x.writes,[])
        flush()
        // Before the final read, only the first observed manual sample
        // can have changed. No predicted or premature idle is valid.
        const prior=watering ? [['Active',1],['InUse',1],['RemainingDuration',60]] : []
        // The same deadline can report the fault by GET first, or notify
        // the listener if Stop timed out first. Never send it twice.
        assert.equal(x.ch('StatusFault').value,1)
        const faults=clients[0].filter(([k])=>k==='StatusFault')
        if(faults.length)assert.deepEqual(faults,stopping?[['StatusFault',1]]:[])
        assert.deepEqual(clients[0].filter(([k])=>k!=='StatusFault').sort(),prior.sort())
        assert.deepEqual(clients.slice(1),[[],[]])
        clients[0].length=0
        if(stopping){
          assert.equal(count,2)
          assert.ok(x.valve.stopWaiting)
          x.advance(4200)
          preflight.release()
          assert.equal((await stop)[0].status,'fulfilled')
        }else gate.release()
        await tick()
        flush()
        assert.deepEqual(clients[0].sort(),keys.map(k=>[k,0]).sort())
        assert.deepEqual(clients.slice(1),[[],[]])
        assert.deepEqual((await get(0)).map(r=>r.value),[0,0,0,0])
        assert.equal(x.reads(),{cold:2,idle:3,watering:4}[kind])
      }finally{
        first.release()
        preflight.release()
        gate.release()
        await Promise.allSettled([stop,stopReply,opening])
      }
    },{limit,coldDisplayLimit,writes:watering?['stop']:[]})
  }
  // A second client can open Home while the first read is still waiting
  // for discovery. Reproduce the order seen with a 10.63 s initial sample.
  // The first wait expires. The later request still has time for a reply.
  async function overlap(invalid){
    await withClients(true,async({x,gate,get,listen,flush,clients,keys,parent,failure})=>{
      const warnings=[]
      parent.on('characteristic-warning',w=>warnings.push(w.type))
      await listen(0)
      const sample=x.io.sample.bind(x.io),pending=latch()
      const prepare=x.io.withReadyWorker.bind(x.io)
      x.io.withReadyWorker=read=>{
        // The production adapter exposes its in-progress opening. A fault
        // request can join it before any status sample has been requested.
        x.io.opening=gate.wait.finally(()=>{x.io.opening=undefined})
        return prepare(read)
      }
      let started=0,settled=false
      x.io.sample=async signal=>{
        ++started
        await pending.wait
        return sample(signal)
      }
      const began=performance.now()
      const at=ms=>new Promise(resolve=>setTimeout(resolve,Math.max(0,began+ms-performance.now())))
      let elapsed
      const first=get(0).finally(()=>{elapsed=performance.now()-began})
      let second
      try {
        await at(2600)
        x.advance(2600)
        assert.ok(x.io.opening)
        assert.equal(elapsed,undefined)
        second=get(1).finally(()=>{settled=true})
        const unavailable=[failure,failure,failure,1]
        assert.deepEqual((await first).map(r=>r.value??r.status),unavailable)
        assert.ok(elapsed>=limit,'First client failed before the ordinary read deadline')
        assert.ok(warnings.includes('slow-read'))
        assert.equal(started,0)
        assert.equal(settled,false)
        // Discovery completes after the first timeout. Keep this sample
        // pending to check that neither client receives speculative Off.
        await at(9090)
        x.advance(6490)
        gate.release()
        await at(10630)
        x.advance(1540)
        assert.equal(started,1)
        assert.equal(settled,false)
        assert.equal(x.ch('StatusFault').value,1)
        flush()
        assert.deepEqual(clients,[[],[],[]])
        x.io.broken=invalid
        pending.release()
        const answer=await second
        assert.deepEqual(answer.map(r=>r.value??r.status),invalid?unavailable:[0,0,0,0])
        await tick()
        flush()
        assert.deepEqual(clients[0].sort(),invalid?[]:keys.map(k=>[k,0]).sort())
        assert.deepEqual(clients.slice(1),[[],[]])
        assert.equal(x.ch('StatusFault').value,Number(invalid))
        assert.equal(x.reads(),2) // Warm-up and one shared sample.
        assert.ok(!warnings.includes('timeout-read'))
      } finally {
        gate.release()
        pending.release()
        await Promise.allSettled([first,second])
      }
    },{limit,coldDisplayLimit})
  }
  await Promise.all([...['cold','idle','watering'].map(visit),overlap(false),overlap(true)])
})

test('a slow successful cold read confirms unchanged idle to both activity listeners once',async()=>{
  // A different controller can own the GET. If the answer is still within
  // the plugin deadline there was no missed GET to drive the older fix.
  for(const delay of [2999,3000,8200,8400]){
    for(const field of ['Active','InUse','RemainingDuration','StatusFault','All']){
      await withClients(true,async({x,gate,get,listen,flush,clients,keys})=>{
        await listen(0,['Active'])
        await listen(1,['InUse'])
        const read=get(2,field==='All'?keys:[field])
        await tick()
        x.advance(delay)
        flush()
        assert.deepEqual(clients,[[],[],[]])
        gate.release()
        assert.ok((await read).every(r=>r.value===0))
        flush()
        const expected=delay<3000?[[],[],[]]:[[['Active',0]],[['InUse',0]],[]]
        assert.deepEqual(clients,expected,field+' after '+delay+' ms')
        // Later warm samples, including another slow read, stay silent.
        x.advance(11000)
        const sample=x.io.sample.bind(x.io)
        x.io.sample=signal=>{x.advance(4000);return sample(signal)}
        assert.equal((await x.valve.read()).mode,'idle')
        assert.equal((await get(2,['InUse']))[0].value,0)
        flush()
        assert.equal(x.reads(),3)
        assert.deepEqual(clients,expected)
      },{coldDisplayLimit:8750})
    }
  }
})

test('a slow opening cannot confirm idle on invalid data, shutdown or manual activity',async()=>{
  for(const state of ['manual','invalid','closed','failed']){
    await withClients(true,async({x,gate,get,listen,flush,clients,failure})=>{
      await listen(0,['Active','InUse'])
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async signal=>{
        if(state==='failed')throw Error('Link unavailable')
        const row=await sample(signal)
        return state==='manual'?{...row,active:true,mode:'manual',seconds:47}:{...row,verified:false}
      }
      const read=get(0,['Active'])
      await tick()
      x.advance(8400)
      if(state==='closed')x.close()
      gate.release()
      const [result]=await read
      flush()
      assert.equal(result.value??result.status,state==='manual'?1:failure)
      assert.deepEqual(clients,state==='manual'?[[['InUse',1],['Active',1]],[],[]]:[[],[],[]])
    },{coldDisplayLimit:8750})
  }
})

test('two Home readers share one slow refresh without multiplying Garden log messages',async()=>{
  // A real parent emits one slow-read event per field. Leave those visible.
  // Count the plugin logger separately. All communication stays in memory.
  await Promise.all(['cold','idle','manual','lost'].map(async mode=>{
    const cold=mode==='cold',info=[],debug=[]
    await withClients(true,async({x,gate,parent,get,keys,failure})=>{
      const warnings=[],held=latch(),fields=keys.slice(0,3)
      parent.on('characteristic-warning',event=>warnings.push(event.type))
      const sample=x.io.sample.bind(x.io)
      let attempts=0
      try{
        let start
        if(!cold){
          x.io.ready=true
          x.io.holdUntil=200000
          assert.equal((await x.valve.read()).mode,'idle')
          start=x.valve.watcher._onTimeout
          clearTimeout(x.valve.watcher)
          x.advance(9500)
          assert.deepEqual((await get(2,fields)).map(row=>row.value),[0,0,0])
        }else x.advance(180000)
        x.io.sample=async signal=>{
          attempts++
          await held.wait
          if(mode==='lost')throw Error('unknown-state')
          const row=await sample(signal)
          return mode==='manual'?{...row,mode:'manual',active:true,seconds:42}:row
        }
        start?.()
        if(!cold)assert.equal(x.valve.pending.idleRefresh,true)
        const reads=Promise.all([get(0,fields),get(1,fields)])
        await new Promise(resolve=>setTimeout(resolve,3250))
        x.advance(3250)
        gate.release()
        held.release()
        const expected=mode==='manual'?[1,1,42]:mode==='lost'?fields.map(()=>failure):[0,0,0]
        for(const rows of await reads)assert.deepEqual(rows.map(row=>row.value??row.status),expected,mode)
        await tick()
        assert.equal(attempts,1)
        assert.deepEqual(warnings,Array(6).fill('slow-read'))
        assert.deepEqual(x.warnings,[])
        const lines=['Timer reports idle. Bluetooth connected.']
        if(mode==='manual')lines.push('Timer reports watering.')
        assert.deepEqual(info,lines)
        assert.equal(debug.length,Number(cold))
      }finally{held.release()}
    },{coldDisplayLimit:8750,opensExpected:Number(cold),matchedClock:true,info,debug})
  }))
})

test('normal HomeKit batching delivers a slow successful idle check without another GET',async()=>{
  await withClients(true,async({x,gate,get,listen,clients,connections,parent})=>{
    const warnings=[]
    parent.on('characteristic-warning',w=>warnings.push(w.type))
    await listen(0,['Active'])
    await listen(1,['InUse'])
    for(const c of connections)c.handlingRequest=false
    connections[2].handlingRequest=true
    const began=performance.now()
    const reply=get(2,['StatusFault'])
    await new Promise(resolve=>setTimeout(resolve,4200))
    x.advance(performance.now()-began)
    assert.deepEqual(clients,[[],[],[]])
    gate.release()
    assert.equal((await reply)[0].value,0)
    assert.deepEqual(warnings,['slow-read'])
    const deadline=performance.now()+2500
    while((!clients[0].length||!clients[1].length)&&performance.now()<deadline){
      await new Promise(resolve=>setTimeout(resolve,25))
    }
    assert.deepEqual(clients,[[['Active',0]],[['InUse',0]],[]])
    assert.equal(x.reads(),2)
  },{coldDisplayLimit:8750})
})

// The worker has already verified the result when publication holds up
// the Home reply. A later handler must not renew the sample or the tap.
function stallStart(x,readback,stall) {
  const sample=x.io.sample.bind(x.io),request=x.io.request.bind(x.io)
  x.io.sample=signal=>{
    x.advance(x.writes.length ? readback : 2400)
    return sample(signal)
  }
  x.io.request=(op,signal)=>{x.advance(1400);return request(op,signal)}
  const publish=x.valve.onChange
  x.valve.onChange=value=>{
    publish(value)
    if(value?.mode==='manual')x.advance(stall)
  }
  return x.set(1)
}
test('Start checks the Home deadline and the confirmed countdown after publication',async()=>{
  for(const [finish,age] of [[8749,599],[8750,600],[9100,950],[8750,2249],[8750,2250],
                             [8749,2999],[8749,3000],[11200,3050]]){
    const x=await fixture({homeSession:true,async warm(){}},undefined,true)
    try{
      const sent=x.notifications()
      x.release()
      const ok=finish<8750 && age<3000
      const reply=stallStart(x,finish-age-3800,age)
      if(ok)await reply
      else await assert.rejects(reply,e=>e===x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
      await tick()
      assert.equal(x.ch('Active').value,1)
      assert.equal(!!x.ch('Active').statusCode,!ok && age>=2250)
      assert.equal(x.ch('StatusFault').value,Number(age>=3000))
      assert.equal(x.valve.snapshot()?.mode,age<3000?'manual':undefined)
      // HAP may send its own write event when a setter succeeds.
      if(!ok)assert.deepEqual(sent.filter(([k])=>k==='Active'),[['Active',1]])
      assert.equal(x.reads(),2)
      assert.deepEqual(x.writes,['start'])
      assert.equal(x.warnings.filter(m=>m.includes('Start') && m.includes('Do not repeat')).length,Number(!ok))
    }finally{x.close()}
  }
})
test('a duplicate Start cannot confirm an elapsed final second',async()=>{
  for(const age of [999,1000]){
    const x=await fixture({homeSession:true,async warm(){}},undefined,true)
    try{
      x.release()
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async signal=>({...await sample(signal),active:true,mode:'manual',seconds:1})
      const reply=stallStart(x,0,age)
      if(age<1000)await reply
      else await assert.rejects(reply,e=>e===x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
      await tick()
      assert.equal(x.ch('StatusFault').value,Number(age>=1000))
      assert.equal(x.reads(),1)
      assert.deepEqual(x.writes,[])
    }finally{x.close()}
  }
})

test('a late Start reply cannot overwrite a newer Stop or hide its failure',async()=>{
  for(const elapsed of [8499,8500,8750,11200]){
    const x=await fixture({homeSession:true,async warm(){}},undefined,true)
    try{
      const sample=x.io.sample.bind(x.io),publish=x.valve.onChange
      let stop
      x.release()
      x.io.sample=async signal=>{
        if(x.reads()===1){
          x.advance(7500)
          stop=Promise.allSettled([x.set(0)])
          x.advance(650)
        }
        return sample(signal)
      }
      x.valve.onChange=value=>{
        publish(value)
        if(value?.mode==='manual')x.advance(elapsed-8150)
      }
      const start=await Promise.allSettled([x.set(1)])
      const [result]=await stop
      await tick()
      const stopped=elapsed<8500
      if(elapsed>=8750)assert.equal(start[0].status,'rejected')
      assert.equal(result.status,stopped?'fulfilled':'rejected')
      assert.deepEqual(x.writes,stopped?['start','stop']:['start'])
      assert.equal(x.ch('Active').value,Number(!stopped))
      assert.equal(x.ch('StatusFault').value,Number(elapsed>=11150))
      if(elapsed>=8750)assert.equal(x.ch('Active').statusCode,x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
    }finally{x.close()}
  }
})
test('two distinct expired Starts each warn once and leave Stop available',async()=>{
  const x=await fixture({homeSession:true,async warm(){}},undefined,true)
  try{
    const sample=x.io.sample.bind(x.io),request=x.io.request.bind(x.io)
    const publish=x.valve.onChange
    x.io.sample=async signal=>{
      x.advance(1650)
      const row=await sample(signal)
      // Stop preflight follows 4.8 s of publication and a 1.65 s read.
      return row.active && x.valve.pending.kind==='stop'?{...row,seconds:53}:row
    }
    x.io.request=(op,signal)=>{x.advance(1000);return request(op,signal)}
    x.valve.onChange=value=>{publish(value);if(value?.mode==='manual')x.advance(4800)}
    x.release()
    for(let run=1;run<=2;run++){
      await assert.rejects(x.set(1),e=>e===x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
      await tick()
      assert.equal(x.ch('StatusFault').value,1)
      assert.equal(x.warnings.filter(m=>m.includes('Do not repeat Start')).length,run)
      await x.set(0)
      await tick()
      assert.equal(x.ch('StatusFault').value,0)
      assert.equal(x.ch('Active').value,0)
    }
    assert.deepEqual(x.writes,['start','stop','start','stop'])
  }finally{x.close()}
})
test('a Start response timeout leaves the original command in charge of readback',async()=>{
  // Force a reply timeout while the worker is pending. The production
  // worker normally expires first. Sweep the promise turns on either
  // side of publication to catch HAP writing its error after readback.
  for(const outcome of ['verified','same turn','lost',0,1,2,3,4,5,6,7]){
    const lost=outcome==='lost'
    const simultaneous=outcome==='same turn'||typeof outcome==='number'
    const alarms=new Set()
    const timers={setTimeout(fn){alarms.add(fn);return fn},clearTimeout(fn){alarms.delete(fn)}}
    const x=await fixture({homeSession:true,limit:10000,async warm(){}},undefined,true,undefined,undefined,timers)
    const gate=latch()
    try{
      const request=x.io.request.bind(x.io),publish=x.valve.onChange
      const expire=()=>{
        assert.equal(alarms.size,1)
        x.advance(simultaneous?600:8750)
        const [alarm]=alarms
        alarm()
      }
      x.valve.onChange=value=>{
        publish(value)
        if(outcome==='same turn')expire()
      }
      if(typeof outcome==='number'){
        const sample=x.io.sample.bind(x.io)
        x.io.sample=signal=>{
          const result=sample(signal)
          if(x.writes.length){
            const trigger=n=>n?queueMicrotask(()=>trigger(n-1)):expire()
            trigger(outcome)
          }
          return result
        }
      }
      x.io.request=async(op,signal)=>{await request(op,signal);await gate.wait;if(lost)throw Error('ack')}
      x.release()
      const writer=assert.rejects(x.set(1),e=>e===x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
      await tick()
      const operation=x.valve.pending
      assert.equal(operation.dispatched,true)
      if(simultaneous){x.advance(8150);gate.release()}
      else expire()
      await writer
      assert.equal(operation.controller.signal.aborted,false)
      if(!simultaneous){
        assert.equal(x.ch('StatusFault').value,1)
        assert.equal(x.valve.pending,operation)
      }
      gate.release()
      await Promise.allSettled([operation.result])
      await tick()
      assert.equal(x.ch('StatusFault').value,Number(lost),String(outcome))
      if(!lost)assert.ok(!x.ch('Active').statusCode,String(outcome))
      assert.equal(x.ch('Active').value,Number(!lost))
      assert.equal(x.reads(),lost?1:2)
      assert.equal(alarms.size,0)
      assert.deepEqual(x.writes,['start'])
    }finally{gate.release();x.close()}
  }
})

// Finish a verified Stop inside its worker budget, then park the event
// loop in publication. The Home handler still owes an independent reply.
function stallStop(x,elapsed,stall){
  const sample=x.io.sample.bind(x.io),request=x.io.request.bind(x.io)
  const preflight=2400,ack=1400,readback=elapsed-stall-preflight-ack
  x.io.sample=async signal=>{
    const before=x.writes.length===0
    x.advance(before?preflight:readback)
    const row=await sample(signal)
    return before?{...row,active:true,mode:'manual',seconds:42}:row
  }
  x.io.request=(op,signal)=>{x.advance(ack);return request(op,signal)}
  const publish=x.valve.onChange
  x.valve.onChange=value=>{
    publish(value)
    if (value?.mode==='idle')x.advance(stall)
  }
  return x.set(0)
}
test('a direct Stop respects the Home deadline even if publication stalls the host',async()=>{
  for (const elapsed of [8749,8750,8850]) {
    const x=await fixture({homeSession:true,async warm(){}},undefined,true)
    try {
      x.release()
      const result=stallStop(x,elapsed,elapsed-8150)
      if (elapsed<8750)await result
      else await assert.rejects(result,e=>e===x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
      await tick()
      assert.equal(x.warnings.filter(m=>m.includes('Stop missed the Home deadline')).length,Number(elapsed>=8750))
      assert.equal(x.ch('Active').value,0)
      assert.ok(!x.ch('Active').statusCode)
      assert.equal(x.ch('StatusFault').value,0)
      assert.equal(x.valve.snapshot().mode,'idle')
      assert.equal(x.reads(),2)
      assert.deepEqual(x.writes,['stop'])
    } finally {x.close()}
  }
})
test('a late Stop can repair an unchanged activity field only while it can still reach Home',async()=>{
  for (const [age,retired] of [[2249],[2250],[2750],[600,'lost'],[600,'replaced']]){
    await withClients(true,async({x,listen,clients,flush,failure})=>{
      await listen(0,['Active'])
      x.io.ready=true
      x.io.sampledWorker=true
      await assert.rejects(stallStop(x,8750,age),e=>e===failure)
      flush()
      assert.deepEqual(clients[0],[])
      if (retired==='lost')x.io.ready=false
      if (retired==='replaced')x.io.sampledWorker=false
      await tick()
      x.advance(250)
      flush()
      assert.deepEqual(clients[0],age<2250 && !retired?[['Active',0]]:[],retired||String(age))
      assert.equal(x.reads(),3)
    },{matchedClock:true,opensExpected:0,writes:['stop']})
  }
})
test('a queued Stop answers the parent before timeout and reports only a verified result',async()=>{
  async function visit(kind,join=true){
    const idle=kind==='idle',lost=kind==='lost'
    await withClients(true,async({x,gate,parent,connections,get,listen,clients,flush,failure})=>{
      const alerts=[],calls=[0,0,0],elapsed=[],first=latch(),second=latch()
      parent.on('characteristic-warning',w=>alerts.push(w.type))
      const write=i=>new Promise((resolve,reject)=>{
        const began=performance.now()
        parent.handleSetCharacteristics(connections[i],{characteristics:[{aid:2,iid:10,value:0}]},
          (error,r)=>{
            if(++calls[i]===1)elapsed[i]=performance.now()-began
            if(error)reject(error)
            else resolve(r.characteristics[0].status)
          })
      })
      let n=0,done,opening
      const sample=x.io.sample.bind(x.io)
      x.io.uncertain=lost
      x.io.sample=async signal=>{
        const step=++n
        if(step<=2)await (step===1?first:second).wait
        assert.equal(signal.aborted,false)
        const row=await sample(signal)
        return !idle&&step<=2?{...row,active:true,mode:'manual',seconds:step===1?60:55}:row
      }
      try{
        await listen(0,['Active'])
        await listen(1,['StatusFault'])
        gate.release()
        opening=get(2,['Active'])
        for(let i=0;i<5&&!n;i++)await tick()
        assert.equal(n,1)
        const response=Promise.all([write(0),write(1)])
        assert.ok(x.valve.stopWaiting)
        const operation=x.valve.stopWaiting
        done=Promise.allSettled([operation])
        await new Promise(resolve=>setTimeout(resolve,4600))
        x.advance(4600)
        first.release()
        assert.equal((await opening)[0].value,idle?0:1)
        // No concurrent display request. Its own recovery would mask a
        // missing event for an already idle valve at the end of Stop.
        assert.deepEqual(await response,[failure,failure])
        // A slow second callback must not mask a premature first reply.
        for(const i of [0,1])assert.ok(elapsed[i]>=8500,'Allow a full operation for Stop client '+i)
        assert.equal(alerts.filter(k=>k==='slow-write').length,2)
        assert.ok(!alerts.includes('timeout-write'))
        assert.equal(n,2)
        assert.ok(x.valve.stopWaiting)
        assert.deepEqual(x.writes,[])
        flush()
        assert.deepEqual(clients,[idle?[]:[['Active',1]],[['StatusFault',1]],[]])
        for(const c of clients)c.length=0
        // A late third tap while the original is outstanding must join
        // that exact transition. Test the idle case with no other writes.
        const joined=idle||!join?null:write(2)
        assert.equal(x.valve.stopWaiting,operation)
        x.advance(4200)
        second.release()
        assert.equal((await done)[0].status,lost?'rejected':'fulfilled')
        if(joined)assert.equal(await joined,lost?failure:x.api.hap.HAPStatus.SUCCESS)
        await tick()
        assert.equal(x.warnings.filter(m=>m.includes('Stop missed the Home deadline')).length,1)
        assert.equal(x.warnings.filter(m=>m.includes('Control result unknown')).length,Number(lost))
        flush()
        assert.deepEqual(calls,[1,1,joined?1:0])
        assert.deepEqual(clients,lost?[[],[],[]]:[[['Active',0]],[['StatusFault',0]],[]])
        assert.equal(x.ch('StatusFault').value,Number(lost))
        assert.equal(x.ch('Active').value,Number(lost))
        assert.equal(n,idle||lost?2:3)
      }finally{
        first.release()
        second.release()
        await Promise.allSettled([opening,done])
      }
    },{coldDisplayLimit:8750,writes:idle?[]:['stop']})
  }
  await Promise.all([visit('idle'),visit('manual'),visit('lost'),visit('manual',false),visit('lost',false)])
})

test('a queued Stop preserves manual then verified idle across separate and held HAP event packets',async()=>{
  for(const outcome of ['confirmed','late','lost ack','still manual']){
    const lost=outcome==='lost ack',manualAfter=outcome==='still manual'
    const late=outcome==='late'||manualAfter,failed=lost||manualAfter
    const alarms=new Map()
    const timers={
      setTimeout(fn,ms){alarms.set(fn,ms);return fn},
      clearTimeout(fn){alarms.delete(fn)}
    }
    await withClients(true,async({x,gate,get,listen,flush,connections,keys,parent,failure})=>{
      const fields=keys.slice(0,3),steps=[latch(),latch(),latch()]
      const sample=x.io.sample.bind(x.io)
      let count=0
      x.io.uncertain=lost
      x.io.sample=async signal=>{
        const i=count++
        await steps[i].wait
        const row=await sample(signal)
        // A decreasing countdown can be valid yet still contradict Stop.
        return i<2||manualAfter?{...row,active:true,mode:'manual',seconds:[58,56,53][i]}:row
      }
      // Restore the real HAP serializer on these two in-memory connections.
      // Each write is a complete EVENT packet. No socket or pairing is used.
      const [watch,owner]=connections.map(c=>{
        const packets=[]
        delete c.writeEventNotification
        c.tcpSocket={write(data){
          const [header,body]=data.toString('utf8').split('\r\n\r\n')
          assert.ok(header.startsWith('EVENT/1.0 200 OK\r\n'))
          packets.push(JSON.parse(body).characteristics.map(({aid,iid,value})=>{
            assert.equal(aid,2)
            return [keys[iid-10],value]
          }))
        }}
        return packets
      })
      const manual=[['RemainingDuration',58],['Active',1],['InUse',1]]
      const idle=[['RemainingDuration',0],['Active',0],['InUse',0]]
      try{
        await listen(0,fields)
        await listen(1,fields)
        gate.release()
        const read=get(0,fields)
        await tick()
        assert.equal(count,1)
        const stop=new Promise((resolve,reject)=>parent.handleSetCharacteristics(
          connections[1],{characteristics:[{aid:2,iid:x.ch('Active').iid,value:0}]},
          (err,r)=>err?reject(err):resolve(r.characteristics[0].status)))
        assert.ok(x.valve.stopWaiting)
        const done=Promise.allSettled([x.valve.stopWaiting])
        x.advance(late?4700:3000)
        steps[0].release()
        assert.deepEqual((await read).map(r=>r.value),[1,1,58])
        await tick()
        assert.equal(count,2)
        assert.deepEqual(x.writes,[])
        // Only the GET has a response. The SET still holds its own queue.
        connections[0].handlingRequest=false
        for(const c of connections)c.writeQueuedEventNotifications()
        connections[0].handlingRequest=true
        assert.deepEqual(watch,[manual])
        assert.deepEqual(owner,[])
        x.advance(2250)
        steps[1].release()
        await tick()
        assert.deepEqual(x.writes,['stop'])
        assert.equal(count,lost?2:3)
        if(late){
          x.advance(1800)
          assert.deepEqual([...alarms.values()],[8750])
          const [expire]=alarms.keys()
          expire()
          assert.equal(await stop,failure)
          flush()
          assert.deepEqual(owner,[manual])
        }
        x.advance(late?1050:2850)
        steps[2].release()
        assert.equal(await stop,lost||late?failure:x.api.hap.HAPStatus.SUCCESS)
        assert.equal((await done)[0].status,failed?'rejected':'fulfilled')
        flush()
        await tick()
        flush()
        assert.deepEqual(watch,failed?[manual]:[manual,idle])
        assert.deepEqual(owner,lost||late?watch:[[...idle,...manual]])
        // HAP reverses entries within each packet for chronological processing.
        // Preserve packet order. This cannot establish what a phone displays.
        const chronological=packets=>packets.flatMap(packet=>packet.slice().reverse())
        assert.deepEqual(chronological(owner),chronological(watch))
        assert.equal(x.valve.snapshot()?.mode,failed?undefined:'idle')
        assert.equal(x.ch('StatusFault').value,Number(failed))
      }finally{for(const step of steps)step.release()}
    },{clientCount:2,coldDisplayLimit:8750,matchedClock:true,timers,writes:['stop']})
  }
})

test('the parent bridge routes recovered fields according to each controller subscription',async()=>{
  // Exercise all 15 non-empty sets, including reads without StatusFault.
  for(let mask=1;mask<16;mask++){
    await withClients(true,async({x,gate,get,listen,flush,clients,keys,failure})=>{
      const fields=keys.filter((key,i)=>mask & (1<<i))
      await listen(0,['Active'])
      await listen(1,['StatusFault'])
      const response=await get(0,fields)
      assert.deepEqual(response.map(r=>r.value??r.status),fields.map(k=>k==='StatusFault'?1:failure))
      flush()
      for(const heard of clients)heard.length=0
      // One more controller subscribes while recovery is still pending.
      await listen(2)
      gate.release()
      await tick()
      flush()
      const received=clients.map(rows=>rows.sort())
      // Either activity flag can be the only one a client watches. Force
      // the duration only when a client actually missed that field.
      const recovery=[...fields,'Active','InUse']
      const expected=[['Active'],['StatusFault'],keys].map(list=>
        list.filter(k=>k==='StatusFault'||recovery.includes(k)).map(k=>[k,0]).sort())
      assert.deepEqual(received,expected)
      assert.deepEqual((await get(0)).map(r=>r.value),[0,0,0,0])
      assert.equal(x.reads(),2)
    })
  }
})

// A manual run can still be in progress when Home reconnects. A later
// countdown confirms continued activity, not a second transition to On.
for(const elapsed of [7200,9400]){
  test('reopening a manual countdown with separate listeners at '+elapsed+' ms',async()=>{
    const late=elapsed>=8750
    for(const state of ['running','idle','frozen','invalid']){
      for(let mask=1;mask<16;mask++){
        await withClients(true,async({x,gate,get,listen,flush,clients,keys,failure})=>{
          const fields=keys.filter((_,i)=>mask & (1<<i))
          const context=state+' reading '+fields.join(', ')
          const sample=x.io.sample.bind(x.io)
          // Establish 120 seconds left through the real handler. Then let
          // that evidence expire before the next connection opens.
          x.io.ready=true
          const running=(row,seconds)=>({...row,mode:'manual',active:true,seconds})
          x.io.sample=async signal=>running(await sample(signal),120)
          assert.equal(await x.get('RemainingDuration'),120)
          x.advance(16000)
          x.io.ready=false
          const seconds=120-Math.floor((16000+elapsed)/1000)
          x.io.sample=async signal=>{
            const row=await sample(signal)
            if(state==='invalid')return {...row,verified:false}
            if(state==='idle')return row
            return running(row,state==='frozen'?120:seconds)
          }
          await listen(0,['Active'])
          await listen(1,['InUse'])
          await listen(2,['RemainingDuration','StatusFault'])
          const request=get(0,fields)
          await tick()
          x.advance(elapsed)
          gate.release()
          const reply=await request
          flush()
          await tick()
          flush()
          const valid=state==='running'||state==='idle'
          const active=Number(state==='running')
          const values={Active:active,InUse:active,RemainingDuration:active*seconds,StatusFault:0}
          const expected=fields.map(key=>valid && !late ? values[key] : key==='StatusFault'?1:failure)
          assert.deepEqual(reply.map(r=>r.value??r.status),expected,context)
          for(const [i,key] of ['Active','InUse'].entries()){
            const notify=state==='idle'||(late && active && fields.includes(key))
            assert.deepEqual(clients[i],notify?[[key,active]]:[],context)
          }
          const duration=clients[2].filter(([k])=>k==='RemainingDuration')
          assert.deepEqual(duration,valid?[['RemainingDuration',values.RemainingDuration]]:[],context)
          // The delayed callback sees fresh evidence before HAP commits
          // this GET. Only a requested fault can require correction here.
          const faults=clients[2].filter(([k])=>k==='StatusFault').map(([,v])=>v)
          assert.deepEqual(faults,!valid?[1]:late && fields.includes('StatusFault')?[1,0]:[],context)
          assert.equal(x.ch('StatusFault').value,Number(!valid),context)
          if(valid)for(const key of keys)assert.ok(!x.ch(key).statusCode,context)
          assert.equal(x.reads(),3,context) // Fixture idle, first countdown and one refresh.
        },{coldDisplayLimit:8750,matchedClock:true})
      }
    }
  })
}

test('a cold timeout reaches the other activity subscription once without a second GET',async()=>{
  for(const field of ['InUse','Active','RemainingDuration']){
    await withClients(true,async({x,gate,get,listen,clients,connections,failure})=>{
      const other=field==='Active'?'InUse':'Active'
      await listen(0,[other])
      await listen(1,['Active','InUse'])
      assert.equal((await get(0,[field]))[0].status,failure)
      assert.deepEqual(clients,[[],[],[]])
      for(const c of connections)c.handlingRequest=false
      gate.release()
      const until=performance.now()+2000
      while((!clients[0].length || clients[1].length<2) && performance.now()<until){
        await new Promise(resolve=>setTimeout(resolve,25))
      }
      const recovered=[[[other,0]],[['Active',0],['InUse',0]],[]]
      assert.deepEqual(clients.map(rows=>rows.sort()),recovered)
      assert.equal(x.reads(),2)
      x.advance(16000)
      assert.equal((await get(2,['StatusFault']))[0].value,0)
      assert.ok(connections.every(c=>!c.queuedEvents.length))
      assert.deepEqual(clients,recovered)
      assert.equal(x.reads(),3)
    })
  }
})

test('a late fault-only check reaches activity subscribers once without opening details',async()=>{
  await withClients(true,async({x,gate,get,listen,clients,connections})=>{
    await listen(0,['Active'])
    await listen(1,['InUse'])
    await listen(2,['RemainingDuration'])
    const checks=[get(0,['StatusFault']),get(1,['StatusFault'])]
    for(const check of checks)assert.equal((await check)[0].value,1)
    assert.equal(x.reads(),1)
    assert.deepEqual(clients,[[],[],[]])
    for(const c of connections)c.handlingRequest=false
    gate.release()
    const until=performance.now()+2500
    while((!clients[0].length||!clients[1].length)&&performance.now()<until){
      await new Promise(resolve=>setTimeout(resolve,25))
    }
    const once=[[['Active',0]],[['InUse',0]],[]]
    assert.deepEqual(clients,once)
    assert.equal(x.reads(),2)
    x.advance(16000)
    assert.equal((await get(2,['StatusFault']))[0].value,0)
    assert.equal(x.reads(),3)
    assert.deepEqual(clients,once)
    assert.ok(connections.every(c=>c.queuedEvents.length===0))
  })
})

test('two controllers in one turn share one activity recovery on the same opening',async()=>{
  for(const first of [true,false]){
    await withClients(true,async({gate,get,listen,flush,clients,failure})=>{
      await listen(0,['Active'])
      await listen(1,['InUse'])
      await listen(2,['RemainingDuration'])
      const fault=()=>get(0,['StatusFault'])
      const active=()=>get(1,['Active'])
      const [one,two]=await Promise.all(first?[fault(),active()]:[active(),fault()])
      assert.equal((first?one:two)[0].value,1)
      assert.equal((first?two:one)[0].status,failure)
      gate.release()
      await tick()
      flush()
      assert.deepEqual(clients,[[['Active',0]],[['InUse',0]],[]])
    })
  }
})

test('the Home HTTP handler recovers both activity fields for combined and pipelined reads',async()=>{
  const {createServer}=require('node:http')
  const {Duplex}=require('node:stream')
  // Feed the HTTP parser directly. No listener, persisted pairing or radio.
  async function check(order,mode){
    await withClients(true,async({gate,keys,listen,flush,clients,parent,connections,failure})=>{
      const hap=parent._server, client=connections[0]
      await listen(0,keys.slice(0,3))
      client.isAuthenticated=()=>true
      hap.accessoryInfo={username:'synthetic'}
      const requests=mode==='combined'?[order]:order.map(k=>[k])
      const codes=[],seen=[],replies=[]
      const finished=latch()
      hap.on('get-characteristics',(conn,request,reply)=>{
        assert.equal(conn,client)
        const index=seen.length
        seen.push(request.ids.map(({iid})=>keys[iid-10]))
        parent.handleGetCharacteristics(conn,request,(error,result)=>{
          assert.ifError(error)
          replies[index]=request.ids.map(({iid})=>{
            const row=result.characteristics.find(r=>r.iid===iid&&r.aid===2)
            return row.value??row.status
          })
          reply(error,result)
        })
      })
      const parser=createServer((req,res)=>{
        res.once('finish',()=>{
          codes.push(res.statusCode)
          if(codes.length===requests.length)finished.release()
        })
        hap.handleRequestOnHAPConnection(client,req,res)
      })
      const stream=new Duplex({read(){},write(_chunk,_encoding,done){done()}})
      stream.setTimeout=stream.setNoDelay=()=>stream
      let timeout
      try{
        parser.emit('connection',stream)
        const messages=requests.map(list=>'GET /characteristics?id='+
          list.map(k=>'2.'+(keys.indexOf(k)+10)).join(',')+' HTTP/1.1\r\nHost: synthetic\r\n\r\n')
        if(mode==='separate'){
          stream.push(messages[0])
          await tick()
          stream.push(messages[1])
        }else stream.push(messages.join(''))
        await Promise.race([finished.wait,new Promise((_,fail)=>{
          timeout=setTimeout(()=>fail(Error('Incomplete HTTP response')),3000)
        })])
        assert.deepEqual(seen,requests)
        assert.deepEqual(codes,requests.map(list=>list.every(k=>k==='StatusFault')?200:207))
        assert.deepEqual(replies,requests.map(list=>list.map(k=>k==='StatusFault'?1:failure)))
        assert.equal(client.queuedEvents.length,0)
        gate.release()
        await tick()
        flush()
        const expected=['Active','InUse']
        if(order.includes('RemainingDuration'))expected.push('RemainingDuration')
        assert.deepEqual(clients.map(rows=>rows.sort()),[expected.map(k=>[k,0]).sort(),[],[]])
      }finally{
        clearTimeout(timeout)
        stream.destroy()
        parser.close()
      }
    })
  }
  await check(['StatusFault'],'single')
  for(const field of ['Active','InUse','RemainingDuration']){
    await check([field],'single')
    for(const order of [['StatusFault',field],[field,'StatusFault']]){
      for(const mode of ['combined','pipelined','separate'])await check(order,mode)
    }
  }
})

test('a Stop queued before cold recovery cannot manufacture extra Off events',async()=>{
  const check=field=>withClients(true,async({x,gate,get,listen,flush,clients,failure})=>{
    await listen(0,['Active','InUse'])
    const pause=latch(),start=latch()
    const original=x.io.sample.bind(x.io)
    x.io.sample=async signal=>{
      start.release()
      await pause.wait
      return original(signal)
    }
    try{
      const [reply]=await get(0,[field])
      assert.equal(reply.value??reply.status,field==='StatusFault'?1:failure)
      gate.release()
      await start.wait
      const stop=x.set(0)
      assert.ok(x.valve.stopWaiting)
      pause.release()
      await stop
      flush()
      assert.equal(x.reads(),3)
      const repeated=field==='InUse'||field==='Active'?[[field,0]]:[]
      assert.deepEqual(clients,[repeated,[],[]])
    }finally{pause.release()}
  })
  for(const field of ['StatusFault','Active','InUse','RemainingDuration'])await check(field)
})

test('the extra activity recovery belongs to one cold read and cannot outlive failure or shutdown',async()=>{
  for(const mode of ['timely','manual','invalid','lost','closed']){
    const checkField=field=>withClients(true,async({x,gate,get,listen,flush,clients,failure})=>{
      await listen(0,['Active'])
      await listen(1,['InUse'])
      await listen(2,['RemainingDuration'])
      const original=x.io.sample.bind(x.io)
      x.io.sample=async signal=>{
        const value=await original(signal)
        if(mode==='lost')throw Error('link-transient')
        if(mode==='invalid')return {...value,verified:false}
        if(mode==='manual')return {...value,mode:'manual',active:true,seconds:47}
        return value
      }
      const check=get(0,[field])
      if(mode==='timely')gate.release()
      const [reply]=await check
      assert.equal(reply.value??reply.status,mode==='timely'?0:field==='StatusFault'?1:failure)
      if(mode==='closed')x.close()
      gate.release()
      await tick()
      flush()
      if(mode==='manual'){
        assert.deepEqual(clients,[[['Active',1]],[['InUse',1]],[['RemainingDuration',47]]])
      }else{
        assert.deepEqual(clients,[[],[],[]])
        if(mode==='lost'||mode==='invalid'){
          assert.equal(x.ch('StatusFault').value,1)
          x.io.sample=original
          x.advance(16000)
          assert.equal((await get(1,['Active']))[0].value,0)
          flush()
          // The originally missed field can still recover. The extra
          // activity updates must never carry over to an unrelated visit.
          assert.deepEqual(clients,['Active','InUse','RemainingDuration'].map(k=>k===field?[[k,0]]:[]))
        }
      }
    })
    for(const field of ['StatusFault','Active','InUse','RemainingDuration'])await checkField(field)
  }
})

// Read through the real parent and service serializers. The fake index keeps
// the test valve's four IIDs stable and never persists any pairing or cache.
function inventory({x,connections,parent,keys}){
  const ids=new Map()
  assert.ok(!parent._identifierCache)
  parent._identifierCache={
    getAID(){return 2},
    getIID(device,service,subtype,characteristic){
      const i=keys.findIndex(k=>x.ch(k).UUID===characteristic)
      if(i>=0)return 10+i
      const key=JSON.stringify([device,service,subtype,characteristic])
      if(!ids.has(key))ids.set(key,100+ids.size)
      return ids.get(key)
    },
    startTrackingUsage(){},stopTrackingUsageAndExpireUnused(){},save(){}
  }
  parent._assignIDs(parent._identifierCache)
  return async (i,refresh)=>{
    const group=(await parent.toHAP(connections[i],refresh)).find(v=>v.aid===2)
    const chars=group.services.flatMap(s=>s.characteristics)
    return keys.map((_,index)=>chars.find(c=>c.iid===10+index).value)
  }
}

test('a cold display timeout marks a cached fault even when Home read only one field',async()=>{
  for(const field of ['Active','InUse','RemainingDuration']){
    await withClients(true,async ctx=>{
      const {x,gate,get,listen,flush,clients,failure}=ctx
      const snapshot=inventory(ctx)
      await listen(0,['StatusFault'])
      await listen(1,[field])
      assert.deepEqual(await snapshot(2,false),[0,0,0,0])
      assert.equal((await get(0,[field]))[0].status,failure)
      assert.deepEqual(await snapshot(2,false),[0,0,0,1])
      flush()
      assert.deepEqual(clients,[[['StatusFault',1]],[],[]])
      assert.equal(x.reads(),1)
      gate.release()
      await tick()
      flush()
      assert.deepEqual(clients,[[['StatusFault',1],['StatusFault',0]],[[field,0]],[]])
      assert.deepEqual(await snapshot(2,false),[0,0,0,0])
      assert.equal(x.reads(),2)
    })
  }
})

test('overlapping accessory lists reflect a timeout and only a verified reading clears it',async()=>{
  for(const result of ['idle','manual','lost']){
    await withClients(true,async ctx=>{
      const {x,gate,parent,connections,keys,listen,flush,clients}=ctx
      const snapshot=inventory(ctx)
      // Exercise the parent's actual /accessories cache policy. The second
      // controller can see old values while the first request is in flight.
      const list=async index=>{
        const devices=await new Promise((resolve,reject)=>parent.handleAccessories(
          connections[index],(error,reply)=>error?reject(error):resolve(reply.accessories)))
        const chars=devices.find(d=>d.aid===2).services.flatMap(s=>s.characteristics)
        return keys.map((_,i)=>chars.find(c=>c.iid===10+i).value)
      }
      assert.equal(x.valve.displayIdle(),null)
      assert.equal(x.valve.snapshot(),null)
      if(result==='lost')x.io.broken=true
      if(result==='manual'){
        const sample=x.io.sample.bind(x.io)
        x.io.sample=async signal=>({...await sample(signal),active:true,seconds:47,mode:'manual'})
      }
      await listen(0)
      await listen(1)
      const prior=await snapshot(2,false)
      assert.deepEqual(prior,[0,0,0,0])
      let settled=false
      const request=list(0).finally(()=>{settled=true})
      const overlap=await list(1)
      // This reproduces stale data from the tested hosts. Reassess the
      // evidence if a later host no longer returns the prior list.
      assert.equal(settled,false)
      assert.deepEqual(overlap,prior)
      assert.equal(x.valve.snapshot(),null)
      assert.equal(x.reads(),1)
      const fault=[0,0,0,1]
      assert.deepEqual(await request,fault)
      assert.deepEqual(await list(1),fault)
      flush()
      assert.deepEqual(clients,[[],[['StatusFault',1]],[]])
      for(const client of clients)client.length=0
      gate.release()
      await tick()
      flush()
      const final=result==='lost'?fault:result==='manual'?[1,1,47,0]:[0,0,0,0]
      assert.deepEqual(await snapshot(2,false),final)
      assert.deepEqual(await list(2),final)
      const events=result==='lost'?[]:keys.map((key,i)=>[key,final[i]]).sort()
      assert.deepEqual(clients.map(c=>c.sort()),[events,events,[]])
      assert.equal(x.reads(),2)
    },{coldDisplayLimit:250})
  }
})

test('normal HomeKit batching delivers both edges after an Active-only timeout',async()=>{
  await withClients(true,async ctx=>{
    const {x,gate,get,listen,connections,clients,failure}=ctx
    const snapshot=inventory(ctx)
    await listen(0,['StatusFault'])
    await listen(2,['StatusFault'])
    assert.equal((await get(0,['Active']))[0].status,failure)
    for(const c of connections)c.handlingRequest=false
    gate.release()
    const until=performance.now()+2500
    while((clients[0].length<2||clients[2].length<2)&&performance.now()<until){
      await new Promise(resolve=>setTimeout(resolve,25))
    }
    const edges=[['StatusFault',1],['StatusFault',0]]
    assert.deepEqual(clients,[edges,[],edges])
    assert.deepEqual(await snapshot(1,true),[0,0,0,0])
    assert.equal(x.reads(),2)
  })
})

test('a timed-out display clears its fault only on a verified late sample',async()=>{
  for(const result of ['manual','bad','lost']){
    await withClients(true,async ctx=>{
      const {x,gate,get,listen,flush,clients,failure}=ctx
      const snapshot=inventory(ctx)
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async signal=>{
        if(result==='lost')x.io.broken=true
        return {...await sample(signal),active:true,seconds:41,mode:'manual',verified:result==='manual'}
      }
      await listen(0,['StatusFault'])
      await listen(1)
      assert.deepEqual((await get(0,['InUse','Active'])).map(row=>row.status),[failure,failure])
      flush()
      assert.deepEqual(clients,[[['StatusFault',1]],[['StatusFault',1]],[]])
      gate.release()
      await tick()
      flush()
      const changed=result==='manual'
      assert.deepEqual(await snapshot(2,false),changed?[1,1,41,0]:[0,0,0,1])
      assert.deepEqual(clients[0],changed?[['StatusFault',1],['StatusFault',0]]:[['StatusFault',1]])
      const readings=clients[1].filter(([k])=>k!=='StatusFault')
      assert.deepEqual(readings.sort(),changed?[['Active',1],['InUse',1],['RemainingDuration',41]]:[])
      assert.deepEqual(clients[2],[])
      assert.equal(x.reads(),2)
    })
  }
})

test('an independent later fault query cannot conceal an expired display read',async()=>{
  await withClients(true,async ctx=>{
    const {x,gate,get,listen,flush,clients,failure}=ctx
    const snapshot=inventory(ctx)
    await listen(0,['StatusFault'])
    const first=get(0,['Active'])
    await new Promise(resolve=>setTimeout(resolve,40))
    const later=get(1,['StatusFault'])
    assert.equal((await first)[0].status,failure)
    assert.deepEqual(await snapshot(2,false),[0,0,0,1])
    gate.release()
    assert.equal((await later)[0].value,0)
    flush()
    assert.deepEqual(clients,[[['StatusFault',1],['StatusFault',0]],[],[]])
    assert.equal(x.reads(),2)
  },{coldDisplayLimit:120})
})

// A successful offer made while the controller is absent reaches nobody.
// Wait for publication before the subscription and do not allow another GET.
for(const state of ['idle','manual']){
  test('the first listener after a missed overview gets fresh '+state+' once on return',async()=>{
    for(const reconnect of [false,true])await withClients(true,async({x,gate,get,listen,flush,clients,keys,failure})=>{
      const fields=keys.slice(0,3)
      const sample=x.io.sample.bind(x.io)
      if(state==='manual')x.io.sample=async s=>({...await sample(s),active:true,mode:'manual',seconds:58})
      if(reconnect)await listen(0,fields)
      const request=get(0,fields)
      await tick()
      if(reconnect)await listen(0,fields,false)
      x.advance(9400)
      gate.release()
      assert.deepEqual((await request).map(r=>r.status),fields.map(()=>failure))
      await tick()
      flush()
      assert.equal(x.valve.snapshot()?.mode,state)
      assert.deepEqual(clients,[[],[],[]])
      x.advance(1150)
      await listen(0,fields)
      await tick()
      flush()
      const expected=state==='idle'?[0,0,0]:[1,1,57]
      assert.deepEqual(clients[0].sort(),fields.map((k,i)=>[k,expected[i]]).sort())
      clients[0].length=0
      await listen(0,fields,false)
      await listen(0,fields)
      await tick()
      flush()
      assert.deepEqual(clients,[[],[],[]])
      assert.equal(x.reads(),2)
    },{coldDisplayLimit:8750,matchedClock:true})
  })
}
test('the first listener gets at most one return offer even when the old HAP queue lost the event',async()=>{
  for(const when of ['before','after','between','lost'])await withClients(true,async({x,gate,get,listen,flush,clients,keys,failure})=>{
    const fields=keys.slice(0,3)
    const expected=fields.map(k=>[k,0]).sort()
    if(when==='before'||when==='lost')await listen(0,fields)
    const sends=[]
    for(const key of fields){
      const ch=x.ch(key),send=ch.sendEventNotification.bind(ch)
      ch.sendEventNotification=(value,...rest)=>{
        if(ch.subscriptions)sends.push([key,value])
        return send(value,...rest)
      }
    }
    const request=get(0,fields)
    await tick()
    x.advance(9400)
    gate.release()
    assert.deepEqual((await request).map(r=>r.status),fields.map(()=>failure))
    if(when==='between')await listen(0,fields)
    await tick()
    // HAP filters pending events again when the queue drains. The earlier
    // offer cannot tell the bridge whether a returning listener received it.
    if(when==='lost')await listen(0,fields,false)
    flush()
    if(when==='lost'||when==='after'){
      assert.deepEqual(clients[0],[])
      sends.length=0
      await listen(0,fields)
    }
    await tick()
    flush()
    assert.deepEqual(clients[0].sort(),expected,when)
    assert.deepEqual(sends.sort(),expected,when)
    clients[0].length=sends.length=0
    for(let i=0;i<2;i++){
      await listen(0,fields,false)
      await listen(0,fields)
      await tick()
      flush()
      // One new chance even if an earlier listener got the original.
      const extra=when==='before' && i===0 ? expected : []
      assert.deepEqual(clients[0].sort(),extra,when)
      assert.deepEqual(sends.sort(),extra,when)
      clients[0].length=sends.length=0
    }
    assert.equal(x.reads(),2)
  },{coldDisplayLimit:8750,matchedClock:true})
})
test('the first listener gets fresh idle when a field expires at the final delivery check',async()=>{
  await withClients(true,async({x,gate,get,listen,flush,clients,failure})=>{
    const request=get(0,['Active'])
    await tick()
    const snap=x.valve.snapshot.bind(x.valve)
    let stalled=false
    x.valve.snapshot=()=>{
      if(!stalled && x.reads()===2 && !x.valve.pending){x.advance(1);stalled=true}
      return snap()
    }
    x.advance(8749)
    gate.release()
    assert.equal((await request)[0].status,failure)
    assert.ok(stalled)
    await tick()
    flush()
    await listen(0,['Active','InUse'])
    await tick()
    flush()
    assert.deepEqual(clients[0],[['Active',0]])
    assert.equal(x.reads(),2)
  },{coldDisplayLimit:8750,matchedClock:true})
})
test('a returning listener cannot revive a stale, retired, superseded or timely reading',async()=>{
  for(const mode of ['expiry','retired','replaced','timely','other field','shutdown','left',
    'newer','held','tap','same-turn tap','last second','expired in queue','fault']){
    await withClients(true,async({x,gate,get,listen,flush,clients,failure,parent,connections})=>{
      const field='Active'
      if(mode==='last second'){
        const sample=x.io.sample.bind(x.io)
        x.io.sample=async s=>({...await sample(s),active:true,mode:'manual',seconds:1})
      }
      const request=get(0,[field])
      await tick()
      x.advance(mode==='timely'?8749:9400)
      gate.release()
      const [row]=await request
      if(mode==='timely')assert.equal(row.value,0)
      else assert.equal(row.status,failure)
      if(mode!=='same-turn tap')await tick()
      flush()
      if(mode==='expiry')x.advance(3000)
      if(mode==='last second')x.advance(1000)
      if(mode==='retired')x.io.ready=false
      if(mode==='replaced')x.io.sampledWorker=false
      if(mode==='shutdown')x.close()
      if(mode==='newer' || mode==='held'){
        x.io.sampledWorker=false
        const sample=x.io.sample.bind(x.io)
        x.io.sample=async s=>{const row=await sample(s);x.io.sampledWorker=true;return row}
      }
      if(mode==='newer')await x.valve.read({refresh:true})
      const hold=latch()
      let operation
      try{
        if(mode==='held'){
          const sample=x.io.sample.bind(x.io)
          x.io.sample=async s=>{await hold.wait;return sample(s)}
          operation=x.valve.read({refresh:true})
          await tick()
        }
        if(mode.endsWith('tap')){
          x.io.binding={control:false}
          const result=await new Promise((resolve,reject)=>parent.handleSetCharacteristics(connections[0],
            {characteristics:[{aid:2,iid:10,ev:true,value:1}]},
            (error,response)=>error?reject(error):resolve(response.characteristics)))
          assert.equal(result[0].status,failure)
        }else{
          await listen(0,mode==='other field'?['InUse','RemainingDuration','StatusFault']:[field])
          if(mode==='left')await listen(0,[field],false)
          if(mode==='expired in queue')x.advance(3000)
          if(mode==='fault')x.ch('StatusFault').updateValue(1)
        }
        await tick()
        flush()
        assert.deepEqual(clients,[[],[],[]],mode)
        if(mode.endsWith('tap'))assert.equal(x.ch(field).statusCode,failure)
        if(mode==='shutdown')for(const event of ['subscribe','unsubscribe'])assert.equal(x.ch(field).listenerCount(event),0)
      }finally{
        hold.release()
        await operation
      }
      assert.equal(x.reads(),mode==='held'||mode==='newer'?3:2,mode)
    },{coldDisplayLimit:8750,matchedClock:true})
  }
})
test('the first listener handles a failed notification once without another sample',async()=>{
  await withClients(true,async({x,gate,get,listen,clients,keys,failure,flush})=>{
    const fields=keys.slice(0,3)
    const request=get(0,fields)
    await tick()
    x.advance(9400)
    gate.release()
    assert.deepEqual((await request).map(r=>r.status),fields.map(()=>failure))
    await tick()
    let attempts=0
    for(const field of fields)x.ch(field).sendEventNotification=()=>{attempts++;throw Error('private detail')}
    for(let n=0;n<2;n++){
      await listen(0,fields)
      await tick()
      await tick()
      flush()
      await listen(0,fields,false)
    }
    assert.deepEqual(clients,[[],[],[]])
    assert.equal(attempts,3)
    assert.equal(x.reads(),2)
    assert.deepEqual(x.warnings,['Garden could not send a status update to Home. Check the valve details.'])
  },{coldDisplayLimit:8750,matchedClock:true})
})
test('a first listener reserves batching time for a missed reading, including worker transit',async()=>{
  for(const [mode,elapsed,delivery,expected] of [
    ['manual',249,0,true],['manual',250,0,false],['manual',999,0,false],
    ['manual',49,200,true],['manual',50,200,false],
    ['idle',2249,0,true],['idle',2250,0,false],['idle',1250,1000,false]
  ]){
    await withClients(true,async({x,gate,get,listen,flush,clients,keys,failure})=>{
      const fields=keys.slice(0,3),manual=mode==='manual'
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async signal=>{
        x.advance(delivery)
        return {...await sample(signal),mode,active:manual,seconds:Number(manual),deliveryAgeMs:delivery}
      }
      const read=get(0,fields)
      await tick()
      x.advance(9400)
      gate.release()
      assert.deepEqual((await read).map(c=>c.status),fields.map(()=>failure))
      await tick()
      flush()
      x.advance(elapsed)
      await listen(0,fields)
      await tick()
      x.advance(250)
      flush()
      assert.deepEqual(clients[0].sort(),expected?fields.map(k=>[k,Number(manual)]):[],mode+' at '+(elapsed+delivery))
      assert.equal(x.reads(),2)
    },{coldDisplayLimit:8750,matchedClock:true})
  }
})
test('a late listener gets only the missed field on its first subscription transition',async()=>{
  // A sole late subscriber also exercises the first-listener transition.
  for(const mode of ['sole','join','rejoin']){
    const {schedule,advance}=subscriptionClock()
    await withClients(true,async({x,gate,get,listen,flush,clients,keys,failure})=>{
      const brief=['Active','StatusFault']
      if(mode==='rejoin')await listen(0,brief)
      if(mode!=='sole')await listen(1)
      // Let only the first GET expire. The delivered sample and the later
      // refresh must not race a short wall-clock timeout on a busy runner.
      const first=get(0,brief)
      await tick()
      advance(x,8750)
      const result=await first
      assert.deepEqual(result.map(r=>r.value??r.status),[failure,1])
      if(mode==='rejoin')await listen(0,brief,false)
      flush()
      for(const heard of clients)heard.length=0
      const details=get(1)
      gate.release()
      assert.deepEqual((await details).map(r=>r.value),[0,0,0,0])
      flush()
      assert.deepEqual(clients[1].sort(),mode==='sole'?[]:[...brief,'InUse'].map(k=>[k,0]).sort())
      await listen(0,brief)
      await tick()
      flush()
      // The public event fires only when the first subscription arrives.
      // These unauthenticated test sockets cannot receive a directed event.
      assert.deepEqual(clients[0],mode==='sole'?[['Active',0]]:[])
      clients[0].length=0
      advance(x,8750+16000)
      assert.deepEqual((await get(1)).map(r=>r.value),keys.map(()=>0))
      flush()
      // A different reading must not repeat the old correction.
      assert.deepEqual(clients[0],[])
      assert.deepEqual((await get(0,brief)).map(r=>r.value),[0,0])
      assert.equal(x.reads(),3)
    },{coldDisplayLimit:8750,matchedClock:true,timers:schedule})
  }
})
test('a failed Start alone does not force Home to emit a duplicate Off event',async()=>{
  const x=await fixture({homeSession:true,async warm(){}})
  try{
    const sent=x.notifications()
    x.release()
    assert.equal(await x.get('Active'),0)
    x.io.broken=true
    await assert.rejects(x.set(1))
    sent.length=0
    x.io.broken=false
    x.io.onReady()
    await tick()
    assert.deepEqual(sent,[['StatusFault',0]])
    assert.deepEqual(x.writes,[])
  }finally{x.close()}
})
test('three hours of Home countdown reads log only watering and confirmed idle',async()=>{
  const info=[],fields=['Active','InUse','RemainingDuration']
  let remaining=10800,sequence=0
  const x=await fixture({homeSession:true,async warm(){},async sample(){
    return {active:remaining>0,mode:remaining?'manual':'idle',seconds:remaining,
      sequence:++sequence,verified:true,at:x.valve.clock()}
  }},undefined,true,m=>info.push([remaining,m]))
  try{
    x.release()
    for(;remaining>=0;remaining--){
      const on=Number(remaining>0)
      assert.deepEqual(await Promise.all(fields.map(x.get)),[on,on,remaining])
      // Let deferred logging finish before advancing the synthetic clock.
      await tick()
      x.advance(1000)
    }
    assert.equal(sequence,3601)
    assert.deepEqual(info,[[10800,'Timer reports watering.'],[0,'Timer reports idle. Bluetooth connected.']])
    assert.deepEqual(x.warnings,[])
    assert.deepEqual(x.writes,[])
  }finally{x.close()}
})
test('repeated lost readings stay quiet until an outage is sustained and produce one recovery',async()=>{
  const info=[],trace=[]
  const x=await fixture({homeSession:true,async warm(){}},m=>trace.push(m),true,m=>info.push(m))
  try{
    x.release()
    const idle='Timer reports idle. Bluetooth connected.'
    const good=async()=>{
      x.io.broken=false
      assert.equal(await x.get('Active'),0)
      await tick()
    }
    const lost=async()=>{
      x.io.broken=true
      await assert.rejects(x.get('Active'))
      assert.equal(x.valve.snapshot(),null)
      assert.equal(await x.get('StatusFault'),1)
      await tick()
    }
    await good()
    for(let i=0;i<30;i++){
      x.advance(15000)
      await lost()
      await good()
    }
    assert.deepEqual(info,[idle])
    assert.deepEqual(x.warnings,[])
    x.advance(15000)
    await lost()
    x.advance(59999)
    await lost()
    assert.deepEqual(x.warnings,[])
    x.advance(1)
    await lost()
    assert.equal(x.warnings.length,1)
    assert.match(x.warnings[0],/fresh reading/i)
    for(let i=0;i<30;i++){x.advance(60000);await lost()}
    assert.equal(x.warnings.length,1)
    await good()
    await good()
    assert.deepEqual(info,[idle,idle])
    assert.deepEqual(x.writes,[])
    assert.doesNotMatch(JSON.stringify([info,x.warnings,trace]),/link-transient|synthetic|\bC2:/i)
  }finally{x.close()}
})

test('a burst of unavailable workers logs one debug timing per minute per bridge',async()=>{
  for(let i=0;i<2;i++){
    const trace=[],info=[]
    let attempts=0
    const x=await fixture({homeSession:true,ready:false,async warm(){},async withReadyWorker(){
      attempts++
      throw Error('private link failure')
    }},m=>trace.push(m),true,m=>info.push(m))
    try{
      for(let n=0;n<60;n++){
        const all=await Promise.allSettled(['Active','InUse','RemainingDuration'].map(x.get))
        assert.ok(all.every(r=>r.status==='rejected'))
        x.advance(1000)
        await tick()
      }
      assert.equal(attempts,60)
      assert.equal(trace.length,1)
      await assert.rejects(x.get('Active'))
      await tick()
      assert.equal(trace.length,2)
      for(const line of trace)assert.equal(line,'Garden display. Worker unavailable. Result unavailable at 0 ms.')
      assert.deepEqual(info,[])
      assert.equal(x.warnings.length,1)
      assert.deepEqual(x.writes,[])
    }finally{x.release();x.close()}
  }
})

test('loss during watering warns immediately, once per run, and a new run gets its own warning',async()=>{
  const info=[]
  const x=await fixture({homeSession:true,async warm(){}},undefined,true,m=>info.push(m))
  try{
    x.release()
    for(let run=1;run<=2;run++){
      const sample=x.io.sample.bind(x.io)
      let seconds=59
      x.io.sample=async signal=>{
        const result=await sample(signal)
        return result.active?{...result,seconds}:result
      }
      await x.set(1)
      for(let i=0;i<4;i++){
        x.advance(3100)
        seconds-=3
        x.io.broken=true
        await assert.rejects(x.get('InUse'))
        await tick()
        assert.equal(x.warnings.length,run)
        assert.match(x.warnings[run-1],/watering.*flow/i)
        x.io.broken=false
        assert.equal(await x.get('Active'),1)
      }
      await x.set(0)
      x.io.sample=sample
      await tick()
      assert.equal(info.filter(m=>/watering/.test(m)).length,run)
      assert.equal(info.filter(m=>/idle/.test(m)).length,run)
    }
    assert.deepEqual(x.writes,['start','stop','start','stop'])
  }finally{x.close()}
})

test('a failed Stop during watering gets one warning per confirmed countdown, even without idle',async()=>{
  const info=[]
  const x=await fixture({homeSession:true,followManual:true,async warm(){}},undefined,true,m=>info.push(m))
  try{
    x.release()
    const sample=x.io.sample.bind(x.io)
    let seconds=6
    x.io.sample=async signal=>({...await sample(signal),mode:'manual',active:true,seconds})
    const fail=async()=>{
      x.io.broken=true
      const reject=()=>assert.rejects(x.set(0),code=>code===x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
      await Promise.all([reject(),reject()])
      await reject()
      await tick()
      x.io.broken=false
      assert.equal(x.ch('StatusFault').value,1)
      assert.equal(x.valve.snapshot(),null)
    }
    assert.equal(await x.get('Active'),1)
    x.advance(3100)
    await fail()
    assert.equal(x.warnings.length,1)
    assert.match(x.warnings[0],/watering.*Stop.*shutoff/i)
    // Another controller started a run while the link was lost. A single
    // jump cannot reset the warning. Two falling readings can.
    x.advance(4000)
    seconds=59
    await assert.rejects(x.get('Active'))
    await tick()
    assert.equal(x.warnings.length,1)
    x.advance(3100)
    seconds=56
    assert.equal(await x.get('RemainingDuration'),56)
    x.advance(1000)
    await fail()
    assert.equal(x.warnings.length,2)
    assert.equal(x.warnings[1],x.warnings[0])
    x.advance(3100)
    seconds=52
    assert.equal(await x.get('Active'),1)
    await fail()
    assert.equal(x.warnings.length,2)
    assert.deepEqual(info,['Timer reports watering.'])
    assert.deepEqual(x.writes,[])
  }finally{x.close()}
})

test('a corroborated replacement renews the first status loss and never silences an uncertain Stop',async()=>{
  const x=await fixture({homeSession:true,followManual:true,async warm(){}},undefined,true)
  try{
    x.release()
    const sample=x.io.sample.bind(x.io)
    let seconds=7
    x.io.sample=async signal=>({...await sample(signal),mode:'manual',active:true,seconds})
    const lose=async()=>{
      x.advance(3100)
      x.io.broken=true
      await assert.rejects(x.get('InUse'))
      await tick()
      x.io.broken=false
    }
    assert.equal(await x.get('Active'),1)
    await lose()
    assert.equal(x.warnings.length,1)
    seconds=59
    x.advance(5000)
    await assert.rejects(x.get('Active'))
    seconds=56
    x.advance(3100)
    assert.equal(await x.get('InUse'),1)
    await lose()
    assert.equal(x.warnings.length,2)
    assert.ok(x.warnings.every(m=>/watering.*shutoff/i.test(m)))
    seconds=53
    x.io.uncertain=true
    await assert.rejects(x.set(0))
    await tick()
    assert.deepEqual(x.writes,['stop'])
    assert.equal(x.warnings.length,3)
    assert.match(x.warnings[2],/unknown.*shutoff/i)
  }finally{x.close()}
})

test('jitter around the same countdown cannot rearm status or Stop warnings',async()=>{
  for(const stopping of [false,true]){
    const x=await fixture({homeSession:true,followManual:true,async warm(){}},undefined,true)
    try{
      x.release()
      const sample=x.io.sample.bind(x.io)
      let seconds=59
      x.io.sample=async signal=>({...await sample(signal),mode:'manual',active:true,seconds})
      assert.equal(await x.get('Active'),1)
      // Every other sample is suspect. The corroborated estimates alternate
      // by one second while the countdown continues toward the same finish.
      for(const [index,value] of [59,54,48,47,47,42,36,35,35,30,24,23].entries()){
        seconds=value
        x.advance(3000)
        if(index%2) assert.equal(await x.get('RemainingDuration'),value)
        else await assert.rejects(stopping?x.set(0):x.get('InUse'),
          code=>code===x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
        await tick()
        assert.equal(x.warnings.length,1)
      }
      assert.match(x.warnings[0],/watering.*shutoff/i)
      assert.equal(x.warnings[0].includes('Stop'),stopping)
      assert.deepEqual(x.writes,[])
    }finally{x.close()}
  }
})

test('one lost link and a queued Stop rejected before dispatch share the immediate warning',async()=>{
  const x=await fixture({homeSession:true,async warm(){},pinWorker:()=>x.io.ready},undefined,true)
  const gate=latch()
  try{
    x.release()
    const sample=x.io.sample.bind(x.io)
    x.io.sample=async signal=>({...await sample(signal),active:true,mode:'manual',seconds:59})
    assert.equal(await x.get('Active'),1)
    x.advance(3200)
    x.io.sample=async()=>{await gate.wait;x.io.ready=false;throw Error('link-transient')}
    const failed=op=>assert.rejects(op,code=>code===x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
    const read=failed(x.get('InUse'))
    await tick()
    const stop=failed(x.set(0))
    assert.ok(x.valve.stopWaiting)
    gate.release()
    await Promise.all([read,stop])
    await tick()
    assert.equal(x.warnings.length,1)
    assert.match(x.warnings[0],/watering.*Stop was not sent.*shutoff/i)
    assert.deepEqual(x.writes,[])
    assert.equal(x.ch('StatusFault').value,1)
  }finally{gate.release();x.close()}
})

test('a pending Stop never delays the first loss warning or claims an unsent command',async()=>{
  const x=await fixture({homeSession:true,async warm(){}},undefined,true)
  const gate=latch()
  try{
    x.release()
    const sample=x.io.sample.bind(x.io)
    x.io.sample=async signal=>({...await sample(signal),active:true,mode:'manual',seconds:59})
    assert.equal(await x.get('Active'),1)
    x.advance(3200)
    x.io.sample=async signal=>{
      x.io.sample=async signal=>({...await sample(signal),active:true,mode:'manual',seconds:56})
      throw Error('link-transient')
    }
    const request=x.io.request.bind(x.io)
    x.io.request=async command=>{await gate.wait;return request(command)}
    x.io.uncertain=true
    const read=assert.rejects(x.get('InUse'))
    const stop=assert.rejects(x.set(0))
    await read
    await tick()
    assert.equal(x.warnings.length,1)
    assert.match(x.warnings[0],/watering.*shutoff/i)
    assert.doesNotMatch(x.warnings[0],/Stop|sent/i)
    gate.release()
    await stop
    await tick()
    assert.deepEqual(x.writes,['stop'])
    assert.equal(x.warnings.length,2)
    assert.match(x.warnings[1],/unknown.*shutoff/i)
  }finally{gate.release();x.close()}
})

test('a fresh Start after an unseen end renews the warning without logging an inferred idle',async()=>{
  const info=[]
  const x=await fixture({homeSession:true,async warm(){}},undefined,true,m=>info.push(m))
  try{
    x.release()
    const normal=x.io.sample.bind(x.io)
    for(let run=1;run<=2;run++){
      if(run===2){
        x.advance(70000)
        x.io.broken=false
        // The previous watering ended during the outage. Only the new
        // control preflight sees idle. This is not a published reading.
        x.io.sample=async signal=>{
          x.io.sample=normal
          return {...await normal(signal),active:false,mode:'idle',seconds:0}
        }
      }
      await x.set(1)
      x.advance(3200)
      x.io.broken=true
      await assert.rejects(x.get('Active'))
      await tick()
      assert.equal(x.writes.length,run)
      assert.equal(x.warnings.filter(m=>/watering.*flow/.test(m)).length,run)
      assert.equal(info.filter(m=>/watering/.test(m)).length,run)
      assert.ok(info.every(m=>!m.includes('idle')))
    }
    assert.deepEqual(x.writes,['start','start'])
  }finally{x.close()}
})

test('a connected worker with no valid first reading warns once even without a visit',async()=>{
  const x=await fixture({homeSession:true,async warm(){},broken:true})
  try{
    x.release()
    x.io.onReady()
    await tick();await tick()
    assert.equal(x.warnings.length,1)
    assert.match(x.warnings[0],/first reading/i)
    assert.equal(x.ch('StatusFault').value,1)
    x.advance(61000)
    await assert.rejects(x.get('Active'))
    await tick()
    assert.equal(x.warnings.length,1)
    assert.deepEqual(x.writes,[])
  }finally{x.close()}
})

test('busy taps are bounded and distinct uncertain operations are never silenced',async()=>{
  const x=await fixture({homeSession:true,ready:false,async warm(){}})
  try{
    x.release()
    for(let i=0;i<30;i++)await assert.rejects(x.set(1))
    await tick()
    assert.equal(x.warnings.length,1)
    assert.deepEqual(x.writes,[])
    x.io.ready=true
    await x.set(1)
    x.io.uncertain=true
    const group=()=>Promise.allSettled(Array.from({length:12},()=>x.set(0)))
    for(let i=1;i<=2;i++){
      const responses=await group()
      assert.ok(responses.every(r=>r.status==='rejected'))
      await tick()
      assert.equal(x.warnings.filter(m=>/unknown.*flow/.test(m)).length,i)
      assert.equal(x.writes.filter(op=>op==='stop').length,i)
    }
    assert.doesNotMatch(x.warnings.join(' '),/ack|private/)
  }finally{x.close()}
})

test('repeated failed preflights share a warning per direction but can never hide an uncertain write',async()=>{
  const x=await fixture({homeSession:true,async warm(){}})
  try{
    x.release()
    assert.equal(await x.get('Active'),0)
    x.io.broken=true
    const reject=v=>assert.rejects(x.set(v),code=>code===x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
    for(let n=0;n<30;n++){
      await reject(1)
      await reject(0)
    }
    await tick()
    assert.equal(x.warnings.length,2)
    assert.match(x.warnings[0],/before Start/)
    assert.match(x.warnings[1],/before Stop.*shutoff/)
    assert.deepEqual(x.writes,[])
    x.advance(60000)
    await reject(1)
    x.io.broken=false
    x.io.uncertain=true
    await reject(1)
    await tick()
    assert.equal(x.warnings.length,4)
    assert.match(x.warnings[2],/before Start/)
    assert.match(x.warnings[3],/unknown.*flow/)
    assert.deepEqual(x.writes,['start'])
  }finally{x.close()}
})

test('a previous preflight warning cannot silence the first lost reading while watering',async()=>{
  const x=await fixture({homeSession:true,followManual:true,async warm(){},broken:true})
  try{
    x.release()
    await assert.rejects(x.set(1))
    await tick()
    assert.equal(x.warnings.length,1)
    x.io.broken=false
    await x.set(1)
    x.advance(3200)
    x.io.broken=true
    await assert.rejects(x.set(1))
    await tick()
    assert.equal(x.warnings.length,2)
    assert.match(x.warnings[1],/watering.*shutoff/i)
    assert.deepEqual(x.writes,['start'])
    assert.equal(x.valve.snapshot(),null)
    assert.equal(x.ch('StatusFault').value,1)
  }finally{x.close()}
})

test('queued Stops losing the warm worker before dispatch share the preflight warning',async()=>{
  let held=true
  const x=await fixture({homeSession:true,async warm(){},pinWorker:()=>held})
  try{
    x.release()
    const sample=x.io.sample.bind(x.io)
    for(let n=0;n<3;n++){
      x.advance(15000)
      held=true
      const gate=latch()
      x.io.sample=async signal=>{await gate.wait;return sample(signal)}
      const reading=x.get('Active')
      await tick()
      const stop=assert.rejects(x.set(0),code=>code===x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
      assert.ok(x.valve.stopWaiting)
      held=false
      gate.release()
      await Promise.allSettled([reading])
      await stop
      await tick()
    }
    assert.equal(x.warnings.length,1)
    assert.match(x.warnings[0],/before Stop.*shutoff/)
    assert.deepEqual(x.writes,[])
    assert.equal(x.reads(),3)
  }finally{x.close()}
})

test('a failed startup warns once through a prolonged outage and retires on shutdown',async()=>{
  for(const retire of [true,false]){
    const info=[]
    const x=await fixture({homeSession:true,ready:false,async warm(){throw Error('private startup')},
      async withReadyWorker(read){
        if(!this.online)throw Error('private retry')
        this.ready=true
        return read()
      }},undefined,true,m=>info.push(m),async()=>{throw Error('host log rejected')})
    try{
      if(retire){
        x.close();await tick()
        assert.deepEqual(x.warnings,[])
        continue
      }
      x.release()
      await tick()
      for(let i=0;i<3;i++){await assert.rejects(x.get('Active'));x.advance(60001);await tick()}
      assert.equal(x.warnings.length,1)
      assert.match(x.warnings[0],/^Bluetooth startup failed/)
      x.io.online=true
      assert.equal(await x.get('Active'),0)
      await tick()
      assert.deepEqual(info,['Timer reports idle. Bluetooth connected.'])
      assert.deepEqual(x.writes,[])
    }finally{if(!retire)x.close()}
  }
})

test('an unavailable warning logger cannot delay a refusal or block a later Stop',async()=>{
  for(const kind of ['throw','reject','stall']){
    const slow=latch()
    let calls=0
    const x=await fixture({homeSession:true,async warm(){}},undefined,true,undefined,()=>{
      calls++
      if(kind==='throw')throw Error('host logger')
      if(kind==='reject')return Promise.reject(Error('host logger'))
      return slow.wait
    })
    try{
      const failed=assert.rejects(x.set(1),code=>code===x.api.hap.HAPStatus.RESOURCE_BUSY)
      await tick();x.advance(6500);x.release()
      await failed
      assert.equal(calls,0)
      await tick()
      assert.equal(calls,1)
      assert.equal(await x.get('Active'),0)
      assert.deepEqual(x.writes,[])
      await x.set(1)
      await x.set(0)
      assert.deepEqual(x.writes,['start','stop'])
    }finally{x.release();slow.release();x.close()}
  }
})

test('a slow status log cannot turn a timely first reading into a Home timeout',async()=>{
  for(const elapsed of [8500,8749,8750,9400]){
    const gate=latch(),info=[],trace=[]
    const x=await fixture({homeSession:true,ready:false,coldDisplayLimit:8750,async warm(){},
      async withReadyWorker(read){
        await gate.wait
        this.ready=true
        return read()
      }},message=>trace.push(message),true,message=>{
        info.push(message)
        x.advance(900)
      })
    try{
      const calls=Promise.allSettled(['Active','InUse','RemainingDuration','StatusFault'].map(x.get))
      x.advance(6500)
      gate.release()
      await tick()
      x.advance(elapsed-6500)
      x.release()
      const results=await calls
      if(elapsed<8750)assert.deepEqual(results.map(r=>r.value),[0,0,0,0],'read at '+elapsed)
      else{
        assert.ok(results.slice(0,3).every(r=>r.reason===x.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE))
        assert.equal(results[3].value,1)
      }
      await tick()
      await tick()
      assert.deepEqual(info,['Timer reports idle. Bluetooth connected.'])
      assert.deepEqual(trace,['Garden display. Worker ready at 6500 ms. Result verified'+
        (elapsed<8750?'':' after a timeout')+' at '+elapsed+' ms.'])
      assert.equal(x.reads(),1)
      assert.deepEqual(x.writes,[])
    }finally{gate.release();x.release();x.close()}
  }
})
test('cold debug timings count only earlier settings from the reader that opened Bluetooth',async()=>{
  for(const [name,lead] of [['same',1200],['repeat',1200],['zone',651],['other',0],
    ['same tick',0],['limit',0],['first fault',700],['late join',0],['no reader',null],
    ['unknown',0],['already connecting',null],['last instant',2499],['after edit',0],
    ['newer',1000],['multiple',1000],['after gap',200],['burst',800],['one batch',0],
    ['fault delay',700],['edit while waiting',null]]){
    const messages=[],gate=latch()
    let count=0
    const x=await fixture({homeSession:true,ready:false,async warm(){},
      async withReadyWorker(read){
        count++
        await gate.wait
        this.ready=true
        return read()
      }},message=>messages.push(message),true)
    try{
      // A controller connection is an opaque object. Do not ask for any
      // property, log a field value or correlate different readers.
      const a=new Proxy({},{get(){throw Error('reader data')}})
      const b={}
      const read=(key,c)=>x.ch(key).handleGetRequest(c)
      const field=name==='zone'?'IsConfigured':'SetDuration'
      const reader=name==='no reader'?undefined:a
      const first=name==='other'?b:name==='unknown'?undefined:reader
      const local=read(field,first)
      if(name!=='one batch')assert.equal(await local,field==='IsConfigured'?1:60)
      if(name==='repeat'){x.advance(100);await read('IsConfigured',a)}
      if(name==='newer'||name==='multiple'){
        x.advance(2000)
        await read('IsConfigured',a)
        if(name==='multiple'){x.advance(500);await read('SetDuration',a)}
      }
      if(name==='after gap'){x.advance(2500);await read(field,a)}
      if(name==='burst')for(let i=0;i<12;i++){x.advance(100);await read(field,a)}
      if(name==='after edit')await x.ch('SetDuration').handleSetRequest(120,a)
      assert.equal(x.reads(),0)
      assert.equal(count,0)
      const waits={repeat:1100,'same tick':0,limit:2500,multiple:500,burst:100}
      x.advance(waits[name]??(lead||1200))
      if(name==='already connecting')x.io.opening=Promise.resolve()
      const deferred=name==='fault delay'||name==='edit while waiting'
      const firstDisplay=deferred||name==='first fault'||name==='late join'?'StatusFault':'Active'
      const reply=read(firstDisplay,name==='late join'?b:reader)
      if(name==='one batch')assert.equal(await local,60)
      if(deferred)x.advance(600)
      if(name==='edit while waiting')await x.ch('SetDuration').handleSetRequest(120,a)
      await tick()
      assert.equal(count,1)
      const joined=read('InUse',reader)
      await tick()
      assert.deepEqual(messages,[])
      x.advance(300)
      gate.release()
      x.release()
      assert.deepEqual(await Promise.all([reply,joined]),[0,0])
      await tick()
      await tick()
      const suffix=lead===null?'':lead?' Same connection read a setting '+lead+' ms earlier.':
        ' No earlier cold setting read recorded on this connection.'
      const ms=deferred?900:300
      assert.deepEqual(messages,[`Garden display. Worker ready at ${ms} ms. Result verified at ${ms} ms.`+suffix],name)
      assert.equal(x.reads(),1)
      assert.equal(count,1)
      assert.deepEqual(x.writes,[])
    }finally{gate.release();x.release();x.close()}
  }
})
test('a failed status logger cannot erase verified idle or prevent early Stop',async()=>{
  const info=[]
  const x=await fixture({homeSession:true,async warm(){}},undefined,true,message=>{
    info.push(message)
    if(info.length===2)return Promise.reject(Error('logger unavailable'))
    throw Error('logger unavailable')
  })
  try{
    x.release()
    assert.equal(await x.get('Active'),0)
    await x.set(1)
    assert.equal(await x.get('InUse'),1)
    await x.set(0)
    assert.equal(await x.get('Active'),0)
    assert.equal(await x.get('StatusFault'),0)
    await tick()
    await tick()
    assert.deepEqual(info,['Timer reports idle. Bluetooth connected.','Timer reports watering.',
      'Timer reports idle. Bluetooth connected.'])
    assert.deepEqual(x.writes,['start','stop'])
  }finally{x.release();x.close()}
})
test('a deferred status log retires with the bridge',async()=>{
  const info=[]
  const x=await fixture({homeSession:true,async warm(){}},undefined,true,message=>info.push(message))
  try{
    x.release()
    assert.equal(await x.get('Active'),0)
  }finally{x.close()}
  await tick()
  assert.deepEqual(info,[])
})
test('one redacted debug line separates worker delay from status and never controls the result',async()=>{
  for(const phase of ['timely','expired','queued','unavailable','no worker','broken logger','invalid times']){
    const late=phase==='expired'||phase==='queued'
    const gate=latch(),logs=[]
    let opens=0
    const x=await fixture({homeSession:true,ready:false,coldDisplayLimit:late?80:800,
      async warm(){},async withReadyWorker(read){
        opens++
        await gate.wait
        if(phase==='no worker')throw Error('private data from a device')
        this.ready=true
        if(phase==='invalid times')return read({linkMs:'private',profileMs:3000,otherMs:500})
        return read(late?{linkMs:3800,profileMs:2100,otherMs:600,extra:'private'}:undefined)
      }},message=>{
        logs.push(message)
        if(phase==='broken logger')throw Error('log failure')
      })
    try{
      const calls=Promise.allSettled(['Active','InUse','RemainingDuration','StatusFault'].map(x.get))
      if(phase==='expired')assert.equal((await calls)[0].status,'rejected')
      x.advance(6500)
      gate.release()
      await tick()
      assert.deepEqual(logs,[])
      const stop=phase==='queued'?x.set(0):undefined
      if(stop)assert.ok((await calls).slice(0,3).every(r=>r.status==='rejected'))
      x.io.broken=phase==='unavailable'
      x.advance(late?2900:1000)
      x.release()
      const result=await calls
      await stop
      assert.equal(result[0].status,['timely','broken logger','invalid times'].includes(phase)?'fulfilled':'rejected')
      await tick()
      await tick()
      const failed=['unavailable','no worker'].includes(phase)
      const ready=phase==='no worker'?'unavailable':'ready at 6500 ms'
      const end=phase==='no worker'?6500:late?9400:7500
      const outcome=failed?'unavailable':late?'verified after a timeout':'verified'
      const detail=late?' Last attempt took 3800 ms to connect, 2100 ms to check the profile and 600 ms for other work.':''
      assert.deepEqual(logs,['Garden display. Worker '+ready+'. Result '+outcome+' at '+end+' ms.'+detail])
      assert.equal(opens,1)
      assert.equal(x.reads(),phase==='no worker'?0:stop?2:1)
      assert.deepEqual(x.writes,[])
    }finally{gate.release();x.release();x.close()}
  }
})
test('a cold Home read shares the opening worker and accepts its first timely sample',async()=>{
  for(const faultFirst of [true,false]){
    const ready=latch()
    let opens=0
    const x=await fixture({homeSession:true,ready:false,async warm(){},
      async withReadyWorker(read){
        opens++
        await ready.wait
        this.ready=true
        setImmediate(()=>this.onReady?.())
        return read()
      }})
    try{
      const read=x.io.sample.bind(x.io)
      x.io.sample=signal=>{
        if(!x.io.ready)throw Error('Late profile')
        return read(signal)
      }
      const events=x.notifications()
      const keys=['Active','InUse','RemainingDuration','StatusFault']
      if(faultFirst)keys.reverse()
      const first=Promise.allSettled([x.get(keys[0])])
      await tick()
      const rest=Promise.allSettled(keys.slice(1).map(x.get))
      await tick()
      assert.equal(opens,1)
      assert.equal(x.reads(),0)
      x.advance(6750)
      ready.release()
      await tick()
      assert.equal(x.reads(),1)
      await assert.rejects(x.set(1))
      x.advance(1450)
      x.release()
      const values=[...await first,...await rest]
      assert.deepEqual(values.map(v=>v.value),[0,0,0,0])
      assert.equal(x.reads(),1)
      assert.ok(!events.some(([key,value])=>key==='StatusFault' && value===1))
      assert.deepEqual(x.writes,[])
    }finally{ready.release();x.release();x.close()}
  }
})
test('Home timeout releases its waiter, not the one cold status operation',async()=>{
  const opening=latch()
  let opens=0
  const x=await fixture({homeSession:true,limit:65,ready:false,async warm(){},
    async withReadyWorker(read){opens++;await opening.wait;this.ready=true;return read()}})
  try{
    const events=x.notifications()
    const values=await Promise.allSettled(['Active','StatusFault'].map(x.get))
    assert.equal(values[0].status,'rejected')
    assert.equal(values[1].value,1)
    assert.equal(opens,1)
    assert.equal(x.reads(),0)
    events.length=0
    opening.release()
    await tick()
    await assert.rejects(x.set(1))
    x.release()
    await tick()
    assert.equal(x.reads(),1)
    assert.deepEqual(events.sort(),[['Active',0],['InUse',0],['StatusFault',0]])
    assert.deepEqual(x.writes,[])
  }finally{opening.release();x.release();x.close()}
})
test('a longer cold display wait leaves the command deadline untouched',async()=>{
  const gate=latch()
  const x=await fixture({homeSession:true,ready:false,limit:35,coldDisplayLimit:550,async warm(){},
    async withReadyWorker(read){
      await gate.wait
      this.ready=true
      return read()
    }})
  try{
    x.release()
    const values=Promise.allSettled(['InUse','Active','RemainingDuration','StatusFault'].map(x.get))
    await new Promise(r=>setTimeout(r,70))
    gate.release()
    assert.deepEqual((await values).map(v=>v.value),[0,0,0,0])
    assert.equal(x.valve.limit,35)
    assert.equal(x.reads(),1)
    assert.deepEqual(x.writes,[])
  }finally{gate.release();x.close()}
})
for(const immediate of [false,true])test('fault-only startup rejects Start with immediate ready = '+immediate,async()=>{
  const gate=latch()
  const x=await fixture({homeSession:true,ready:false,warm(){
    return this.opening=gate.wait.then(()=>{
      this.ready=true
      setImmediate(()=>this.onReady?.())
    }).finally(()=>{this.opening=undefined})
  },async withReadyWorker(read){await this.opening;return read()}})
  try{
    const result=x.get('StatusFault')
    if(!immediate)await tick()
    gate.release()
    await tick()
    await tick()
    assert.equal(x.reads(),1)
    const refused=assert.rejects(x.set(1))
    x.release()
    await refused
    assert.equal(await result,0)
    assert.deepEqual(x.writes,[])
  }finally{gate.release();x.release();x.close()}
})
test('a transient failure after cold discovery never starts a second radio attempt',async()=>{
  let attempts=0
  const x=await fixture({homeSession:true,ready:false,async warm(){},
    async withReadyWorker(read){this.ready=true;return read()},
    async sample(){attempts++;this.ready=false;throw Error('link-transient')}})
  try{
    await assert.rejects(x.get('Active'))
    assert.equal(attempts,1)
    assert.equal(await x.get('StatusFault'),1)
    assert.deepEqual(x.writes,[])
  }finally{x.close()}
})
test('a failed cold setup does not reopen on a fault query or outlive shutdown',async()=>{
  for (const why of ['close','failed']){
    const gate=latch()
    let opens=0
    const x=await fixture({homeSession:true,ready:false,async warm(){},
      async withReadyWorker(read){
        opens++
        await gate.wait
        if(why==='failed')throw Error('connect-timeout')
        this.ready=true
        return read()
      }})
    try{
      const result=Promise.allSettled(['Active','StatusFault'].map(x.get))
      await tick()
      if(why==='close')x.close()
      gate.release()
      x.release()
      const values=await result
      assert.equal(values[0].status,'rejected')
      assert.equal(values[1].value,1)
      assert.equal(await x.get('StatusFault'),1)
      assert.equal(opens,1)
      assert.equal(x.reads(),0)
      assert.deepEqual(x.writes,[])
    }finally{gate.release();x.release();if(why!=='close')x.close()}
  }
})
test('an idle GET cannot outlive shutdown or a failed reconnect in the same turn',async()=>{
  for (const close of [true,false]){
    const x=await fixture({homeSession:true,async warm(){
      if(this.broken)throw Error('connect-timeout')
    }})
    try{
      x.release()
      assert.equal(await x.get('Active'),0)
      x.advance(11000)
      x.io.ready=false
      x.io.broken=!close
      const values=Promise.allSettled(['Active','InUse','RemainingDuration','StatusFault'].map(x.get))
      if(close)x.close()
      const results=await values
      assert.deepEqual(results.map(v=>v.status),['rejected','rejected','rejected','fulfilled'])
      assert.equal(results[3].value,1)
      assert.equal(x.valve.snapshot(),null)
      assert.equal(x.reads(),1)
      assert.deepEqual(x.writes,[])
    }finally{if(!close)x.close()}
  }
})
test('a Home fault query in the same batch uses the fresh status, in either order',async()=>{
  for(const keys of [['Active','StatusFault'],['StatusFault','Active']]){
    const x=await fixture()
    try{
      const res=Promise.all(keys.map(x.get))
      await tick(); x.release()
      assert.deepEqual(await res,[0,0])
      assert.equal(x.reads(),1)
      assert.deepEqual(x.writes,[])
    }finally{x.close()}
  }
})
test('Home reading InUse during a Start waits for the observed result',async()=>{
  const x=await fixture()
  try{
    const r=Promise.allSettled([x.set(1),x.get('InUse'),x.get('RemainingDuration'),x.get('StatusFault')])
    await tick();x.release()
    const values=await r
    assert.deepEqual(values.map(v=>v.status),Array(4).fill('fulfilled'))
    assert.deepEqual(values.slice(1).map(v=>v.value),[1,59,0])
    assert.deepEqual(x.writes,['start'])
  }finally{x.close()}
})
for (const command of ['start','stop']) {
  test('a fresh observation corrects Active once after uncertain '+command,async()=>{
    const target=Number(command==='start')
    const writes=target?['start']:['start','stop']
    for (const applied of [false,true]) for (const lost of ['ack','confirmation']) {
      await withClients(true,async({x,get,listen,flush,clients,connections,failure})=>{
        x.io.ready=true
        if(target)await x.get('InUse')
        else await x.set(1)
        await listen(0,['Active'])
        await listen(1,['StatusFault'])
        const request=x.io.request.bind(x.io)
        const read=x.io.sample.bind(x.io)
        let unavailable=false
        x.io.request=async cmd=>{
          // The valve can change even when no acknowledgment arrives.
          if(applied)await request(cmd)
          else x.writes.push(cmd.action)
          unavailable=true
          if(lost==='ack')throw Error('ack')
        }
        x.io.sample=async signal=>{
          const row=await read(signal)
          return unavailable?{...row,verified:false}:row
        }
        await assert.rejects(x.ch('Active').handleSetRequest(target,connections[0]),code=>code===failure)
        await tick()
        flush()
        assert.deepEqual(clients,[[],[['StatusFault',1]],[]])
        assert.equal(x.valve.snapshot(),null)
        assert.equal(x.valve.displayIdle(),null)
        // Even a second invalid sample must not send the old or requested
        // activity. The controller asks for time only, never Active.
        assert.equal((await get(2,['RemainingDuration']))[0].status,failure)
        await tick()
        flush()
        assert.deepEqual(clients,[[],[['StatusFault',1]],[]])
        unavailable=false
        const expected=applied?target:1-target
        const [reply]=await get(2,['RemainingDuration'])
        assert.equal(reply.value,expected?59:0)
        flush()
        await tick()
        flush()
        assert.deepEqual(clients,[[['Active',expected]],[['StatusFault',1],['StatusFault',0]],[]])
        for(const messages of clients)messages.length=0
        x.advance(16000)
        x.io.sample=async signal=>{
          const row=await read(signal)
          return row.active?{...row,seconds:43}:row
        }
        assert.equal((await get(2,['InUse']))[0].value,expected)
        await tick()
        flush()
        assert.deepEqual(clients,[[],[],[]])
      },{opensExpected:0,writes})
    }
  })
}

test('an uncertain command never tells a concurrent reader that flow is confirmed',async()=>{
  const x=await fixture()
  try{
    x.io.uncertain=true
    const r=Promise.allSettled([x.set(1),x.get('Active'),x.get('StatusFault')])
    x.release()
    const results=await r
    assert.deepEqual(results.map(a=>a.status),['rejected','rejected','fulfilled'])
    assert.equal(results[2].value,1)
    assert.equal(x.valve.snapshot(),null)
    assert.deepEqual(x.writes,['start'])
  }finally{x.close()}
})
test('a manual limit mismatch keeps idle visible and logs one unsent warning',async()=>{
  const x=await fixture({confirmsManualLimit:()=>false})
  try {
    x.release()
    for(let i=0;i<2;i++){
      await assert.rejects(x.set(1))
      assert.equal(await x.get('Active'),0)
      assert.equal(await x.get('StatusFault'),0)
    }
    await tick()
    assert.deepEqual(x.writes,[])
    assert.equal(x.warnings.filter(m=>m.includes('manual limit')).length,1)
    assert.ok(!x.warnings.some(m=>m.includes('too late') || m.includes('unconfirmed')))
  }finally{x.close()}
})
test('a slow preflight can report a current idle reading but can never replay Start',async()=>{
  const x=await fixture()
  try{
    const failed=assert.rejects(x.set(1))
    await tick();x.advance(6500);x.release()
    await failed;await tick()
    assert.deepEqual(x.writes,[])
    assert.equal(x.valve.snapshot()?.mode,'idle')
    assert.ok(x.warnings.some(m=>m.includes('Start was not sent')))
    assert.equal(x.reads(),1)
  }finally{x.close()}
})
test('one explicit tap during a short, connected status read takes a new reading before control',async()=>{
  const x=await fixture()
  try{
    const read=x.get('Active')
    await tick()
    const start=x.set(1)
    const dup=assert.rejects(x.set(1))
    assert.deepEqual(x.writes,[])
    x.advance(1100);x.release()
    await Promise.all([read,start,dup])
    assert.deepEqual(x.writes,['start'])
    assert.equal(x.reads(),3)
    assert.equal(await x.get('InUse'),1)
  }finally{x.close()}
})
test('a duplicate Start during a manual refresh preserves the observation without extending the run',async()=>{
  for(const owned of [true,false]){
    const x=await fixture({followManual:true})
    try{
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async()=>({...await sample(),active:true,mode:'manual',seconds:7})
      if(owned){
        x.valve.latest={active:true,mode:'manual',seconds:11,at:9000}
        x.valve.deadline=20000
        x.valve.watchUntil=25500
      }
      const read=x.get('Active')
      await tick()
      const start=x.set(1)
      x.advance(1100)
      x.release()
      const [active]=await Promise.all([read,start])
      assert.equal(active,1)
      assert.deepEqual(await Promise.all(['InUse','RemainingDuration','StatusFault'].map(x.get)),[1,7,0])
      assert.equal(x.valve.watchUntil,owned?25500:undefined)
      assert.equal(Boolean(x.valve.watcher),owned)
      assert.equal(x.reads(),1)
      assert.deepEqual(x.writes,[])
    }finally{x.close()}
  }
})
test('a Start joining an unknown or scheduled observation never reports manual success',async()=>{
  for(const mode of ['program','unknown']){
    const x=await fixture({followManual:true})
    try{
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async()=>({...await sample(),active:true,mode,seconds:7})
      const read=assert.rejects(x.get('Active'))
      await tick()
      const start=assert.rejects(x.set(1))
      x.release()
      await Promise.all([read,start])
      assert.equal(x.valve.snapshot(),null)
      assert.equal(x.valve.watcher,undefined)
      assert.deepEqual(x.writes,[])
    }finally{x.close()}
  }
})
test('an overlapping tap cannot survive disconnection, lengthy poll, failed read, shutdown or Stop',async()=>{
  for(const reason of ['cold','late','failed','close','stop']){
    const x=await fixture()
    try{
      x.io.ready=reason!=='cold'
      const a=x.get('Active').catch(()=>{})
      await tick()
      const failed=assert.rejects(x.set(1))
      let stop
      if(reason==='stop')stop=x.set(0)
      if(reason==='close')x.close()
      if(reason==='late')x.advance(2200)
      if(reason==='failed')x.io.broken=true
      x.release()
      await Promise.all([a,failed,stop])
      assert.deepEqual(x.writes,[],reason)
    }finally{x.close()}
  }
})
test('a fault-only query can join the opening Home session and its single read',async()=>{
  const gate=latch()
  const x=await fixture({homeSession:true,ready:false,warm(){
    return this.opening=gate.wait.then(()=>{
      this.ready=true
      setImmediate(()=>this.onReady?.())
    }).finally(()=>{this.opening=undefined})
  }})
  try{
    const fault=x.get('StatusFault')
    await tick()
    gate.release()
    x.release()
    assert.equal(await fault,0)
    assert.equal(x.reads(),1)
    assert.deepEqual(x.writes,[])
  }finally{x.close()}
})
test('a stale overview refreshes once, even when StatusFault arrives before valve details',async()=>{
  for(const details of [false,true]){
    const gate=latch()
    const x=await fixture({homeSession:true,async warm(){}})
    try{
      x.release()
      assert.equal(await x.get('Active'),0)
      x.advance(14999)
      assert.equal(await x.get('StatusFault'),0)
      assert.equal(x.reads(),1)
      x.advance(1)
      x.io.ready=false
      const sample=x.io.sample.bind(x.io)
      let opened=0
      x.io.sample=async signal=>{
        opened++
        await gate.wait
        x.io.ready=true
        return sample(signal)
      }
      const first=x.get('StatusFault')
      await tick()
      const rest=(details?['Active','InUse','RemainingDuration','StatusFault']:['StatusFault']).map(x.get)
      gate.release()
      assert.deepEqual(await Promise.all([first,...rest]),Array(rest.length+1).fill(0))
      assert.equal(opened,1)
      assert.equal(x.reads(),2)
      assert.deepEqual(x.writes,[])
    }finally{gate.release();x.close()}
  }
})
test('a cold fault-only read cannot admit a Start as the connection becomes ready',async()=>{
  const x=await fixture({homeSession:true,ready:false,async warm(){}})
  try{
    const sample=x.io.sample.bind(x.io)
    x.io.sample=signal=>{
      x.io.ready=true
      return sample(signal)
    }
    const fault=x.get('StatusFault')
    await tick()
    assert.equal(x.reads(),1)
    const refused=assert.rejects(x.set(1))
    x.release()
    await refused
    assert.equal(await fault,0)
    assert.equal(x.reads(),1)
    assert.deepEqual(x.writes,[])
  }finally{x.release();x.close()}
})
test('a status-only Home overview can refresh manual time without owning the countdown',async()=>{
  const x=await fixture({homeSession:true,async warm(){},binding:{control:false},localCountdown:false})
  try{
    let seconds=60
    const sample=x.io.sample.bind(x.io)
    x.io.sample=async signal=>({...await sample(signal),active:true,mode:'manual',seconds})
    x.release()
    assert.equal(await x.get('RemainingDuration'),60)
    x.advance(2999)
    assert.equal(await x.get('StatusFault'),0)
    assert.equal(x.reads(),1)
    x.advance(1)
    seconds=57
    assert.equal(await x.get('StatusFault'),0)
    assert.equal(x.reads(),2)
    assert.equal(await x.get('RemainingDuration'),57)
    assert.equal(x.valve.watcher,undefined)
    for(const value of [0,1])await assert.rejects(x.set(value))
    assert.deepEqual(x.writes,[])
  }finally{x.close()}
})
test('a fault-only refresh waits after failed status or control and never replays a command',async()=>{
  for(const failure of ['status','start','startup']){
    const x=await fixture({homeSession:true,async warm(){
      if(failure==='startup')throw Error('connect-timeout')
    }})
    try{
      x.release()
      if(failure==='status'){
        await x.get('Active')
        x.advance(15000)
        x.io.broken=true
        assert.equal(await x.get('StatusFault'),1)
        assert.equal(x.valve.latest,undefined)
        x.io.broken=false
      }else if(failure==='start'){
        x.io.uncertain=true
        await assert.rejects(x.set(1))
      }else await tick()
      const attempts=x.reads()
      assert.equal(await x.get('StatusFault'),1)
      x.advance(14999)
      assert.equal(await x.get('StatusFault'),1)
      assert.equal(x.reads(),attempts)
      x.advance(1)
      assert.equal(await x.get('StatusFault'),0)
      assert.equal(x.reads(),attempts+1)
      assert.deepEqual(x.writes,failure==='start'?['start']:[])
    }finally{x.close()}
  }
})
test('an overview cannot initiate a read outside Home, after closure or past its budget',async()=>{
  for(const why of ['non-home','closed','late']){
    const x=await fixture({homeSession:why!=='non-home',async warm(){}})
    try{
      x.release()
      await x.get('Active')
      x.advance(15000)
      const fault=x.get('StatusFault')
      if(why==='closed')x.close()
      if(why==='late')x.advance(x.io.limit)
      assert.equal(await fault,1)
      assert.equal(x.reads(),1)
      assert.deepEqual(x.writes,[])
    }finally{x.close()}
  }
})
test('a stalled or rejected connection never presents idle and does not start a read',async()=>{
  for (const why of ['timeout','failed','closed']){
    const gate=latch()
    const x=await fixture({limit:40,homeSession:true,ready:false,warm(){
      return this.opening=gate.wait.then(()=>{if(why==='failed')throw Error('link-transient')})
    }})
    try{
      const fault=x.get('StatusFault')
      await tick()
      if(why==='closed')x.close()
      if(why!=='timeout')gate.release()
      assert.equal(await fault,1)
      assert.equal(x.reads(),0)
      assert.deepEqual(x.writes,[])
    }finally{gate.release();x.close()}
  }
})
test('Home recovers once from a quick Bluetooth drop during a display read',async()=>{
  const x=await fixture({homeSession:true,async warm(){}})
  let attempts=0
  try{
    const sample=x.io.sample.bind(x.io)
    x.io.sample=async signal=>{
      if(++attempts===1){x.io.ready=false;throw Error('link-transient')}
      x.io.ready=true
      return sample(signal)
    }
    x.release()
    const values=await Promise.all(['Active','InUse','RemainingDuration','StatusFault'].map(x.get))
    assert.deepEqual(values,[0,0,0,0])
    assert.equal(attempts,2)
    assert.equal(x.reads(),1)
    assert.deepEqual(x.writes,[])
  }finally{x.close()}
})
test('a slow opening after link loss includes discovery before the display handoff',async()=>{
  for(const handoff of [true,false])await withClients(true,async({x,gate,get,listen,flush,clients})=>{
    await listen(0,['Active'])
    await listen(1,['InUse'])
    x.io.ready=true
    const sample=x.io.sample.bind(x.io)
    let tries=0
    x.io.sample=async signal=>{
      tries++
      if(tries===1){
        x.io.ready=false
        throw Error('link-transient')
      }
      if(tries===2){
        x.advance(handoff?6700:4100)
        x.io.ready=true
        if(handoff)throw Error('Late profile')
      }
      x.advance(1500)
      return sample(signal)
    }
    gate.release()
    assert.deepEqual((await get(2)).map(r=>r.value),[0,0,0,0])
    flush()
    assert.equal(tries,handoff?3:2)
    assert.equal(x.reads(),2)
    assert.deepEqual(clients,[[['Active',0]],[['InUse',0]],[]])
  },{coldDisplayLimit:8750,opensExpected:handoff?1:0})
})

test('only a waiting Home reader can recover a quick loss during an idle refresh',async()=>{
  for(const scenario of ['alone','fault-only','recover','late-worker','second-loss','invalid','slow','closed','start','stop']){
    const gate=latch()
    let retries=0,opens=0
    const x=await fixture({homeSession:true,holdUntil:132000,coldDisplayLimit:8750,async warm(){},
      pinWorker(){return this.ready===true},
      async withReadyWorker(read){opens++;this.ready=true;return read()}
    },undefined,true)
    try{
      x.release()
      assert.equal(await x.get('Active'),0)
      const task=x.valve.watcher._onTimeout
      clearTimeout(x.valve.watcher)
      x.advance(9500)
      const sample=x.io.sample.bind(x.io)
      let first=true
      x.io.sample=async signal=>{
        if(first){
          first=false
          await gate.wait
          x.io.ready=false
          throw Error(scenario==='invalid'?'unknown-state':'link-transient')
        }
        retries++
        if(scenario==='second-loss')throw Error('link-transient')
        if(scenario==='late-worker'&&retries===1){
          x.io.ready=true
          throw Error('Late profile')
        }
        x.io.ready=true
        return sample(signal)
      }
      task()
      const original=x.valve.pending.result
      await tick()
      assert.equal(first,false)
      const fields=scenario==='alone'?[]:scenario==='fault-only'?['StatusFault']:['Active','InUse','RemainingDuration','StatusFault']
      const readers=Promise.allSettled(fields.map(x.get))
      const control=['start','stop'].includes(scenario)?Promise.allSettled([x.set(Number(scenario==='start'))]):null
      await tick()
      assert.equal(x.valve.pending.result,original)
      x.advance(scenario==='slow'?1201:1200)
      if(scenario==='closed')x.close()
      gate.release()
      const answer=await readers
      if(control)assert.equal((await control)[0].status,'rejected')
      if(['recover','late-worker'].includes(scenario)){
        assert.deepEqual(answer.map(r=>r.value),[0,0,0,0],scenario)
        assert.equal((await original).mode,'idle')
      }else{
        await assert.rejects(original)
        if(fields.length){
          assert.equal(answer.at(-1).value,1,scenario)
          assert.ok(answer.slice(0,-1).every(r=>r.status==='rejected'),scenario)
        }
      }
      assert.equal(retries,scenario==='late-worker'?2:['recover','second-loss'].includes(scenario)?1:0,scenario)
      assert.equal(opens,Number(scenario==='late-worker'),scenario)
      assert.deepEqual(x.writes,[])
    }finally{gate.release();x.close()}
  }
})

test('a lost ready link shares one cold display retry with independent reply deadlines',async()=>{
  for(const view of ['timely','late','full','invalid','closed','lost']){
    await withClients(true,async({x,gate,get,listen,flush,clients,keys,failure})=>{
      await listen(0,['Active'])
      await listen(1,['InUse'])
      await listen(2,['RemainingDuration'])
      x.io.ready=true
      const sample=x.io.sample.bind(x.io), prepare=x.io.withReadyWorker.bind(x.io)
      let attempts=0,opened=0
      x.io.withReadyWorker=read=>{opened++;return prepare(read)}
      x.io.sample=async signal=>{
        if(++attempts===1 || (view==='lost' && attempts===3)){
          x.io.ready=false
          throw Error('link-transient')
        }
        if(!x.io.ready){
          x.io.ready=true
          throw Error('Late profile')
        }
        const row=await sample(signal)
        return view==='invalid'?{...row,verified:false}:row
      }
      const fields=view==='full'?keys:['StatusFault']
      const first=get(0,fields)
      const next=async()=>{
        while(!attempts)await tick()
        await new Promise(resolve=>setTimeout(resolve,155))
        return get(1,['StatusFault'])
      }
      const second=next()
      if(view==='timely')gate.release()
      const values=rows=>rows.map(v=>v.value??v.status)
      assert.deepEqual(values(await first),view==='timely'?[0]:
        view==='full'?[failure,failure,failure,1]:[1])
      assert.equal(opened,1)
      if(view==='closed')x.close()
      if(view!=='timely')await assert.rejects(x.set(1))
      gate.release()
      const valid=['timely','late','full'].includes(view)
      assert.deepEqual(values(await second),[valid?0:1])
      await tick()
      flush()
      assert.deepEqual(clients,view==='late'?[[['Active',0]],[['InUse',0]],[]]:
        view==='full'?[[['Active',0]],[['InUse',0]],[['RemainingDuration',0]]]:[[],[],[]])
      assert.equal(x.ch('StatusFault').value,valid?0:1)
      assert.equal(attempts,view==='closed'?2:3)
      assert.equal(opened,1)
    },{coldDisplayLimit:390})
  }
})

test('Stop during replacement discovery queues once and keeps the original safety deadline',async()=>{
  for (const mode of ['manual','idle','expired','closed']) {
    const profile=latch(),opening=latch()
    let attempts=0,transfers=0
    const x=await fixture({homeSession:true,async warm(){},
      async withReadyWorker(){transfers++;throw Error('Unexpected display transfer')}})
    try {
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async signal=>{
        if(++attempts===1){x.io.ready=false;throw Error('link-transient')}
        if(attempts===2){
          opening.release()
          await profile.wait
          x.io.ready=true
          throw Error('Late profile')
        }
        const row=await sample(signal)
        return mode==='manual' && attempts===3 ? {...row,active:true,mode:'manual',seconds:55} : row
      }
      x.release()
      const read=Promise.allSettled([x.get('Active')])
      await opening.wait
      const op=x.valve.pending
      assert.equal(op.kind,'read')
      assert.equal(op.canJoin,false)
      await assert.rejects(x.set(1))
      const stop=Promise.allSettled([x.set(0),x.set(0)])
      assert.ok(x.valve.stopWaiting)
      assert.deepEqual(x.writes,[])
      if(mode==='expired')op.controller.abort()
      if(mode==='closed')x.close()
      profile.release()
      assert.equal((await read)[0].status,'rejected')
      const cancelled=mode==='expired'||mode==='closed'
      assert.deepEqual((await stop).map(v=>v.status),Array(2).fill(cancelled?'rejected':'fulfilled'))
      assert.deepEqual(x.writes,mode==='manual'?['stop']:[])
      assert.equal(attempts,cancelled?2:mode==='manual'?4:3)
      assert.equal(transfers,0)
      assert.equal(x.valve.snapshot()?.mode,cancelled?undefined:'idle')
    }finally{profile.release();x.close()}
  }
})

test('only a quick transport loss is retried once, never a bad reply or control',async()=>{
  for (const why of ['twice','att-denied','status-format','slow','start','stop','background']){
    const x=await fixture({homeSession:true,async warm(){}})
    let attempts=0
    try{
      x.io.sample=async()=>{
        attempts++
        if(why==='slow')x.advance(1500)
        x.io.ready=false
        throw Error(['att-denied','status-format'].includes(why)?why:'link-transient')
      }
      const task=why==='start'?x.set(1):why==='stop'?x.set(0):why==='background'?x.valve.read():x.get('Active')
      await assert.rejects(task)
      assert.equal(await x.get('StatusFault'),1)
      assert.equal(attempts,why==='twice'?2:1,why)
      assert.deepEqual(x.writes,[])
    }finally{x.close()}
  }
})
test('the recovery window never admits a Start or survives shutdown or a Stop',async()=>{
  for(const why of ['start','shutdown','stop']){
    const x=await fixture({homeSession:true,async warm(){}})
    let attempts=0
    try{
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async signal=>{
        if(++attempts===1){x.io.ready=false;throw Error('link-transient')}
        x.io.ready=true
        return sample(signal)
      }
      x.release()
      const read=Promise.allSettled([x.get('Active')])
      await tick()
      if(why==='start'){
        x.io.ready=true
        await assert.rejects(x.set(1))
      }else if(why==='stop')await x.set(0)
      else x.close()
      const [result]=await read
      assert.equal(result.status,why==='start'?'fulfilled':'rejected')
      assert.equal(attempts,why==='shutdown'?1:2)
      assert.deepEqual(x.writes,[])
    }finally{x.close()}
  }
})
test('Home startup warms once and requests status only after connection',async()=>{
  let opens=0
  const x=await fixture({homeSession:true,ready:false,async warm(){
    opens++;await tick();this.ready=true;this.onReady()
  }})
  try{
    await tick();await tick()
    assert.equal(opens,1)
    assert.equal(x.reads(),1)
    x.release()
    await tick()
    assert.equal(x.valve.snapshot()?.mode,'idle')
    assert.deepEqual(x.writes,[])
  }finally{x.close()}
})
test('a late Home profile cannot authorize a delayed Start or invalidate the next read',async()=>{
  const x=await fixture({ready:false,homeSession:true,async warm(){}})
  try{
    const denied=assert.rejects(x.set(1))
    await tick()
    x.io.ready=true
    x.release()
    await denied
    assert.deepEqual(x.writes,[])
    assert.equal(await x.get('Active'),0)
    assert.deepEqual(x.writes,[])
  } finally{x.close()}
})
test('Home may reuse confirmed idle briefly while reconnecting, never for control',async()=>{
  let warms=0
  const x=await fixture({homeSession:true,async warm(){warms++}})
  try{
    x.release()
    assert.equal(await x.get('Active'),0)
    x.advance(12000)
    x.io.ready=false
    assert.deepEqual(await Promise.all(['Active','InUse','RemainingDuration','StatusFault'].map(x.get)),[0,0,0,0])
    assert.ok(warms>1)
    assert.equal(x.reads(),1)
    await assert.rejects(x.set(1))
    assert.deepEqual(x.writes,[])
    x.io.ready=true
    x.advance(3000)
    await x.get('Active')
    assert.equal(x.reads(),2)
    await x.set(1)
    assert.equal(x.reads(),4)
    assert.deepEqual(x.writes,['start'])
    x.advance(3500)
    x.io.broken=true
    await assert.rejects(x.get('Active'))
    assert.equal(await x.get('StatusFault'),1)
    assert.equal(x.valve.snapshot(),null)
  }finally{x.close()}
})
test('a failed Start discards the previous Home idle display immediately',async()=>{
  const x=await fixture({homeSession:true,async warm(){}})
  try{
    x.release()
    assert.equal(await x.get('Active'),0)
    x.io.uncertain=true
    await assert.rejects(x.set(1))
    x.io.broken=true
    await assert.rejects(x.get('Active'))
    assert.equal(await x.get('StatusFault'),1)
    assert.deepEqual(x.writes,['start'])
  }finally{x.close()}
})

// A paired overview requested these three fields together. Never depend on
// a StatusFault GET or a visit to settings to publish the verified sample.
test('an already listening overview reads remaining time first without requesting fault',async()=>{
  const requested=['RemainingDuration','InUse','Active']
  const activity=[['Active',0],['InUse',0]]
  for(const expires of [false,true]){
    await withClients(true,async({x,gate,listen,get,flush,clients,failure})=>{
      await listen(0,requested)
      await listen(1,['StatusFault'])
      const answer=get(0,requested)
      if(expires){
        assert.deepEqual((await answer).map(row=>row.status),requested.map(()=>failure))
        flush()
        assert.deepEqual(clients,[[],[['StatusFault',1]],[]])
        clients[1].length=0
      }
      x.advance(expires ? 9400 : 8500)
      x.io.holdUntil=x.valve.clock()+120000
      gate.release()
      if(!expires)assert.deepEqual((await answer).map(row=>row.value),[0,0,0])
      await tick();await tick()
      flush()
      assert.deepEqual(clients[0].sort(),expires ? [...activity,['RemainingDuration',0]] : activity)
      assert.deepEqual(clients[1],expires ? [['StatusFault',0]] : [])
      assert.deepEqual(clients[2],[])
      assert.equal(x.reads(),2)
      assert.equal(x.ch('StatusFault').value,0)
    })
  }
})
for(const initial of ['idle','manual','last second']){
  test('an expired '+initial+' reading faults the parent cache even when Home omits StatusFault',async()=>{
    await withClients(true,async ctx=>{
      const {x,get,gate,listen,clients,flush,failure}=ctx
      const snapshot=inventory(ctx)
      const fields=['RemainingDuration','InUse','Active']
      await listen(1,['StatusFault'])
      await listen(2,fields)
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async signal=>{
        x.advance(1600)
        const row=await sample(signal)
        if(initial==='manual')return {...row,active:true,seconds:47,mode:'manual'}
        if(initial==='last second')return {...row,active:true,seconds:1,deliveryAgeMs:999,mode:'manual'}
        return row
      }
      if(initial==='last second'){
        x.ch('RemainingDuration').once('change',()=>queueMicrotask(()=>x.advance(1)))
      }
      const first=get(0,fields)
      await tick()
      x.advance(6700)
      gate.release()
      let answer=await first
      await tick()
      flush()
      if(initial!=='last second'){
        assert.deepEqual(answer.map(r=>r.value),initial==='idle'?[0,0,0]:[1,1,47])
        for(const client of clients)client.length=0
        x.advance(initial==='idle'?14999:2999)
        const opening=get(0,fields)
        x.advance(1)
        answer=await opening
        await tick()
        flush()
      }
      assert.deepEqual(answer.map(r=>r.status),[failure,failure,failure])
      assert.equal(x.valve.snapshot(),null)
      assert.equal(x.valve.displayIdle(),null)
      assert.equal(x.reads(),2)
      // Read the actual parent cache, without a GET that could repair it.
      const cached=await snapshot(0,false)
      assert.equal(cached[3],1)
      assert.deepEqual(clients[1],[['StatusFault',1]])
      if(initial!=='idle')assert.ok(!clients[2].some(([,v])=>v===0))
      x.io.sample=sample
      await tick()
      assert.deepEqual((await get(0,fields)).map(r=>r.value),[0,0,0])
      await tick()
      flush()
      assert.equal(x.reads(),3)
      assert.deepEqual(await snapshot(0,false),[0,0,0,0])
      assert.deepEqual(clients[1],[['StatusFault',1],['StatusFault',0]])
    },{coldDisplayLimit:8750,matchedClock:true})
  })
}
test('a reader leaving during HomeKit batching can recover the one field dropped beside a resident listener',async()=>{
  await withClients(true,async({x,gate,get,listen,clients,connections,failure})=>{
    const fields=['Active','InUse','RemainingDuration']
    const reader=connections[0]
    for(const c of connections){
      c.isAuthenticated=()=>true
      c.handlingRequest=false
    }
    x.io.sampledWorker=true
    x.io.child={}
    await listen(1,fields)
    await listen(0,fields)
    assert.deepEqual((await get(0,fields)).map(c=>c.status),fields.map(()=>failure))
    gate.release()
    await tick()
    assert.ok(reader.queuedEvents.some(e=>e.iid===x.ch('Active').iid))
    await listen(0,['Active'],false)
    // Let HAP drain its own queue. Only the other reader keeps Active.
    await new Promise(resolve=>setTimeout(resolve,370))
    const values=keys=>keys.map(key=>[key,0]).sort()
    assert.deepEqual(clients[0].sort(),values(fields.slice(1)))
    assert.deepEqual(clients[1].sort(),values(fields))
    clients[0].length=clients[1].length=0
    await listen(0,['Active'])
    await new Promise(resolve=>setTimeout(resolve,530))
    assert.deepEqual(clients,[values(['Active']),[],[]])
    assert.equal(x.reads(),2)
  })
})
// Control only the plugin's timers. Drive Homebridge's actual queue at
// 250 ms so that these narrow gaps do not depend on CI scheduling jitter.
function subscriptionClock(){
  const timers=new Map()
  let now=0
  const schedule={
    setTimeout(fn,ms){
      const handle={unref(){return this}}
      timers.set(handle,{fn,at:now+ms})
      return handle
    },
    clearTimeout(handle){timers.delete(handle)}
  }
  function advance(x,end){
    assert.ok(end>=now)
    let count=0
    while(timers.size){
      const [handle,{fn,at}]=[...timers].sort((a,b)=>a[1].at-b[1].at)[0]
      if(at>end)break
      assert.ok(++count<=14 && at>=now)
      x.advance(at-now)
      now=at
      timers.delete(handle)
      fn()
    }
    x.advance(end-now)
    now=end
  }
  return {schedule,timers,advance}
}
async function stopWriterGap(mode){
  const {schedule,timers,advance}=subscriptionClock()
  const solo=mode==='solo',noop=mode==='already idle'
  await withClients(true,async({x,gate,get,listen,flush,clients,connections,keys,parent,failure})=>{
    const fields=keys.slice(0,3),owner=connections[1],steps=[latch(),latch(),latch()]
    const prior=mode==='partial'?['InUse']:mode==='new'?[]:fields
    const leave=mode==='active'?['Active']:prior
    const reread=mode==='new GET'?fields:mode==='one GET'?['Active']:[]
    const lost=mode==='lost ack',failed=lost||mode==='still manual'
    const sample=x.io.sample.bind(x.io),request=x.io.request.bind(x.io)
    let count=0,gets=0
    for(const key of keys){
      const ch=x.ch(key),read=ch.handleGetRequest.bind(ch)
      ch.handleGetRequest=(...args)=>{gets++;return read(...args)}
    }
    for(const c of connections)c.isAuthenticated=()=>true
    x.io.child={}
    x.io.sampledWorker=true
    x.io.sample=async signal=>{
      const i=count++
      await steps[i].wait
      const row=await sample(signal)
      if(i===0||(i===1&&!noop)||failed)return {...row,active:true,mode:'manual',seconds:[58,56,53][i]}
      return {...row,deliveryAgeMs:mode==='expired'?1800:0}
    }
    if(lost)x.io.request=async(...args)=>{
      await request(...args)
      await steps[2].wait
      throw Error('ack')
    }
    const zeros=fields=>fields.map(key=>[key,0]).sort()
    try{
      if(!solo)await listen(0,fields)
      if(prior.length)await listen(1,prior)
      gate.release()
      const read=get(0,fields)
      await tick()
      const stop=new Promise((resolve,reject)=>parent.handleSetCharacteristics(
        owner,{characteristics:[{aid:2,iid:x.ch('Active').iid,value:0}]},
        (err,r)=>err?reject(err):resolve(r.characteristics[0].status)))
      assert.ok(x.valve.stopWaiting)
      const done=Promise.allSettled([x.valve.stopWaiting])
      advance(x,4700)
      steps[0].release()
      assert.deepEqual((await read).map(c=>c.value),[1,1,58])
      await tick()
      advance(x,6950)
      // If watering already ended, the late preflight is the last read.
      if(!noop)steps[1].release()
      await tick()
      assert.deepEqual(x.writes,noop?[]:['stop'])
      advance(x,8750)
      assert.equal(await stop,failure)
      flush()
      for(const c of clients)c.length=0
      if(leave.length)await listen(1,leave,false)
      const end=lost?8800:9800
      advance(x,end)
      steps[noop?1:2].release()
      assert.equal((await done)[0].status,failed?'rejected':'fulfilled')
      await tick()
      assert.equal(x.valve.snapshot()?.mode,failed?undefined:'idle',mode)
      assert.equal(x.ch('StatusFault').value,Number(failed),mode)
      advance(x,end+250)
      flush()
      assert.deepEqual(clients[0].sort(),failed||solo?[]:zeros(fields),mode)
      assert.deepEqual(clients[1].sort(),failed?[]:zeros(prior.filter(k=>!leave.includes(k))),mode)
      for(const c of clients)c.length=0
      // Count offers as well as deliveries. HAP can coalesce repeats.
      const offers=[],send=owner.sendEvent.bind(owner)
      owner.sendEvent=(aid,iid,value,...args)=>{
        offers.push([keys[iid-10],value])
        return send(aid,iid,value,...args)
      }
      if(mode==='resident leaves')await listen(0,fields,false)
      if(mode==='worker')x.io.child={}
      if(mode==='revoked')owner.isAuthenticated=()=>false
      if(reread.length)assert.deepEqual((await get(1,reread)).map(c=>c.value),reread.map(()=>0))
      if(mode==='tap'){
        x.io.binding={control:false}
        await assert.rejects(x.set(0))
      }
      advance(x,end+500)
      if(!solo&&mode!=='resident leaves')await listen(2,fields)
      await listen(1,mode==='active'?leave:fields)
      advance(x,end+1000)
      flush()
      advance(x,end+2400)
      flush()
      const expected=['active','all','partial','solo','resident leaves','one GET'].includes(mode)?
        zeros(leave.filter(k=>!reread.includes(k))):[]
      assert.deepEqual(offers.sort(),expected,mode)
      assert.deepEqual(clients.map(c=>c.sort()),[[],expected,[]],mode)
      assert.equal(timers.size,0,mode)
      assert.equal(gets,fields.length+reread.length,mode)
      assert.equal(count,lost||noop?2:3,mode)
    }finally{for(const step of steps)step.release()}
  },{coldDisplayLimit:8750,matchedClock:true,timers:schedule,writes:noop?[]:['stop']})
}
for(const mode of ['active','all','partial','solo','resident leaves','one GET']){
  test('a returning Stop writer receives only its missed verified idle fields, '+mode,()=>stopWriterGap(mode))
}
test('a returning Stop writer cannot recover unconfirmed or superseded activity',async()=>{
  for(const mode of ['lost ack','still manual','already idle','worker','expired','revoked','tap','new','new GET'])
    await stopWriterGap(mode)
})
async function queueGap({leave=190,back=800,mode='idle',recover=true,delivery=0}){
  const {schedule,timers,advance}=subscriptionClock()
  await withClients(true,async({x,gate,get,listen,flush,clients,connections,failure})=>{
    const fields=['RemainingDuration','InUse','Active']
    const manual=mode==='manual'
    const sample=x.io.sample.bind(x.io)
    x.io.sample=async signal=>{
      x.advance(delivery)
      return {...await sample(signal),active:manual,mode:manual?'manual':'idle',
        seconds:manual?58:0,deliveryAgeMs:delivery}
    }
    x.io.child={}
    x.io.sampledWorker=true
    for(const client of connections) client.isAuthenticated=()=>true
    await listen(1,fields)
    await listen(0,fields)
    const request=get(0,fields)
    await tick()
    x.advance(9400)
    gate.release()
    assert.deepEqual((await request).map(c=>c.status),fields.map(()=>failure))
    await tick()
    const runTo=end=>advance(x,end)
    const expected=seconds=>[['Active',+manual],['InUse',+manual],['RemainingDuration',seconds]]
    const initial=expected(manual?58:0)
    runTo(leave)
    await listen(0,fields,false)
    if(mode==='shutdown'){
      x.close()
      assert.equal(timers.size,0)
      assert.equal(x.reads(),2)
      return
    }
    if(back<250){
      runTo(back)
      await listen(0,fields,true)
    }
    runTo(250)
    flush()
    assert.deepEqual(clients[1].sort(),initial,mode)
    assert.deepEqual(clients[0].sort(),back<250?initial:[],mode)
    if(mode==='fault')x.ch('StatusFault').updateValue(1)
    if(mode==='worker')x.io.child={}
    if(back>=250){
      runTo(back)
      await listen(0,fields,true)
    }
    runTo(2100)
    flush()
    assert.deepEqual(clients[1].sort(),initial,mode)
    assert.deepEqual(clients[0].sort(),recover?expected(manual?57:0):[],mode)
    assert.equal(timers.size,0)
    assert.equal(x.reads(),2)
  },{coldDisplayLimit:8750,matchedClock:true,timers:schedule})
}
test('a late subscription gap before the HomeKit queue drains recovers three missed fields',async()=>{
  await queueGap({})
  await queueGap({leave:210,back:1000,mode:'manual'})
})
test('a late subscription gap cannot repeat an early return or revive a stale or retired sample',async()=>{
  await queueGap({back:240})
  // Missing the check on either side of the drain is ambiguous.
  await queueGap({back:299,recover:false})
  await queueGap({leave:226,recover:false})
  await queueGap({mode:'shutdown',recover:false})
  await queueGap({mode:'worker',recover:false})
  await queueGap({mode:'fault',recover:false})
  await queueGap({delivery:1350,recover:false})
  await queueGap({back:1920,recover:false})
})
test('a short subscription gap retains the queued event and a longer one allows at most one extra offer',async()=>{
  for (const mode of ['quick','early drain','fault','superseded','stop','stale']) {
    await withClients(true,async({x,gate,get,listen,clients,connections,flush,failure})=>{
      const fields=['Active']
      connections[0].isAuthenticated=()=>true
      x.io.sampledWorker=true
      x.io.child={}
      await listen(1,fields)
      await listen(0,fields)
      assert.equal((await get(0,fields))[0].status,failure)
      gate.release()
      await tick()
      // An older queue can drain early. The plugin cannot tell which
      // events arrived, so bound the repeated offer to the returning reader.
      if (mode==='early drain') flush()
      await listen(0,fields,false)
      await new Promise(resolve=>setTimeout(resolve,mode==='quick'?190:380))
      if (mode!=='quick') flush()
      if (mode==='fault') x.ch('StatusFault').updateValue(1)
      if (mode==='superseded') assert.equal((await get(0,fields))[0].value,0)
      if (mode==='stop') {
        x.io.binding={control:false}
        await assert.rejects(x.set(0))
      }
      if (mode==='stale') x.advance(2250)
      await listen(0,fields)
      flush()
      await new Promise(resolve=>setTimeout(resolve,360))
      flush()
      const event=[['Active',0]]
      if (mode==='early drain') {
        assert.ok(clients[0].length===1 || clients[0].length===2)
        if (clients[0].length===2) assert.deepEqual(clients[0].pop(),event[0])
      }
      assert.deepEqual(clients,[mode==='quick'||mode==='early drain'?event:[],event,[]],mode)
      assert.equal(x.reads(),2)
    })
  }
})
test('four subscribed readers leave room for an authenticated reader that missed the offer',async()=>{
  await withClients(true,async({x,gate,get,listen,clients,connections,flush,failure})=>{
    const fields=['Active']
    x.io.sampledWorker=true
    x.io.child={}
    for (const [i,c] of connections.entries()) {
      c.isAuthenticated=()=>true
      if (i<4) await listen(i,fields)
    }
    const results=await Promise.all(connections.map((_,i)=>get(i,fields)))
    for (const r of results) assert.equal(r[0].status,failure)
    gate.release()
    await tick()
    flush()
    assert.deepEqual(clients[4],[])
    await listen(4,fields)
    await new Promise(resolve=>setTimeout(resolve,350))
    flush()
    for (const c of clients) assert.deepEqual(c,[['Active',0]])
    assert.equal(x.reads(),2)
  },{clientCount:5})
})
test('an authenticated late join beside an existing listener uses only its missed idle field',async()=>{
  for (const mode of ['join','rejoin','partial','read-again','idle-age','stale','closed','no-auth','expired',
    'lost-worker','other-worker','removed','id-change','failure','shutdown','stop','superseded','fault','unverified']) {
    await withClients(true,async({x,gate,get,listen,flush,clients,connections,failure})=>{
      const fields=mode==='partial'?['Active','InUse']:['Active']
      const reader=connections[0]
      let authorized=mode!=='no-auth'
      reader.isAuthenticated=()=>authorized
      x.io.sampledWorker=true
      x.io.child={}
      await listen(1)
      if (mode==='rejoin')await listen(0,fields)
      const result=await get(0,fields)
      assert.deepEqual(result.map(c=>c.status),fields.map(()=>failure))
      if (mode==='rejoin')await listen(0,fields,false)
      const later=mode==='superseded'?get(0,fields):null
      const details=get(1)
      gate.release()
      assert.deepEqual((await details).map(r=>r.value),[0,0,0,0])
      if (later)assert.deepEqual((await later).map(r=>r.value),[0])
      await tick()
      flush()
      assert.deepEqual(clients[0],[])
      assert.ok(clients[1].some(([k,v])=>k==='Active' && v===0))
      clients[1].length=0
      if (mode==='read-again')assert.deepEqual((await get(0,fields)).map(r=>r.value),[0])
      if (mode==='idle-age')x.advance(2249)
      if (mode==='stale')x.advance(3000)
      if (mode==='closed')reader.isAuthenticated=()=>{throw Error('closed')}
      if (mode==='expired')x.advance(2250)
      if (mode==='lost-worker')x.io.ready=false
      if (mode==='other-worker')x.io.child={}
      if (mode==='removed')authorized=false
      if (mode==='unverified')x.io.sampledWorker=false
      if (mode==='failure')reader.sendEvent=()=>{throw Error('closed')}
      if (mode==='fault')x.ch('StatusFault').updateValue(1)
      if (mode==='shutdown')x.close()
      if (mode==='stop') {
        x.io.binding={control:false}
        await assert.rejects(x.set(0))
      }
      await listen(0,['Active'])
      if (mode==='id-change')x.device._associatedHAPAccessory.aid=5
      await new Promise(resolve=>setTimeout(resolve,230))
      flush()
      const expect=['join','rejoin','partial','idle-age'].includes(mode)
      assert.deepEqual(clients[0],expect?[['Active',0]]:[],mode)
      assert.deepEqual(clients[1].filter(([k])=>k!=='StatusFault'),[],mode)
      assert.equal(x.reads(),2)
      assert.deepEqual(x.writes,[])
    })
  }
})
test('an authenticated late join gets only its missed manual fields at the current countdown',async()=>{
  for (const [scenario,elapsed,delivery=0,seconds=58,expected] of [
    ['join',1150,0,58,57],['partial',1150,0,58,57],['in transit',400,650,58,57],
    ['tick',999,0,58,58],['boundary',1000,0,58,57],
    ['age limit',1249,1000,58,56],['too old',1250,1000],
    ['last second',249,0,1,1],['ending',250,0,1],['elapsed',1000,0,1],
    ['program',1150],['worker lost',1150],['tap',1150],['new GET',1150],['cache changed',1150]
  ]) {
    await withClients(true,async({x,gate,get,listen,flush,clients,keys,connections,failure})=>{
      const fields=keys.slice(0,3)
      const requested=scenario==='partial'?fields.slice(2):fields
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async signal=>{
        x.advance(delivery)
        return {...await sample(signal),active:true,mode:scenario==='program'?'program':'manual',seconds,deliveryAgeMs:delivery}
      }
      connections[0].isAuthenticated=()=>true
      x.io.sampledWorker=true
      x.io.child={}
      await listen(1,fields)
      const request=get(0,requested)
      await tick()
      x.advance(9400)
      gate.release()
      assert.deepEqual((await request).map(r=>r.status),requested.map(()=>failure))
      await tick()
      flush()
      const initial=seconds-Math.floor(delivery/1000)
      const events=s=>[['Active',1],['InUse',1],['RemainingDuration',s]]
      assert.deepEqual(clients[1].sort(),events(initial),scenario)
      assert.deepEqual(clients[0],[])
      clients[1].length=0
      if (scenario==='new GET')assert.deepEqual((await get(0,fields)).map(r=>r.value),[1,1,initial])
      if (scenario==='worker lost')x.io.child={}
      if (scenario==='tap') {
        x.io.binding={control:false}
        await assert.rejects(x.set(0))
      }
      if (scenario==='cache changed')x.ch('RemainingDuration').value=57
      x.advance(elapsed)
      await listen(0,fields)
      // Even when the next clock read falls in a new second, the
      // countdown and the delivery margin must still share one timestamp.
      let ticks=0
      if (scenario==='tick') {
        const clock=x.valve.clock
        x.valve.clock=()=>{ const at=clock(); ticks++; x.advance(1); return at }
      }
      await new Promise(resolve=>setTimeout(resolve,340))
      if (scenario==='tick')assert.equal(ticks,1)
      flush()
      const subset=scenario==='cache changed'?events(initial).slice(0,2):
        expected?events(expected).filter(([k])=>requested.includes(k)):[]
      assert.deepEqual(clients[0].sort(),subset,scenario)
      assert.deepEqual(clients[1],[],scenario)
      assert.equal(x.ch('RemainingDuration').value,scenario==='cache changed'?57:initial)
      assert.equal(x.reads(),2)
    },{coldDisplayLimit:8750,matchedClock:true})
  }
})

for (const source of ['timer','cached']) {
  test('a manual countdown keeps a late final second out of the next event batch via '+source+' read',async()=>{
    for (const bridged of [false,true]) for (const age of [249,250,827]) {
      await withClients(bridged,async({x,get,listen,flush,clients,keys})=>{
        const fields=keys.slice(0,3)
        const sample=x.io.sample.bind(x.io)
        let remaining=source==='cached'?2:8,delivery=0
        x.io.ready=true
        x.io.sample=async signal=>{
          x.advance(delivery)
          return {...await sample(signal),active:remaining>0,mode:remaining?'manual':'idle',
            seconds:remaining,deliveryAgeMs:delivery}
        }
        await listen(1,fields)
        const read=async()=> (await get(0,fields)).map(r=>r.value)
        assert.deepEqual(await read(),[1,1,remaining])
        flush()
        assert.deepEqual(clients[1].sort(),[['Active',1],['InUse',1],['RemainingDuration',remaining]])
        clients[1].length=0
        if(source==='timer'){
          x.advance(7000)
          delivery=age
          remaining=1
        } else x.advance(1000+age)
        const before=x.reads()
        assert.deepEqual(await read(),[1,1,1])
        assert.equal(x.ch('RemainingDuration').value,1)
        assert.equal(x.reads(),before+Number(source==='timer'))
        flush()
        assert.deepEqual(clients[1],age<250?[['RemainingDuration',1]]:[],source+' at '+age)
        clients[1].length=0
        x.advance(1000-age)
        assert.equal(x.valve.snapshot(),null)
        assert.equal(x.ch('Active').value,1)
        remaining=delivery=0
        assert.deepEqual(await read(),[0,0,0])
        flush()
        assert.deepEqual(clients[1].sort(),[['Active',0],['InUse',0],['RemainingDuration',0]])
      },{opensExpected:0})
    }
  })
}
test('a late final second still reports first activity, recovery and scheduled time',async()=>{
  for (const scenario of ['first','recovered','program','unhealthy']) {
    await withClients(true,async({x,get,listen,flush,clients,keys})=>{
      const sample=x.io.sample.bind(x.io)
      let remaining=8,delivery=0
      x.io.ready=true
      x.io.sample=async signal=>{
        x.advance(delivery)
        return {...await sample(signal),active:true,mode:scenario==='program'?'program':'manual',
          seconds:remaining,deliveryAgeMs:delivery}
      }
      await listen(1)
      if(scenario!=='first'){
        assert.deepEqual((await get(0,keys.slice(0,3))).map(r=>r.value),[1,1,8])
        x.advance(7000)
        if(scenario==='recovered'){
          x.io.broken=true
          assert.ok((await get(0,['RemainingDuration']))[0].status)
          x.io.broken=false
        }
        if(scenario==='unhealthy')x.ch('StatusFault').updateValue(1)
        flush()
        clients[1].length=0
      }
      remaining=1
      delivery=827
      assert.deepEqual((await get(0,keys.slice(0,3))).map(r=>r.value),[1,1,1])
      flush()
      assert.deepEqual(clients[1].filter(([k])=>k==='RemainingDuration'),[['RemainingDuration',1]],scenario)
      if(scenario==='first')for(const k of ['Active','InUse'])assert.ok(clients[1].some(e=>e[0]===k&&e[1]===1))
      assert.equal(x.valve.snapshot().seconds,1)
    },{opensExpected:0})
  }
})
test('a host pause while checking or caching the last tick cannot extend a GET',async()=>{
  for (const point of ['margin','cache']){
    const x=await fixture({homeSession:true,async warm(){}})
    try{
      x.release()
      const sent=x.notifications()
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async signal=>({...await sample(signal),active:true,mode:'manual',seconds:2})
      assert.equal(await x.get('RemainingDuration'),2)
      sent.length=0
      x.advance(1827)
      let pauses=0
      const pause=()=>{++pauses;x.advance(173)}
      if(point==='margin'){
        const snapshot=x.valve.snapshot.bind(x.valve)
        x.valve.snapshot=reserve=>{
          if(reserve===750)pause()
          return snapshot(reserve)
        }
      }else x.ch('RemainingDuration').once('change',pause)
      await assert.rejects(x.get('RemainingDuration'))
      assert.equal(pauses,1)
      assert.equal(x.valve.snapshot(),null)
      assert.equal(x.ch('StatusFault').value,1)
      assert.deepEqual(sent,[['StatusFault',1]])
      assert.equal(x.reads(),1)
      assert.deepEqual(x.writes,[])
    }finally{x.close()}
  }
})

async function idleMonitorGap(mode) {
  const {schedule,timers,advance}=subscriptionClock()
  await withClients(true,async({x,gate,get,listen,flush,clients,connections,keys,failure})=>{
    const all=keys.slice(0,3),pick=mode==='one'?all.slice(2):all
    const reader=connections[0],two=mode==='mixed',resident=!['alone','mixed','drop','early','hub-left'].includes(mode)
    const events=fields=>fields.map(f=>[f,0]).sort()
    for(const c of connections)c.isAuthenticated=()=>true
    if(mode==='absent')reader.isAuthenticated=()=>false
    x.io.child={}
    x.io.sampledWorker=true
    if(resident)await listen(1,all)
    const gap=mode.startsWith('batch-')
    if(mode==='listening'||gap)await listen(0,pick)
    const first=get(0,pick)
    const other=two && get(2,all)
    await tick()
    // The delayed reply can complete before Node runs its deadline timer.
    x.advance(9400)
    x.io.holdUntil=x.valve.clock()+120000
    gate.release()
    assert.deepEqual((await first).map(c=>c.status),pick.map(()=>failure),mode)
    if(other)assert.deepEqual((await other).map(c=>c.status),all.map(()=>failure))
    await tick();await tick()
    assert.equal(x.reads(),2)
    const early=mode==='early'||mode==='short'||mode==='batch-quick'
    if(gap){
      advance(x,mode==='batch-unseen'?226:190)
      await listen(0,mode==='batch-one'?['InUse']:pick,false)
    }
    advance(x,250)
    flush()
    if(gap)assert.deepEqual(clients[0].sort(),mode==='batch-one'?events(['Active','RemainingDuration']):[])
    if(resident)assert.deepEqual(clients[1].sort(),events(all),mode)
    if(mode==='listening')assert.deepEqual(clients[0].sort(),events(pick))
    for(const c of clients)c.length=0
    if(two||early){
      if(gap)advance(x,450)
      await listen(two?2:0,all)
      await tick()
      advance(x,800)
      flush()
      assert.deepEqual(clients[two?2:0].sort(),events(all),mode)
      for(const c of clients)c.length=0
    }
    if(mode==='hub-left'){
      await listen(2,all)
      await tick()
      flush()
      assert.deepEqual(clients[2].sort(),events(all))
      clients[2].length=0
      await listen(2,all,false)
    }
    if(mode==='new'||mode==='batch-new')assert.deepEqual((await get(0,pick)).map(c=>c.value),[0,0,0])
    if(mode==='one-new')assert.equal((await get(0,['Active']))[0].value,0)
    advance(x,4000)
    if(!early && mode!=='listening' && mode!=='no join')await listen(0,mode==='subset'?['InUse']:pick)
    if(mode==='other')await listen(2,pick)
    if(mode==='drop'){
      await listen(0,pick,false)
      await listen(0,pick)
    }
    if(mode==='revoked')reader.isAuthenticated=()=>false
    if(mode==='absent')reader.isAuthenticated=()=>true
    if(mode==='replaced'||mode==='batch-replaced')x.io.child={}
    if(mode==='stop'||mode==='start'){
      x.io.binding={control:false}
      await assert.rejects(x.set(Number(mode==='start')))
    }
    await tick()
    flush()
    assert.deepEqual(clients,[[],[],[]],mode)
    assert.equal(x.reads(),2,mode)
    assert.equal(timers.size,0,mode)
    const refresh=x.valve.watcher._onTimeout
    clearTimeout(x.valve.watcher)
    advance(x,9500)
    const sample=x.io.sample.bind(x.io)
    const offers=[]
    for(const c of connections)c.handlingRequest=mode==='busy'
    const send=reader.sendEvent.bind(reader)
    reader.sendEvent=(aid,iid,value)=>{
      offers.push([keys[iid-10],value])
      if(mode==='send-error')throw Error('closed')
      return send(aid,iid,value)
    }
    const overlap=mode==='overlap'||mode==='shared reply',ready=latch()
    x.io.sample=async signal=>{
      if(overlap)await ready.wait
      const wait=(mode==='late'||mode==='batch-late')?5500:mode==='edge'?5499:mode==='transit'?2250:700
      x.advance(wait)
      if(mode==='lost')x.io.broken=true
      const next=await sample(signal)
      if(mode==='hold')x.io.holdUntil+=1
      if(mode==='no-source')x.io.sampledWorker=false
      if(mode==='manual'||mode==='program')return {...next,mode,active:true,seconds:59}
      return {...next,deliveryAgeMs:mode==='transit'?wait:0}
    }
    if(mode==='shutdown')x.close()
    if(mode==='direct')await x.valve.read()
    else refresh()
    if(overlap){
      await tick()
      assert.equal(x.valve.pending.idleRefresh,true)
      reader.handlingRequest=mode==='shared reply'
      const active=get(0,['Active'])
      await tick()
      ready.release()
      assert.equal((await active)[0].value,0)
    }
    await tick();await tick()
    flush()
    assert.equal(x.reads(),mode==='shutdown'?2:3,mode)
    if(mode==='manual'||mode==='program'){
      assert.deepEqual(clients[0].sort(),[['Active',1],['InUse',1],['RemainingDuration',59]],mode)
      return
    }
    if(mode==='lost'){
      assert.deepEqual(offers,[['StatusFault',1]],mode)
      assert.equal(x.ch('StatusFault').value,1)
      assert.equal(x.valve.snapshot(),null)
      assert.deepEqual(clients,[[],[],[]],mode)
      return
    }
    const expected=['subset','batch-one'].includes(mode)?['InUse']:['one-new','overlap'].includes(mode)?all.slice(1):
      ['mixed','alone','join','other','edge','one','send-error','batch-gap'].includes(mode)?pick:[]
    assert.deepEqual(offers.sort(),events(expected),mode)
    assert.deepEqual(clients.map(c=>c.sort()),[mode==='send-error'?[]:events(expected),[],[]],mode)
    assert.equal(x.writes.length,0,mode)
    if(x.valve.watcher){
      const next=x.valve.watcher._onTimeout
      clearTimeout(x.valve.watcher)
      x.advance(9500)
      reader.handlingRequest=false
      if(mode==='no join')await listen(0,pick)
      next()
      await tick();await tick()
      flush()
      assert.deepEqual(offers.sort(),events(expected),mode+' repeated')
    }
  },{coldDisplayLimit:8750,matchedClock:true,timers:schedule})
}
for(const mode of ['batch-gap','batch-one','batch-unseen','batch-quick','batch-new','batch-late','batch-replaced',
  'join','mixed','alone','one','one-new','overlap','shared reply','hub-left','other','subset','edge','early','short','absent','revoked','drop','new',
  'listening','no join','busy','replaced','stop','start','late','transit','hold','no-source','manual','program','send-error','lost','shutdown','direct']){
  test('scheduled monitor after late idle · '+mode,()=>idleMonitorGap(mode))
}

test('a decoder refusal and a link failure stay distinct on a shared cold Home read',async()=>{
  for(const [reason,detail] of [
    ['unknown-state',' Timer state unrecognized.'],
    ['status-format',' Timer status malformed.'],
    ['unknown-state: private detail',''],
    ['link-transient','']
  ]){
    const debug=[]
    await withClients(true,async({x,gate,get,keys,failure})=>{
      x.advance(180000)
      const original=x.io.sample.bind(x.io)
      let reads=0
      x.io.sample=async()=>{reads++;throw Error(reason)}
      const fields=keys.slice(0,3)
      const first=get(0,fields),second=get(1,fields)
      await tick()
      x.advance(2000)
      gate.release()
      for(const rows of await Promise.all([first,second])){
        assert.deepEqual(rows.map(row=>row.status),fields.map(()=>failure))
      }
      await tick()
      assert.equal(reads,1)
      assert.equal(x.valve.snapshot(),null)
      assert.deepEqual(x.warnings,[])
      assert.deepEqual(debug,['Garden display. Worker ready at 2000 ms. Result unavailable at 2000 ms. No earlier cold setting read recorded on this connection.'+detail])
      x.io.sample=original
      assert.deepEqual((await get(0,fields)).map(row=>row.value),[0,0,0])
      assert.equal(debug.length,1)
    },{coldDisplayLimit:8750,matchedClock:true,debug})
  }
})

test('only a rejected status sample can change the existing range warning',async()=>{
  for(const [reason,label] of [
    ['unknown-state','Timer state unrecognized.'],
    ['status-format','Timer status malformed.'],
    ['status-format with private detail',null],
    ['link-transient',null]
  ]){
    const x=await fixture({homeSession:true,async warm(){}})
    try{
      const original=x.io.sample.bind(x.io)
      x.io.sample=async()=>{throw Error(reason)}
      for(let i=0;i<3;i++)await assert.rejects(x.get('Active'))
      await tick()
      assert.deepEqual(x.warnings,[label?label+' Check the timer in Galcon BT.':
        'No verified first reading from the timer. Check Bluetooth range.'])
      x.io.sample=original
      x.release()
      assert.equal(await x.get('Active'),0)
      x.advance(60000)
      x.io.sample=async()=>{throw Error(reason)}
      await assert.rejects(x.get('Active'))
      x.advance(60000)
      await assert.rejects(x.get('Active'))
      await tick()
      assert.equal(x.warnings.length,2)
      assert.equal(x.warnings[1],label?label+' Check the timer in Galcon BT.':
        'Still waiting for a fresh reading from the timer. Check Bluetooth range.')
      assert.deepEqual(x.writes,[])
    }finally{x.release();x.close()}
  }
})

test('a late decoder refusal stays on its own timing line and cannot change the next failure',async()=>{
  const debug=[],hold=latch()
  const x=await fixture({homeSession:true,ready:false,async warm(){},
    async withReadyWorker(read){this.ready=true;return read()},
    async sample(){await hold.wait;throw Error('unknown-state')}
  },m=>debug.push(m),true)
  try{
    const first=assert.rejects(x.get('Active'))
    await tick()
    x.advance(9400)
    hold.release()
    await first
    await tick()
    x.advance(60000)
    x.io.ready=false
    x.io.withReadyWorker=async()=>{throw Error('unknown-state')}
    await assert.rejects(x.get('Active'))
    await tick()
    assert.deepEqual(debug,[
      'Garden display. Worker ready at 0 ms. Result unavailable at 9400 ms. Timer state unrecognized. First display budget elapsed.',
      'Garden display. Worker unavailable. Result unavailable at 0 ms.'
    ])
    assert.deepEqual(x.writes,[])
  }finally{hold.release();x.release();x.close()}
})

test('the same two timer replies cover both Home readers while keeping their own deadlines',async()=>{
  for (const elapsed of [8749,8750,9400]) {
    const info=[]
    await withClients(true,async({x,gate,get,listen,flush,clients,keys,failure})=>{
      const sample=x.io.sample.bind(x.io),worker={},signals=[]
      Object.assign(x.io,{child:worker,sampledWorker:true,
        ownsSample:signal=>worker===x.io.child&&signal===signals.at(-1),
        pinWorker:signal=>worker===x.io.child&&signal===signals[0]})
      const fields=keys.slice(0,3)
      x.io.sample=async signal=>{
        signals.push(signal)
        x.advance(1400)
        return {...await sample(signal),active:true,mode:'countdown',seconds:signals.length===1?37:35}
      }
      await listen(2,fields)
      const first=get(0,fields)
      await tick()
      x.advance(elapsed-2800)
      const second=get(1,fields)
      await tick()
      gate.release()
      const [a,b]=await Promise.all([first,second])
      assert.deepEqual(a.map(r=>r.value??r.status),elapsed<8750?[1,1,35]:[failure,failure,failure])
      assert.deepEqual(b.map(r=>r.value),[1,1,35])
      flush()
      await tick()
      flush()
      const delivered=clients[2].slice().sort()
      assert.deepEqual(delivered,[['Active',1],['InUse',1],['RemainingDuration',35]])
      assert.deepEqual((await get(2)).map(r=>r.value),[1,1,35,0])
      assert.equal(signals.length,2)
      assert.equal(signals[0],signals[1])
      assert.ok(info.some(m=>m.includes('reports a countdown')))
      assert.ok(!info.some(m=>m.includes('reports watering')))
      for (const v of [0,1]) await assert.rejects(x.set(v))
      assert.equal(signals.length,2)
      assert.equal(x.valve.snapshot().mode,'countdown')
    },{coldDisplayLimit:8750,matchedClock:true,info})
  }
})

test('an unclassified response needs the original worker and a second fresh result',async()=>{
  for(const situation of ['disconnected','wrong-worker','repeated','final-second','rain','manual','idle','late']) {
    await withClients(true,async({x,gate,get,listen,flush,clients,keys,failure})=>{
      const sample=x.io.sample.bind(x.io)
      const fields=keys.slice(0,3)
      Object.assign(x.io,{child:{},sampledWorker:true,ownsSample:()=>true,pinWorker:()=>true})
      let reads=0
      x.io.sample=async signal=>{
        reads++
        x.advance(1300)
        const raw=await sample(signal)
        const active={...raw,active:true,mode:'countdown',seconds:10}
        if (reads===1) return {...active,seconds:situation==='final-second'?1:10}
        if (situation==='wrong-worker') x.io.child={}
        if (situation==='disconnected') throw Error('link-transient')
        if (situation==='rain') throw Error('check-rain')
        if (situation==='idle') return raw
        if (situation==='manual') return {...active,mode:'manual'}
        if (situation==='late') x.advance(3100)
        return {...active,seconds:situation==='repeated'?10:9}
      }
      await listen(2,fields)
      const result=get(0,fields)
      await tick()
      gate.release()
      assert.deepEqual((await result).map(r=>r.status),[failure,failure,failure],situation)
      flush()
      await tick()
      flush()
      assert.deepEqual(clients[2],[])
      assert.equal(x.valve.snapshot(),null)
      assert.ok(x.valve.programVeto)
      for(const n of [1,0])await assert.rejects(x.set(n))
      assert.equal(reads,situation==='final-second'?1:2)
    },{coldDisplayLimit:8750,matchedClock:true})
  }
})

test('an idle-shaped nonzero tail gives one possible rain warning and no Off or control',async()=>{
  const x=await fixture({homeSession:true,async warm(){}})
  try {
    const sample=x.io.sample.bind(x.io)
    x.io.sample=async()=>{throw Error('check-rain')}
    for (const k of ['Active','InUse','RemainingDuration']) await assert.rejects(x.get(k))
    await tick()
    assert.deepEqual(x.warnings,['Timer may be paused. Check Rain off in Galcon BT.'])
    assert.equal(x.valve.snapshot(),null)
    assert.equal(x.ch('StatusFault').value,1)
    x.io.sample=sample
    x.release()
    assert.equal(await x.get('Active'),0)
    assert.equal(x.ch('StatusFault').value,0)
    assert.deepEqual(x.writes,[])
  } finally {x.close()}
})

test('a new countdown must survive the HAP batching margin even when a correction is due',async()=>{
  for (const priorFault of [false,true]) for(const age of [249,250,350]) {
    const x=await fixture({homeSession:true,async warm(){}},undefined,true)
    try {
      x.release()
      assert.equal(await x.get('Active'),0)
      x.advance(16000)
      if (priorFault) {
        x.io.sample=async()=>{throw Error('link-transient')}
        await assert.rejects(x.get('Active'))
      }
      const events=x.notifications()
      let reads=0
      Object.assign(x.io,{child:{},sampledWorker:true,ownsSample:()=>true,pinWorker:()=>true})
      x.io.sample=async()=>{
        reads++
        const deliveryAgeMs=reads===1 ? 0 : age
        x.advance(1350+deliveryAgeMs)
        return {active:true,mode:'countdown',at:x.valve.clock(),sequence:1+reads,
          seconds:3-reads,deliveryAgeMs,verified:true}
      }
      if(age<250)assert.equal(await x.get('Active'),1)
      else {
        await assert.rejects(x.get('Active'))
        await tick()
        assert.equal(x.valve.snapshot(),null)
        assert.ok(x.valve.programVeto)
        assert.ok(events.every(([key])=>key==='StatusFault'),JSON.stringify(events))
        assert.equal(x.ch('InUse').value,0)
        assert.equal(x.ch('StatusFault').value,1)
      }
      assert.equal(reads,2)
      assert.deepEqual(x.writes,[])
    } finally {x.close()}
  }
})

test('inactive rain display answers Home and never supplies a tap preflight',async()=>{
  const x=await fixture({homeSession:true,async warm(){}},undefined,true)
  try{
    const original=x.io.sample.bind(x.io)
    x.io.sample=async signal=>({...await original(signal),mode:'rain'})
    x.release()
    assert.deepEqual(await Promise.all(['Active','InUse','RemainingDuration'].map(x.get)),[0,0,0])
    assert.equal(await x.get('StatusFault'),0)
    assert.equal(x.valve.displayIdle(),null)
    await tick()
    assert.deepEqual(x.warnings,['Timer reports no watering. Check Rain off in Galcon BT.'])
    await assert.rejects(x.set(1))
    await assert.rejects(x.set(0))
    assert.deepEqual(x.writes,[])
  }finally{x.close()}
})

test('a warm possible-pause refusal gets a specific warning once, even after idle recovers',async()=>{
  const x=await fixture({homeSession:true,async warm(){}},undefined,true)
  try{
    x.release()
    const idle=x.io.sample.bind(x.io)
    for (let i=0;i<3;i++) {
      x.io.sample=idle
      assert.equal(await x.get('Active'),0)
      x.advance(16000)
      x.io.sample=async()=>{throw Error('check-rain')}
      await assert.rejects(x.get('Active'))
      await tick()
    }
    assert.deepEqual(x.warnings,['Timer may be paused. Check Rain off in Galcon BT.'])
    assert.deepEqual(x.writes,[])
  }finally{x.close()}
})

// The reader gets a fault before discovery finishes. HAP can resume this
// connection without another GET or another first-subscriber callback.
// Only this reader may receive the missed clearance.
test('a Stop queued before the rain display publishes cannot receive a false confirmation',async()=>{
  const x=await fixture({homeSession:true,async warm(){}},undefined,true)
  try{
    const original=x.io.sample.bind(x.io)
    x.io.sample=async signal=>({...await original(signal),mode:'rain'})
    const observe=x.valve.observe.bind(x.valve)
    let stopped
    x.valve.observe=async(...args)=>{
      const status=await observe(...args)
      if(!stopped)stopped=assert.rejects(x.valve.setActive(0))
      return status
    }
    x.release()
    await assert.rejects(x.get('Active'))
    assert.ok(stopped)
    await stopped
    assert.deepEqual(x.writes,[])
    assert.equal(x.ch('StatusFault').value,1)
    assert.equal(x.valve.snapshot(),null)
  }finally{x.close()}
})

test('an inactive rain reading must last through the Home notification batch',async()=>{
  for(const age of [2249,2250,2600]){
    const x=await fixture({homeSession:true,async warm(){}},undefined,true)
    try{
      const original=x.io.sample.bind(x.io)
      x.io.sample=async signal=>{
        x.advance(2900)
        return {...await original(signal),mode:'rain',deliveryAgeMs:age}
      }
      x.release()
      if(age<2250)assert.equal(await x.get('Active'),0)
      else await assert.rejects(x.get('Active'))
      assert.equal(x.ch('StatusFault').value,Number(age>=2250))
      assert.deepEqual(x.writes,[])
    }finally{x.close()}
  }
})

async function faultReturn(mode) {
  const {schedule,timers,advance}=subscriptionClock()
  await withClients(true,async({x,gate,get,listen,flush,clients,connections,keys,failure})=>{
    const full=mode==='full'||mode==='reverse'||mode==='rain full'
    const fields=full?(mode==='full'?keys:[...keys].reverse()):['StatusFault']
    const resident=mode!=='alone'
    const events=fields=>fields.map(f=>[f,0]).sort()
    const reader=connections[0]
    const overlap=mode.startsWith('overlap')
    const stalled=overlap||mode.startsWith('stalled')
    for(const c of connections)c.isAuthenticated=()=>true
    if(mode==='absent')reader.isAuthenticated=()=>false
    x.io.child={}
    x.io.sampledWorker=true
    if(mode.endsWith('prior fault'))x.ch('StatusFault').updateValue(1)
    const countdown=mode.includes('countdown')
    if(countdown){
      const sample=x.io.sample.bind(x.io),worker=x.io.child,signals=[]
      x.io.ownsSample=signal=>worker===x.io.child && signal===signals.at(-1)
      x.io.pinWorker=signal=>worker===x.io.child && signal===signals[0]
      x.io.sample=async signal=>{
        signals.push(signal)
        x.advance(1400)
        const seconds=signals.length===1||mode==='flat countdown'?37:35
        return {...await sample(signal),active:true,mode:'countdown',seconds}
      }
    }else if(mode.includes('rain')){
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async signal=>({...await sample(signal),mode:'rain'})
    }else if(mode.includes('manual')){
      const sample=x.io.sample.bind(x.io)
      x.io.sample=async signal=>({...await sample(signal),active:true,mode:'manual',seconds:55})
    }
    if(resident)await listen(1,fields)
    if(!stalled)await listen(0,fields)
    const first=get(0,fields)
    await tick()
    const expect=full?[failure,failure,failure,1]:[1]
    let second
    if(stalled){
      x.advance(5600)
      if(overlap){second=get(2,['StatusFault']);await tick()}
      x.advance(3800)
    }else{
      advance(x,8750)
      assert.deepEqual((await first).map(c=>c.value??c.status),expect,mode)
      if(mode!=='continuous'&&mode!=='batch')await listen(0,fields,false)
      flush()
      for(const c of clients)c.length=0
      advance(x,9400)
    }
    if(mode==='lost')x.io.broken=true
    x.io.holdUntil=x.valve.clock()+120000
    gate.release()
    assert.deepEqual((await first).map(c=>c.value??c.status),expect,mode)
    if(second)assert.equal((await second)[0].value,0)
    await tick();await tick()
    const at=t=>advance(x,stalled?t:9400+t)
    if(mode==='batch'){
      at(175)
      await listen(0,fields,false)
    }
    at(250)
    flush()
    const invalid=mode==='lost'||mode==='flat countdown'
    assert.equal(x.ch('StatusFault').value,invalid?1:0)
    if(countdown && !invalid)assert.equal(x.valve.snapshot()?.mode,'countdown')
    assert.deepEqual(clients[0],mode==='continuous'?events(fields):[],mode)
    if(resident && !stalled && !invalid)assert.deepEqual(clients[1].sort(),events(fields),mode)
    for(const c of clients)c.length=0
    at(450)
    if(mode==='stale')x.advance(2100)
    if(mode==='new read')assert.equal((await get(0,['StatusFault']))[0].value,0)
    if(mode==='revoked')reader.isAuthenticated=()=>false
    if(mode==='absent')reader.isAuthenticated=()=>true
    if(mode==='different worker')x.io.child={}
    if(mode==='disconnected')x.io.ready=false
    if(mode==='changed')x.ch('StatusFault').updateValue(1)
    if(mode==='shutdown')x.close()
    if(mode==='start'||mode==='stop'){
      x.io.binding={control:false}
      await assert.rejects(x.set(Number(mode==='start')))
    }
    const later=mode.startsWith('refresh')
    if(later)at(4000)
    if(mode!=='continuous'&&mode!=='absent peer')await listen(0,fields)
    if(mode==='absent peer')await listen(2,fields)
    reader.handlingRequest=mode==='busy'
    await tick()
    if(later){
      flush()
      assert.deepEqual(clients,[[],[],[]])
      const refresh=x.valve.watcher._onTimeout
      clearTimeout(x.valve.watcher)
      at(9500)
      if(mode==='refresh lost')x.io.broken=true
      if(mode==='refresh replaced')x.io.child={}
      reader.handlingRequest=false
      refresh()
      await tick()
    }else at(2100)
    flush()
    const expected=['full','reverse','alone','resident','manual','stalled manual','stalled manual prior fault',
    'rain full','rain','stalled rain prior fault','countdown','stalled countdown prior fault','stalled prior fault',
      'overlap','overlap prior fault','refresh','batch'].includes(mode)
    assert.deepEqual(clients[0].filter(c=>c[1]===0).sort(),expected?events(fields):[],mode)
    for(const c of clients.slice(1))assert.deepEqual(c.filter(e=>e[1]===0),[],mode)
    assert.equal(x.reads(),later||countdown?3:2,mode)
    assert.equal(timers.size,0,mode)
  },{coldDisplayLimit:8750,matchedClock:true,timers:schedule})
}
for(const mode of ['full','reverse','alone','resident','manual','stalled manual','stalled manual prior fault',
    'rain full','rain','stalled rain prior fault','countdown','stalled countdown prior fault','stalled prior fault',
    'overlap','overlap prior fault','refresh','batch','continuous','new read','absent','revoked','lost',
    'stale','different worker','disconnected','changed','shutdown','start','stop','absent peer','busy',
    'refresh lost','refresh replaced','flat countdown']){
  test('a returning reader and its missed fault clearance, '+mode,()=>faultReturn(mode))
}
