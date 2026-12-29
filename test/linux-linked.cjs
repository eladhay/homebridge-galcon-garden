'use strict'

// Container-only regression. Use the unmodified Homebridge binary and
// installed packages. The only HAP writes are local zone and duration settings.
const a=require('node:assert/strict')
const {createHash,randomBytes,randomInt}=require('node:crypto')
const fs=require('node:fs'),path=require('node:path')
const {spawnSync,spawn}=require('node:child_process')
const {setTimeout:sleep}=require('node:timers/promises')
const {once}=require('node:events')
const Client=require('./client/node_modules/hap-controller/lib/transport/ip/http-client').default
const exp=require('./expected.json')
process.umask(0o077)
const id='homebridge-galcon-garden',root=process.cwd(),site=path.join(root,'instance')
const hw='host/node_modules/homebridge',plugin=site+'/node_modules/'+id
const prev='0.3.0-preview.4'
const [next]=Object.keys(exp)
// Repeat the full upgrade and rollback with the same pairing and cached zone.
const launches=[prev,next,prev,next,prev]
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const read=fs.readFileSync
const write=(file,value)=>fs.writeFileSync(file,value,{flag:'wx',mode:0o600})
const parse=p=>JSON.parse(read(p,'utf8'))
let stage='startup'
function npm(...args){
  const result=spawnSync('npm',[...args,'--offline','--no-audit','--no-fund','--ignore-scripts',
    '--no-update-notifier','--legacy-peer-deps'],{timeout:45000,encoding:'utf8'})
  a.equal(result.status,0)
  a.equal(result.signal,null)
  a.equal(result.stderr,'')
  return result.stdout
}
const filesIn=p=>Object.fromEntries(fs.readdirSync(p,{recursive:true,withFileTypes:true}).filter(f=>{
  a.ok(f.isDirectory()||f.isFile())
  return f.isFile()
}).map(f=>{
  const n=path.join(f.parentPath,f.name)
  return [path.relative(p,n),sha(read(n))]
}))
async function bounded(p,msec,description){
  let timer
  try{return await Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(description)),msec)})])}
  finally{clearTimeout(timer)}
}
async function main(){
  a.equal(root,'/garden')
  a.equal(process.platform,'linux')
  a.equal(process.getuid(),1000)
  a.deepEqual(fs.readdirSync('/sys/class/net'),['lo'])
  a.equal(fs.existsSync('/sys/class/bluetooth/hci0'),false)
  a.match(read('/proc/self/status','utf8'),/^CapEff:\s*0+$/m)
  a.equal(parse(hw+'/package.json').version,'2.5.1')
  a.deepEqual(Object.keys(exp),[next])
  a.match(next,/^\d+\.\d+\.\d+(?:-preview\.\d+)?$/)
  a.notEqual(next,prev)
  const previous=filesIn(root+'/prior')
  const baseline=['index.js','package.json','platform.js','transport.js','transport.py','valve.js']
  a.deepEqual(Object.keys(previous).sort(),baseline)
  const pack=JSON.parse(npm('pack','./prior','--json'))
  a.equal(pack.length,1)
  a.equal(pack[0].version,prev)
  a.equal(pack[0].filename,id+'-'+prev+'.tgz')
  a.equal(pack[0].entryCount,baseline.length)
  a.deepEqual(pack[0].files.map(file=>file.path).sort(),baseline)
  exp[prev]={sha:sha(read(pack[0].filename)),files:previous}
  console.log('Linux',process.arch,'Node',process.version,'Homebridge',parse(hw+'/package.json').version,'prior package',exp[prev].sha)
  fs.mkdirSync(site)
  write(site+'/package.json',JSON.stringify({private:true,name:'test-host',version:'1.0.0'}))
  await exercise(launches,'main')
  await exercise([next,next],'child')
  // A child created before manual access was tracked has no permission
  // history. Keep it separate from the fresh status-only pairing above.
  await exercise([prev,next,prev,next],'legacy')
}

async function exercise(versions,profile) {
  const dedicated=profile!=='main'
  const store=path.join(root,profile)
  fs.mkdirSync(store)
  const port=dedicated?53459:53458
  const user=['02',...randomBytes(5).toString('hex').toUpperCase().match(/../g)].join(':')
  // The first group excludes repeated and sequential HomeKit PINs.
  const pin=[412,randomInt(10,100),randomInt(100,1000)].join('-')
  const config={bridge:{name:'Garden Test Bridge',username:user,pin,port,bind:['127.0.0.1'],advertiser:'bonjour-hap'},plugins:[id],
    platforms:[{platform:'GalconGarden',name:'Garden',enabled:true,enableControl:false,duration:60,maximumDuration:300,address:Array(6).fill('C2').join(':'),addressType:'public'}],accessories:[]}
  if(dedicated){
    // A new child gets its own disposable pairing, port and accessory cache.
    config.bridge.username=['06',...randomBytes(5).toString('hex').toUpperCase().match(/../g)].join(':')
    config.bridge.port=port+1
    config.platforms[0]._bridge={name:'Garden Test Child',username:user,port}
  }
  const settings=JSON.stringify(config)
  write(store+'/config.json',settings)
  let data,identity,paired=0,exited=0,refs,cacheId,previousCache
  // Active, InUse, RemainingDuration, StatusFault, SetDuration, IsConfigured, ValveType.
  const fields=['B0','D2','D4','77','D3','D6','D5']
  const uuid=short=>short.padStart(8,'0')+'-0000-1000-8000-0026BB765291'
  async function check(c,zone,duration) {
    const {characteristics:list}=await bounded(c.getCharacteristics(refs),13500,'fields')
    a.equal(list.length,7)
    a.deepEqual(list.map(x=>x.aid+'.'+x.iid).sort(),refs.slice().sort())
    const rows=refs.map(k=>list.find(x=>x.aid+'.'+x.iid===k))
    // Never accept a guessed Off or a zero countdown after loss of Bluetooth.
    for(const item of rows.slice(0,3)){
      a.equal(item.status,-70402)
      a.ok(item.value===null||item.value===undefined)
    }
    a.deepEqual(rows.slice(3).map(x=>x.status??0),[0,0,0,0])
    a.deepEqual(rows.slice(3).map(x=>x.value),[1,duration,zone,1])
  }
  async function put(c,n,v){
    a.ok(n===4||n===5)
    const {characteristics:items}=await bounded(c.setCharacteristics({[refs[n]]:v}),6500,'local change')
    a.equal(items.length,1)
    a.equal(items[0].aid+'.'+items[0].iid,refs[n])
    a.equal(items[0].status??0,0)
  }
  // Keep the synthetic review well ahead of the test start hour, even on
  // runners near midnight. The zone is part of the enrollment across boots.
  const zoneId=new Date().getUTCHours()<15?'UTC':'Pacific/Honolulu'
  const history=path.join(store,'.galcon-program')
  let pending
  function receipt(action){
    const probe=spawnSync('/usr/bin/python3',['-ISB','receipt.py',profile,action,zoneId],
      {timeout:15000,encoding:'utf8'})
    a.equal(probe.status,0)
    a.equal(probe.signal,null)
    a.equal(probe.stderr,'')
    a.equal(probe.stdout,'pending\n')
  }
  for(const [index,version] of versions.entries()){
    stage='install '+index
    const tgz=root+'/'+(version===prev?id+'-'+prev+'.tgz':version+'.tgz')
    a.equal(sha(read(tgz)),exp[version].sha)
    if(version!==versions[index-1])npm('install','--prefix',site,'--no-package-lock','--no-save',tgz)
    a.deepEqual(filesIn(plugin),exp[version].files)
    a.equal(parse(plugin+'/package.json').name,id)
    a.equal(parse(plugin+'/package.json').version,version)
    a.equal(parse(plugin+'/package.json').private,true)
    a.equal(read(store+'/config.json','utf8'),settings)
    if(profile!=='child' && index===1){
      a.equal(version,next)
      stage='create pending receipt'
      receipt('seed')
      pending=filesIn(history)
    }
    if(pending){
      stage='receipt after install '+index
      a.deepEqual(filesIn(history),pending)
      if(version===next)receipt('check')
      a.deepEqual(filesIn(history),pending)
    }
    stage='starting '+index
    const child=spawn(process.execPath,[hw+'/bin/homebridge.js','-Q','-T','-U',store,'-P',site+'/node_modules','--strict-plugin-resolution'],{stdio:['ignore','pipe','pipe']})
    const closed=once(child,'close')
    let output='',stderr='',client,code,signal
    child.stdout.on('data',buf=>{output+=buf})
    child.stderr.on('data',buf=>{stderr+=buf})
    const logs=()=> (output+'\n'+stderr).replace(/\x1B\[[0-9;]*[mK]/g,'')
    const status=()=>({loaded:logs().includes('Loaded plugin: '+id+'@'+version),registered:logs().includes("Registering platform '"+id+".GalconGarden'"),
        initialized:logs().includes('Initializing GalconGarden platform...'),listening:logs().includes('is running on port '+port+'.')&&
          (!dedicated||logs().includes('is running on port '+(port+1)+'.')),
        fatal:/error|warning|cannot|failed|exception/i.test(logs().replaceAll('Bluetooth startup failed. Open Garden details to request a fresh reading.','')),stderr:stderr.length})
    const newClient=()=>new Client(user,'127.0.0.1',port,data,{usePersistentConnections:true})
    try {
      const end=Date.now()+(dedicated?24000:14000)
      while(!status().listening && Date.now()<end && child.exitCode==null && !child.signalCode)await sleep(80)
      console.log('Process',index,version,JSON.stringify(status()))
      for (const k of ['loaded','registered','initialized','listening'])a.ok(status()[k],k)
      a.ok(!status().fatal)
      if(dedicated){
        a.ok(logs().includes('Initializing child bridge '+user))
        a.ok(logs().includes('Child bridge started successfully (plugin v'+version+').'))
        const pid=Number(logs().match(/Child bridge starting \(pid (\d+)\)/)?.[1])
        a.ok(Number.isSafeInteger(pid)&&pid>1&&pid!==child.pid)
        const parent=read('/proc/'+pid+'/status','utf8').match(/^PPid:\s+(\d+)/m)
        a.equal(Number(parent?.[1]),child.pid)
        a.equal(read('/proc/'+pid+'/cmdline','utf8').split('\0')[0],'homebridge: '+id)
      }
      if(index===0) {
        stage='pair'
        client=newClient()
        await bounded(client.pairSetup(pin,0),8000,'pair')
        data=client.getLongTermData()
        a.ok(data)
        paired++
        await client.close()
        client=null
      }
      stage='authenticated accessory read '+index
      client=newClient()
      // Read by the original identifiers before discovering the graph again.
      const zone=index%2===0?1:0
      if(index>0)await check(client,zone,60)
      const began=performance.now()
      for(const request of ['first','repeat']){
        // HAP-NodeJS can serve the second graph from cache for five seconds.
        const {accessories}=await bounded(client.getAccessories(),14000,'read')
        if(request==='repeat')a.ok(performance.now()-began<5000)
        a.ok(Array.isArray(accessories))
        a.equal(accessories.length,2)
        const valves=accessories.flatMap(x=>x.services.filter(s=>s.type===uuid('D0')).map(s=>[x.aid,s]))
        a.equal(valves.length,1)
        const [[aid,service]]=valves
        a.ok(aid>1)
        const rows=fields.map(k=>{
          const items=service.characteristics.filter(c=>c.type===uuid(k))
          a.equal(items.length,1)
          return items[0]
        })
        const ids=rows.map(c=>aid+'.'+c.iid)
        a.equal(new Set(ids).size,7)
        const shape=[aid,service.iid,...ids]
        if(index===0&&request==='first'){identity=shape;refs=ids}
        a.deepEqual(shape,identity)
        // A graph request can substitute defaults for failed GETs.
        // The fault must accompany them. Check direct GETs separately.
        const values=rows.map(x=>x.value)
        console.log('Valve graph',request,JSON.stringify(values))
        a.deepEqual(values,[0,0,0,1,60,zone,1])
      }
      stage='check unavailable fields '+index
      await check(client,zone,60)
      // The zone preference persists in the accessory cache. Duration
      // returns to the configured default at each restart.
      stage='local settings '+index
      await put(client,5,1-zone)
      await put(client,4,120)
      await check(client,1-zone,120)
      console.log('Local settings verified. Zone',zone,'to',1-zone,'and duration 60 to 120.')
      a.ok(!logs().includes(config.platforms[0].address))
      console.log('Verified',version,Object.keys(exp[version].files).length,'files. One configured valve. Stable seven IDs.')
    } finally {
      try{
        if(client)await bounded(client.close(),1500,'close client')
        await sleep(200)
      }finally{
        if(child.exitCode===null&&!child.signalCode)child.kill('SIGTERM')
        ;[code,signal]=await bounded(closed,dedicated?15500:7500,'shutdown')
      }
      if(code!==0||signal||status().fatal)console.log('Child diagnostic',code,signal,JSON.stringify(status()),logs().match(/(?:EACCES|ENOENT|EADDRINUSE|ENODEV|EPERM|MODULE_NOT_FOUND|ERR_[A-Z_]+|Error|Warning|unhandled|exception)/gi))
    }
    stage='clean shutdown '+index
    a.ok(logs().includes('Got SIGTERM, shutting down Homebridge...'))
    a.equal(code,0)
    a.equal(signal,null)
    a.equal(status().fatal,false)
    let warnings=stderr.replace(/\x1B\[[0-9;]*[mK]/g,'').trim().split('\n')
    if(dedicated){
      // Homebridge handles SIGTERM in the child and reports 128 + 15 on clean exit.
      const ended='Child bridge ended (code 143, signal null).'
      for(const mark of ['Child bridge starting (pid ','Child bridge started successfully (plugin v',
                         'Got SIGTERM, shutting down child bridge process','Child bridge ended (code ']){
        a.equal(logs().split(mark).length,2)
      }
      a.equal(warnings.filter(line=>line.endsWith(ended)).length,1)
      a.ok(!logs().includes('SIGKILL'))
      warnings=warnings.filter(line=>!line.endsWith(ended))
      const key='cachedAccessories.'+user.replaceAll(':','')
      const dir=path.join(store,'accessories')
      // The parent has no zones. Homebridge backs up the child's cache on load.
      a.deepEqual(parse(path.join(dir,'cachedAccessories')),[])
      if(index>0)a.equal(sha(read(path.join(dir,'.'+key+'.bak'))),previousCache)
      previousCache=sha(read(path.join(dir,key)))
      const cache=parse(path.join(dir,key))
      a.equal(cache.length,1)
      const [item]=cache
      a.equal(item.plugin,id)
      a.equal(item.platform,'GalconGarden')
      // The first upgrade must record revocation. The older plugin must
      // preserve that decision on rollback, even when the zone is enabled.
      if(profile==='legacy') {
        if(index===0)a.ok(!Object.hasOwn(item.context,'gardenManualAccess'))
        else a.equal(item.context.gardenManualAccess,'revoked')
      } else a.equal(item.context.gardenManualAccess,'status')
      a.equal(item.context.gardenZoneEnabled,Boolean(index%2))
      a.match(item.UUID,/^[0-9a-f-]{36}$/i)
      if(index===0)cacheId=item.UUID
      a.equal(item.UUID,cacheId)
    }
    a.equal(warnings.length,1)
    a.ok(['[Garden] Bluetooth startup failed. Open Garden details to request a fresh reading.',
      '[Garden] No verified first reading from the timer. Check Bluetooth range.'].includes(warnings[0]))
    console.log('One Bluetooth warning. Fault present. Activity and remaining time unavailable.')
    a.equal(read(store+'/config.json','utf8'),settings)
    a.deepEqual(filesIn(plugin),exp[version].files)
    if(pending)a.deepEqual(filesIn(history),pending)
    exited++
  }
  if(profile!=='child'){
    a.ok(pending)
    console.log('Pending',profile==='main'?'Weekly':'Cyclic','save survived rollback. Editing stayed disabled.')
  }
  a.equal(paired,1)
  a.equal(exited,versions.length)
  console.log('PASS',profile,exited,'clean shutdowns, one pairing,',2*exited,
    'graph reads, exact files, one valve. Control off, no radio, original configuration unchanged.')
}
main().catch(e=>{
  const code=typeof e.code==='string'&&/^[A-Z_]+$/.test(e.code)?e.code:null
  console.error('Check stopped at',stage,e.name,code,e.status||'',e.signal||'',String(e.stack||'').match(/run\.cjs:\d+:\d+/)?.[0]||'')
  process.exitCode=1
})
