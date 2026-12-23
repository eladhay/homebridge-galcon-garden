'use strict'

// One boot per process. Only generated test identities in private scratch storage.
// Keep raw output, pairing material and exceptions out of CI logs.
const a=require('node:assert/strict')
const fs=require('node:fs')
const {join,dirname,basename}=require('node:path')
const {once}=require('node:events')
const {randomBytes,randomUUID,randomInt}=require('node:crypto')
const {pathToFileURL}=require('node:url')
const {setTimeout:sleep}=require('node:timers/promises')
const listeners=require('./loopback.cjs')
const install=require('./fixture-worker.cjs')
let phase='setup'
function fail(e) {
  const line=String(e?.stack).match(/restart-host\.cjs:(\d+):\d+/)?.[1]||0
  process.stderr.write('restart-test '+phase+' '+line+'\n',()=>process.exit(1))
}
process.on('uncaughtException',fail)
process.on('unhandledRejection',fail)
process.umask(0o077)

async function boot(step) {
  const first=step==='initial', disabled=step==='disabled'
  a.ok(['initial','upgrade','capped','restart','disabled','status','recovery','rollback'].includes(step))
  const dir=process.cwd()
  a.equal(process.env.HOME,dir)
  a.ok(basename(dir).startsWith('test-garden-'))
  a.equal(fs.statSync(dir).mode&0o077,0)
  const file=name=>join(dir,name+'.json')
  const save=(name,value)=>fs.writeFileSync(file(name),JSON.stringify(value),{mode:0o600,flag:'wx'})
  const load=name=>JSON.parse(fs.readFileSync(file(name),'utf8'))
  if(first)a.deepEqual(fs.readdirSync(dir),[])
  const host=process.env.HOMEBRIDGE_ROOT
  const modern=fs.existsSync(join(host,'dist/api.js'))
  const apiFile=join(host,modern?'dist/api.js':'lib/api.js')
  const {HomebridgeAPI}=await import(pathToFileURL(apiFile))
  const entry=require('node:module').createRequire(apiFile).resolve(modern?'@homebridge/hap-nodejs':'hap-nodejs')
  const {IdentifierCache}=await import(pathToFileURL(join(dirname(entry),'lib/model/IdentifierCache.js')))
  const Client=require('hap-controller/lib/transport/ip/http-client').default
  const api=new HomebridgeAPI(),h=api.hap,C=h.Characteristic,P=api.platformAccessory
  const version=JSON.parse(fs.readFileSync(join(host,'package.json'),'utf8')).version
  require('./storage.cjs').configure(h.HAPStorage,dir,version,Boolean(process.permission))
  const address=()=>'02:'+randomBytes(5).toString('hex').toUpperCase().match(/../g).join(':')
  if(first)save('fixture',{id:address(),timer:address(),bridge:randomUUID(),sibling:randomUUID()})
  const fixture=load('fixture'),id=fixture.id
  let info=h.AccessoryInfo.load(id),ids=IdentifierCache.load(id)
  if(first){
    a.equal(info,null)
    a.equal(ids,null)
    info=h.AccessoryInfo.create(id)
    ids=new IdentifierCache(id)
    let pin
    do {pin=String(randomInt(20000000,79000000))} while(/^(.)\1{7}$/.test(pin))
    info.pincode=pin.slice(0,3)+'-'+pin.slice(3,5)+'-'+pin.slice(5)
    info.displayName='Garden Test'
    info.category=h.Categories.BRIDGE
  }else{
    a.ok(info?.paired() && ids)
    a.equal(info.listPairings().length,1)
  }
  const b=new h.Bridge('Garden Test',h.uuid.generate(fixture.bridge))
  const sibling=new h.Accessory('Test Lamp',h.uuid.generate(fixture.sibling))
  const lamp=sibling.addService(h.Service.Switch,'Test Lamp').getCharacteristic(C.On)
  lamp.updateValue(true).onSet(()=>a.fail('Sibling write'))
  const seconds=step==='upgrade'?77:step==='recovery'?43:0
  const root=join(dirname(dir),'host','node_modules','homebridge-galcon-garden')
  const capped=step==='capped', maximumDuration=capped?60:10800
  const config={name:'Garden',duration:60,maximumDuration,enabled:!disabled,
    address:fixture.timer,addressType:'public'}
  if(step!=='status')config.enableControl=true
  let Type,device,registered=0,errors=0
  const updates=[]
  api.on('registerPlatform',(key,T)=>{a.equal(key,'GalconGarden');Type=T})
  api.on('registerPlatformAccessories',list=>{
    a.equal(list.length,1)
    registered++
    device=list[0]
  })
  api.on('unregisterPlatformAccessories',()=>a.fail('Removed cached accessory'))
  api.on('updatePlatformAccessories',list=>{
    a.equal(list.length,1)
    a.equal(list[0],device)
    updates.push(JSON.parse(JSON.stringify(P.serialize(device))))
  })
  phase='launch'
  const io=install(root,api,seconds,fixture.timer,step!=='status',maximumDuration)
  const p=new Type({warn(){},error(){errors++}},config,api)
  const previous={upgrade:'initial',capped:'upgrade',restart:'capped',disabled:'restart',status:'disabled',recovery:'status',rollback:'recovery'}
  const ch=key=>{
    const valveService=device.getService(h.Service.Valve)
    a.ok(valveService.testCharacteristic(C[key]))
    return valveService.getCharacteristic(C[key])
  }
  if(!first) {
    const saved=load(previous[step])
    device=P.deserialize(saved)
    a.equal(device.UUID,saved.UUID)
    if(capped || step==='restart'){
      a.equal(ch('SetDuration').props.maxValue,capped?10800:60)
      a.equal(ch('SetDuration').value,capped?10800:60)
    }
    if(disabled || step==='rollback')a.equal(ch('Active').value,1)
    p.configureAccessory(device)
  }
  api.emit('didFinishLaunching')
  a.equal(errors,0)
  a.equal(registered,first?1:0)
  a.equal(Boolean(p.valve),!disabled)
  if(capped || step==='restart')a.equal(updates.length,1)
  a.equal(device.services.filter(s=>s.UUID===h.Service.Valve.UUID).length,1)
  const valve=device._associatedHAPAccessory
  // A new allocation based on registration order must fail this comparison.
  const order=first?[valve,sibling]:[sibling,valve]
  for(const accessory of order)b.addBridgedAccessory(accessory)
  b._accessoryInfo=info
  b._identifierCache=ids
  b._assignIDs(ids)
  const fields=['Active','InUse','RemainingDuration','StatusFault','SetDuration','IsConfigured','ValveType']
  const named=Object.fromEntries(fields.map(k=>[k,valve.aid+'.'+ch(k).iid]))
  named.lamp=sibling.aid+'.'+lamp.iid
  const identity={uuid:device.UUID,service:device.getService(h.Service.Valve).iid,named}
  if(first)save('identity',identity)
  else a.deepEqual(identity,load('identity'))
  const refs=load('identity').named
  const server=b._server=new h.HAPServer(info)
  a.equal(server.allowInsecureRequest,false)
  let pairings=0,gets=0,expectedWrite
  for(const [key,fn] of Object.entries({
    pair:'handleInitialPairSetupFinished',accessories:'handleAccessories',
    'get-characteristics':'handleGetCharacteristics','set-characteristics':'handleSetCharacteristics',
    'connection-closed':'handleHAPConnectionClosed'
  }))server.on(key,b[fn].bind(b))
  server.prependListener('pair',()=>{a.ok(first);pairings++})
  for(const key of ['accessories','get-characteristics','set-characteristics']){
    server.prependListener(key,(connection,body)=>{
      a.ok(connection.isAuthenticated())
      if(key==='get-characteristics')gets++
      if(key==='set-characteristics'){
        a.deepEqual(body.characteristics.map(c=>[c.aid+'.'+c.iid,c.value]),expectedWrite)
        expectedWrite=undefined
      }
    })
  }
  phase='listen'
  const listening=once(server,'listening')
  server.listen(0,'127.0.0.1')
  await listening
  const port=server.httpServer.tcpServer.address().port
  const connect=data=>new Client(id,'127.0.0.1',port,data,{usePersistentConnections:true})
  let client
  try{
    phase='pair'
    if(first){
      client=connect()
      await client.pairSetup(info.pincode,0)
      a.ok(info.paired() && client.getLongTermData())
      save('controller',client.getLongTermData())
      await client.close()
    }
    client=connect(load('controller'))
    phase='startup'
    if(!disabled) {
      a.equal(io.profiles,1)
      for(let i=0;i<100&&!p.valve.snapshot();i++)await sleep(10)
      a.equal(p.valve.snapshot()?.active,!!seconds)
      a.ok(io.samples>0)
    }
    a.equal(io.workers,disabled?0:1)
    a.deepEqual(io.commands,[])
    // Use the original references before fetching the graph after every boot.
    phase='read'
    async function read(keys){
      const ids=keys.map(key=>refs[key])
      const {characteristics:items}=await client.getCharacteristics(ids)
      a.deepEqual(items.map(c=>c.aid+'.'+c.iid).sort(),ids.slice().sort())
      return Object.fromEntries(keys.map(k=>[k,items.find(x=>x.aid+'.'+x.iid===refs[k])]))
    }
    async function set(entries) {
      const values=Object.fromEntries(Object.entries(entries).map(([k,v])=>[refs[k],v]))
      a.equal(expectedWrite,undefined)
      expectedWrite=Object.entries(values)
      const {characteristics:items}=await client.setCharacteristics(values)
      a.equal(expectedWrite,undefined)
      a.deepEqual(items.map(c=>c.aid+'.'+c.iid).sort(),Object.keys(values).sort())
      return Object.keys(values).map(id=>items.find(c=>c.aid+'.'+c.iid===id).status??0)
    }
    async function check(time,zone,duration=60) {
      const values=await read([...fields,'lamp'])
      a.equal(Number(values.lamp.value),1)
      a.equal(values.lamp.status??0,0)
      a.equal(values.ValveType.status??0,0)
      a.equal(values.StatusFault.status??0,0)
      a.equal(values.ValveType.value,C.ValveType.IRRIGATION)
      a.equal(values.StatusFault.value,Number(disabled))
      for(const key of ['Active','InUse','RemainingDuration','SetDuration','IsConfigured']){
        if(disabled){
          a.equal(values[key].status,h.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
          a.ok(!('value' in values[key]))
        }
        else a.equal(values[key].status??0,0)
      }
      if(disabled)return
      a.equal(values.Active.value,Number(time>0))
      a.equal(values.InUse.value,Number(time>0))
      a.ok(values.RemainingDuration.value<=time && values.RemainingDuration.value>=Math.max(time-2,0))
      a.equal(values.SetDuration.value,duration)
      a.equal(values.IsConfigured.value,zone)
    }
    // A previous boot disabled Bluetooth and then observed status-only
    // settings. Restoring the old grant must not re-enable the zone.
    const guarded=step==='recovery' || step==='rollback'
    await check(seconds,step==='upgrade' || guarded ? 0 : 1)
    phase='graph'
    const {accessories}=await client.getAccessories()
    a.equal(accessories.length,3)
    if(step==='upgrade' || capped || step==='restart'){
      const fields=accessories.find(item=>item.aid===valve.aid).services.flatMap(s=>s.characteristics)
      const duration=fields.find(c=>c.iid===ch('SetDuration').iid)
      a.equal(duration.minValue,60)
      a.equal(duration.minStep,60)
      a.equal(duration.maxValue,maximumDuration)
      a.equal(fields.find(c=>c.iid===ch('RemainingDuration').iid).maxValue,10800)
    }
    const graph=accessories.flatMap(item=>item.services.flatMap(service=>
      service.characteristics.map(c=>[item.aid,service.iid,service.type,c.iid,c.type]))).sort()
    if(first)save('graph',graph)
    else a.deepEqual(graph,load('graph'))
    a.equal(pairings,first?1:0)
    a.ok(gets>0)
    a.deepEqual(io.commands,[])
    phase='zone'
    let changedZone
    async function changeZone(value,duration=60) {
      const count=updates.length
      a.deepEqual(await set({IsConfigured:value}),[0])
      a.equal(updates.length,count+1)
      changedZone=updates[count]
      a.equal(changedZone.context.gardenZoneEnabled,Boolean(value))
      await check(0,value,duration)
    }
    if(first) {
      await changeZone(0)
    }else if(step==='upgrade') {
      // The synthetic timer reports a run from elsewhere. Stop stays available.
      a.deepEqual(await set({Active:0}),[0])
      a.deepEqual(io.commands,[{action:'stop'}])
      await check(0,0)
      a.equal((await set({Active:1}))[0],h.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
      await check(0,0)
      // Persist a long selection in the actual zone update before lowering the limit.
      a.deepEqual(await set({SetDuration:10800}),[0])
      await changeZone(1,10800)
    }else if(capped) {
      phase='capped'
      // A controller can still send the old duration with On in either order.
      const busy=h.HAPStatus.RESOURCE_BUSY, invalid=h.HAPStatus.INVALID_VALUE_IN_REQUEST
      a.deepEqual(await set({Active:1,SetDuration:10800}),[busy,invalid])
      a.deepEqual(await set({SetDuration:10800,Active:1}),[invalid,busy])
      a.equal(io.startChecks,0)
      a.deepEqual(io.commands,[])
      await check(0,1)
      const before=io.samples
      a.deepEqual(await set({Active:1}),[0])
      a.equal(io.startChecks,1)
      a.equal(io.samples,before+2) // No duration in this request. Recheck idle and read back.
      a.deepEqual(io.commands,[{action:'start',seconds:60}])
      await check(60,1)
      a.deepEqual(await set({Active:0}),[0])
      await check(0,1)
    }else if(step==='restart') {
      phase='combined'
      a.deepEqual(await set({SetDuration:10800}),[0])
      await check(0,1,10800)
      a.deepEqual(io.commands,[])
      a.equal(io.startChecks,0)
      const before=io.samples
      a.deepEqual(await set({Active:1,SetDuration:60}),[0,0])
      a.equal(io.startChecks,1)
      a.equal(io.samples,before+2) // Fresh preflight and independent readback.
      a.deepEqual(io.commands,[{action:'start',seconds:60}])
      await check(60,1)
      // Save during simulated watering. This flag must never replay a Start.
    }else if(disabled) {
      a.equal(updates.length,1)
      a.equal(updates[0].context.gardenManualAccess,'revoked')
      a.equal((await set({Active:1}))[0],h.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
      a.equal(io.samples,0)
    }else if(step==='status'){
      // Reading status after re-enabling the plugin must not grant control.
      for(const value of [1,0]){
        a.equal((await set({Active:value}))[0],h.HAPStatus.SERVICE_COMMUNICATION_FAILURE)
      }
      await check(0,1)
      a.equal(device.context.gardenManualAccess,'revoked')
    }else if(guarded){
      if(step==='recovery'){
        a.equal(updates.length,1)
        a.equal(updates[0].context.gardenZoneEnabled,false)
        a.equal(updates[0].context.gardenManualAccess,'manual')
      }
      const before=io.samples
      a.deepEqual(await set({Active:1}),[h.HAPStatus.SERVICE_COMMUNICATION_FAILURE])
      a.equal(io.samples,before)
      a.equal(io.startChecks,0)
      a.deepEqual(io.commands,[])
      await check(seconds,0)
      // Keep the active snapshot for rollback. The older build must
      // discard stale activity but retain the disabled zone when idle.
      if(step==='rollback')await changeZone(1)
    }
    phase='save'
    // Persist the exact update delivered to Homebridge, before any later reads.
    const cache=capped?updates[0]:changedZone??P.serialize(device)
    a.equal(cache.plugin,'homebridge-galcon-garden')
    a.equal(cache.platform,'GalconGarden')
    a.equal(cache.context.gardenZoneEnabled,!first && step!=='recovery')
    save(step,cache)
  } finally {
    try {
      api.emit('shutdown')
      await client?.close()
    } finally { server.destroy() }
  }
  phase='cleanup'
  for(let i=0;i<50 && listeners.size;i++)await sleep(30)
  a.equal(listeners.size,0)
  a.equal(io.workers,disabled?0:1)
  a.equal(io.profiles,io.workers)
  a.equal(io.killed,0)
  a.equal(io.closed,io.workers)
  a.equal(io.startChecks,capped || step==='restart'?1:0)
  a.deepEqual(io.commands,capped?[{action:'start',seconds:60},{action:'stop'}]:
    step==='restart'?[{action:'start',seconds:60}]:step==='upgrade'?[{action:'stop'}]:[])
  console.log('checked')
}
boot(process.argv[2]).catch(fail)
