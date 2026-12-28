'use strict'

// Each supported host uses the installed entry point and
// real disk storage. Never publish HAP, start a radio process or load a home.
const a = require('node:assert/strict')
const {EventEmitter} = require('node:events')
const {PassThrough} = require('node:stream')
const {realpathSync, readFileSync, writeFileSync, mkdirSync, fstatSync, statSync} = require('node:fs')
const {basename,join} = require('node:path')
const {pathToFileURL} = require('node:url')
const cp = require('node:child_process')
const supports = require('../tools/paired/host.cjs')
const name = 'homebridge-galcon-garden'
const alias = 'GalconGarden'
const diskPeer={address:Array(6).fill('C2').join(':'),addressType:'public'}
// Expected bytes in the direct discovery fixture. Check independently of
// the terminal output, the pasted text and the disk configuration.
const dashboardPeer={address:['C1','02','08','03','04','81'].join(':'),addressType:'random'}
const read = file => JSON.parse(readFileSync(file,'utf8'))

const diskSteps=['first','restart','noRadio','revoked','resumed']
const linkedSteps=['first','restart','readonly','revoked','resumed']

function checkDashboardBoot(tmp,homebridge,blocks){
  a.deepEqual(Object.keys(blocks),linkedSteps)
  const draft=blocks.first.programDraft
  a.equal(typeof draft,'string')
  a.ok(draft.length>0 && draft.length<=2048)
  for(const step of linkedSteps){
    a.deepEqual(blocks[step],{
      platform:alias,name:'Garden',...dashboardPeer,
      enabled:step!=='revoked',enableControl:step==='restart',
      duration:step==='first'?60:180,maximumDuration:step==='first'?300:10800,
      programDraft:draft
    })
  }
  checkBoot(tmp,homebridge,blocks)
  return {count:linkedSteps.length,sameValve:true,defaultSeconds:180,manualRevoked:true,
    statusRestored:true,simulated:true}
}

function checkBoot(tmp,homebridge,blocks) {
  a.ok(['linux','darwin'].includes(process.platform) && process.getuid()!==0,
    'Check the non-root worker as an ordinary Linux or macOS user')
  const [node,minor]=process.versions.node.split('.')
  const root = realpathSync(tmp)
  a.match(basename(root),/^galcon-pack-[a-zA-Z0-9]+$/)
  const hb = realpathSync(homebridge)
  const version = read(join(hb,'package.json')).version
  a.ok(supports(version,process.versions.node),'Unsupported Homebridge boot fixture')
  // The UI X settings and Save fixtures both identify their host as 2.5.1.
  if (blocks) a.equal(version,'2.5.1','Dashboard data and boot host must match')
  if(node==='20'){
    a.ok(Number(minor)>=7,'Use Node 20.7 or later in the 20.x series with stock Homebridge 1.8.4')
    a.equal(blocks,undefined)
    a.equal(version,'1.8.4')
  }else{
    a.ok(node==='26'||node==='24'||(!blocks&&node==='22'&&Number(minor)>=12))
    a.notEqual(version,'1.8.4')
  }
  const storage = join(root,blocks?'dashboard-user':'user')
  mkdirSync(storage,{mode:0o700})
  const cache = join(storage,'accessories','cachedAccessories')
  // A non-default, throwaway fixture value avoids setup warnings. HAP stays off.
  const pin = [412,require('node:crypto').randomInt(10,100),require('node:crypto').randomInt(100,1000)].join('-')
  let uuid
  // Feed the installed Python worker's exact failure report into the same
  // installed JS transport. The Python fixture intercepts socket creation.
  const failure = blocks ? null : cp.execFileSync(process.env.PYTHON||'python3',
    ['-ISB',join(__dirname,'packed-no-radio.py')],{
      cwd:root,encoding:'utf8',timeout:6000,env:{PATH:process.env.PATH,HOME:root,TMPDIR:root}
    })
  if(!blocks)a.equal(failure,'{"error":"transport"}\n')
  for (const step of blocks?linkedSteps:diskSteps) {
    // Use the saved Garden block unchanged. The enclosing bridge always
    // comes from this fixture and cannot enable HAP, IPC or other plugins.
    const platform = blocks?blocks[step]:{platform:alias,name:'Sample',enabled:step!=='revoked',
      ...diskPeer,enableControl:step==='noRadio',duration:60,
      maximumDuration:step==='first'?300:10800}
    const config = {bridge:{name:'Offline',pin,hap:{enabled:false},disableIpc:true},
      plugins:[name],platforms:[platform],accessories:[]}
    writeFileSync(join(storage,'config.json'),JSON.stringify(config),{mode:0o600})
    const text = cp.execFileSync(process.execPath,[__filename,step,blocks?'dashboard':'disk'],{
      input:step==='noRadio'?failure:'',
      cwd:root,timeout:12000,encoding:'utf8',env:{HOME:root,TMPDIR:root,HOMEBRIDGE_ROOT:hb}
    })
    a.ok(text.trimEnd().endsWith('BOOT_OK '+step))
    const saved = read(cache)
    a.equal(saved.length,1)
    const [valve] = saved
    a.equal(valve.plugin,name)
    a.equal(valve.platform,alias)
    if(blocks)a.notEqual(valve.context.gardenZoneEnabled,false)
    else a.equal(valve.context.gardenZoneEnabled,false)
    const chars = valve.services.flatMap(s=>s.characteristics)
    const find = prefix => {
      const entries = chars.filter(c=>c.UUID.startsWith(prefix+'-'))
      a.equal(entries.length,1)
      return entries[0]
    }
    a.equal(find('000000D6').value,blocks?1:0) // IsConfigured
    a.equal(find('000000D3').props.maxValue,platform.maximumDuration) // SetDuration
    a.equal(find('000000D4').props.maxValue,10800) // RemainingDuration
    a.ok(valve.UUID)
    uuid ??= valve.UUID
    a.equal(uuid,valve.UUID)
  }
  console.log(blocks?'Homebridge passed five isolated boots from dashboard saves.':
    'Homebridge disk cache passed five isolated boots, including radio failure, revocation and recovery.')
}

// Stand in for the worker below the actual transport. A different executable,
// request or control attempt fails the child, even if the plugin catches it.
function simulateWorker(dest,limit,control,failure,peer) {
  const calls = []
  // Only the explicit Start preflight may ask the worker to check the
  // manual command field. Startup, Stop and both confirmations read status.
  const status={action:'sample'}
  const expected=control ? [
    status, {action:'sample',purpose:'start'}, {action:'start',seconds:180},
    status, status, {action:'stop'}, status, {action:'close'}
  ] : [status, {action:'close'}]
  let running=false
  cp.spawn = (file,args,opts)=>{
    calls.push('spawn')
    a.equal(file,'/usr/bin/python3')
    a.deepEqual(args.slice(0,2),['-ISBu','-c'])
    a.equal(args.length,3)
    a.match(args[2],/open\(3,'rb'\)/)
    a.equal(fstatSync(opts.stdio[3]).ino,statSync(join(dest,'transport.py')).ino)
    a.equal(opts.shell,false)
    const c = new EventEmitter()
    for(const stream of ['stdin','stdout','stderr']) c[stream]=new PassThrough()
    c.kill = ()=>calls.push('killed')
    c.stdin.on('data',bytes=>{
      const message=JSON.parse(bytes)
      const action=message.action ?? 'binding'
      calls.push(action)
      if(action!=='binding')a.deepEqual(message,expected.shift())
      if(action==='binding'){
        a.deepEqual(message,{...peer,control,maximumDuration:limit})
        if(failure){
          // The Linux worker reports a transport error if its Bluetooth
          // socket cannot be opened. It never reaches ready in this case.
          c.exitCode=1
          c.stdout.write(failure)
          setImmediate(()=>c.emit('close',1,null))
          return
        }
        // The synchronous fixture has no simulated link or discovery delay.
        // Keep the original reply on the status-only installation path.
        c.stdout.write(control?JSON.stringify({ready:true,linkMs:0,profileMs:0,manualLimit:limit})+'\n':'{"ready":true}\n')
      } else if(action==='sample'){
        c.stdout.write(running?'{"mode":"manual","seconds":179}\n':'{"mode":"idle","seconds":0}\n')
      } else if(control && (action==='start'||action==='stop')){
        a.deepEqual(message,running?{action:'stop'}:{action:'start',seconds:180})
        running=!running
        c.stdout.write('{"ack":true}\n')
      } else a.deepEqual(message,{action:'close'})
    })
    return c
  }
  return calls
}

async function child(step,source) {
  a.ok(['dashboard','disk'].includes(source))
  const linked=source==='dashboard'
  a.ok((linked?linkedSteps:diskSteps).includes(step))
  const root=process.cwd(), storage=join(root,linked?'dashboard-user':'user')
  a.equal(root,process.env.HOME)
  a.equal(root,process.env.TMPDIR)
  a.match(basename(root),/^galcon-pack-[a-zA-Z0-9]+$/)
  a.equal(realpathSync(storage),storage)
  const hb=process.env.HOMEBRIDGE_ROOT
  const pluginPath=join(root,'node_modules')
  const dest=join(pluginPath,name)
  a.equal(realpathSync(dest),dest)
  // The Node permission model also forbids fsync, which is essential to
  // the cache test. These assertions guard the offline fixture, not a sandbox.
  let attempted=0
  const forbid=()=>{ attempted++; throw Error('Unexpected network or process operation') }
  const net=require('node:net'), dgram=require('node:dgram')
  net.Server.prototype.listen=net.Socket.prototype.connect=dgram.createSocket=forbid
  for (const k of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']) cp[k]=forbid
  cp.ChildProcess.prototype.spawn=forbid
  require('node:module').syncBuiltinESMExports()
  const legacy=process.versions.node.split('.')[0]==='20'
  const version=read(join(hb,'package.json')).version
  a.ok(supports(version,process.versions.node))
  a.equal(version==='1.8.4',legacy)
  const host = file => import(pathToFileURL(join(hb,legacy?'lib':'dist',file+'.js')))
  const {User}=await host('user')
  User.setStoragePath(storage)
  const {HomebridgeAPI}=await host('api')
  new HomebridgeAPI().hap.HAPStorage.setCustomStoragePath(User.persistPath())
  const {Server}=await host('server')
  const server=new Server({strictPluginResolution:true,customPluginPath:pluginPath,hideQRCode:true})
  let wouldPublish=0,shutdownReports=0
  if(legacy){
    // 1.8.4 has no HAP-off setting. End startup at its final publish call.
    // Keep the real plugin discovery, cache restore and launch callbacks.
    a.equal(typeof server.publishBridge,'function')
    server.publishBridge=()=>{wouldPublish++}
    server.bridgeService.publishBridge=forbid
    // Even with IPC off, 1.8.4 asks for a setup URI in its final status.
    // There is no pairing identity in this offline test.
    server.bridgeService.bridge.setupURI=()=>{
      a.equal(server.serverStatus,'down')
      shutdownReports++
      return null
    }
  }else a.equal(Server.isHapEnabled(server.config.bridge),false)
  a.equal(server.config.bridge.disableIpc,true)
  a.deepEqual(server.config.plugins,[name])
  a.deepEqual([...server.pluginManager.searchPaths],[pluginPath])
  const maximum=step==='first'?300:10800
  const manual=linked&&step==='restart'
  const noRadio=step==='noRadio'
  const failure=noRadio ? readFileSync(0,'utf8') : null
  if(noRadio)a.equal(failure,'{"error":"transport"}\n')
  const calls=simulateWorker(dest,maximum,manual||noRadio,failure,linked?dashboardPeer:diskPeer)
  if(process.platform!=='linux'){
    // Mac development only. Exercise the Linux adapter with the same fake
    // worker. The Linux CI job runs the installed entry point unchanged.
    const platform=require(join(dest,'platform.js'))
    const original=platform.register
    platform.register=(api,connect)=>original(api,config=>connect(config,'linux'))
  }
  let added=0,removed=0,shutdown=0
  server.api.on('registerPlatformAccessories',list=>{added+=list.length})
  server.api.on('unregisterPlatformAccessories',list=>{removed+=list.length})
  server.api.on('shutdown',()=>shutdown++)
  try {
    await server.start()
    a.equal(wouldPublish,legacy?1:0)
    a.equal(server.serverStatus,legacy?'pending':'ok')
    a.equal(server.bridgeService.bridge._server,undefined)
    a.deepEqual([...server.pluginManager.searchPaths],[pluginPath])
    const plugin=server.pluginManager.getPluginForPlatform(alias)
    a.equal(realpathSync(plugin.getPluginPath()),dest)
    const instance=plugin.getActiveDynamicPlatform(alias)
    a.ok(instance)
    if(legacy) {
      a.equal(plugin.activeDynamicPlatforms.size,1)
      const instances=plugin.activeDynamicPlatforms.get(alias)
      a.equal(instances.length,1)
      a.equal(instances[0],instance)
    }else a.equal(plugin.getUniqueActiveDynamicPlatform(),instance)
    a.equal(instance.cached.length,step==='first'?0:1)
    a.equal(!!instance.valve,step!=='revoked')
    a.equal(added,step==='first'?1:0)
    const list=server.bridgeService.cachedPlatformAccessories
    a.equal(list.length,1)
    if(step!=='first')a.equal(list[0],instance.cached[0])
    const bridged=server.bridgeService.bridge.bridgedAccessories
    a.equal(bridged.length,1)
    a.equal(bridged[0],list[0]._associatedHAPAccessory)
    const {Service:S,Characteristic:C}=server.api.hap
    const service=list[0].getService(S.Valve)
    const field=k=>service.getCharacteristic(C[k])
    const get=k=>field(k).handleGetRequest()
    const tap=value=>field('Active').handleSetRequest(value)
    if(noRadio){
      // Even an idle value saved from a previous successful run must not
      // stand in for a working link. Local settings remain accessible.
      for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve))
      a.deepEqual(calls,['spawn','binding'])
      a.equal(await get('StatusFault'),C.StatusFault.GENERAL_FAULT)
      for(const k of ['Active','InUse','RemainingDuration'])await a.rejects(get(k))
      a.equal(await get('IsConfigured'),0)
      a.equal(await get('SetDuration'),60)
      // Exercise both taps with the synthetic zone and controls enabled,
      // so rejecting at the permission check cannot satisfy the test.
      await field('IsConfigured').handleSetRequest(1)
      a.equal(await get('IsConfigured'),1)
      for(const value of [1,0]){
        await new Promise(resolve=>setImmediate(resolve))
        const before=calls.length
        await a.rejects(tap(value))
        await new Promise(resolve=>setImmediate(resolve))
        a.deepEqual(calls.slice(before),['spawn','binding'])
        a.ok(!instance.valve.snapshot())
      }
      await field('IsConfigured').handleSetRequest(0)
      a.equal(server.serverStatus,legacy?'pending':'ok')
    } else if(step==='revoked'){
      a.equal(await get('StatusFault'),C.StatusFault.GENERAL_FAULT)
      await a.rejects(get('Active'))
      await a.rejects(tap(1))
      await a.rejects(tap(0))
    } else {
      // Ask nothing until the platform has taken a status sample itself.
      for(let tries=0;tries<10 && !instance.valve.snapshot();tries++){
        await new Promise(resolve=>setImmediate(resolve))
      }
      a.deepEqual(calls,['spawn','binding','sample'])
      a.equal(instance.valve.snapshot()?.mode,'idle')
      a.equal(await get('Active'),0)
      a.equal(await get('StatusFault'),C.StatusFault.NO_FAULT)
      a.equal(await get('SetDuration'),linked&&step!=='first'?180:60)
      a.equal(field('SetDuration').props.maxValue,maximum)
      a.equal(await get('IsConfigured'),linked||step==='first'?1:0)
      if(!linked&&step==='first')await field('IsConfigured').handleSetRequest(0)
      if(manual){
        await tap(1)
        a.equal(await get('Active'),1)
        a.equal(await get('InUse'),1)
        a.equal(await get('RemainingDuration'),179)
        await tap(0)
        a.equal(await get('Active'),0)
        a.equal(await get('InUse'),0)
        a.equal(await get('RemainingDuration'),0)
        a.equal(await get('StatusFault'),C.StatusFault.NO_FAULT)
      }else if(linked){
        // Keep the zone enabled, so a disabled zone cannot hide a failure
        // to revoke manual control. Even a preflight would be unexpected.
        await a.rejects(tap(1))
        await a.rejects(tap(0))
        a.equal(await get('Active'),0)
        a.equal(await get('StatusFault'),C.StatusFault.NO_FAULT)
      }
    }
  } finally {await server.teardown()}
  a.equal(shutdownReports,legacy?1:0)
  a.equal(removed,0)
  a.equal(shutdown,1)
  a.equal(attempted,0)
  const commands=manual?['sample','start','sample','sample','stop','sample']:[]
  if(noRadio){
    a.ok(calls.length>=6 && calls.length<=14 && calls.length%2===0)
    a.deepEqual(calls,Array.from({length:calls.length/2},()=>['spawn','binding']).flat())
  }else a.deepEqual(calls,step==='revoked'?[]:['spawn','binding','sample',...commands,'close'])
  console.log('BOOT_OK '+step)
}

module.exports={checkBoot,checkDashboardBoot}
if(require.main===module)child(process.argv[2],process.argv[3]).catch(error=>{console.error(error);process.exitCode=1})
