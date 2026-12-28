'use strict'
// Synthetic timer and a fresh Valve instance. Exercise the real status,
// pending-operation and command paths without opening Bluetooth.
const test=require('node:test')
const assert=require('node:assert/strict')
const {Valve}=require('../valve')

function fixture({restored=true,seconds=60,enabled=true}={}) {
  let time=0, sequence=0, last
  const workers=new WeakMap(), calls=[], updates=[]
  const io={
    ready:true, homeSession:true, followManual:enabled, localCountdown:enabled,confirmsManualLimit:()=>true,
    child:{}, end:1000*seconds, holdUntil:120000, sampledWorker:false,
    pinWorker(signal) {
      if(!this.child || !this.ready || signal.aborted)return false
      if(!workers.has(signal))workers.set(signal,this.child)
      return workers.get(signal)===this.child
    },
    ownsSample(signal) {return this.sampledWorker && last===signal && this.pinWorker(signal)},
    async sample(signal,remaining,transfer,startCheck) {
      assert.ok(this.pinWorker(signal))
      calls.push(startCheck?'check-start':'read')
      if(this.rejectRead)throw Error('link-transient')
      const seconds=Math.max(0,Math.ceil((this.end-time)/1000))
      this.sampledWorker=true
      last=signal
      return {verified:true,active:seconds>0,mode:seconds?(this.mode||'manual'):'idle',
        seconds,at:time,sequence:++sequence}
    },
    async request(command,signal) {
      assert.ok(this.ownsSample(signal))
      calls.push(command.action)
      this.end=command.action==='stop'?time:time+60000
      if(this.lost)throw Error('ack')
    }
  }
  const valve=new Valve(io,60,v=>updates.push(v),()=>time,8500,60,restored)
  const take=(at)=>{
    const callback=valve.watcher?._onTimeout
    assert.equal(typeof callback,'function')
    clearTimeout(valve.watcher)
    time=at
    return callback
  }
  return {io,valve,calls,updates,take,at:n=>{time=n},tick(at){
    take(at)()
    return valve.pending?.result
  }}
}
function noOwnership(v) {
  assert.equal(v.watchUntil,undefined)
  assert.equal(v.localVeto,undefined)
  assert.equal(v.recovery,undefined)
}
for(const order of ['before','after']){
  test('subscriber '+order+' the first manual sample receives verified idle',async t=>{
    const {valve:v,calls,updates,tick}=fixture()
    t.after(()=>v.close())
    if(order==='before')v.activityListener(true)
    await v.read()
    if(order==='after') {
      assert.equal(v.watcher,undefined)
      v.activityListener(true)
    }
    noOwnership(v)
    const first=v.watcher
    v.activityListener(true)
    assert.equal(v.watcher,first)
    for(const at of [7000,14000,21000,28000,35000,42000,49000,56000]){
      const sample=await tick(at)
      assert.equal(sample.seconds,60-at/1000)
      noOwnership(v)
    }
    const idle=await tick(61300)
    assert.equal(idle.mode,'idle')
    assert.deepEqual(updates.map(s=>s.seconds),[60,53,46,39,32,25,18,11,4,0])
    assert.deepEqual(calls,Array(10).fill('read'))
    assert.equal(v.manualVeto,undefined)
    noOwnership(v)
  })
}
for(const reason of ['new accessory','no listener','status only','long manual','program','expired hold','idle first','read failure','lost Start']){
  test('startup observation declines '+reason,async t=>{
    const {valve:v,io,at,calls}=fixture({restored:reason!=='new accessory',enabled:reason!=='status only',
      seconds:reason==='long manual'?61:60})
    t.after(()=>v.close())
    if(reason!=='no listener')v.activityListener(true)
    if(reason==='program')io.mode='program'
    if(reason==='expired hold')io.holdUntil=7000
    if(reason==='idle first'){
      io.end=0
      await v.read()
      at(4000)
      io.end=60000
    }
    if(reason==='read failure'){
      io.rejectRead=true
      await assert.rejects(v.read())
      io.rejectRead=false
    }
    if(reason==='lost Start'){
      io.lost=true
      io.end=0
      await assert.rejects(v.setActive(1))
      assert.deepEqual(calls,['check-start','start'])
      at(4000)
    }
    const value=await v.read()
    assert.equal(value.active,true)
    assert.equal(v.watcher,undefined)
    assert.equal(v.watchUntil,undefined)
    assert.equal(v.recovery,undefined)
  })
}
for(const reason of ['unsubscribe','lost worker','different worker','hold changed','past deadline','shutdown','unsubscribe before sample','worker replaced before sample']){
  test('retire startup observation on '+reason,async t=>{
    const {valve:v,io,calls,take,updates}=fixture()
    t.after(()=>v.close())
    v.activityListener(true)
    await v.read()
    const run=take(reason==='past deadline'?65501:7000)
    if(reason==='unsubscribe')v.activityListener(false)
    if(reason==='lost worker')io.ready=false
    if(reason==='different worker')io.child={}
    if(reason==='hold changed')io.holdUntil++
    if(reason==='shutdown')v.close()
    run()
    const pending=v.pending?.result
    if(reason==='unsubscribe before sample')v.activityListener(false)
    if(reason==='worker replaced before sample')io.child={}
    if(pending)await assert.rejects(pending)
    assert.deepEqual(calls,['read'])
    assert.deepEqual(updates.map(x=>x?.mode),['manual'])
    noOwnership(v)
  })
}
for(const reason of ['frozen','disconnected']){
  test('no inferred Off or new connection on '+reason+' last reading',async t=>{
    const {valve:v,io,tick,calls,updates}=fixture({seconds:6})
    t.after(()=>v.close())
    v.activityListener(true)
    await v.read()
    if(reason==='frozen')io.end+=7300
    else io.rejectRead=true
    await assert.rejects(tick(7300))
    assert.equal(v.watcher,undefined)
    noOwnership(v)
    assert.equal(v.snapshot(),null)
    assert.deepEqual(updates.map(s=>s?.mode),['manual',undefined])
    assert.deepEqual(calls,['read','read'])
  })
}

for(const during of [false,true]) {
  test('Stop '+(during?'during':'before')+' queued sample gets one independent preflight',async t=>{
    const {valve:v,tick,calls,updates}=fixture()
    t.after(()=>v.close())
    v.activityListener(true)
    await v.read()
    const read=tick(7000)
    assert.equal(v.pending.allowStart,false)
    const start=assert.rejects(v.setActive(1),/busy/)
    if(during)await Promise.resolve()
    const stop=v.setActive(0)
    assert.equal(v.setActive(0),stop)
    await Promise.all([during?read:assert.rejects(read,/busy/),start,stop])
    assert.deepEqual(calls,during?['read','read','read','stop','read']:['read','read','stop','read'])
    assert.deepEqual(updates.map(s=>s.mode),during?['manual','manual','idle']:['manual','idle'])
    noOwnership(v)
  })
}
test('a duplicate Start does not replace the startup countdown',async t=>{
  const {valve:v,at,tick,calls,updates}=fixture({seconds:10})
  t.after(()=>v.close())
  v.activityListener(true)
  await v.read()
  at(3500)
  await v.setActive(1)
  assert.deepEqual(calls,['read','check-start'])
  noOwnership(v)
  await tick(11800)
  assert.deepEqual(updates.map(s=>s.mode),['manual','manual','idle'])
  assert.deepEqual(calls,['read','check-start','read'])
  noOwnership(v)
})
test('late subscriber needs a new reading and cannot extend the initial deadline',async t=>{
  const {valve:v,at,tick,calls}=fixture({seconds:15})
  t.after(()=>v.close())
  await v.read()
  at(3000)
  v.activityListener(true)
  assert.equal(v.watcher,undefined)
  await v.read()
  assert.ok(v.watcher)
  tick(20501)
  assert.equal(v.pending,null)
  assert.deepEqual(calls,['read','read'])
  noOwnership(v)
})
