'use strict'
// An isolated rehearsal. No HomeKit server, radio, decoder or persisted settings.
const assert = require('node:assert/strict')
const {existsSync} = require('node:fs')
const {join} = require('node:path')
const {pathToFileURL} = require('node:url')
const {register} = require('../platform')
const {Valve} = require('../valve')

function validated(points) {
  // Only elapsed/remaining pairs. A real study must first pass rehearsal_trace
  // in diagnostics/program_window.py, including its exact candidate tag checks.
  assert.ok(Array.isArray(points) && points.length>=5 && points.length<=32,'trace')
  let deadline
  const rows=Array.from(points,(point,i)=>{
    assert.ok(Array.isArray(point) && point.length===2,'trace')
    const [at,left]=point
    assert.ok(Number.isSafeInteger(at) && at>=0 && at<=12000 &&
      Number.isSafeInteger(left) && left>=0 && left<=10800,'trace')
    if (i===0) assert.ok(at===0 && left===0,'trace')
    else {
      const gap=at-points[i-1][0]
      assert.ok(gap>=3,'trace')
      if (i===points.length-1) assert.ok(left===0 && at>=deadline,'trace')
      else {
        assert.ok(left>0 && (i===1 || (gap>=30 && left<points[i-1][1])),'trace')
        deadline??=at+left
      }
    }
    return [at,left]
  })
  const ends=rows.slice(1,-1).map(([at,left])=>at+left)
  assert.ok(Math.max(...ends)-Math.min(...ends)<=5 && rows.at(-1)[0]>=Math.max(...ends),'trace')
  return rows
}

async function apiType() {
  const root=process.env.HOMEBRIDGE_ROOT || '/usr/local/lib/node_modules/homebridge'
  const file=['dist/api.js','lib/api.js'].map(f=>join(root,f)).find(existsSync)
  const {HomebridgeAPI}=await import(pathToFileURL(file))
  return HomebridgeAPI
}

async function replay(points) {
  const rows=validated(points)
  const HomebridgeAPI=await apiType()
  const api=new HomebridgeAPI()
  let Device, device, now=0, reads=0, requests=0, blockedHome=0, blockedDirect=0
  const displayed=[]
  const request=async()=>{ requests++; throw Error('unexpected request') }
  function simulated(seconds,sequence) {
    return {verified:true, at:now, seconds, sequence, active:seconds>0, mode:seconds?'program':'idle'}
  }
  const io={
    identity:'fictional-study', binding:{control:false}, homeSession:false,
    localCountdown:false, followManual:false, ready:true, request,
    async sample(){
      await new Promise(resolve=>setImmediate(resolve))
      const [elapsed,seconds]=rows[reads++]
      assert.equal(now,elapsed*1000)
      return simulated(seconds,reads)
    }
  }
  api.on('registerPlatform',(_,plugin)=>{Device=plugin})
  api.on('registerPlatformAccessories',list=>{device=list[0]})
  register(api,()=>io,()=>now)
  const platform=new Device({warn(){},error(){throw Error('setup')}},{name:'Trial',duration:60})
  try {
    api.emit('didFinishLaunching')
    const service=device.getService(api.hap.Service.Valve)
    const keys=['Active','InUse','RemainingDuration','StatusFault']
    const channels=keys.map(key=>service.getCharacteristic(api.hap.Characteristic[key]))
    for (const [elapsed,seconds] of rows) {
      now=elapsed*1000
      const on=Number(seconds>0)
      const result=await Promise.all(channels.map(c=>c.handleGetRequest()))
      assert.deepEqual(result,[on,on,seconds,0])
      assert.deepEqual(channels.map(c=>c.value),result)
      assert.equal(platform.valve.watcher,undefined)
      displayed.push(result[2])
      for(const value of [1,0]){
        await assert.rejects(channels[0].handleSetRequest(value),
          e=>e===api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
        blockedHome++
      }
    }
    assert.equal(reads,rows.length)
    // Exercise the lower layer independently with a control-capable fake.
    for (const action of ['start','stop','joined']) {
      let n=0
      const mock={request, ready:true, localCountdown:true,confirmsManualLimit:()=>true, async sample(){
        await new Promise(resolve=>setImmediate(resolve))
        return simulated(rows[1][1],++n)
      }}
      const valve=new Valve(mock,60,()=>{},()=>now)
      try {
        if (action==='joined') {
          const read=valve.read()
          const tap=valve.setActive(1)
          assert.equal(valve.pending.kind,'start')
          await Promise.all([assert.rejects(read,/busy/),assert.rejects(tap,/busy/)])
        } else await assert.rejects(valve.setActive(Number(action==='start')),/busy/)
        assert.equal(n,1)
        blockedDirect++
      } finally { valve.close() }
    }
    assert.equal(requests,0)
    return {displayed, reads, blockedHome, blockedDirect, requests}
  } finally { api.emit('shutdown') }
}

// The replay above uses a read-only Home binding. Give each tap here a fresh
// platform with control enabled so a cached veto cannot hide a missing check.
async function tap(HomebridgeAPI, initial, value, remaining=0) {
  const api=new HomebridgeAPI()
  const wire=[]
  const now=1000000
  let Device, device, samples=0, mode=initial
  const io={
    identity:'fictional-control', binding:{control:true}, homeSession:true,
    followManual:false, ready:true, localCountdown:true,confirmsManualLimit:()=>true, async warm() {},
    async sample(){
      ++samples
      await new Promise(resolve=>setImmediate(resolve))
      if(mode==='unknown')throw Error('unknown-state')
      const seconds=mode==='idle'?0:mode==='program'?remaining:60
      return {active:seconds>0, seconds, mode, sequence:samples, verified:true, at:now}
    },
    async request(op) {
      wire.push({...op})
      mode=value?'manual':'idle'
    }
  }
  api.on('registerPlatform',(_,ctor)=>{Device=ctor})
  api.on('registerPlatformAccessories',items=>{[device]=items})
  register(api,()=>io,()=>now)
  const platform=new Device({warn(){},error(){throw Error('setup')}},{name:'Trial',duration:60})
  try {
    api.emit('didFinishLaunching')
    const valve=device.getService(api.hap.Service.Valve)
    const active=valve.getCharacteristic(api.hap.Characteristic.Active)
    assert.equal(samples,0)
    const request=active.handleSetRequest(value)
    if(initial==='unknown' || initial==='program') {
      const status=api.hap.HAPStatus
      const expected=initial==='unknown'?status.SERVICE_COMMUNICATION_FAILURE:status.RESOURCE_BUSY
      await assert.rejects(request,e=>e===expected)
      assert.equal(samples,1)
      assert.deepEqual(wire,[])
    } else {
      await request
      assert.equal(samples,2)
      assert.deepEqual(wire,[value?{action:'start',seconds:60}:{action:'stop'}])
    }
    assert.equal(platform.valve.pending,null)
    return {initial,value,samples,command:wire[0]?.action}
  } finally { api.emit('shutdown') }
}

async function checkEnabledControls(points) {
  const middle=validated(points).slice(1,-1)
  const HomebridgeAPI=await apiType()
  const results=[]
  for(const value of [0,1]){
    // An enabled manual Stop and an idle Start must actually reach the mock.
    results.push(await tap(HomebridgeAPI,value?'idle':'manual',value))
    for(const [,remaining] of middle){
      results.push(await tap(HomebridgeAPI,'unknown',value))
      results.push(await tap(HomebridgeAPI,'program',value,remaining))
    }
  }
  return results
}
module.exports={replay,checkEnabledControls}
