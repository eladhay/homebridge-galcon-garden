'use strict'

// Standalone child process. Allow only new loopback listeners and connections
// to those listeners. No HomeKit advertising, phone or real Bluetooth adapter.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes, randomInt, randomUUID } = require('node:crypto')
const { setTimeout: sleep } = require('node:timers/promises')
const { once } = require('node:events')
const listeners = require('./loopback.cjs')
let phase = 'setup'
function fail(e) {
  // Never echo an exception from a pairing library, accessory or request.
  const line = String(e?.stack).match(/client\.cjs:(\d+):\d+/)?.[1] || 0
  process.stderr.write('paired-test '+phase+' '+line+'\n',()=>process.exit(1))
}
process.on('uncaughtException',fail)
process.on('unhandledRejection',fail)
async function run() {
  process.umask(0o077)
  const storage = process.env.HOME
  const setup=process.env.SOCKET_MODE==='setup'
  assert.ok(setup || ['shared','separate','controls','race','late','resident','resident-manual','returning','monitor','fault-return','pending','pending-listener','pending-event','pending-recovery','pending-second','pending-reader','ordinary-reader','lost-idle','lost-manual'].includes(process.env.SOCKET_MODE))
  const second=process.env.SOCKET_MODE==='pending-second'
  const recovery=second || process.env.SOCKET_MODE==='pending-recovery'
  const ordinary=process.env.SOCKET_MODE==='ordinary-reader'
  const slowReader=ordinary || process.env.SOCKET_MODE==='pending-reader'
  const pendingEvent=slowReader || process.env.SOCKET_MODE==='pending-event'
  const runningLoss=process.env.SOCKET_MODE==='lost-manual'
  const overviewLoss=runningLoss || process.env.SOCKET_MODE==='lost-idle'
  const pending=overviewLoss?(runningLoss?11600:11200):slowReader?5400:process.env.SOCKET_MODE==='pending'?2000:(recovery || pendingEvent || process.env.SOCKET_MODE==='pending-listener')?3600:0
  const race=process.env.SOCKET_MODE==='race'
  const manualReader=process.env.SOCKET_MODE==='resident-manual'
  const returning=process.env.SOCKET_MODE==='returning'
  const monitor=process.env.SOCKET_MODE==='monitor'
  const faultReturn=process.env.SOCKET_MODE==='fault-return'
  const resident=faultReturn || monitor || returning || manualReader || process.env.SOCKET_MODE==='resident'
  const late=resident || process.env.SOCKET_MODE==='late'
  const controls=process.env.SOCKET_MODE==='controls'
  assert.ok(['yes','no'].includes(process.env.OVERVIEW_ONLY))
  const overviewOnly=process.env.OVERVIEW_ONLY==='yes'
  assert.ok(!overviewOnly || !controls)
  assert.ok(['elapsed','short'].includes(process.env.TIMING))
  assert.ok(path.basename(storage).startsWith('test-garden-'))
  assert.equal(storage,process.cwd())
  assert.equal(fs.statSync(storage).mode & 0o077,0)
  assert.equal(fs.readdirSync(storage).length,setup?0:2)
  const root=process.env.HOMEBRIDGE_ROOT
  const modern=fs.existsSync(path.join(root,'dist/api.js'))
  const apiFile = path.join(root,modern?'dist/api.js':'lib/api.js')
  const {pathToFileURL} = require('node:url')
  const {HomebridgeAPI} = await import(pathToFileURL(apiFile))
  const entry = require('node:module').createRequire(apiFile).resolve(modern?'@homebridge/hap-nodejs':'hap-nodejs')
  const {IdentifierCache} = await import(pathToFileURL(path.join(path.dirname(entry),'lib/model/IdentifierCache.js')))
  const Client = require('hap-controller/lib/transport/ip/http-client').default
  const api = new HomebridgeAPI()
  const h = api.hap
  const version=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version
  require('./storage.cjs').configure(h.HAPStorage,storage,version,Boolean(process.permission))
  phase=setup?'setup':'restore'
  const file=path.join(storage,'controller.json')
  const fixture=setup ? {id:'02:'+randomBytes(5).toString('hex').toUpperCase().match(/../g).join(':'),bridge:randomUUID()} :
    JSON.parse(fs.readFileSync(file,'utf8'))
  const {id}=fixture
  const info=setup ? h.AccessoryInfo.create(id) : h.AccessoryInfo.load(id)
  if (setup) {
    let pin
    do {pin=String(randomInt(20000000,79000000))} while (/^(.)\1{7}$/.test(pin))
    info.pincode=pin.slice(0,3)+'-'+pin.slice(3,5)+'-'+pin.slice(5)
    info.displayName='Test Garden'
    info.category=h.Categories.BRIDGE
  } else {
    assert.ok(info?.paired() && info.listPairings().length===1 && fixture.data)
  }
  const b = new h.Bridge(info.displayName,h.uuid.generate(fixture.bridge))
  let Type,device
  api.on('registerPlatform',(n,T)=>{Type=T})
  api.on('registerPlatformAccessories',ls=>{device=ls[0]})
  let offset=0,mode='idle',delay=0,reads=0,opens=0,writes=0
  const now=()=>controls || race || manualReader ? offset : Math.floor(performance.now()+offset)
  const elapsed = process.env.TIMING==='elapsed'
  assert.ok(!late || overviewOnly!==faultReturn)
  // In the overlap case advance both plugin clocks together without
  // delaying any host timer or changing Homebridge's own clock.
  const limit = elapsed || race ? 8750 : 1000
  function readerPlatform() {
    if (!race) return require('../../platform.js')
    const file=require.resolve('../../platform.js'),mod={exports:{}}
    const load=require('node:vm').compileFunction(fs.readFileSync(file,'utf8'),
      ['module','require','performance'],{filename:file})
    load(mod,require('node:module').createRequire(file),{now})
    return mod.exports
  }
  const {register}=readerPlatform()
  let firstArrival
  let waitForRead,releaseOnRead
  const workerTrace=[]
  let releaseProfile
  const hold=(pendingEvent || recovery)?new Promise(resolve=>{releaseProfile=resolve}):undefined
  const simulated=require('./fixture-worker.cjs')
  const io = pending ? simulated.pending(now,workerTrace,pending,hold,recovery,second,ordinary) :
    {identity:simulated.identity,ready:true,limit:8500,localCountdown:true,confirmsManualLimit:()=>true,homeSession:true,coldDisplayLimit:limit,
    async warm(){},
    async withReadyWorker(read) {
      ++opens
      if (waitForRead) await waitForRead
      else await sleep(delay)
      this.ready=true
      if (faultReturn || monitor) this.child={}
      if (monitor) {
        this.holdUntil=now()+120000
      }
      return read()
    },
    async sample() {
      ++reads
      if(mode==='lost')throw Error('unavailable')
      this.sampledWorker=true
      return {active:mode!=='idle',seconds:mode==='idle'?0:58,mode,verified:true,sequence:reads,at:now()}
    },
    async request(){ ++writes; throw Error('No commands') }
  }
  // The control client gets its own process and a different in-memory
  // adapter. The overview clients must still issue zero commands.
  const commands=[]
  let remaining=0
  if (controls) {
    io.sample=async()=>({active:remaining>0,mode:remaining?'manual':'idle',seconds:remaining,
      verified:true,sequence:++reads,at:now()})
    io.request=async cmd=>{
      commands.push(cmd)
      remaining=cmd.action==='start'?cmd.seconds:0
    }
  }
  register(api,()=>io,now)
  const config=controls?{name:'Garden',duration:10800,maximumDuration:10800}:{name:'Garden'}
  const p = new Type({error(){throw Error('setup')},warn(){}},config,api)
  api.emit('didFinishLaunching')
  assert.ok(p.valve)
  const a=device._associatedHAPAccessory
  b.addBridgedAccessory(a)
  const warnings=[]
  b.on('characteristic-warning',warning=>{
    assert.equal(warning.type,'slow-read')
    warnings.push(warning.characteristic.iid)
  })
  b._accessoryInfo=info
  b._identifierCache=new IdentifierCache(id)
  b._assignIDs(b._identifierCache)
  const service=device.getService(h.Service.Valve)
  const fields=['Active','InUse','RemainingDuration','StatusFault','SetDuration','IsConfigured','ValveType']
  const ids=fields.map(key=>service.getCharacteristic(h.Characteristic[key]).iid)
  assert.ok([a.aid,service.iid,...ids].every(Number.isInteger))
  const identity={uuid:device.UUID,aid:a.aid,valve:service.iid,ids}
  if (!setup) assert.deepEqual(identity,fixture.identity)
  // Register only the normal authenticated read, write and pairing
  // handlers. The high-level publish method would also advertise over mDNS.
  const s=b._server=new h.HAPServer(info)
  assert.equal(s.allowInsecureRequest,false)
  for(const [name,fn] of Object.entries({
    'pair':'handleInitialPairSetupFinished','accessories':'handleAccessories',
    'get-characteristics':'handleGetCharacteristics','set-characteristics':'handleSetCharacteristics',
    'connection-closed':'handleHAPConnectionClosed'
  })) s.on(name,b[fn].bind(b))
  let pairings=0,inventories=0
  s.prependListener('pair',()=>assert.ok(setup && ++pairings===1))
  for (const event of ['accessories','get-characteristics','set-characteristics']) {
    s.prependListener(event,connection=>{
      assert.ok(!setup && connection.isAuthenticated())
      if (event==='accessories') assert.ok(!recovery && ++inventories===1)
    })
  }
  let subscribed,visits=0,disconnects=0,expectedWrite,activeSubscription,subscriptions
  const same = !!pending || race || late || process.env.SOCKET_MODE==='shared'
  let reader,earlier
  s.prependListener('set-characteristics',(connection,body)=>{
    assert.ok(connection.isAuthenticated())
    if (controls) {
      if (activeSubscription) {
        assert.ok(!subscribed && !expectedWrite)
        assert.equal(body.characteristics.length,1)
        const [c]=body.characteristics
        assert.equal(c.aid+'.'+c.iid,activeSubscription)
        assert.ok(c.ev===true && !('value' in c))
        activeSubscription=undefined
        subscribed=connection
        return
      }
      assert.notEqual(connection,subscribed)
      assert.ok(body.characteristics.every(c=>'value' in c && !('ev' in c)))
      assert.deepEqual(body.characteristics.map(c=>[c.aid+'.'+c.iid,c.value]),expectedWrite)
      expectedWrite=undefined
      return
    }
    if (phase==='resident') {
      assert.ok(resident && !earlier && !subscribed)
      assert.deepEqual(body.characteristics.map(c=>c.aid+'.'+c.iid).sort(),subscriptions.slice().sort())
      assert.ok(body.characteristics.every(c=>c.ev===true && !('value' in c)))
      earlier=connection
      return
    }
    if (phase==='pause' || phase==='resume') {
      assert.ok(returning && connection===reader && connection===subscribed)
      assert.equal(body.characteristics.length,1)
      const [c]=body.characteristics
      assert.equal(c.aid+'.'+c.iid,subscriptions[2])
      assert.deepEqual(Object.keys(c).sort(),['aid','ev','iid'])
      assert.equal(c.ev,phase==='resume')
      return
    }
    assert.ok(!subscribed)
    if (late) assert.ok(phase==='subscribe' && (returning || connection===reader))
    assert.deepEqual(body.characteristics.map(c=>c.aid+'.'+c.iid).sort(),subscriptions.slice().sort())
    assert.ok(body.characteristics.every(c=>c.ev===true && !('value' in c)))
    subscribed=connection
  })
  s.on('get-characteristics',connection=>{
    if (controls) {
      ++visits
      return assert.ok(connection.isAuthenticated() && connection!==subscribed)
    }
    if (late) {
      assert.ok(connection.isAuthenticated() && (returning ? connection===subscribed : !subscribed))
      assert.equal(++visits,1)
      assert.equal(connection.getRegisteredEvents().size,returning?3:0)
      reader=connection
      return
    }
    assert.ok(connection.isAuthenticated() && subscribed)
    if (race) {
      assert.equal(connection===subscribed,visits===0)
      if (++visits===1) firstArrival()
      else {
        assert.equal(visits,2)
        assert.equal(io.ready,false)
        offset+=2600
        releaseOnRead()
      }
      return
    }
    assert.equal(connection===subscribed,same)
    ++visits
    if (visits===2 && releaseOnRead) {
      assert.equal(io.ready,false)
      releaseOnRead()
    }
  })
  phase='listen'
  const listening=once(s,'listening')
  s.listen(0,'127.0.0.1')
  await listening
  const addr=s.httpServer.tcpServer.address()
  assert.equal(addr.address,'127.0.0.1')
  const options={usePersistentConnections:true,subscriptionsUseSameConnection:same}
  const client = new Client(id,'127.0.0.1',addr.port,fixture.data,options)
  try {
    if (setup) {
      phase='pair'
      await client.pairSetup(info.pincode,0)
      const data=client.getLongTermData()
      assert.ok(info.paired() && info.listPairings().length===1 && data)
      await info.save()
      fs.writeFileSync(file,JSON.stringify({...fixture,identity,data}),{mode:0o600,flag:'wx'})
    } else {
      phase='accessories'
      // Inventory can load the valve. Skip it for recovery after failed startup.
      if (!recovery) {
        const graph=await client.getAccessories()
        assert.equal(graph.accessories.length,2)
      }
      if (controls) await controlChecks()
      else await overview(fixture.data)
    }
    phase='cleanup'
  } finally {
    api.emit('shutdown')
    await client.close()
    s.destroy()
  }
  for(let i=0;i<40 && listeners.size;i++)await sleep(50)
  assert.equal(listeners.size,0)
  assert.equal(pairings,setup?1:0)
  assert.equal(inventories,setup || recovery ? 0 : 1)
  assert.equal(writes,0)
  assert.deepEqual(commands,[])
  assert.ok(!Object.keys(require.cache).some(f=>f.includes('/@stoprocent/noble/')))
  assert.equal(warnings.length,0)
  console.log('checked')

  async function controlChecks() {
    // A single authenticated PUT can list Active before SetDuration.
    // Check both the response per field and the exact simulated traffic.
    const service=device.getService(h.Service.Valve)
    const id=key=>a.aid+'.'+service.getCharacteristic(h.Characteristic[key]).iid
    const on=id('Active'), time=id('SetDuration'), left=id('RemainingDuration'), used=id('InUse')
    async function put(values) {
      assert.equal(expectedWrite,undefined)
      expectedWrite=Object.entries(values)
      const reply=await client.setCharacteristics(values)
      assert.equal(expectedWrite,undefined)
      assert.equal(reply.characteristics.length,Object.keys(values).length)
      const statuses=Object.fromEntries(reply.characteristics.map(c=>[c.aid+'.'+c.iid,c.status??0]))
      assert.deepEqual(Object.keys(statuses).sort(),Object.keys(values).sort())
      return statuses
    }
    async function check(seconds) {
      const reply=await client.getCharacteristics([on,used,left])
      assert.equal(reply.characteristics.length,3)
      for(const c of reply.characteristics)assert.equal(c.status??0,0)
      const state=Object.fromEntries(reply.characteristics.map(c=>[c.aid+'.'+c.iid,c.value]))
      assert.deepEqual(state,{[on]:Number(!!seconds),[used]:Number(!!seconds),[left]:seconds})
    }
    for (const startFirst of [true,false]) {
      const pair=value=>startFirst?{[on]:1,[time]:value}:{[time]:value,[on]:1}
      phase='duration'
      for (const seconds of [60,3660,10800]) {
        assert.deepEqual(await put(pair(seconds)),{[on]:0,[time]:0})
        assert.deepEqual(commands,[{action:'start',seconds}])
        await check(seconds)
        assert.deepEqual(await put({[on]:0}),{[on]:0})
        await check(0)
        assert.deepEqual(commands.splice(0),[{action:'start',seconds},{action:'stop'}])
      }
      phase='rejected'
      for (const bad of [59,61,10860]) {
        const status=await put(pair(bad))
        assert.equal(status[time],h.HAPStatus.INVALID_VALUE_IN_REQUEST)
        assert.equal(status[on],h.HAPStatus.RESOURCE_BUSY)
        await check(0)
        assert.deepEqual(commands,[])
      }
      phase='duplicate'
      assert.deepEqual(await put({[on]:1}),{[on]:0})
      const refused=await put(pair(61))
      assert.equal(refused[on],h.HAPStatus.RESOURCE_BUSY)
      assert.equal(refused[time],h.HAPStatus.INVALID_VALUE_IN_REQUEST)
      await check(10800)
      const stop=await put(startFirst?{[on]:0,[time]:59}:{[time]:59,[on]:0})
      assert.equal(stop[on],0)
      assert.equal(stop[time],h.HAPStatus.INVALID_VALUE_IN_REQUEST)
      await check(0)
      assert.deepEqual(commands.splice(0),[{action:'start',seconds:10800},{action:'stop'}])
    }
    // A subscriber watching only Active cannot see a fault clear. Lose the
    // acknowledgment while the simulated valve stays as it was. A separate
    // read of time left must recover Active even if no activity GET failed.
    phase='listener'
    const events=[]
    client.on('event',packet=>{
      assert.equal(packet.characteristics.length,1)
      const [c]=packet.characteristics
      assert.equal(c.aid+'.'+c.iid,on)
      assert.equal(c.status??0,0)
      events.push(c.value)
    })
    client.on('event-disconnect',()=>{ disconnects++ })
    activeSubscription=on
    await client.subscribeCharacteristics([on])
    assert.ok(subscribed && !activeSubscription)
    async function receive(value) {
      for(let i=0;i<120 && !events.length;i++)await sleep(25)
      await sleep(350)
      assert.deepEqual(events.splice(0),[value])
      assert.equal(disconnects,0)
    }
    const normal=io.request
    for(const target of [1,0]){
      phase=target?'loststart':'loststop'
      const action=target?{action:'start',seconds:60}:{action:'stop'}
      if(target)assert.deepEqual(await put({[time]:60}),{[time]:0})
      io.request=async cmd=>{
        commands.push(cmd)
        io.ready=false
        throw Error('ack')
      }
      const before=reads, prior=opens
      assert.deepEqual(await put({[on]:target}),{[on]:h.HAPStatus.SERVICE_COMMUNICATION_FAILURE})
      io.request=normal
      await sleep(400)
      assert.deepEqual(events,[])
      assert.equal(reads,before+1)
      assert.equal(p.valve.snapshot(),null)
      assert.deepEqual(commands,[action])
      // Move the running countdown forward. Keep one cold opening pending
      // past the short GET budget and refuse a new Start while it finishes.
      offset+=4000
      if(!target){
        remaining=56
        let release
        waitForRead=new Promise(resolve=>{release=resolve})
        const failed=await client.getCharacteristics([left])
        assert.equal(failed.characteristics.length,1)
        const [c]=failed.characteristics
        assert.equal(c.aid+'.'+c.iid,left)
        assert.equal(c.status,h.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
        assert.ok(!('value' in c))
        assert.deepEqual(await put({[on]:1}),{[on]:h.HAPStatus.RESOURCE_BUSY})
        assert.equal(reads,before+1)
        assert.deepEqual(events,[])
        release()
        waitForRead=undefined
      }else{
        const answer=await client.getCharacteristics([left])
        assert.equal(answer.characteristics.length,1)
        const [c]=answer.characteristics
        assert.equal(c.aid+'.'+c.iid,left)
        assert.equal(c.status??0,0)
        assert.equal(c.value,0)
      }
      await receive(1-target)
      assert.equal(opens,prior+1)
      assert.equal(reads,before+2)
      assert.deepEqual(commands.splice(0),[action])
      await check(remaining)
      assert.equal(reads,before+2)
      // A new explicit tap after verified status gets a new preflight.
      assert.deepEqual(await put({[on]:target}),{[on]:0})
      await receive(target)
      assert.deepEqual(commands.splice(0),[action])
      assert.equal(reads,before+4)
      await check(target?60:0)
    }
    // Keep the same authenticated Active-only listener open. Advance the
    // simulated clock, but let the real background watcher ask for status.
    phase='expiry'
    io.followManual=true
    const before=reads, visitsBefore=visits
    assert.deepEqual(await put({[on]:1}),{[on]:0})
    await receive(1)
    assert.equal(reads,before+2)
    assert.equal(remaining,60)
    assert.deepEqual(commands,[{action:'start',seconds:60}])
    // Hold the final sample after the simulated minute has passed. The
    // deadline alone must never tell a subscriber that flow has stopped.
    let release,waiting=false
    const hold=new Promise(resolve=>{release=resolve})
    const sample=io.sample
    io.sample=async(...args)=>{
      waiting=true
      await hold
      return sample.apply(io,args)
    }
    offset+=61000
    remaining=0
    const until=performance.now()+12000
    while(!waiting && performance.now()<until)await sleep(25)
    assert.ok(waiting)
    await sleep(350)
    assert.equal(reads,before+2)
    assert.deepEqual(events,[])
    assert.equal(service.getCharacteristic(h.Characteristic.Active).value,1)
    release()
    await receive(0)
    assert.equal(visits,visitsBefore)
    assert.equal(reads,before+3)
    assert.equal(p.valve.latest?.mode,'idle')
    const state=['Active','InUse','RemainingDuration','StatusFault']
    assert.deepEqual(state.map(key=>service.getCharacteristic(h.Characteristic[key]).value),[0,0,0,0])
    assert.deepEqual(commands.splice(0),[{action:'start',seconds:60}])
  }
  async function overview(pairing) {
    const keys=['RemainingDuration','InUse','Active','StatusFault']
    const service=device.getService(h.Service.Valve)
    const ids=keys.map(key=>a.aid+'.'+service.getCharacteristic(h.Characteristic[key]).iid)
    assert.equal(new Set(ids).size,4)
    const view=faultReturn?ids:ids.slice(0,3)
    const events=[]
    const batches=[]
    let beforeVisit
    function index(c) {
      const i=ids.indexOf(c.aid+'.'+c.iid)
      assert.ok(i>=0)
      return i
    }
    client.on('event',packet=>{
      batches.push(packet.characteristics.map(c=>[index(c),c.value]))
      for (const c of packet.characteristics) {
        assert.equal(c.status ?? 0,0)
        const field=index(c)
        if (beforeVisit !== undefined && !(field===3 && c.value===1)) {
          assert.notEqual(mode,'lost')
          assert.equal(reads,beforeVisit+(monitor?2:1))
        }
        events.push([field,c.value])
      }
    })
    client.on('event-disconnect',()=>{disconnects++})
    subscriptions=overviewOnly?view:ids

    // All three overview fields must arrive together, with neither a
    // missing field nor a cached value attached to an error. The fault
    // GET returns a valid GENERAL_FAULT alongside these three errors.
    async function checkRead(failed, running=false, fresh=false) {
      const {characteristics}=await client.getCharacteristics(view)
      assert.deepEqual(characteristics.map(index).sort(),faultReturn?[0,1,2,3]:[0,1,2])
      for (const c of characteristics) {
        if (faultReturn && index(c)===3) {
          assert.equal(c.status??0,0)
          assert.equal(c.value,h.Characteristic.StatusFault.GENERAL_FAULT)
        } else if (failed) {
          assert.equal(c.status,h.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
          assert.ok(!('value' in c))
        } else {
          assert.equal(c.status ?? 0,0)
          if (running && index(c)===0) {
            if (fresh) assert.equal(c.value,58)
            // A later read advances the simulated time by one second.
            else assert.ok(Number.isInteger(c.value) && c.value>=56 && c.value<=57)
          } else assert.equal(c.value,Number(running))
        }
      }
      return characteristics.find(c=>index(c)===0).value
    }
    if (late) {
      // A returning reader pauses one field during HAP batching. The
      // other late readers first subscribe after the correction settles.
      const first=resident?new Client(id,'127.0.0.1',addr.port,pairing,options):undefined
      const observed=[]
      try {
        if (first) {
          phase='resident'
          first.on('event',packet=>{
            for (const c of packet.characteristics) {
              assert.equal(c.status??0,0)
              observed.push([index(c),c.value])
            }
          })
          await first.subscribeCharacteristics(subscriptions)
          assert.ok(earlier)
        }
        if (returning) {
          phase='subscribe'
          await client.subscribeCharacteristics(subscriptions)
        }
        phase='late'
        const fields=keys.map(key=>service.getCharacteristic(h.Characteristic[key]))
        const fault=fields[3]
        assert.equal(p.valve.latest?.mode,'idle')
        assert.equal(fault.value,0)
        const before=reads,prior=opens
        beforeVisit=before
        if (manualReader) mode='manual'
        offset+=180000
        io.ready=io.sampledWorker=false
        let release
        if (elapsed) delay=9400
        else waitForRead=new Promise(resolve=>{release=resolve})
        const began=performance.now()
        try {
          await checkRead(true)
          assert.ok(performance.now()-began>=limit-5)
          assert.equal(opens,prior+1)
          assert.equal(reads,before)
          assert.equal(fault.value,1)
          assert.equal(p.valve.snapshot(),null)
        } finally {
          release?.()
          waitForRead=undefined
        }
        phase='settle'
        const readyBy=performance.now()+3500
        while (reads===before && performance.now()<readyBy) await sleep(25)
        assert.equal(reads,before+1)
        if (elapsed) assert.ok(performance.now()-began>=9395)
        if (returning) {
          // Use the existing authenticated socket for both subscription
          // changes. There is no value write and no second GET.
          const toggle=async ev=>{
            phase=ev?'resume':'pause'
            const connection=await client.getDefaultVerifiedConnection()
            const changes=[{aid:a.aid,iid:fields[2].iid,ev}]
            const response=await connection.put('/characteristics',Buffer.from(JSON.stringify({characteristics:changes})))
            assert.equal(response.statusCode,204)
            assert.equal(reader.hasEventNotifications(a.aid,fields[2].iid),ev)
          }
          await toggle(false)
          await sleep(480)
          assert.deepEqual(events.slice().sort(),[[0,0],[1,0]])
          assert.deepEqual(observed.slice().sort(),[[0,0],[1,0],[2,0]])
          await toggle(true)
        } else {
          await sleep(monitor?4000:400)
          // Only the simulated valve clock advances across a countdown tick.
          if (manualReader) offset+=1150
          assert.ok(!subscribed)
          assert.equal(reader.getRegisteredEvents().size,0)
          assert.deepEqual(events,[])
          phase='subscribe'
          await client.subscribeCharacteristics(subscriptions)
        }
        if (monitor) {
          assert.equal(p.valve.snapshot(),null)
          assert.equal(reads,before+1)
        } else assert.equal(p.valve.snapshot()?.mode,mode)
        assert.ok(!p.valve.pending)
        const original=manualReader?[58,1,1,0]:[0,0,0,0]
        assert.deepEqual(fields.map(c=>c.value),original)
        assert.ok(fields.every(c=>!c.statusCode))
        assert.equal(subscribed,reader)
        if (resident) {
          assert.notEqual(earlier,reader)
          assert.deepEqual([...earlier.getRegisteredEvents()].sort(),view.slice().sort())
        }
        assert.deepEqual([...reader.getRegisteredEvents()].sort(),view.slice().sort())
        phase='delivery'
        const until=performance.now()+(monitor?9000:3500)
        while (events.length<view.length && performance.now()<until) await sleep(25)
        await sleep(400)
        const expected=seconds=>manualReader?[[0,seconds],[1,1],[2,1]]:view.map((_,i)=>[i,0])
        if (monitor) {
          // The first sample was already stale at subscription. Only the
          // first ordinary refresh can supply this reader with a correction.
          assert.equal(reads,before+2)
          assert.deepEqual(events.slice().sort(),expected())
          assert.equal(batches.length,1)
          const next=performance.now()+12000
          while (reads<before+3 && performance.now()<next) await sleep(25)
          await sleep(500)
          assert.equal(batches.length,1)
        }
        assert.deepEqual(events.slice().sort(),expected(57))
        if (faultReturn) {
          // The hub may also see the original GET's fault. Neither the
          // corrected hub nor the late reader should get a duplicate zero.
          const errors=observed.filter(([field,value])=>field===3 && value===1)
          assert.ok(errors.length<=1)
          assert.deepEqual(observed.filter(([,value])=>value===0).sort(),expected())
          assert.equal(observed.length,view.length+errors.length)
          assert.equal(batches.length,1)
        } else if (resident) assert.deepEqual(observed.sort(),expected(58))
        assert.deepEqual(fields.map(c=>c.value),original)
        assert.equal(fault.value,0)
        const warned=warnings.splice(0).map(iid=>index({aid:a.aid,iid})).sort()
        assert.deepEqual(warned,elapsed ? view.map((_,i)=>i) : [])
        assert.equal(inventories,1)
        assert.equal(visits,1)
        assert.equal(opens,prior+1)
        assert.equal(reads,before+(monitor?3:1))
        assert.equal(writes,0)
        assert.equal(disconnects,0)
      } finally { await first?.close() }
      return
    }
    phase='subscribe'
    await client.subscribeCharacteristics(subscriptions)
    if (recovery) {
      phase='recovery'
      const fault=service.getCharacteristic(h.Characteristic.StatusFault)
      assert.ok(!p.valve.latest && !io.opening && !io.child && io.ready===false)
      assert.deepEqual(workerTrace,['startup-failed'])
      assert.ok(overviewOnly && hold)
      // The first GET times out. Release the held opening only after
      // seeing another authenticated request on this subscription.
      const began=performance.now()
      await checkRead(true)
      assert.ok(Math.ceil(performance.now()-began)>=io.coldDisplayLimit)
      const lost=second?['startup-failed','open']:['startup-failed','open','open']
      assert.deepEqual(workerTrace,lost)
      assert.ok(io.opening && !io.ready)
      assert.equal(fault.value,1)
      assert.deepEqual(events,[])
      releaseOnRead=releaseProfile
      if(second){
        // The original connection is still pending. An explicit second
        // GET can fund a single replacement on a pre-profile failure.
        await checkRead(false,true,true)
      }else{
        // A replacement is already pending. Its loss must end both
        // reads without a value. Only a third GET can initiate more work.
        await checkRead(true)
        assert.ok(!p.valve.latest && !io.opening && !io.child && !io.ready)
        assert.equal(fault.value,1)
        await sleep(400)
        assert.deepEqual(workerTrace,lost)
        assert.deepEqual(events,[])
        await checkRead(false)
      }
      const end=performance.now()+2500
      while(events.length<3 && performance.now()<end)await sleep(25)
      await sleep(400)
      assert.deepEqual(workerTrace,[...lost,'open','status'])
      assert.deepEqual(events.slice().sort(),second?[[0,58],[1,1],[2,1]]:[[0,0],[1,0],[2,0]])
      assert.equal(p.valve.latest?.mode,second?'manual':'idle')
      assert.equal(fault.value,0)
      assert.equal(visits,second?2:3)
      assert.equal(disconnects,0)
      assert.deepEqual(warnings.splice(0).map(iid=>index({aid:a.aid,iid})).sort(),[0,1,2])
      return
    }
    if (overviewLoss) {
      phase='overview'
      assert.ok(overviewOnly && !recovery)
      assert.equal(p.valve.snapshot()?.mode,'idle')
      assert.deepEqual(workerTrace,['open','status'])
      io.release(io.child)
      offset+=180000
      assert.equal(p.valve.displayIdle(),null)
      const began=performance.now()
      await checkRead(true)
      const replyMs=performance.now()-began
      assert.ok(replyMs>=8750 && replyMs<pending)
      assert.deepEqual(workerTrace,['open','status','open'])
      assert.deepEqual(events,[])
      assert.ok(subscribed.isAuthenticated() && subscribed.handlingRequest===false)
      assert.equal(service.getCharacteristic(h.Characteristic.StatusFault).value,1)
      // The original pending connection loss occurs well after the GET reply.
      // Permit no other GET, write or client connection to repair this display.
      const end=began+pending+4000
      while(events.length<3 && performance.now()<end)await sleep(25)
      assert.ok(performance.now()<end)
      await sleep(400)
      assert.deepEqual(workerTrace,['open','status','open','open','status'])
      const wanted=runningLoss?[[0,58],[1,1],[2,1]]:[[0,0],[1,0],[2,0]]
      assert.deepEqual(events.slice().sort(),wanted)
      assert.equal(p.valve.snapshot()?.mode,runningLoss?'manual':'idle')
      assert.equal(service.getCharacteristic(h.Characteristic.StatusFault).value,0)
      assert.equal(visits,1)
      assert.equal(disconnects,0)
      assert.deepEqual(warnings.splice(0).map(iid=>index({aid:a.aid,iid})).sort(),[0,1,2])
      return
    }
    if (pending) {
      phase='pending'
      // Separate on-time delivery from repair. An initial idle reading
      // cannot satisfy either case.
      assert.equal(p.valve.snapshot()?.mode,'idle')
      assert.deepEqual(workerTrace,['open','status'])
      io.release(io.child)
      offset+=180000
      assert.equal(p.valve.displayIdle(),null)
      const began=performance.now()
      if (pendingEvent) {
        await checkRead(true)
        // The original GET must time out normally even if its own
        // subscription allows a replacement before the deadline.
        if(slowReader)assert.ok(performance.now()-began>=8750)
        assert.deepEqual(workerTrace,['open','status','open','open'])
        assert.deepEqual(events,[])
        releaseProfile()
        const end=performance.now()+3500
        while(events.length<3 && performance.now()<end)await sleep(25)
        await sleep(400)
        assert.deepEqual(events.slice().sort(),[[0,58],[1,1],[2,1]])
        assert.equal(service.getCharacteristic(h.Characteristic.StatusFault).value,0)
      } else {
        await checkRead(false,true,true)
        assert.ok(performance.now()-began>=pending+3800)
      }
      assert.deepEqual(workerTrace,['open','status','open','open','status'])
      assert.equal(p.valve.snapshot()?.mode,'manual')
      assert.equal(visits,1)
      assert.equal(disconnects,0)
      assert.deepEqual(warnings.splice(0).map(iid=>index({aid:a.aid,iid})).sort(),[0,1,2])
      return
    }
    if (race) {
      // Both authenticated GETs join the very same opening. A fresh
      // reply at +9.4 s misses the first reader but satisfies the next.
      // The subscriber gets no second GET or fault field to help it.
      phase='race'
      const other=new Client(id,'127.0.0.1',addr.port,pairing,options)
      try {
        assert.equal(p.valve.latest?.mode,'idle')
        offset+=180000
        io.ready=io.sampledWorker=false
        const before=reads,prior=opens
        beforeVisit=before
        waitForRead=new Promise(resolve=>{releaseOnRead=resolve})
        const seen=new Promise(resolve=>{firstArrival=resolve})
        const first=checkRead(true)
        await Promise.race([seen,first.then(()=>assert.fail('No first reader'))])
        assert.equal(opens,prior+1)
        offset+=6800
        const [,answer]=await Promise.all([first,other.getCharacteristics(view)])
        assert.deepEqual(answer.characteristics.map(c=>[index(c),c.status??0,c.value]).sort(),
          [[0,0,0],[1,0,0],[2,0,0]])
        const until=performance.now()+3500
        while (events.length<3 && performance.now()<until) await sleep(25)
        await sleep(400)
        assert.deepEqual(events.slice().sort(),[[0,0],[1,0],[2,0]])
        assert.equal(p.valve.latest?.at,now())
        assert.equal(p.valve.snapshot()?.mode,'idle')
        assert.equal(service.getCharacteristic(h.Characteristic.StatusFault).value,0)
        assert.equal(visits,2)
        assert.equal(reads,before+1)
        assert.equal(opens,prior+1)
        assert.equal(disconnects,0)
      } finally {
        releaseOnRead?.()
        await other.close()
      }
      return
    }
    if (overviewOnly) {
      // A controller can watch the three valve fields without listening to
      // StatusFault. It must get a correction even when the value is still
      // Off. No subsequent read, detail view or resubscription can help.
      phase='overview'
      offset+=180000
      await checkRead(false)
      await sleep(450)
      assert.equal(p.valve.latest?.mode,'idle')
      assert.equal(warnings.length,0)
      const cases=[
        ['idle',[[0,0],[1,0],[2,0]]],
        ['manual',[[0,58],[1,1],[2,1]]],
        ['lost',[]]
      ]
      for (const [state,expected] of cases) {
        phase=state
        const before=reads,prior=opens
        beforeVisit=before
        visits=events.length=batches.length=0
        offset+=180000
        mode=state
        io.ready=io.sampledWorker=false
        let release
        if (elapsed) delay=9400
        else waitForRead=new Promise(resolve=>{release=resolve})
        await checkRead(true)
        assert.equal(reads,before)
        assert.equal(events.length,0)
        if (release) {
          release()
          waitForRead=undefined
        }
        const expires=now()+3500
        while ((reads===before || events.length<expected.length) && now()<expires) await sleep(25)
        await sleep(400)
        assert.deepEqual(events.slice().sort(),expected)
        assert.equal(service.getCharacteristic(h.Characteristic.StatusFault).value,Number(state==='lost'))
        assert.equal(p.valve.latest?.mode,state==='lost'?undefined:state)
        assert.equal(visits,1)
        assert.equal(reads,before+1)
        assert.equal(opens,prior+1)
        assert.equal(writes,0)
        assert.equal(disconnects,0)
        beforeVisit=undefined
        const warned=warnings.splice(0).map(iid=>index({aid:a.aid,iid})).sort()
        assert.deepEqual(warned,elapsed ? [0,1,2] : [])
      }
      return
    }
    // Establish a fresh countdown by GET before testing the event-only path.
    offset+=180000
    mode='manual'
    const primed=reads
    await checkRead(false,true,true)
    assert.equal(reads,primed+1)
    assert.equal(p.valve.latest?.mode,'manual')
    mode='idle'
    await sleep(450)
    assert.equal(warnings.length,0)

    // Seed idle, then lose the connection inside the three-second snapshot.
    // Hold the replacement until the client has received the old display.
    // No follow-up GET is allowed to prompt or repair the correction.
    {
      phase='replacement'
      offset+=180000
      await checkRead(false)
      await sleep(450)
      const before=reads,prior=opens
      visits=events.length=batches.length=0
      beforeVisit=before
      assert.equal(p.valve.snapshot()?.mode,'idle')
      io.ready=io.sampledWorker=false
      mode='manual'
      const warm=io.warm
      let release
      io.warm=function(){
        if(!this.opening){
          ++opens
          this.opening=new Promise(resolve=>{release=resolve}).then(()=>{
            this.ready=true
            this.opening=undefined
            setImmediate(()=>this.onReady())
          })
        }
        return this.opening
      }
      await checkRead(false)
      assert.equal(reads,before)
      assert.equal(opens,prior+1)
      assert.equal(events.length,0)
      assert.equal(p.valve.snapshot()?.mode,'idle')
      release()
      await io.opening
      const expires=now()+3500
      while(events.length<3 && now()<expires) await sleep(25)
      await sleep(400)
      assert.deepEqual(events.slice().sort(),[[0,58],[1,1],[2,1]])
      assert.equal(reads,before+1)
      assert.equal(opens,prior+1)
      assert.equal(p.valve.latest?.mode,'manual')
      assert.equal(visits,1)
      assert.equal(warnings.length,0)
      assert.equal(writes,0)
      assert.equal(disconnects,0)
      beforeVisit=undefined
      io.warm=warm
      mode='idle'
    }

    const fast=elapsed?8500:100
    const slow=elapsed?9400:1650
    const slowest=elapsed?10631:2100
    const fault=[3,1],clear=[3,0]
    const idle=[[0,0],[1,0],[2,0],clear]
    const watering=[[0,58],[1,1],[2,1],clear]
    // A later overview read can join the opening after the first GET's
    // deadline. Only the second authenticated GET releases the sample.
    // Keep this separate from the unsolicited corrections below.
    {
      phase='overlap'
      const before=reads,prior=opens
      visits=events.length=batches.length=0
      beforeVisit=before
      offset+=180000
      io.ready=false
      waitForRead=new Promise(resolve=>{releaseOnRead=resolve})
      await checkRead(true)
      assert.equal(visits,1)
      assert.equal(opens,prior+1)
      assert.equal(reads,before)
      assert.equal(service.getCharacteristic(h.Characteristic.StatusFault).value,1)
      assert.equal(await checkRead(false),0)
      assert.equal(reads,before+1)
      waitForRead=releaseOnRead=undefined
      // Homebridge may batch the fault and its clear on one connection.
      // Compare the contents independently of within-event ordering.
      const expires=now()+3500
      while(events.length<5 && now()<expires) await sleep(25)
      await sleep(400)
      assert.deepEqual(batches.flat().sort(),[fault,...idle].sort())
      const packetOf=value=>batches.findIndex(batch=>batch.some(([i,v])=>i===3 && v===value))
      assert.ok(packetOf(1)<=packetOf(0))
      assert.equal(service.getCharacteristic(h.Characteristic.StatusFault).value,0)
      assert.equal(visits,2)
      assert.equal(opens,prior+1)
      assert.equal(reads,before+1)
      assert.equal(writes,0)
      assert.equal(disconnects,0)
      beforeVisit=undefined
      const warned=warnings.splice(0).map(iid=>index({aid:a.aid,iid})).sort()
      assert.deepEqual(warned,elapsed ? [0,1,2] : [])
    }
    const cases=[
      [fast,'idle',elapsed ? [[1,0],[2,0]] : []],
      [slow,'idle',[fault,...idle]],
      [slow,'manual',[fault,...watering]],
      [slowest,'idle',[fault,...idle]],
      // Only the injected adapter supplies program mode. The Bluetooth
      // decoder still rejects unclassified packets from a real timer.
      [slow,'program',[fault,...watering]],
      [slow,'lost',[fault]]
    ]
    for(const [ms,state,expected] of cases) {
      phase=state
      io.ready=false
      // Let the three-second snapshot expire, but lose the next sample
      // while the simulated program would still have time remaining.
      if (state==='lost') assert.equal(p.valve.latest?.mode,'program')
      offset+=state==='lost'?3000:180000
      delay=ms
      mode=state
      events.length=0
      visits=0
      const before=reads,prior=opens
      beforeVisit=before
      const start=now()
      await checkRead(ms>limit)
      assert.equal(reads,ms>limit ? before : before+1)
      // Do not ask again until after the correction arrives unprompted.
      // Wait for both the simulated sample and the host event queue.
      while ((reads===before || events.length<expected.length) && now()-start<ms+3500) await sleep(25)
      await sleep(400)
      assert.equal(visits,1)
      assert.deepEqual(events.slice().sort(),expected.slice().sort())
      if (ms>limit) assert.deepEqual(events[0],fault)
      if (state==='lost') {
        // A previous countdown and the last idle must both be unavailable.
        // A fault-only query during the cooldown must not retry the radio.
        assert.equal(p.valve.latest,undefined)
        assert.ok(p.valve.programVeto?.until>now())
        assert.equal(p.valve.snapshot(),null)
        assert.equal(p.valve.displayIdle(),null)
        const answer=await client.getCharacteristics([ids[3]])
        assert.equal(answer.characteristics.length,1)
        const [c]=answer.characteristics
        assert.equal(index(c),3)
        assert.equal(c.status ?? 0,0)
        assert.equal(c.value,1)
        await sleep(400)
        assert.deepEqual(events,[fault])
      } else {
        const running=state!=='idle'
        if (running) offset+=1000
        const checkpoint=events.length
        const remaining=await checkRead(false,running)
        // A changed countdown read can notify the separate listener.
        // Drain it before measuring the next independent visit.
        await sleep(400)
        const extra=events.slice(checkpoint)
        if (extra.length) {
          assert.ok(running)
          assert.deepEqual(extra,[[0,remaining]])
        }
      }
      assert.equal(visits,2)
      assert.equal(reads,before+1)
      assert.equal(opens,prior+1)
      assert.equal(writes,0)
      assert.equal(disconnects,0)
      beforeVisit=undefined
      const warned=warnings.splice(0).map(iid=>index({aid:a.aid,iid})).sort()
      assert.deepEqual(warned,elapsed ? [0,1,2] : [])
    }
  }
}
run().catch(fail)
