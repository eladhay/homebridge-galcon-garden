'use strict'

// Real characteristic handlers and an in-memory worker. No Bluetooth or server.
const test=require('node:test')
const assert=require('node:assert/strict')
const {existsSync}=require('node:fs')
const {join}=require('node:path')
const {pathToFileURL}=require('node:url')
const {register}=require('../platform')
const tick=()=>new Promise(resolve=>setImmediate(resolve))
function latch() {
  let release
  const wait=new Promise(resolve=>{release=resolve})
  return {wait,release}
}

async function fixture(t,{initial='idle',control=false}={}) {
  const root=process.env.HOMEBRIDGE_ROOT || '/usr/local/lib/node_modules/homebridge'
  const path=['dist/api.js','lib/api.js'].map(f=>join(root,f)).find(existsSync)
  const {HomebridgeAPI}=await import(pathToFileURL(path))
  const api=new HomebridgeAPI()
  let Type,accessory,now=0
  const calls=[]
  const io={
    identity:'warm-fixture',homeSession:true,ready:true,holdUntil:120000,
    sampledWorker:false,mode:initial,binding:{control},localCountdown:control,confirmsManualLimit:()=>true,
    async warm(){
      if(this.ready)return
      if(!this.opening){
        calls.push('open')
        this.opening=Promise.resolve(this.connection).then(()=>{
          this.ready=true
          this.holdUntil=now+120000
          this.opening=undefined
          setImmediate(()=>{if(this.ready)this.onReady?.()})
        })
      }
      await this.opening
    },
    async withReadyWorker(read){await this.warm();return read()},
    async sample(){
      calls.push('sample')
      assert.equal(this.ready,true)
      await this.reply
      if(this.mode==='lost'){
        this.ready=false
        throw Error('link-transient')
      }
      this.sampledWorker=true
      const active=this.mode!=='idle'
      return {sequence:calls.length,verified:true,mode:this.mode,active,seconds:active?55:0,at:now}
    },
    async request(op){calls.push(op.action);throw Error('unexpected command')},
    close(){this.ready=false;this.onReady=undefined}
  }
  api.on('registerPlatform',(_,ctor)=>{Type=ctor})
  api.on('registerPlatformAccessories',list=>{accessory=list[0]})
  register(api,()=>io,()=>now)
  const p=new Type({warn(){},error(){throw Error('setup')}},{name:'Garden'})
  t.after(()=>api.emit('shutdown'))
  api.emit('didFinishLaunching')
  const ch=key=>accessory.getService(api.hap.Service.Valve).getCharacteristic(api.hap.Characteristic[key])
  const get=key=>ch(key).handleGetRequest()
  const set=value=>ch('Active').handleSetRequest(value)
  assert.equal(await get('Active'),Number(initial!=='idle'))
  assert.deepEqual(calls,['sample'])
  return {io,calls,get,set,ch,valve:p.valve,H:api.hap.HAPStatus,
    at(ms){now=ms},
    disconnect(mode){io.ready=io.sampledWorker=false;io.mode=mode}}
}

const refreshed=['sample','open','sample']
for(const age of [2999,3000]){
  test('a replacement ready at '+age+' ms checks its own status exactly once',async t=>{
    const x=await fixture(t)
    x.at(age)
    x.disconnect('manual')
    // The first answer is the previous recent idle. No second GET is
    // needed to publish the new worker’s verified countdown.
    assert.equal(await x.get('Active'),0)
    await tick()
    assert.deepEqual(x.calls,refreshed)
    assert.deepEqual(['Active','InUse','RemainingDuration','StatusFault'].map(k=>x.ch(k).value),[1,1,55,0])
    x.io.onReady()
    await tick()
    assert.deepEqual(x.calls,refreshed)
  })
}

test('a fresh idle on the replacement takes over monitoring without another read',async t=>{
  const x=await fixture(t)
  const old=x.valve.watcher
  assert.ok(old)
  x.at(1500)
  x.disconnect('idle')
  assert.equal(await x.get('Active'),0)
  await tick()
  assert.deepEqual(x.calls,refreshed)
  assert.equal(x.valve.latest.at,1500)
  assert.ok(x.valve.watcher && x.valve.watcher!==old)
  x.at(4600) // A delayed callback cannot resample an already checked worker.
  x.io.onReady()
  await tick()
  assert.deepEqual(x.calls,refreshed)
})

test('a delayed replacement cannot prolong the old idle past 15 seconds',async t=>{
  const x=await fixture(t)
  const opening=latch()
  x.io.connection=opening.wait
  x.at(14999)
  x.disconnect('manual')
  assert.equal(await x.get('Active'),0)
  x.at(15000)
  const active=x.get('Active')
  await tick()
  assert.deepEqual(x.calls,['sample','open'])
  opening.release()
  assert.equal(await active,1)
  await tick()
  assert.deepEqual(x.calls,refreshed)
})

test('a failed replacement read retires idle with no retry or delayed Start',async t=>{
  const x=await fixture(t,{control:true})
  x.at(1200)
  x.disconnect('lost')
  await assert.rejects(x.set(1),e=>e===x.H.RESOURCE_BUSY)
  await tick()
  assert.deepEqual(x.calls,refreshed)
  assert.equal(x.valve.latest,undefined)
  assert.equal(x.valve.watcher,undefined)
  x.io.onReady() // An obsolete notification from a detached worker.
  assert.equal(await x.get('StatusFault'),1)
  assert.deepEqual(x.calls,refreshed)
})

test('a pending replacement shares its read and never takes a disabled Start or Stop',async t=>{
  const x=await fixture(t)
  const response=latch()
  x.io.reply=response.wait
  x.at(1000)
  x.disconnect('program')
  assert.equal(await x.get('Active'),0)
  await tick()
  assert.deepEqual(x.calls,refreshed)
  x.io.onReady()
  const status=x.get('RemainingDuration')
  for(const value of [1,0])await assert.rejects(x.set(value),e=>e===x.H.SERVICE_COMMUNICATION_FAILURE)
  response.release()
  assert.equal(await status,55)
  assert.deepEqual(x.calls,refreshed)
})

test('a newly reported program blocks both taps queued during the replacement read',async t=>{
  const x=await fixture(t,{control:true})
  const response=latch()
  x.io.reply=response.wait
  x.at(1000)
  x.disconnect('program')
  assert.equal(await x.get('Active'),0)
  await tick()
  assert.deepEqual(x.calls,refreshed)
  const taps=Promise.allSettled([x.set(1),x.set(0)])
  x.io.onReady()
  response.release()
  assert.deepEqual((await taps).map(r=>r.reason),[x.H.RESOURCE_BUSY,x.H.RESOURCE_BUSY])
  assert.ok(x.valve.programVeto)
  assert.deepEqual(x.calls,refreshed)
})

test('replacement does not bypass fresh manual or simulated program countdowns',async t=>{
  for(const initial of ['manual','program']){
    const x=await fixture(t,{initial})
    x.at(1000)
    x.io.sampledWorker=false
    x.io.onReady()
    await tick()
    assert.equal(await x.get('RemainingDuration'),54)
    assert.deepEqual(x.calls,['sample'])
  }
})
