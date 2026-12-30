'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const {join}=require('node:path')
const {tmpdir}=require('node:os')
const {openLocalProfile}=require('../homebridge-ui/rain/profile.cjs')
const {savedAdvice}=require('../homebridge-ui/rain/advice.cjs')
const from=Date.UTC(2027,0,1,6), hour=3600000
const allow={firstUse:true,linkHistory:true}
const consent={checkTimer:true,shareArea:true}
const own='rain-owner'
function base(t){
  let at=from-60000,tick=1000
  t.mock.method(Date,'now',()=>at)
  t.mock.method(performance,'now',()=>tick)
  function advance(n,elapsed=n){at+=n;tick+=elapsed}
  const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'garden-profile-')))
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}))
  const file=join(root,'config.json'),dir=join(root,'.galcon-rain'),owner=join(dir,own)
  const draft={version:1,zone:'UTC',mode:'weekly',minutes:9,
    plan:{days:[0,2,5],starts:[null,null,'07:00',null]},rain:{enabled:true,minimum:2,chance:60}}
  const block={platform:'GalconGarden',name:'Sample',enabled:true,enableControl:false,
    address:'C2:01:02:03:04:05',addressType:'random'}
  function save(){
    fs.writeFileSync(file,JSON.stringify({platforms:[{...block,programDraft:JSON.stringify(draft)}]}),{mode:0o600})
  }
  save()
  const abort=new AbortController(),calls=[]
  const state={draft,block,calls,abort,dir,root,owner,advance,save,file,
    head:()=>join(dir,fs.readdirSync(dir).find(n=>n.startsWith('rain-')&&n!==own),'head')}
  const host={file,signal:abort.signal}
  t.mock.method(globalThis,'fetch',async()=>{calls.push('forecast');throw Error('Unexpected forecast')})
  const readerOptions={allowed:()=>true,launch:(path,msg)=>{
    assert.equal(path,file)
    assert.equal(msg.action,block.enableControl?'view_catalog':'catalog')
    calls.push(msg.action)
    return {done:Promise.resolve(state.catalog??'catalog:0:-:-'),cancel(){}}
  },probe:async(peer,signal,kind)=>{
    calls.push(kind)
    advance(2600)
    if(state.onProbe)state.onProbe()
    if(state.override)return state.override
    return draft.mode==='weekly'?'Garden Weekly estimate | Sun Tue Fri | Start 3 | 07:00 | 9 min':
      {days:3,delay:0,at:'07:00',minutes:9}
  }}
  state.advice=()=>savedAdvice(file,readerOptions)
  state.open=()=>openLocalProfile(host,readerOptions)
  state.review=async()=>{
    const api=state.advice()
    abort.signal.addEventListener('abort',()=>api.close(),{once:true})
    t.after(()=>api.close())
    const ready=await api.run(reviewPlan)
    assert.equal(ready.state,'ready')
    return {api,visit:ready.visit}
  }
  state.enroll=async()=>{
    const screen=await state.open()
    assert.equal(screen.state,'new')
    assert.deepEqual(screen.enroll(screen.summary,allow),{state:'linked'})
  }
  return state
}
test('first use needs its own fresh decision, does not read Bluetooth or share an area',async t=>{
  const s=base(t)
  for(const choice of [undefined,consent,{firstUse:true},{linkHistory:true},{...allow,key:'override'}]){
    const p=await s.open()
    assert.equal(p.state,'new')
    assert.equal(p.enroll(p.summary,choice).state,'blocked')
    assert.equal(p.enroll(p.summary,allow).state,'blocked')
  }
  const p=await s.open()
  assert.equal(p.enroll({...p.summary},allow).state,'blocked')
  assert.deepEqual(fs.readdirSync(s.root),['config.json'])
  assert.ok(s.calls.every(c=>c==='catalog'))
  const stale=await s.open()
  s.advance(301000)
  assert.equal(stale.enroll(stale.summary,allow).state,'blocked')
  assert.equal(fs.existsSync(s.dir),false)
})
test('a refused directory flush leaves first use available for a fresh decision',async t=>{
  const s=base(t),p=await s.open()
  const contents=fs.readFileSync(s.file)
  let attempts=0,folder
  const flush=t.mock.method(fs,'fsyncSync',fd=>{
    attempts++
    folder=fs.fstatSync(fd).ino
    throw Object.assign(Error('Flush refused'),{code:'ERR_ACCESS_DENIED'})
  })
  assert.deepEqual(p.enroll(p.summary,allow),{state:'blocked'})
  assert.equal(attempts,1)
  assert.equal(folder,fs.statSync(s.root).ino)
  assert.deepEqual(fs.readdirSync(s.root),['config.json'])
  assert.deepEqual(fs.readFileSync(s.file),contents)
  flush.mock.restore()
  assert.deepEqual(p.enroll(p.summary,allow),{state:'blocked'})
  await s.enroll()
  assert.equal((await s.open()).state,'linked')
  assert.ok(s.calls.every(c=>c==='catalog'))
})
test('a changed plan during the initial flush stops setup before creation',async t=>{
  const s=base(t),p=await s.open()
  const flush=fs.fsyncSync
  t.mock.method(fs,'fsyncSync',fd=>{
    flush(fd)
    s.draft.minutes++
    s.save()
  },{times:1})
  assert.deepEqual(p.enroll(p.summary,allow),{state:'blocked'})
  assert.equal(s.draft.minutes,10)
  assert.deepEqual(fs.readdirSync(s.root),['config.json'])
  assert.deepEqual(s.calls,['catalog'])
})
test('a failure flushing the new entry still preserves the incomplete profile',async t=>{
  const s=base(t),p=await s.open()
  const flush=fs.fsyncSync,attempts=[]
  t.mock.method(fs,'fsyncSync',fd=>{
    attempts.push([fs.fstatSync(fd).ino,fs.existsSync(s.dir)])
    if(attempts.length===2)throw Error('Storage error')
    flush(fd)
  })
  assert.deepEqual(p.enroll(p.summary,allow),{state:'blocked'})
  const parent=fs.statSync(s.root).ino
  assert.deepEqual(attempts,[[parent,false],[parent,true]])
  assert.deepEqual(fs.readdirSync(s.dir),[])
  await assert.rejects(s.open(),/unavailable/i)
  assert.deepEqual(fs.readdirSync(s.dir),[])
  assert.ok(s.calls.every(c=>c==='catalog'))
})
test('one private link survives reopening and switching access, never stores timer or area in plaintext',async t=>{
  const s=base(t)
  const a=await s.open(),b=await s.open()
  assert.equal(a.summary.ending,'04:05')
  assert.equal(a.enroll(a.summary,allow).state,'linked')
  assert.equal(b.enroll(b.summary,allow).state,'blocked')
  const original=fs.readFileSync(s.owner),baseline=fs.readFileSync(s.head())
  assert.equal(fs.statSync(s.dir).mode&0o777,0o700)
  for(const p of [s.owner,s.head()]){
    assert.equal(fs.statSync(p).mode&0o777,0o600)
    assert.doesNotMatch(fs.readFileSync(p).toString(),/Sample|UTC|07:00|C2:01|12\.34|45\.67/)
  }
  s.block.enableControl=true;s.save()
  const profile=await s.open()
  assert.equal(profile.state,'linked')
  assert.ok(!profile.enroll)
  assert.equal(profile.review,undefined)
  const {api,visit}=await s.review()
  const {state,match}=await api.run(agreeRead(visit))
  assert.equal(state,'matched')
  assert.deepEqual(await api.run(recheck(match)),{state:'current'})
  assert.deepEqual(await api.run(recheck(match)),denied)
  assert.deepEqual(s.calls,['catalog','catalog','view_catalog','view_catalog','program-status'])
  assert.deepEqual(fs.readFileSync(s.owner),original)
  assert.deepEqual(fs.readFileSync(s.head()),baseline)
})
test('a changed saved plan needs a new visit but keeps the same timer history',async t=>{
  const s=base(t)
  await s.enroll()
  const owner=fs.readFileSync(s.owner),review=await s.review()
  Object.assign(s.draft,{mode:'cyclic',plan:{every:3,unit:'days',at:'07:00',first:'2027-01-01'}})
  s.save()
  assert.deepEqual(await review.api.run(agreeRead(review.visit)),denied)
  assert.deepEqual(await review.api.run(reviewPlan),denied)
  const next=await s.review()
  const {state,match}=await next.api.run(agreeRead(next.visit))
  assert.equal(state,'matched')
  assert.deepEqual(await next.api.run(recheck(match)),{state:'current'})
  assert.deepEqual(fs.readFileSync(s.owner),owner)
  assert.deepEqual(s.calls,['catalog','catalog','catalog','program-status'])
})
for(const [why,change] of [
  ['new address',s=>{s.block.address='C2:01:02:03:04:06';s.save()}],
  ['different address type',s=>{s.block.addressType='public';s.save()}],
  ['rain disabled',s=>{s.draft.rain.enabled=false;s.save()}],
  ['interrupted setup',s=>fs.unlinkSync(s.owner)],
  ['incomplete history',s=>fs.unlinkSync(s.head())],
  ['damaged history',s=>fs.truncateSync(s.head(),4)],
  ['pending reservation',s=>fs.writeFileSync(join(s.head(),'..','pending'),'')],
  ['damaged link',s=>fs.truncateSync(s.owner,8)],
  ['linked file',s=>fs.linkSync(s.owner,s.file+'.copy')],
  ['public folder',s=>fs.chmodSync(s.dir,0o755)],
  ['readable marker',s=>fs.chmodSync(s.owner,0o644)],
  ['unexpected entry',s=>fs.writeFileSync(join(s.dir,'old'),'')],
  ['active schedule change',s=>fs.mkdirSync(join(s.root,'.galcon-program'),0o700)],
  ['lost session',s=>s.abort.abort()]
]){
  test(why+' blocks an existing visit and cannot start a fresh history',async t=>{
    const s=base(t)
    await s.enroll()
    const {api,visit}=await s.review()
    change(s)
    assert.deepEqual(await api.run(agreeRead(visit)),denied)
    await assert.rejects(s.open(),/unavailable/i)
    assert.ok(s.calls.every(c=>c==='catalog'))
  })
}
test('losing the catalog after the timer read vetoes sharing',async t=>{
  const s=base(t)
  await s.enroll()
  const {api,visit}=await s.review()
  s.onProbe=()=>fs.mkdirSync(join(s.root,'.galcon-program'),0o700)
  assert.deepEqual(await api.run(agreeRead(visit)),denied)
  assert.deepEqual(s.calls,['catalog','catalog','program-status'])
})
test('a linked review requires fresh decisions every time',async t=>{
  const s=base(t)
  await s.enroll()
  for(const choice of [allow,{},consent,{shareArea:true}]){
    const {api,visit}=await s.review()
    assert.deepEqual(await api.run({action:'compare',visit,...choice}),denied)
    assert.deepEqual(await api.run(agreeRead(visit)),denied)
  }
  assert.ok(s.calls.every(c=>c==='catalog'))
})

const reviewPlan={action:'review'},stopAdvice={action:'cancel'}
const agreeRead=visit=>({action:'compare',visit,checkTimer:true})
const recheck=match=>({action:'recheck',match})
const denied={state:'blocked'}

for(const manual of [false,true])test('saved advice checks one '+(manual?'Cyclic':'Weekly')+' program and consumes the match once',async t=>{
  const s=base(t)
  if(manual){
    s.draft.mode='cyclic'
    s.draft.plan={first:'2027-01-01',unit:'days',every:3,at:'07:00'}
    s.block.enableControl=true
    s.save()
  }
  const api=s.advice()
  assert.deepEqual(await api.run(reviewPlan),denied)
  assert(!fs.existsSync(s.dir))
  await s.enroll()
  s.calls.length=0
  const old=[s.file,s.owner,s.head()].map(p=>fs.readFileSync(p))
  const {visit,...details}=await api.run(reviewPlan)
  assert.match(visit,/^[0-9a-f]{32}$/)
  assert.deepEqual(details,{state:'ready',ending:'04:05',manual,minutes:9,zone:'UTC',
    chance:60,minimum:2,mode:s.draft.mode,plan:s.draft.plan,slot:from+hour})
  assert.throws(()=>{details.plan[manual?'at':'starts']=null},TypeError)
  if(!manual)assert.throws(()=>{details.plan.days[0]=3},TypeError)
  const catalog=manual?'view_catalog':'catalog'
  assert.deepEqual(s.calls,[catalog])
  const {state,match}=await api.run(agreeRead(visit))
  assert.equal(state,'matched')
  assert.notEqual(visit,match)
  assert.deepEqual(await api.run(recheck(match)),{state:'current'})
  assert.deepEqual(await api.run(recheck(match)),denied)
  assert.deepEqual(await api.run(agreeRead(visit)),denied)
  assert.deepEqual(s.calls,[catalog,'program-status'])
  assert.deepEqual([s.file,s.owner,s.head()].map(p=>fs.readFileSync(p)),old)
  api.close()
})

test('a saved review is local, expires and never accepts extra data or reused decisions',async t=>{
  const s=base(t)
  await s.enroll()
  const api=s.advice()
  for(const invalid of [{shareArea:true},{latitude:10},{checkTimer:false},{visit:'other'},{file:'x'},{hours:6}]){
    const {visit}=await api.run(reviewPlan)
    assert(visit)
    assert.deepEqual(await api.run({...agreeRead(visit),...invalid}),denied)
    assert.deepEqual(await api.run(agreeRead(visit)),denied)
  }
  const pending=await api.run(reviewPlan)
  await api.run(stopAdvice)
  assert.deepEqual(await api.run(agreeRead(pending.visit)),denied)
  const item=await api.run(reviewPlan)
  s.advance(120000)
  assert.deepEqual(await api.run(agreeRead(item.visit)),denied)
  const next=await api.run(reviewPlan)
  s.save()
  assert.deepEqual(await api.run(agreeRead(next.visit)),denied)
  assert.deepEqual(await api.run(reviewPlan),denied)
  assert(s.calls.every(c=>c==='catalog'))
  api.close()
})
for(const reason of ['late','other plan','cancel','disconnect','history','settings','pending'])test('no weather handoff after '+reason,async t=>{
  const s=base(t)
  await s.enroll()
  const api=s.advice()
  const {visit}=await api.run(reviewPlan)
  const steps={
    late:()=>s.advance(50000),
    'other plan':()=>{s.override='Garden Weekly estimate | Sun Tue Fri | Start 2 | 07:00 | 9 min'},
    cancel:()=>api.run(stopAdvice),
    disconnect:()=>api.close(),
    history:()=>fs.unlinkSync(s.head()),
    settings:()=>s.save(),
    pending:()=>fs.writeFileSync(join(s.head(),'..','pending'),'')
  }
  s.onProbe=steps[reason]
  assert.deepEqual(await api.run(agreeRead(visit)),denied)
  assert.deepEqual(await api.run(agreeRead(visit)),denied)
  assert.deepEqual(s.calls,['catalog','catalog','program-status'])
  api.close()
})
for(const reason of ['expired','changed','other match','pending','closed'])test('one last local check rejects a match when '+reason,async t=>{
  const s=base(t)
  await s.enroll()
  const api=s.advice()
  const {visit}=await api.run(reviewPlan)
  const {match}=await api.run(agreeRead(visit))
  assert(match)
  if(reason==='expired')s.advance(45000)
  if(reason==='changed')s.save()
  if(reason==='closed')api.close()
  if(reason==='pending')fs.writeFileSync(join(s.head(),'..','pending'),'')
  assert.deepEqual(await api.run(recheck(reason==='other match'?visit:match)),denied)
  assert.deepEqual(await api.run(recheck(match)),denied)
  assert.deepEqual(s.calls,['catalog','catalog','program-status'])
  api.close()
})

// Two clocks can both pass the tolerated drift while disagreeing on
// which garden day the timer's relative delay refers to.
const localMidnight=Date.UTC(2027,0,1,22)
function nearMidnight(t,mode){
  const s=base(t)
  s.advance(localMidnight-4000-(from-60000))
  s.draft.zone='Europe/Helsinki'
  if(mode==='cyclic'){
    s.draft.mode=mode
    s.draft.plan={first:'2027-01-02',unit:'days',every:3,at:'07:00'}
    s.override={days:3,delay:1,at:'07:00',minutes:9}
  }
  s.save()
  return s
}
test('local rain setup expires before writing when only elapsed time reaches garden midnight',async t=>{
  const s=nearMidnight(t,'weekly')
  const open=await s.open()
  assert.equal(open.state,'new')
  s.advance(2600,4000)
  assert.deepEqual(open.enroll(open.summary,allow),denied)
  assert(!fs.existsSync(s.dir))
})
for(const mode of ['weekly','cyclic'])for(const step of ['before','during','after','inside']){
  const scenario=step==='inside'?'accepts a match one millisecond before midnight':
    'expires when elapsed time reaches garden midnight '+step+' the read'
  test(mode+' saved rain review '+scenario,async t=>{
    const s=nearMidnight(t,mode)
    await s.enroll()
    const {api,visit}=await s.review()
    if(step==='before')s.advance(2600,4000)
    if(step==='during')s.onProbe=()=>s.advance(0,1400)
    const result=await api.run(agreeRead(visit))
    if(step==='before'||step==='during'){
      assert.deepEqual(result,denied)
      assert.deepEqual(await api.run(agreeRead(visit)),denied)
    }else{
      assert.equal(result.state,'matched')
      s.advance(0,step==='after'?1400:1399)
      assert.deepEqual(await api.run(recheck(result.match)),step==='after'?denied:{state:'current'})
      assert.deepEqual(await api.run(recheck(result.match)),denied)
    }
    assert.deepEqual(s.calls,step==='before'?['catalog','catalog']:['catalog','catalog','program-status'])
  })
}

test('a saved match survives UTC midnight when the garden day stays the same',async t=>{
  const s=base(t)
  s.advance(Date.UTC(2027,0,2)-1400-(from-60000))
  s.draft.zone='Europe/Helsinki'
  s.draft.mode='cyclic'
  s.draft.plan={first:'2027-01-02',unit:'days',every:3,at:'07:00'}
  s.save()
  await s.enroll()
  const {api,visit}=await s.review()
  const result=await api.run(agreeRead(visit))
  assert.equal(result.state,'matched')
  assert.deepEqual(await api.run(recheck(result.match)),{state:'current'})
  assert.deepEqual(s.calls,['catalog','catalog','program-status'])
})
