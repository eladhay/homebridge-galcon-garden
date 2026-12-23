'use strict'

// Exercise actual npm package replacement in a new directory. Each launch runs
// in a new Node process using the host API with a synthetic Bluetooth adapter.
const a=require('node:assert/strict')
const {execFileSync,execFile}=require('node:child_process')
const {promisify}=require('node:util')
const {randomBytes,createHash}=require('node:crypto')
const {createServer}=require('node:http')
const fs=require('node:fs')
const {tmpdir}=require('node:os')
const {join,resolve}=require('node:path')
const {pathToFileURL}=require('node:url')
const repo=resolve(__dirname,'..')
const baselineHash='dd3fa29033b4ceec7818fdcfa603c1430cea1ad185c7bf74588662267a2694a3'
const name='homebridge-galcon-garden'
const hb=resolve(process.env.HOMEBRIDGE_ROOT||'/usr/local/lib/node_modules/homebridge')
const read=fs.readFileSync
const copy=value=>JSON.parse(JSON.stringify(value))

// Verify inert source snapshots before constructing the disposable package.
// No version-control history, registry lookup or prior installation is needed.
function baseline(){
  const root=join(__dirname,'fixtures','preview.4')
  const checked=(file,digest)=>{
    const path=join(root,file)
    a.equal(fs.realpathSync(path),path)
    a.ok(fs.lstatSync(path).isFile())
    const data=read(path)
    a.equal(createHash('sha256').update(data).digest('hex'),digest,'Changed preview.4 fixture '+file)
    return data
  }
  const hashes=JSON.parse(checked('manifest.json',baselineHash))
  const runtime=['index.js','platform.js','transport.js','transport.py','valve.js']
  const files=['package.json',...runtime]
  a.deepEqual(Object.keys(hashes).sort(),files.slice().sort())
  const contents=new Map(files.map(file=>[file,checked(file+'.txt',hashes[file])]))
  const old=JSON.parse(contents.get('package.json'))
  a.equal(old.name,name)
  a.equal(old.version,'0.3.0-preview.4')
  a.equal(old.private,true)
  a.deepEqual(old.files,runtime)
  return contents
}

async function exercise(){
  // This path is invoked only by the isolated parent below.
  const {phase,previous}=JSON.parse(read(0,'utf8'))
  const dest=join(process.cwd(),'node_modules',name)
  const {register}=require(join(dest,'platform.js'))
  const {HomebridgeAPI}=await import(pathToFileURL(
    ['dist/api.js','lib/api.js'].map(k=>join(hb,k)).find(fs.existsSync)))
  const api=new HomebridgeAPI()
  const p=api.platformAccessory,{Characteristic:C,Service:S}=api.hap
  let accessory,Platform,registrations=0,removed=0,requests=0,samples=0,errors=0
  const io={ready:true,homeSession:true,identity:'fixture-previous-package',binding:{control:true},
    async warm(){},
    async sample(){return {mode:'idle',active:false,seconds:0,at:1000,sequence:++samples,verified:true}},
    async request(){requests++;throw Error('Unexpected control request')}}
  api.on('registerPlatform',(alias,T)=>{a.equal(alias,'GalconGarden');Platform=T})
  api.on('registerPlatformAccessories',list=>{registrations++;a.equal(list.length,1);accessory=list[0]})
  api.on('unregisterPlatformAccessories',()=>{removed++})
  register(api,()=>io,()=>1000)
  const maximumDuration=phase==='upgrade'?10800:300
  const instance=new Platform({error(){errors++},warn(){}},{name:'Sample',duration:60,maximumDuration})
  if(previous){
    accessory=p.deserialize(previous)
    instance.configureAccessory(accessory)
  }
  api.emit('didFinishLaunching')
  a.equal(errors,0)
  a.equal(registrations,previous?0:1)
  a.equal(removed,0)
  if(previous)a.equal(accessory.UUID,previous.UUID)
  a.equal(accessory.services.filter(s=>s.UUID===S.Valve.UUID).length,1)
  const get=k=>accessory.getService(S.Valve).getCharacteristic(C[k])
  a.equal(get('SetDuration').props.maxValue,maximumDuration)
  a.equal(await get('SetDuration').handleGetRequest(),60)
  a.equal(get('RemainingDuration').props.maxValue,10800)
  a.equal(await get('IsConfigured').handleGetRequest(),previous?0:1)
  if(!previous)await get('IsConfigured').handleSetRequest(0)
  await a.rejects(get('Active').handleSetRequest(1))
  a.equal(await get('Active').handleGetRequest(),0)
  a.equal(await get('RemainingDuration').handleGetRequest(),0)
  a.equal(await get('StatusFault').handleGetRequest(),0)
  a.ok(samples>0)
  const saved=copy(p.serialize(accessory))
  a.equal(saved.plugin,name)
  a.equal(saved.platform,'GalconGarden')
  a.equal(saved.context.gardenZoneEnabled,false)
  api.emit('shutdown')
  a.equal(requests,0)
  process.stdout.write(JSON.stringify(saved))
}

// Optional name-based install. Only these two local archives can be served.
// This has no catalog, third-party dependencies, write endpoint or credentials.
async function withRegistry(packages,run){
  const root='/'+randomBytes(20).toString('hex')+'/'
  const responses=new Map(),reads=[]
  let unexpected=0,origin
  const server=createServer((req,res)=>{
    const result=responses.get(req.url)
    if(!result||req.method!=='GET'||req.headers.host!==origin||req.headers.authorization){
      unexpected++
      res.writeHead(403).end()
      return
    }
    reads.push(result.label)
    res.writeHead(200,{'Content-Type':result.type,'Content-Length':result.body.length,'Cache-Control':'no-store'})
    res.end(result.body)
  })
  await new Promise((ready,fail)=>{
    server.once('error',fail)
    server.listen(0,'127.0.0.1',ready)
  })
  try{
    origin='127.0.0.1:'+server.address().port
    const registry='http://'+origin+root
    const versions={}
    for(const pkg of packages){
      const meta=JSON.parse(read(join(pkg.source,'package.json')))
      for(const k of ['dependencies','optionalDependencies','peerDependencies','bundleDependencies','bundledDependencies']){
        a.ok(!Object.keys(meta[k]||{}).length,'Registry test supports dependency-free packages only')
      }
      a.equal(meta.name,name)
      a.equal(meta.version,pkg.version)
      const path=name+'/-/'+name+'-'+pkg.version+'.tgz',body=read(pkg.tar)
      const integrity='sha512-'+createHash('sha512').update(body).digest('base64')
      a.equal(integrity,pkg.integrity)
      versions[pkg.version]={...meta,dist:{tarball:registry+path,integrity}}
      responses.set(root+path,{type:'application/octet-stream',body,label:pkg.version})
    }
    const tags={latest:packages[0].version,next:packages[1].version}
    const body=Buffer.from(JSON.stringify({name,'dist-tags':tags,versions}))
    responses.set(root+name,{type:'application/json',body,label:'metadata'})
    await run(registry,reads)
    a.equal(unexpected,0)
  }finally{
    await new Promise(done=>{server.close(done);server.closeAllConnections()})
  }
}

// Paired run exit codes for the quiet CI wrapper. See tools/paired/restart.cjs
// for the eight boot codes (31–38) and fatal diagnostic codes (41–45).
async function rehearse(dir,uiRoot,paired,mark){
  const prior=join(dir,'prior'),site=join(dir,'host'),dest=join(site,'node_modules',name)
  fs.mkdirSync(site)
  const restart=paired?require('../tools/paired/restart.cjs')(dir,hb,mark):null
  const env={HOME:dir,TMPDIR:dir,PATH:process.env.PATH,HOMEBRIDGE_ROOT:hb,npm_config_cache:join(dir,'cache'),
    npm_config_userconfig:join(dir,'empty-user'),npm_config_globalconfig:join(dir,'empty-global')}
  // Explicit pipes keep execFileSync from forwarding a failing child's
  // stderr to the terminal before the paired error handler can report.
  const pipes=paired?{stdio:'pipe'}:{}
  const npm=(...args)=>execFileSync('npm',[...args,'--offline','--no-audit','--no-fund',
    '--ignore-scripts','--no-update-notifier'],{...pipes,cwd:dir,env,encoding:'utf8',timeout:30000})
  mark(21) // Reconstruct the reviewed fixture
  const fixture=baseline()
  fs.mkdirSync(prior)
  for(const [file,data] of fixture)fs.writeFileSync(join(prior,file),data,{flag:'wx'})
  const pack=source=>{
    const [result]=JSON.parse(npm('pack',source,'--json'))
    a.equal(result.name,name)
    return {...result,source,tar:join(dir,result.filename)}
  }
  mark(22) // Build both archives
  const previous=pack(prior),candidate=pack(repo)
  a.deepEqual(previous.files.map(f=>f.path).sort(),[...fixture.keys()].sort())
  a.notEqual(previous.version,candidate.version)
  let cache
  const check=(phase,pkg)=>{
    a.equal(fs.realpathSync(dest),join(fs.realpathSync(site),'node_modules',name))
    a.equal(JSON.parse(read(join(dest,'package.json'))).version,pkg.version)
    for(const file of pkg.files)a.deepEqual(read(join(dest,file.path)),read(join(pkg.source,file.path)))
    const output=execFileSync(process.execPath,[__filename,'--child'],{...pipes,cwd:site,env,timeout:15000,
      input:JSON.stringify({phase,previous:cache})})
    cache=JSON.parse(output)
  }
  const options=['--prefix',site,'--no-save','--no-package-lock','--engine-strict']
  if(uiRoot){
    const config=join(site,'package.json')
    const initial='{"name":"sample-test-bridge","private":true}'
    fs.writeFileSync(config,initial,{flag:'wx'})
    await withRegistry([previous,candidate],async(registry,reads)=>{
      const install=async(phase,pkg,tag)=>{
        const start=reads.length
        const {stderr}=await promisify(execFile)('npm',['install',...options,name+'@'+tag,'--ignore-scripts',
          '--no-audit','--no-fund','--no-update-notifier','--prefer-online','--fetch-retries=0'],{
          cwd:site,timeout:30000,env:{...env,npm_config_registry:registry,npm_config_cache:join(dir,'registry-cache-'+start)}
        })
        if(stderr)process.stderr.write(stderr)
        const fetches=reads.slice(start)
        a.deepEqual(new Set(fetches),new Set(['metadata',pkg.version]))
        check(phase,pkg)
        if(pkg===candidate){
          // The second installation reuses the same path. Load its editor again.
          const entry=require.resolve(join(dest,'homebridge-ui/public/editor.js'))
          const priorEditor=require.cache[entry]
          delete require.cache[entry]
          const reopened=[]
          const ui=await require('./packed-ui.cjs')(uiRoot,join(site,'node_modules'),name,item=>reopened.push(item))
          a.ok(require.cache[entry]&&require.cache[entry]!==priorEditor)
          a.equal(ui.customUi,true)
          a.equal(ui.moduleDirectoryMatches,1)
          a.equal(reopened.length,2)
          a.deepEqual(ui.draft,{stored:true,removed:true,backups:2})
        }
        a.equal(read(config,'utf8'),initial)
        a.ok(!fs.existsSync(join(site,'package-lock.json')))
      }
      await install('initial',candidate,candidate.version)
      npm('uninstall',...options,name)
      a.equal(fs.existsSync(dest),false)
      cache=undefined
      await install('initial',previous,'latest')
      await install('upgrade',candidate,'next')
      await install('rollback',previous,previous.version)
    })
  }else{
    for(const [phase,pkg] of [['initial',previous],['upgrade',candidate],['rollback',previous]]){
      mark(23) // Offline install
      npm('install',...options,pkg.tar)
      mark(24) // File comparison and cached accessory checks
      check(phase,pkg)
      if(restart)restart(phase)
    }
  }
  mark(25) // Rollback residue and uninstall
  for(const {path} of candidate.files){
    if(!previous.files.some(f=>f.path===path))a.equal(fs.existsSync(join(dest,path)),false)
  }
  npm('uninstall','--prefix',site,'--no-save','--no-package-lock',name)
  a.equal(fs.existsSync(dest),false)
  return {from:previous.version,to:candidate.version,rollback:true,uninstalled:true,
    synthetic:true,sameUUID:true,disabledZonePreserved:true,
    ...(restart?{pairedBoots:8,simulatedStarts:2,simulatedStops:2,automaticCommands:0}:{commands:0})}
}
if(process.argv[2]==='--child'){
  exercise().catch(err=>{console.error(err);process.exitCode=1})
}else{
  const flags=process.argv.slice(2)
  const paired=flags.length===1&&flags[0]==='--paired'
  a.ok(!flags.length||paired||(flags.length===2&&flags[0]==='--registry'&&flags[1]),'Expected --paired or --registry with UI X fixture path')
  let code=20 // Host and controller setup
  const mark=status=>{
    // An unknown phase must never turn a failure into a successful process.
    code=1
    a.ok(Number.isInteger(status)&&((status>=21&&status<=25)||
      (status>=31&&status<=38)||(status>=41&&status<=45)))
    code=status
  }
  async function run(){
    const tmp=fs.mkdtempSync(join(tmpdir(),'garden-replace-'))
    let summary
    try { summary=await rehearse(tmp,flags[1]&&resolve(flags[1]),paired,mark) }
    finally {
      try { fs.rmSync(tmp,{recursive:true,force:true}) }
      catch (error) { code=26; throw error }
    }
    // Only report success after the disposable controller has been removed.
    if(flags[0]==='--registry')console.log('Loopback registry passed four installs by name and two UI X draft checks')
    if(paired)console.log('One disposable HomeKit pairing passed upgrade, duration limit changes, disabled startup, status only, recovery and rollback with a simulated timer')
    console.log(JSON.stringify(summary))
  }
  run().catch(error=>{
    process.exitCode=paired?code:1
    console.error(paired?'Paired upgrade failed with code '+code:error)
  })
}
