'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const {join,dirname}=require('node:path')
const {spawnSync}=require('node:child_process')
const {tmpdir}=require('node:os')
const {createHash}=require('node:crypto')
const pkg=require('../package.json')
const root=dirname(__dirname)
const cli='tools/check-saved-rain.cjs'
const pins='tools/rain-files.json'
const consoleFiles=[cli,'tools/saved-rain.cjs','tools/rain-reader.cjs','tools/forecast-client.js',pins]

test('install only the one-off forecast command and its four supporting files',()=>{
  assert.deepEqual(pkg.files.filter(n=>n.startsWith('tools/')).sort(),consoleFiles.slice().sort())
  assert.equal(pkg.bin,undefined)
  assert.deepEqual(Object.keys(pkg.scripts),['test'])
  for(const file of ['index.js','platform.js','homebridge-ui/server.js']){
    assert.doesNotMatch(fs.readFileSync(join(root,file),'utf8'),/tools\/|check-saved-rain|rain-reader|forecast-client/)
  }
})

test('the forecast inventory accounts for every installed component except prose and images',()=>{
  const data=fs.readFileSync(join(root,pins),'utf8')
  const inventory=JSON.parse(data)
  const entries=[...pkg.files,'package.json'].filter(n=>n!==pins&&!/\.(?:md|png)$/.test(n)).sort()
  assert.deepEqual(Object.keys(inventory).sort(),entries)
  for(const path of entries){
    assert.equal(inventory[path],createHash('sha256').update(fs.readFileSync(join(root,path))).digest('hex'),path)
  }
  assert.equal(data,JSON.stringify(inventory,null,2)+'\n')
})

test('an isolated install can explain both commands without the checkout, permissions or a timer',t=>{
  const storage=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'forecast-guide-')))
  t.after(()=>fs.rmSync(storage,{recursive:true,force:true}))
  const install=join(storage,'node_modules',pkg.name)
  for(const path of ['package.json',...pkg.files]){
    fs.mkdirSync(dirname(join(install,path)),{recursive:true})
    fs.copyFileSync(join(root,path),join(install,path))
  }
  for(const args of [[],['--tomorrow-once'],['--saved-once'],['--saved-once',install],['--save']]){
    const child=spawnSync(process.execPath,[join(install,cli),...args],
      {cwd:storage,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:10000})
    assert.equal(child.signal,null)
    assert.equal(child.stderr,'')
    assert.equal(child.status,args.length?1:0)
    for(const flag of ['--saved-once','--tomorrow-once'])assert.ok(child.stdout.includes(pkg.name+'/'+cli+' '+flag+'\n'))
    assert.doesNotMatch(child.stdout,/\/path\/to\/source|timer ending|latitude|CHECK ONCE/i)
    assert.deepEqual(fs.readdirSync(storage),['node_modules'])
  }
})

// Repeat the same review on a fictional filesystem. The injected process
// and file interfaces cannot open a timer, change host settings or launch
// a helper. Use the actual source bytes and inventory for the checks.
const path=require('node:path').posix
const vm=require('node:vm')
const manifest=pins
const body='tools/rain-reader.cjs'
const sample=Object.fromEntries(['package.json',...pkg.files].map(k=>[k,fs.readFileSync(join(root,k))]))
const source=vm.compileFunction(sample[body].toString(),['module','require','__dirname','process'],{filename:'private-fixture'})
const first=JSON.parse(sample[manifest])
const inputs=Object.keys(first).length
function model({checkout=false,large=false}={}){
  const root='/example/host/node_modules/'+pkg.name,src=checkout?'/project':root
  const config='/example/profile/config.json'
  const deployment={...sample},own={...sample}
  const inventory={...first}
  if(large){
    own['valve.js']=deployment['valve.js']=Buffer.alloc(2310000,37)
    inventory['valve.js']=createHash('sha256').update(own['valve.js']).digest('hex')
    own[manifest]=deployment[manifest]=Buffer.from(JSON.stringify(inventory,null,2)+'\n')
  }
  let state={manual:false,account:1002,abort:false}
  const permissions=new Map(),directories=new Map()
  let hashes=0,checks=0,events=[]
  const paths=new Set(['/','/example','/example/host','/example/host/node_modules','/example/profile',root])
  for(const name of Object.keys(deployment)){
    const components=name.split('/')
    let dir=root
    while(components.length){
      const key=components.shift()
      const files=directories.get(dir)||new Set()
      files.add(key)
      directories.set(dir,files)
      dir=path.join(dir,key)
      if(components.length)paths.add(dir)
    }
  }
  const fake={
    lstatSync(p){
      const dir=paths.has(p)
      const k=path.relative(root,p)
      if(!dir&&!Object.hasOwn(deployment,k))throw Error('missing')
      return {uid:1002,mode:dir?0o700:0o600,size:dir?0:deployment[k].length,nlink:1,
        isFile:()=>!dir,isDirectory:()=>dir,...permissions.get(p)}
    },
    readdirSync(p){return [...directories.get(p)]},
    readFileSync(p){
      const local=p.startsWith(root+'/')
      const k=path.relative(local?root:src,p)
      const b=(local?deployment:own)[k]
      assert.ok(Buffer.isBuffer(b))
      events.push([local,k])
      if(state.abort)owner.abort()
      return Buffer.from(b)
    }
  }
  const owner=new AbortController()
  const modules={
    'node:fs':fake,'node:path':path,'node:crypto':{createHash(alg){hashes++;return createHash(alg)}},
    'node:util':require('node:util'),'node:child_process':{},
    '../transport':{},'../package.json':JSON.parse(sample['package.json']),
    './rain-files.json':inventory,'../homebridge-ui/rain/config.cjs':{saved(file){checks++;assert.equal(file,config);return {manual:state.manual}}}
  }
  const mod={exports:{}}
  source(mod,k=>{assert.ok(Object.hasOwn(modules,k));return modules[k]},src+'/tools',{
    platform:'linux',getuid:()=>state.account,geteuid:()=>state.account,getgid:()=>101,getegid:()=>101,getgroups:()=>[101]})
  const create=()=>mod.exports.localReader(root,config,owner.signal,true)
  return {state,create,permissions,directories,root,src,config,deployment,own,mod,
   verify:create().verify,hashes:()=>hashes,checks:()=>checks,reset(){events=[]},files(){return events.filter(([local])=>local).map(([,k])=>k)}}
}
for(const checkout of [false,true]){
 const label=checkout?'checkout':'package'
 test(label+' verifies each byte on each visit and starts independent reviews cold',()=>{
   const x=model({checkout})
   for(let i=0;i<3;i++){
     x.reset();assert.equal(x.verify(),true)
     assert.deepEqual(x.files().sort(),[...Object.keys(first),manifest].sort())
     assert.equal(x.hashes(),inputs)
     assert.equal(x.checks(),i+1)
   }
   assert.equal(x.create().verify(),true)
   assert.equal(x.hashes(),inputs*2)
   x.mod.exports.verifyInstalled(x.root,x.config)
   assert.equal(x.hashes(),inputs*3)
 })
 for(const key of [manifest,...Object.keys(first)]){
   test(label+' detects equal-length change to '+key,()=>{
     const x=model({checkout})
     assert.equal(x.verify(),true)
     const bytes=Buffer.from(x.deployment[key])
     bytes[Math.floor(bytes.length/2)]^=1
     x.deployment[key]=bytes
     assert.throws(x.verify)
   })
 }
 for(const [name,apply] of [
   ['account changed',x=>x.state.account=1003],
   ['link switched to control',x=>x.state.manual=true],
   ['extra file',x=>{x.directories.get(x.root).add('extra');x.deployment.extra=Buffer.from('test')}],
   ['auxiliary file removed',x=>x.directories.get(x.root).delete('README.md')],
   ['hard link',x=>x.permissions.set(x.root+'/index.js',{nlink:2})],
   ['directory link',x=>x.permissions.set(x.root+'/tools',{isDirectory:()=>false})],
   ['file link',x=>x.permissions.set(x.root+'/index.js',{isFile:()=>false})],
   ['ancestor writable',x=>x.permissions.set('/example/host',{mode:0o775})],
   ['file writable',x=>x.permissions.set(x.root+'/transport.py',{mode:0o666})],
   ['owner changed',x=>x.permissions.set(x.root+'/platform.js',{uid:1111})],
   ['abort during inventory',x=>x.state.abort=true]
 ]){
   test(label+' still stops on '+name,()=>{
     const x=model({checkout})
     assert.equal(x.verify(),true)
     apply(x);assert.throws(x.verify)
   })
 }
}
test('repeated check still compares the trusted checkout source',()=>{
 const x=model({checkout:true});x.verify()
 x.own['platform.js']=Buffer.from('other')
 assert.throws(x.verify)
})
test('an initial mismatch cannot seed a reference',()=>{
 const x=model()
 x.deployment['valve.js']=Buffer.from('other')
 assert.throws(x.verify)
 const count=x.hashes()
 x.deployment['valve.js']=sample['valve.js']
 assert.equal(x.verify(),true)
 assert.equal(x.hashes()-count,inputs)
})
test('a larger member is rehashed and compared on every pass',()=>{
 const x=model({large:true})
 x.verify()
 const mid=x.hashes()
 x.verify()
 assert.equal(x.hashes(),mid+1)
 x.deployment['valve.js']=Buffer.alloc(2310000,6)
 assert.throws(x.verify)
})
