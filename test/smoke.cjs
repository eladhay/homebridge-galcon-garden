'use strict'
const assert = require('node:assert/strict')
const { register } = require('../platform')
const main = require('../index')

// Receives the genuine Homebridge API constructor, never a running server.
async function exercise(HomebridgeAPI) {
  let time = 1000, sequence = 0, until = 0, mode = 'manual', lost = false, unknown = false
  let missStop = false
  const sent = []
  const fake = {
    identity: 'simulation',
    localCountdown: true,confirmsManualLimit:()=>true,
    async sample() {
      const seconds = Math.max(0,Math.ceil((until-time)/1000))
      return { verified: !unknown, sequence: ++sequence, at: time, active: seconds > 0,
        mode: seconds ? mode : 'idle', seconds }
    },
    async request(op) {
      sent.push(op)
      if (op.action === 'stop' && missStop) throw new Error('Stop never reached the simulated valve')
      if (op.action === 'start') until = time + op.seconds * 1000
      else if (op.action === 'stop') until = time
      else throw new Error('Unexpected command')
      if (lost) throw new Error('Simulated loss')
    }
  }
  const results = []
  function setup({ production = false, cache = null, config = { name: 'Test Garden', duration: 60 } } = {}) {
    const api = new HomebridgeAPI()
    let Plugin, registrations = 0, a = cache, faults = 0
    api.on('registerPlatform', (name, Type) => { assert.equal(name,'GalconGarden'); Plugin = Type })
    api.on('registerPlatformAccessories', list => { registrations++; a = list[0] })
    if (production) main(api)
    else register(api, () => fake, () => time)
    assert.equal(typeof Plugin,'function')
    const platform = new Plugin({ warn() {}, error() { faults++ } },config,api)
    if (cache) platform.configureAccessory(cache)
    api.emit('didFinishLaunching')
    assert.equal(faults,0)
    return { api, a, registrations }
  }
  assert.equal(setup({ production:true }).registrations,0)
  assert.equal(setup({ config:{} }).registrations,0)
  results.push('inert-default')
  const { api, a, registrations } = setup()
  assert.equal(registrations,1)
  const C = api.hap.Characteristic
  const svc = a.getService(api.hap.Service.Valve)
  const get = k => svc.getCharacteristic(C[k]).handleGetRequest()
  const set = (k,v) => svc.getCharacteristic(C[k]).handleSetRequest(v)
  const fails = promise => assert.rejects(promise, e => typeof e === 'number' && e < 0)
  assert.equal(await get('ValveType'),C.ValveType.IRRIGATION)
  assert.equal(await get('Active'),0)
  assert.equal(await get('SetDuration'),60)
  results.push('valve')
  await set('SetDuration',120)
  await set('Active',1)
  assert.deepEqual(sent,[{ action:'start', seconds:120 }])
  assert.equal(await get('InUse'),1)
  results.push('timed-start')
  time+=35000
  assert.equal(await get('RemainingDuration'),85)
  results.push('remaining')
  await set('Active',1)
  assert.equal(sent.length,1)
  results.push('no-extension')
  await set('Active',0)
  assert.deepEqual(sent[1],{action:'stop'})
  assert.equal(await get('RemainingDuration'),0)
  assert.equal(await get('InUse'),0)
  results.push('early-stop')
  await set('Active',1)
  time+=121000
  assert.equal(await get('Active'),0)
  assert.equal(sent.length,3)
  results.push('expiry')
  time+=4000
  unknown=true
  await fails(get('Active'))
  await fails(set('Active',1))
  assert.equal(await get('StatusFault'),C.StatusFault.GENERAL_FAULT)
  assert.equal(sent.length,3)
  results.push('unknown')
  unknown=false
  mode='program'; until=time+100000
  await fails(set('Active',0))
  await fails(set('Active',1))
  assert.equal(sent.length,3)
  results.push('program-protection')
  // A premature idle report cannot disarm the scheduled-run guard. Give
  // the program time to finish, then confirm idle independently of Start.
  time+=4000
  until=0
  await fails(get('Active'))
  await fails(set('Active',1))
  assert.equal(sent.length,3)
  time+=97000
  assert.equal(await get('Active'),0)
  mode='manual'; lost=true
  await fails(set('Active',1))
  assert.equal(sent.length,4)
  assert.equal(await get('StatusFault'),C.StatusFault.GENERAL_FAULT)
  assert.equal(await get('Active'),1)
  assert.equal(sent.length,4)
  results.push('no-retry')
  api.emit('shutdown')
  const restored=setup({cache:a})
  assert.equal(restored.registrations,0)
  assert.equal(sent.length,4)
  results.push('restore')
  assert.equal(svc.getCharacteristic(C.SetDuration).props.maxValue,300)
  lost=false
  time+=121000
  await set('SetDuration',300)
  await set('Active',1)
  assert.deepEqual(sent[4],{action:'start',seconds:300})
  time+=5000
  assert.equal(await get('RemainingDuration'),295)
  results.push('five-minute-limit')
  missStop=true
  await fails(set('Active',0))
  assert.equal(await get('StatusFault'),C.StatusFault.GENERAL_FAULT)
  assert.equal(await get('InUse'),1)
  assert.equal(sent.length,6)
  assert.deepEqual(sent[5],{action:'stop'})
  results.push('missed-stop')
  unknown=true
  time+=295000
  await fails(get('Active'))
  assert.equal(await get('StatusFault'),C.StatusFault.GENERAL_FAULT)
  unknown=false
  assert.equal(await get('Active'),0)
  assert.equal(sent.length,6)
  results.push('expiry-after-loss')
  missStop=false
  await set('SetDuration',60)
  await set('Active',1)
  time+=5000
  lost=true
  await fails(set('Active',0))
  assert.equal(await get('StatusFault'),C.StatusFault.GENERAL_FAULT)
  assert.equal(await get('InUse'),0)
  assert.equal(sent.length,8)
  assert.deepEqual(sent.slice(6),[{action:'start',seconds:60},{action:'stop'}])
  results.push('lost-stop-reply')
  // An independently started manual run can be stopped without a timed start.
  lost=false
  fake.localCountdown=false
  time+=4000
  until=time+45000
  assert.equal(await get('RemainingDuration'),45)
  await set('Active',0)
  assert.equal(await get('InUse'),0)
  assert.deepEqual(sent[8],{action:'stop'})
  await fails(set('Active',1))
  assert.equal(sent.length,9)
  results.push('standalone-stop')
  fake.localCountdown=true
  const cancelled=fails(set('Active',1))
  await Promise.all([cancelled,set('Active',0)])
  assert.equal(await get('InUse'),0)
  assert.equal(sent.length,9)
  results.push('cancel-before-start')
  time+=4000
  until=time+30000
  await Promise.all([get('Active'),set('Active',0),set('Active',0)])
  assert.equal(await get('InUse'),0)
  assert.deepEqual(sent.slice(9),[{action:'stop'}])
  results.push('stop-during-poll')
  const send = fake.request
  let release,dispatched
  const transport = new Promise(resolve=>{dispatched=resolve})
  fake.request=async op=>{
    await send(op)
    if(op.action==='start'){
      dispatched()
      await new Promise(resolve=>{release=resolve})
      throw new Error('Simulated lost start reply')
    }
  }
  const started=fails(set('Active',1))
  await transport
  const stopping=set('Active',0)
  const repeat=set('Active',0)
  release()
  await Promise.all([started,stopping,repeat])
  assert.equal(await get('Active'),0)
  assert.equal(await get('InUse'),0)
  assert.deepEqual(sent.slice(10),[{action:'start',seconds:60},{action:'stop'}])
  results.push('stop-during-start')
  restored.api.emit('shutdown')
  await fails(set('Active',1))
  assert.equal(sent.length,12)
  results.push('shutdown')
  return results
}
module.exports = { exercise }
