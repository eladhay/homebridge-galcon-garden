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
  state.reader=readerOptions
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

const {rainSetup}=require('../homebridge-ui/rain/session.cjs')
const inspect={action:'inspect'}
const blocked={state:'blocked'}
function createSession(t,s){
 const page=rainSetup(s.file,args=>openLocalProfile(args,s.reader))
 t.after(()=>page.close())
 return page
}
function snapshot(folder){
 return fs.readdirSync(folder).sort().map(n=>{
  const p=join(folder,n),v=fs.lstatSync(p,{bigint:true})
  return [n,v.dev,v.ino,v.ctimeNs,v.size,v.mode,v.isDirectory()?snapshot(p):
    v.isSymbolicLink()?fs.readlinkSync(p):fs.readFileSync(p)]
 })
}
function plan(s,mode,manual=false){
 s.block.enableControl=manual
 if(mode==='cyclic'){
   s.draft.mode=mode
   s.draft.plan={first:'2027-01-01',at:'07:00',unit:'days',every:3}
 }
 s.save()
}
function noContact(s){assert.ok(s.calls.every(k=>['catalog','view_catalog'].includes(k)))}
for(const mode of ['weekly','cyclic'])for(const manual of [false,true]){
 const label=mode+(manual?' manual':' status')
 const summary={ending:'04:05',zone:'UTC',mode,manual}
 for(const kind of ['empty','partial','existing','link','extra','wrong-head','root-only','mode','hard-link','catalog-edit','missing-head','directory','huge']){
  test(label+' existing history '+kind,async t=>{
    const s=base(t)
    plan(s,mode,manual)
    await s.enroll()
    const page=createSession(t,s)
    const head=s.head(),p=join(head,'..','pending')
    const expected=['empty','partial','existing'].includes(kind)
    if(kind==='link')fs.symlinkSync(head,p)
    else if(kind==='directory')fs.mkdirSync(p,{mode:0o700})
    else if(kind==='hard-link')fs.linkSync(head,p)
    else if(kind==='root-only')fs.renameSync(join(s.dir,own),join(s.dir,'moved'))
    else {
     const b=kind==='empty'?'':kind==='existing'?fs.readFileSync(head):kind==='huge'?'D'.repeat(4097):'private incomplete check'
     fs.writeFileSync(p,b,{mode:0o600})
     if(kind==='wrong-head')fs.writeFileSync(head,'unconfirmed')
     if(kind==='mode')fs.chmodSync(p,0o644)
     if(kind==='extra')fs.writeFileSync(join(head,'..','extra'),'extra',{mode:0o600})
     if(kind==='missing-head')fs.unlinkSync(head)
     if(kind==='catalog-edit')s.catalog='catalog:1:weekly:weekly-14'
    }
    const before=snapshot(s.root)
    const res=await page.run(inspect)
    assert.deepEqual(res,expected?{state:'pending',...summary}:blocked)
    assert.equal(Object.hasOwn(res,'visit'),false)
    assert.doesNotMatch(JSON.stringify(res),/C2:|config\.json|[a-f0-9]{16}|rain-|private|Sample/)
    assert.deepEqual(await page.run({action:'link',visit:'f'.repeat(32),...allow}),blocked)
    await assert.rejects(s.open(),/unavailable/i)
    const advice=s.advice()
    try{assert.deepEqual(await advice.run({action:'review'}),blocked)}finally{advice.close()}
    assert.deepEqual(snapshot(s.root),before)
    // Simulate a move between requests, in this disposable profile only.
    fs.renameSync(s.dir,s.dir+'-elsewhere')
    s.catalog='catalog:0:-:-'
    assert.deepEqual(await page.run(inspect),blocked)
    assert.ok(!fs.existsSync(s.dir))
    noContact(s)
  })
 }
 test(label+' decline prior choice when record appears',async t=>{
   const s=base(t)
   plan(s,mode,manual)
   const page=createSession(t,s)
   const first=await page.run(inspect)
   assert.equal(first.state,'new')
   await s.enroll()
   fs.writeFileSync(join(s.head(),'..','pending'),'',{mode:0o600})
   const before=snapshot(s.root)
   assert.deepEqual(await page.run(inspect),{state:'pending',...summary})
   assert.deepEqual(await page.run({action:'link',visit:first.visit,...allow}),blocked)
   assert.deepEqual(snapshot(s.root),before)
   noContact(s)
 })
 test(label+' linked and pending states never expose first-use rights',async t=>{
   const s=base(t)
   plan(s,mode,manual)
   await s.enroll()
   const page=createSession(t,s)
   assert.deepEqual(await page.run(inspect),{state:'linked',...summary})
   const pending=join(s.head(),'..','pending')
   fs.writeFileSync(pending,'partial',{mode:0o600})
   assert.deepEqual(await page.run(inspect),{state:'pending',...summary})
   assert.deepEqual(await page.run({action:'cancel'}),{state:'cancelled'})
   assert.deepEqual(await page.run(inspect),{state:'pending',...summary})
   assert.equal(fs.readFileSync(pending,'utf8'),'partial')
   noContact(s)
 })
}

for(const mode of ['weekly','cyclic']){
 for(const stage of ['before-confirmation','during-flush']){
  for (const partial of [true,false]){
   test(mode+' history moved away '+stage+' partial '+partial,async t=>{
    const s=base(t)
    plan(s,mode)
    const page=createSession(t,s)
    const visit=await page.run(inspect)
    assert.equal(visit.state,'new')
    const other=await s.open()
    let kept
    const changed=()=>{
      assert.deepEqual(other.enroll(other.summary,allow),{state:'linked'})
      if(partial)fs.writeFileSync(join(s.head(),'..','pending'),'unfinished',{mode:0o600})
      fs.renameSync(s.dir,s.dir+'-held')
      kept=snapshot(s.root)
    }
    if(stage==='before-confirmation')changed()
    else{
      const original=fs.fsyncSync
      let nested=false
      t.mock.method(fs,'fsyncSync',fd=>{
       original(fd)
       if(!nested){
        nested=true
        changed()
       }
      })
    }
    const result=await page.run({action:'link',visit:visit.visit,...allow})
    assert.ok(kept)
    assert.deepEqual(result,blocked)
    assert.deepEqual(snapshot(s.root),kept)
    assert.ok(!fs.existsSync(s.dir))
    assert.deepEqual(await page.run(inspect),blocked)
    noContact(s)
   })
  }
 }
 for(const kind of ['linked','pending','unreadable']){
  test(mode+' advice encounters '+kind+' before first history inspection',async t=>{
   const s=base(t)
   plan(s,mode)
   const page=createSession(t,s)
   const advice=savedAdvice(s.file,s.reader,page.remember)
   t.after(()=>advice.close())
   await s.enroll()
   if(kind==='pending')fs.writeFileSync(join(s.head(),'..','pending'),'unfinished',{mode:0o600})
   if(kind==='unreadable')fs.chmodSync(s.owner,0o644)
   const res=await advice.run({action:'review'})
   assert.equal(res.state,kind==='linked'?'ready':'blocked')
   advice.cancel()
   fs.renameSync(s.dir,s.dir+'-held')
   assert.deepEqual(await page.run(inspect),blocked)
   assert.ok(!fs.existsSync(s.dir))
   noContact(s)
  })
 }
 test(mode+' first-use ticket is invalidated by a later notice even with no folder activity',async t=>{
   const s=base(t)
   plan(s,mode)
   const page=createSession(t,s)
   const visit=await page.run(inspect)
   assert.equal(visit.state,'new')
   if(page.remember)page.remember()
   assert.deepEqual(await page.run({action:'link',visit:visit.visit,...allow}),blocked)
   assert.ok(!fs.existsSync(s.dir))
   noContact(s)
 })
}

for(const mode of ['weekly','cyclic']){
 for(const operation of ['cancel','supersede','first','advice']){
  test(mode+' first-use rights after parent change and '+operation,async t=>{
    const s=base(t)
    plan(s,mode)
    const page=createSession(t,s)
    if(operation==='advice'){
      const advice=savedAdvice(s.file,s.reader,page.remember)
      try{assert.deepEqual(await advice.run({action:'review'}),blocked)}finally{advice.close()}
    }else if(operation!=='first'){
      assert.equal((await page.run(inspect)).state,'new')
    }
    await s.enroll()
    fs.writeFileSync(join(s.head(),'..','pending'),'incomplete',{mode:0o600})
    fs.renameSync(s.dir,s.dir+'-archive')
    const kept=snapshot(s.root)
    if(operation==='cancel')assert.deepEqual(await page.run({action:'cancel'}),{state:'cancelled'})
    assert.deepEqual(await page.run(inspect),blocked)
    assert.deepEqual(await page.run(inspect),blocked)
    assert.deepEqual(snapshot(s.root),kept)
    assert(!fs.existsSync(s.dir))
    noContact(s)
  })
 }
 test(mode+' an unchanged parent permits a new decision after cancellation',async t=>{
   const s=base(t)
   plan(s,mode)
   const page=createSession(t,s)
   const first=await page.run(inspect)
   assert.equal(first.state,'new')
   await page.run({action:'cancel'})
   const next=await page.run(inspect)
   assert.equal(next.state,'new')
   assert.notEqual(next.visit,first.visit)
   assert.deepEqual(await page.run({action:'link',visit:next.visit,...allow}),{state:'created'})
   assert.equal((await page.run(inspect)).state,'linked')
   noContact(s)
 })
 test(mode+' reading existing history survives an unrelated sibling change',async t=>{
   const s=base(t)
   plan(s,mode)
   await s.enroll()
   const page=createSession(t,s)
   fs.writeFileSync(join(s.root,'ordinary-change'),'sample',{mode:0o600})
   assert.equal((await page.run(inspect)).state,'linked')
   noContact(s)
 })
}
