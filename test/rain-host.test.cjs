'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const {join}=require('node:path')
const {tmpdir}=require('node:os')
const {openLocalProfile}=require('../homebridge-ui/rain/profile.cjs')
const {savedAdvice}=require('../homebridge-ui/rain/advice.cjs')
const denied={state:'blocked'}
const hour=3600000, from=Date.UTC(2027,0,1,6)
const peers={address:'C2:01:02:03:04:05',addressType:'random'}
const weekly='Garden Weekly estimate | Sun Tue Fri | Start 3 | 07:00 | 9 min'
const cyclic={days:3,delay:0,at:'07:00',minutes:9}

// Exercise the settings handler through the last local recheck.
// Only the catalog and Bluetooth replies are synthetic. No area goes here.
function fixtures(t){
  const now={at:from-90000,tick:4000}
  t.mock.method(Date,'now',()=>now.at)
  t.mock.method(performance,'now',()=>now.tick)
  const network=t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected forecast')})
  t.after(()=>assert.equal(network.mock.callCount(),0))
  return mode=>fixture(t,now,mode)
}
async function fixture(t,now,mode='weekly'){
  now.at=from-90000
  now.tick=4000
  const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'rain-saved-')))
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}))
  const file=join(root,'config.json'),folder=join(root,'.galcon-rain')
  const draft={version:1,mode,zone:'UTC',minutes:9,rain:{enabled:true,minimum:2,chance:60},
    plan:mode==='weekly'?{days:[0,2,5],starts:[null,null,'07:00',null]}:
      {first:'2027-01-01',at:'07:00',unit:'days',every:3}}
  const record={name:'Sample',platform:'GalconGarden',enabled:true,enableControl:false,...peers}
  const config={platforms:[record]}
  function save(){
    fs.writeFileSync(file,JSON.stringify({ ...config,platforms:config.platforms.map(p=>({...p,
      programDraft:JSON.stringify(draft)}))}),{mode:0o600})
  }
  save()
  const state={device:mode==='weekly'?weekly:cyclic,calls:[],config,draft,file,save,record,now,
    owner:join(folder,'rain-owner'),advance(ms){now.at+=ms;now.tick+=ms}}
  const options={allowed:()=>true,launch(path,msg){
    assert.equal(path,file)
    assert.equal(msg.action,'catalog')
    return {done:Promise.resolve('catalog:0:-:-'),cancel(){}}
  },probe:async(binding,signal,kind)=>{
    state.calls.push(kind)
    assert.deepEqual(binding,peers)
    state.advance(2600)
    if(state.onProbe)state.onProbe(signal)
    return state.device
  }}
  const link=await openLocalProfile({file,signal:new AbortController().signal},options)
  assert.deepEqual(link.enroll(link.summary,{firstUse:true,linkHistory:true}),{state:'linked'})
  state.head=join(folder,fs.readdirSync(folder).find(p=>/^rain-[a-f0-9]{64}$/.test(p)),'head')
  const initial=fs.readFileSync(state.head)
  state.unchanged=()=>assert.deepEqual(fs.readFileSync(state.head),initial)
  state.open=async()=>{
    const api=savedAdvice(file,options)
    t.after(()=>api.close())
    const ready=await api.run({action:'review'})
    const read=(choice={checkTimer:true})=>api.run({action:'compare',visit:ready.visit,...choice})
    const recheck=match=>api.run({action:'recheck',match})
    return {api,ready,read,recheck}
  }
  return state
}
test('one saved-plan check returns a match without a reservation, change or history handle',async t=>{
  const setup=fixtures(t)
  for(const mode of ['weekly','cyclic']){
    const s=await setup(mode)
    const r=await s.open()
    assert.deepEqual(s.calls,[])
    assert.deepEqual(Object.keys(r.api).sort(),['cancel','close','run'])
    assert.equal(r.ready.slot,from+hour)
    const report=await r.read()
    assert.deepEqual(report,{state:'matched',match:report.match})
    assert.match(report.match,/^[a-f0-9]{32}$/)
    assert.doesNotMatch(JSON.stringify([r.ready,report]),/C2:01|Sample|config\.json|rain-owner|latitude|longitude/)
    assert.deepEqual(await r.recheck(report.match),{state:'current'})
    assert.deepEqual(await r.read(),denied)
    assert.deepEqual(s.calls,['program-status'])
    s.unchanged()
  }
})
test('a match cannot follow a different day, slot, clock, duration, mode, interval or delay',async t=>{
  const setup=fixtures(t)
  for(const device of [weekly.replace('Tue ','Wed '),weekly.replace('3 |','4 |'),
    weekly.replace('07:00','07:05'),weekly.replace('9 min','8 min'),cyclic,null]){
    const s=await setup()
    s.device=device
    assert.deepEqual(await (await s.open()).read(),denied)
    assert.deepEqual(s.calls,['program-status'])
  }
  for(const diff of [{delay:1},{days:4,delay:1},{at:'08:00'},{minutes:10}]){
    const s=await setup('cyclic')
    s.device={...cyclic,...diff}
    assert.deepEqual(await (await s.open()).read(),denied)
    assert.deepEqual(s.calls,['program-status'])
  }
})
test('config, enrollment, enabled rain policy and history all come from local storage',async t=>{
  const setup=fixtures(t)
  for(const change of [
    s=>s.record.disabled=true,s=>s.record._bridge={disabled:true},s=>s.record.plugin_map={},
    s=>s.config.platforms.push(s.record),s=>s.config.plugins=[],s=>s.record.enableControl='false',
    s=>s.config.disabledPlugins=['homebridge-galcon-garden'],s=>s.record.enabled=false,
    s=>s.draft.rain.enabled=false,s=>s.record.addressType='public',
    s=>fs.writeFileSync(s.owner,Buffer.alloc(fs.statSync(s.owner).size)),
    s=>fs.unlinkSync(s.owner),s=>fs.unlinkSync(s.head),s=>fs.chmodSync(s.file,0o622)
  ]){
    const s=await setup()
    change(s);s.save()
    assert.deepEqual((await s.open()).ready,denied)
    assert.deepEqual(s.calls,[])
  }
})
test('a review cannot be transferred or re-used, or replace its draft or link',async t=>{
  const setup=fixtures(t)
  for(const mutation of ['replaced','same-content','revoked','lookup','draft','link','aborted']){
    const s=await setup(),r=await s.open()
    assert.equal(r.ready.state,'ready')
    if(mutation==='replaced')fs.renameSync(s.file,s.file+'.moved')
    if(mutation==='same-content'){fs.renameSync(s.file,s.file+'.moved');s.save()}
    if(mutation==='revoked'){s.draft.rain.enabled=false;s.save()}
    if(mutation==='draft'){s.draft.minutes++;s.save()}
    if(mutation==='lookup')fs.unlinkSync(s.owner)
    if(mutation==='link'){s.record.addressType='public';s.save()}
    if(mutation==='aborted')r.api.close()
    assert.deepEqual(await r.read(),denied)
    assert.deepEqual(s.calls,[])
  }
  const s=await setup()
  for(const choice of [{},{shareArea:true},{checkTimer:true,shareArea:true},{checkTimer:true,programDraft:'other'}]){
    const r=await s.open()
    assert.deepEqual(await r.read(choice),denied)
    assert.deepEqual(await r.read(),denied)
  }
  const a=await s.open(),b=await s.open()
  assert.deepEqual(await b.read({visit:a.ready.visit,checkTimer:true}),denied)
  assert.deepEqual(s.calls,[])
})
test('revocation, storage changes or a long wait discard any late result',async t=>{
  const setup=fixtures(t)
  for(const step of ['onProbe','beforeRecheck']){
    for(const change of ['permission','mapping','history','session','clock','file']){
      const s=await setup(),r=await s.open()
      const disturb=()=>{
        if(change==='permission')r.api.cancel()
        if(change==='mapping')fs.unlinkSync(s.owner)
        if(change==='history')fs.writeFileSync(join(s.head,'..','pending'),'')
        if(change==='session')r.api.close()
        if(change==='clock')s.advance(step==='onProbe'?50000:45000)
        if(change==='file'){s.record.enabled=false;s.save()}
      }
      if(step==='onProbe')s.onProbe=disturb
      const result=await r.read()
      if(step==='onProbe')assert.deepEqual(result,denied)
      else{
        assert.equal(result.state,'matched')
        disturb()
        assert.deepEqual(await r.recheck(result.match),denied)
      }
      assert.deepEqual(s.calls,['program-status'])
      s.unchanged()
    }
  }
})
test('a duplicate compare retires the pending visit without a second read',async t=>{
  const s=await fixtures(t)()
  const r=await s.open(),pending=r.read()
  assert.deepEqual(await r.read(),denied)
  assert.deepEqual(await pending,denied)
  assert.deepEqual(s.calls,['program-status'])
})

test('each enrollment lookup finishes before cancellation, history and deadline checks',async t=>{
  const setup=fixtures(t)
  async function trial(at,what){
    const s=await setup(),r=await s.open()
    assert.equal(r.ready.state,'ready')
    const marker=fs.statSync(s.owner),read=fs.readSync
    let lookups=0,stage
    // Count real owner marker reads from compare through the final recheck.
    const hook=t.mock.method(fs,'readSync',(fd,...args)=>{
      const bytes=read(fd,...args)
      if(fs.fstatSync(fd).ino===marker.ino && ++lookups===at){
        stage=s.calls.length
        if(what==='clock')s.advance(120000)
        if(what==='history')fs.writeFileSync(join(s.head,'..','pending'),'')
        if(what==='permission')r.api.cancel()
      }
      return bytes
    })
    let result
    try{
      const reply=await r.read()
      result=reply.state==='matched'?await r.recheck(reply.match):reply
    }finally{hook.mock.restore()}
    if(at>0){
      assert.notEqual(stage,undefined)
      assert.deepEqual(result,denied,what+' at lookup '+at)
      assert.equal(s.calls.length,stage,what+' leaked past lookup '+at)
    }else assert.deepEqual(result,{state:'current'})
    return lookups
  }
  const count=await trial(0)
  assert.ok(count>1)
  for(const field of ['clock','history','permission']){
    for(let n=1;n<=count;n++)await trial(n,field)
  }
})
test('Cyclic compares the first local day, even when a delay or midnight changes it',async t=>{
  const setup=fixtures(t)
  for(const kind of ['later','previous','hours','midnight']){
    const s=await setup('cyclic')
    if(kind==='hours')s.draft.plan.unit='hours'
    if(kind==='previous')s.draft.plan.first='2026-12-31'
    if(kind==='later'){
      s.draft.plan.first='2027-01-02'
      s.device={...cyclic,delay:1}
    }
    if(kind==='midnight')s.now.at=Date.UTC(2026,11,31,23,59,59)
    s.save()
    const r=await s.open()
    if(kind==='hours'){
      assert.deepEqual(r.ready,denied)
      assert.deepEqual(s.calls,[])
      continue
    }
    assert.equal(r.ready.state,'ready')
    const result=await r.read()
    if(kind==='later'){
      assert.equal(result.state,'matched')
      assert.deepEqual(await r.recheck(result.match),{state:'current'})
    }else assert.deepEqual(result,denied)
    assert.deepEqual(s.calls,['program-status'])
  }
})
