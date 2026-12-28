'use strict'
// Real Homebridge characteristics, an in-memory timer and a monotonic test clock.
const test = require('node:test')
const assert = require('node:assert/strict')
const {existsSync} = require('node:fs')
const {join} = require('node:path')
const {pathToFileURL} = require('node:url')
const {register} = require('../platform')

async function fixture({sampleMs=0,ackMs=0,round=Math.ceil}={}) {
  const root = process.env.HOMEBRIDGE_ROOT || '/usr/local/lib/node_modules/homebridge'
  const file = ['dist/api.js','lib/api.js'].map(f=>join(root,f)).find(existsSync)
  const {HomebridgeAPI} = await import(pathToFileURL(file))
  const api = new HomebridgeAPI()
  let Type, device, now=0, sequence=0
  const writes=[]
  const io = {
    identity:'fictional-garden', homeSession:true, localCountdown:true,confirmsManualLimit:()=>true, followManual:true,
    ready:true, limit:8500, end:0, delay:sampleMs,
    async warm() {},
    async sample() {
      // Let StatusFault join the pending read before the timer responds.
      await new Promise(resolve=>setImmediate(resolve))
      if (this.lost) {
        this.ready=false
        throw Error(this.lost)
      }
      this.ready=true
      now+=this.delay
      this.delay=sampleMs
      const seconds=Math.max(0,round((this.end-now)/1000))
      return {verified:true, at:now, sequence:++sequence, seconds, active:seconds>0, mode:seconds?'manual':'idle'}
    },
    async request(op) {
      writes.push(op.action)
      this.end=op.action==='start'?now+op.seconds*1000:0
      now+=ackMs
      if (this.loseAck) throw Error('ack')
    }
  }
  api.on('registerPlatform',(_,plugin)=>{ Type=plugin })
  api.on('registerPlatformAccessories',list=>{ device=list[0] })
  register(api,()=>io,()=>now)
  const platform = new Type({warn(){},error(){throw Error('setup')}},{name:'Garden',duration:60})
  api.emit('didFinishLaunching')
  const valve=platform.valve
  const service=device.getService(api.hap.Service.Valve)
  const ch=key=>service.getCharacteristic(api.hap.Characteristic[key])
  const keys=['Active','InUse','RemainingDuration','StatusFault']
  return {
    valve, io, writes, status:api.hap.HAPStatus, close:()=>api.emit('shutdown'), at:t=>{now=t},
    start:()=>ch('Active').handleSetRequest(1),
    stop:()=>ch('Active').handleSetRequest(0),
    read:()=>Promise.all(keys.map(k=>ch(k).handleGetRequest())),
    batch:()=>Promise.allSettled(keys.map(k=>ch(k).handleGetRequest())),
    published:()=>keys.map(k=>ch(k).value),
    fire(t) {
      now=t
      const callback=valve.watcher?._onTimeout
      assert.equal(typeof callback,'function','expected a bounded countdown refresh')
      clearTimeout(valve.watcher)
      callback()
      return valve.pending.result
    }
  }
}

for(const path of ['after the fault','during the read']){
  test('one verified Stop survives a frozen countdown '+path,async()=>{
    const x=await fixture()
    try{
      x.io.end=60000
      assert.deepEqual(await x.read(),[1,1,60,0])
      x.at(10500)
      x.io.end=57500
      assert.deepEqual(await x.read(),[1,1,47,0])
      x.at(13500)
      x.io.end=60500
      const reading=x.batch()
      const queued=path==='during the read'&&x.stop()
      const batch=await reading
      assert.ok(batch.slice(0,3).every(field=>field.status==='rejected'))
      if(!queued){
        assert.deepEqual(batch[3],{status:'fulfilled',value:1})
        assert.equal(x.valve.snapshot(),null)
      }
      await (queued||x.stop())
      assert.deepEqual(x.writes,['stop'])
      assert.deepEqual(x.published(),[0,0,0,0])
      assert.deepEqual(await x.read(),[0,0,0,0])
    }finally{x.close()}
  })
}

test('reopening Home after a mid-run loss resumes the same countdown through verified idle',async()=>{
  const x=await fixture()
  try {
    await x.start()
    const bound=x.valve.watchUntil
    x.io.lost='link-transient'
    await assert.rejects(x.fire(7000),/unknown/)
    assert.equal(x.published()[3],1)
    assert.equal(x.valve.snapshot(),null)
    x.io.lost=false
    x.at(12000)
    assert.deepEqual(await x.read(),[1,1,48,0])
    assert.equal(x.valve.watchUntil,bound)
    // No more client reads. The bridge itself must publish the final zero.
    for (const t of [19000,26000,33000,40000,47000,54000,61300]) await x.fire(t)
    assert.deepEqual(x.published(),[0,0,0,0])
    assert.equal(x.valve.watchUntil,undefined)
    assert.deepEqual(x.writes,['start'])
  } finally { x.close() }
})

test('a different run after loss cannot inherit the original countdown refreshes',async()=>{
  const x=await fixture()
  try {
    await x.start()
    x.io.lost='link-transient'
    await assert.rejects(x.fire(7000),/unknown/)
    x.io.lost=false
    x.io.end=112000
    x.at(12000)
    await assert.rejects(x.read())
    x.at(16000)
    assert.deepEqual(await x.read(),[1,1,96,0])
    assert.equal(x.valve.watchUntil,undefined)
    assert.equal(x.valve.watcher,undefined)
    assert.deepEqual(x.writes,['start'])
  } finally { x.close() }
})

test('a duplicate Start during a slow manual status read preserves the confirmed countdown',async()=>{
  const x=await fixture()
  try {
    await x.start()
    const bound=x.valve.watchUntil
    x.at(7000)
    x.io.delay=1900
    const [status]=await Promise.all([x.read(),x.start()])
    assert.deepEqual(status,[1,1,52,0])
    assert.equal(x.valve.watchUntil,bound)
    assert.ok(x.valve.watcher)
    assert.deepEqual(x.writes,['start'])
  } finally { x.close() }
})

for (const path of ['direct duplicate','joined duplicate','Bluetooth worker stopped','Bluetooth timeout']) {
  test('only a fresh Home read resumes countdown updates after a failed sample · '+path,async()=>{
    const x=await fixture()
    try {
      await x.start()
      const bound=x.valve.watchUntil
      x.at(7000)
      const duplicate=path.endsWith('duplicate')
      x.io.lost=duplicate?'link-transient':path
      const reading=path!=='direct duplicate' && x.batch()
      if (duplicate) await assert.rejects(x.start(),code=>code===x.status.SERVICE_COMMUNICATION_FAILURE)
      if (reading) assert.deepEqual((await reading).map(r=>r.status),['rejected','rejected','rejected','fulfilled'])
      assert.equal(x.published()[3],1)
      assert.equal(x.valve.snapshot(),null)
      assert.equal(x.valve.watcher,undefined)
      x.io.lost=false
      x.at(12000)
      assert.deepEqual(await x.read(),[1,1,48,0])
      assert.equal(x.valve.watchUntil,bound)
      await x.fire(19000)
      assert.deepEqual(x.published(),[1,1,41,0])
      assert.deepEqual(x.writes,['start'])
    } finally { x.close() }
  })
}

for (const path of ['direct','joined']) {
  test('a duplicate Start crossing expiry rejects the tap but returns idle to concurrent Home reads · '+path,async()=>{
    const x=await fixture()
    try {
      await x.start()
      x.at(56000)
      assert.deepEqual(await x.read(),[1,1,4,0])
      x.at(59050)
      x.io.delay=1250
      const joining=path==='joined' && x.batch()
      const refused=assert.rejects(x.start(),code=>code===x.status.RESOURCE_BUSY)
      const readings=joining || x.batch()
      await refused
      assert.deepEqual(await readings,[0,0,0,0].map(value=>({status:'fulfilled',value})))
      assert.deepEqual(x.writes,['start'])
      assert.equal(x.valve.watchUntil,undefined)
    } finally { x.close() }
  })
}

test('a lost refresh preserves the last reported end for a run started outside Home',async()=>{
  const x=await fixture({sampleMs:1250,round:Math.floor})
  try {
    // No local Start or local timer bound can protect this run.
    x.io.end=61250
    x.at(1650)
    // The first reply at 2.9 s places expiry at 60.9 s. The next valid
    // reply at 45.2 s places it at 61.2 s, within the timer's resolution.
    assert.deepEqual(await x.read(),[1,1,58,0])
    x.at(43950)
    assert.deepEqual(await x.read(),[1,1,16,0])
    x.io.lost='link-transient'
    x.at(52200)
    await assert.rejects(x.read())
    assert.equal(x.valve.snapshot(),null)

    // The tap joins the first read after reconnecting, 200 ms before expiry.
    x.at(61050)
    x.io.lost=false
    x.io.ready=true
    x.io.onReady()
    const [tap]=await Promise.allSettled([x.start()])
    assert.deepEqual(x.writes,[])
    assert.deepEqual(tap,{status:'rejected',reason:x.status.RESOURCE_BUSY})
    assert.deepEqual(x.published(),[0,0,0,0])
  } finally { x.close() }
})

test('two rounded-down estimates cannot permit another Start before the original duration elapses',async()=>{
  const x=await fixture({sampleMs:1250,ackMs:400,round:Math.floor})
  try {
    await x.start()
    assert.equal(x.io.end,61250)
    x.at(44050)
    assert.deepEqual(await x.read(),[1,1,15,0])
    await x.fire(52300)
    assert.deepEqual(x.published(),[1,1,7,0])
    // Both computed ends (60.9 s and 60.55 s) have passed, but the
    // original 60 s run and the final observation are still outstanding.
    x.at(61050)
    const [tap]=await Promise.allSettled([x.start()])
    assert.deepEqual(x.writes,['start'])
    assert.deepEqual(tap,{status:'rejected',reason:x.status.RESOURCE_BUSY})
    assert.deepEqual(x.published(),[0,0,0,0])
    // A new intentional tap after the confirmed idle can start a new run.
    await x.start()
    assert.deepEqual(x.writes,['start','start'])
  } finally { x.close() }
})

for (const path of ['external run','lost acknowledgement','lost acknowledgement without telemetry']) {
  test('a late tap cannot replace an unconfirmed countdown · '+path,async()=>{
    const x=await fixture({sampleMs:1250,ackMs:400,round:Math.floor})
    try {
      const external=path==='external run'
      if (external) x.io.end=61250
      else {
        x.io.loseAck=true
        await assert.rejects(x.start(),code=>code===x.status.SERVICE_COMMUNICATION_FAILURE)
        x.io.loseAck=false
        assert.equal(x.io.end,61250)
      }
      if (!path.endsWith('without telemetry')) {
        x.at(1650)
        assert.deepEqual(await x.read(),[1,1,58,0])
        x.at(52300)
        assert.deepEqual(await x.read(),[1,1,7,0])
      }
      // These runs must never gain automatic polling authority.
      assert.equal(x.valve.watchUntil,undefined)
      assert.equal(x.valve.watcher,undefined)
      x.at(61050)
      const [tap]=await Promise.allSettled([x.start()])
      assert.deepEqual(x.writes,external?[]:['start'])
      assert.deepEqual(tap,{status:'rejected',reason:x.status.RESOURCE_BUSY})
      assert.deepEqual(x.published(),[0,0,0,0])
      assert.equal(x.valve.watchUntil,undefined)
    } finally { x.close() }
  })
}

test('a lost Start acknowledgement faults the whole Home batch until a new observation',async()=>{
  const x=await fixture()
  try {
    x.io.loseAck=true
    const reason=x.status.SERVICE_COMMUNICATION_FAILURE
    const failed=assert.rejects(x.start(),code=>code===reason)
    const readings=x.batch()
    await failed
    assert.deepEqual(await readings,[
      {status:'rejected',reason}, {status:'rejected',reason}, {status:'rejected',reason},
      {status:'fulfilled',value:1}
    ])
    assert.equal(x.valve.snapshot(),null)
    assert.equal(x.valve.watcher,undefined)
    x.at(3000)
    assert.deepEqual(await x.read(),[1,1,57,0])
    assert.equal(x.valve.watchUntil,undefined)
    assert.deepEqual(x.writes,['start'])
  } finally { x.close() }
})
