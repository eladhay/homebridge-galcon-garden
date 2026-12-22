'use strict'
// Feed the real platform in memory, one observation at a time. No actual
// listener, BLE, authorization to water or production classification.
const assert = require('node:assert/strict')
const { existsSync } = require('node:fs')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { register } = require('../platform')

async function exerciseProgress(observations) {
  const homebridge = process.env.HOMEBRIDGE_ROOT || '/usr/local/lib/node_modules/homebridge'
  const path = ['dist/api.js','lib/api.js'].map(f=>join(homebridge,f)).find(existsSync)
  const { HomebridgeAPI } = await import(pathToFileURL(path))
  const api = new HomebridgeAPI()
  let Platform, device, response, now = 0, reads = 0, writes = 0, blocked = 0
  const displayed = []
  const io = {
    identity:'fictional-progress', binding:{ control:false }, ready:true, homeSession:true,
    async warm() {},
    async request() { writes++; throw Error('unexpected command') },
    async sample() {
      const value = response
      const sequence = ++reads
      response = undefined
      await new Promise(resolve=>setImmediate(resolve))
      if (value == null) throw Error('unknown-state')
      return {sequence, verified:true, at:now, mode:value ? 'program' : 'idle',
        seconds:value, active:value>0}
    }
  }
  api.on('registerPlatform', (_,name)=>{ Platform=name })
  api.on('registerPlatformAccessories', list=>{ device=list[0] })
  register(api, ()=>io, ()=>now)
  const platform = new Platform({warn(){},error(){throw Error('setup')}},{name:'Progress'})
  const unavailable = api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE
  try {
    api.emit('didFinishLaunching')
    const service = device.getService(api.hap.Service.Valve)
    const channels = ['Active','InUse','RemainingDuration','StatusFault']
      .map(key=>service.getCharacteristic(api.hap.Characteristic[key]))
    for (const [offset, phase, seconds] of observations) {
      assert.ok(Number.isSafeInteger(offset) && offset>=0 &&
        (!displayed.length || offset*1000>=now+15000))
      now=offset*1000
      if (phase==='estimate') assert.ok(Number.isInteger(seconds) && seconds>0 && seconds<=10800)
      else if (phase==='baseline' || phase==='idle') assert.equal(seconds,0)
      else {
        assert.ok(['pending','idle-receipt','rejected'].includes(phase))
        assert.equal(seconds,null)
      }
      response=seconds
      const previous=reads
      const before=channels.slice(0,3).map(c=>c.value)
      const result=await Promise.allSettled(channels.map(c=>c.handleGetRequest()))
      assert.equal(reads,previous+1)
      if (seconds===null) {
        for (const entry of result.slice(0,3)) assert.deepEqual(entry,{status:'rejected',reason:unavailable})
        assert.deepEqual(result[3],{status:'fulfilled',value:1})
        assert.equal(channels[3].value,1)
        // An unknown response must not publish a new Off or zero duration.
        // Retained values inside HAP cannot prove what a phone displays.
        assert.deepEqual(channels.slice(0,3).map(c=>c.value),before)
        assert.equal(platform.valve.latest,undefined)
      } else {
        const active=Number(seconds>0)
        const values=[active,active,seconds,0]
        assert.deepEqual(result,values.map(value=>({status:'fulfilled',value})))
        assert.deepEqual(channels.map(c=>c.value),values)
      }
      displayed.push(result[2].value ?? null)
      assert.equal(platform.valve.watcher,undefined)
      for (const action of [1,0]) {
        await assert.rejects(channels[0].handleSetRequest(action),err=>err===unavailable)
        blocked++
      }
      assert.equal(reads,previous+1)
      assert.equal(writes,0)
    }
    return {displayed, reads, writes, blocked}
  } finally {
    api.emit('shutdown')
  }
}
module.exports={ exerciseProgress }
