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
