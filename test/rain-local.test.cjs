'use strict'
// Run the installed history route without the development tree or a forecast.
// Check both program shapes against the same profile used by the private reader.
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const root=path.resolve(__dirname,'..')
const manifest=require('../package.json')

function isolated(t) {
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'garden-record-')))
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
  const plugin=path.join(base,'plugin')
  for(const item of [...manifest.files,'package.json']){
    const dest=path.join(plugin,item)
    fs.mkdirSync(path.dirname(dest),{recursive:true})
    fs.copyFileSync(path.join(root,item),dest)
  }
  return {base,plugin}
}

test('Plugin Config history loads solely from the private installation without loading the forecast command',t=>{
  const {plugin}=isolated(t)
  const route=path.join(plugin,'homebridge-ui/rain/session.cjs')
  assert.equal(typeof require(route).rainSetup,'function')
  const loaded=Object.keys(require.cache).filter(k=>k.startsWith(plugin+path.sep))
  assert(loaded.includes(route))
  for(const name of loaded){
    const relative=path.relative(plugin,name)
    assert(manifest.files.includes(relative))
    assert.ok(!relative.startsWith('tools/'))
  }
  for(const file of manifest.files){
    assert.doesNotMatch(file,/^(?:demo|pilot)\/|^diagnostics\/rain-|rain-(?:window|review|host)\./)
  }
})

for(const manual of [true,false]){
  const mode=manual?'cyclic':'weekly'
  test(mode+' local setup and reopening preserve existing records and expose no operation on the timer',async t=>{
    const {base,plugin}=isolated(t)
    const file=path.join(base,'config.json')
    const time=Date.UTC(2032,1,29,5)
    t.mock.method(Date,'now',()=>time)
    t.mock.method(performance,'now',()=>2500)
    const plan=manual?{every:3,unit:'days',at:'07:00',first:'2032-02-29'}:
      {days:[0,2,5],starts:[null,null,'07:00',null]}
    const programDraft=JSON.stringify({version:1,mode,zone:'UTC',minutes:9,
      plan,rain:{enabled:true,minimum:2,chance:60}})
    const config=JSON.stringify({platforms:[{name:'Sample',platform:'GalconGarden',enabled:true,
      enableControl:manual,address:'C2:01:02:03:04:05',addressType:'random',programDraft}]})
    fs.writeFileSync(file,config,{mode:0o600})
    const calls=[]
    const readerOptions={allowed:()=>true,
      launch(p,m){
        assert.equal(p,file)
        calls.push(m.action)
        return {done:Promise.resolve('catalog:0:-:-'),cancel(){}}
      },
      probe(){calls.push('radio');throw Error()}
    }
    const {openLocalProfile}=require(path.join(plugin,'homebridge-ui/rain/profile.cjs'))
    const {rainSetup}=require(path.join(plugin,'homebridge-ui/rain/session.cjs'))
    const make=()=>rainSetup(file,host=>openLocalProfile(host,readerOptions))
    const inspect={action:'inspect'}
    const a=make()
    const first=await a.run(inspect)
    assert.equal(first.state,'new')
    assert.equal((await a.run({action:'cancel'})).state,'cancelled')
    assert(!fs.existsSync(path.join(base,'.galcon-rain')))
    a.close()
    const b=make()
    const {state,visit}=await b.run(inspect)
    assert.equal(state,'new')
    const link={action:'link',visit,firstUse:true,linkHistory:true}
    assert.deepEqual(await b.run(link),{state:'created'})
    assert.deepEqual(await b.run(link),{state:'blocked'})
    b.close()
    const folder=path.join(base,'.galcon-rain')
    const record=path.join(folder,fs.readdirSync(folder).find(k=>/^rain-[a-f0-9]{64}$/.test(k)),'head')
    const before=fs.readFileSync(record)
    const owner=fs.readFileSync(path.join(folder,'rain-owner'))
    const summary={ending:'04:05',mode,zone:'UTC',manual}
    const c=make()
    assert.deepEqual(await c.run(inspect),{state:'linked',...summary})
    c.close()
    const ctx={file,signal:new AbortController().signal}
    const open=await openLocalProfile(ctx,readerOptions)
    assert.deepEqual(open,{state:'linked',summary})
    assert.equal(open.review,undefined)
    const reopened=await openLocalProfile({file,signal:new AbortController().signal},readerOptions)
    assert.deepEqual(reopened,open)
    assert.equal(reopened.review,undefined)
    assert.deepEqual(fs.readFileSync(record),before)
    assert.deepEqual(fs.readFileSync(path.join(folder,'rain-owner')),owner)
    assert.equal(fs.readFileSync(file,'utf8'),config)
    assert.deepEqual(calls,Array(5).fill(manual?'view_catalog':'catalog'))
  })
}
