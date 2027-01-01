'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {EventEmitter}=require('node:events')
const {PassThrough}=require('node:stream')
const fs=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {spawnSync}=require('node:child_process')
const {savedCheck}=require('../tools/saved-rain.cjs')
const {localReader}=require('../tools/rain-reader.cjs')
const {parseArea,cityPrompt,describe,show}=require('../tools/check-saved-rain.cjs')
const {openLocalProfile}=require('../homebridge-ui/rain/profile.cjs')
const Rain=require('../homebridge-ui/rain/rain')
const minute=60000,slot=Date.UTC(2027,0,1,7)
const peer={address:'C2:01:02:03:04:05',addressType:'random'}
const weekly='Garden Weekly estimate | Sun Tue Fri | Start 3 | 07:00 | 9 min\n'
const cyclic='Garden Cyclic estimate | 3 days | Delay 0 | 07:00 | 9 min\n'

async function fixture(t,mode='weekly',{zone='UTC',at=slot-2*3600000}={}){
  const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'saved-rain-')))
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}))
  const file=join(root,'config.json'),folder=join(root,'.galcon-rain')
  const draft={version:1,mode,zone,minutes:9,rain:{enabled:true,minimum:2,chance:60},
    plan:mode==='weekly'?{days:[0,2,5],starts:[null,null,'07:00',null]}:
      {first:'2027-01-01',at:'07:00',unit:'days',every:3}}
  const record={name:'Sample',platform:'GalconGarden',enabled:true,enableControl:false,...peer}
  const controller=new AbortController(),events=[]
  const s={file,folder,record,draft,controller,events,at,catalogDates:[],tick:4000,sky:'rain',
    reply:mode==='weekly'?weekly:cyclic,code:0,advance(n){s.at+=n;s.tick+=n},
    save(){fs.writeFileSync(file,JSON.stringify({platforms:[{...record,programDraft:JSON.stringify(draft)}]}),{mode:0o600})}}
  s.save()
  t.mock.method(Date,'now',()=>s.at)
  t.mock.method(performance,'now',()=>s.tick)
  const network=t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected forecast')})
  t.after(()=>assert.equal(network.mock.callCount(),0))
  const readerOptions={allowed:()=>true,launch(path,msg){
    events.push(msg.action)
    s.catalogDates.push(msg.date)
    assert.equal(msg.action,'catalog')
    assert.equal(path,file)
    return {done:Promise.resolve(s.catalog??'catalog:0:-:-'),cancel(){}}
  },start(cmd,args,options,permit){
    s.duringInstall?.()
    assert.equal(permit(),true)
    events.push('timer')
    s.command=args.slice(-2)
    const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,
      stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
      kill(signal){s.killed=signal;return true}})
    s.input=''
    child.stdin.on('data',data=>{s.input+=data})
    setImmediate(()=>{
      s.advance(s.readMs??2700)
      s.duringRead?.()
      if(s.reply)child.stdout.write(s.reply)
      child.emit('close',s.code,null)
    })
    return child
  }}
  const signal=controller.signal
  const link=await openLocalProfile({file,signal},readerOptions)
  assert.deepEqual(link.enroll(link.summary,{firstUse:true,linkHistory:true}),{state:'linked'})
  events.length=s.catalogDates.length=0
  const owner=join(folder,'rain-owner')
  const head=join(folder,fs.readdirSync(folder).find(p=>/^rain-[a-f0-9]{64}$/.test(p)),'head')
  const before=[file,owner,head].map(p=>fs.readFileSync(p))
  s.unchanged=()=>assert.deepEqual([file,owner,head].map(p=>fs.readFileSync(p)),before)
  s.options={file,signal,readerOptions,
    chooseArea(p){s.preview=p;events.push('city');return {latitude:51.5,longitude:-0.1}},
    confirm(p){events.push('prompt');s.proposal=p;return true},
    async wait(ms){events.push('wait');s.advance(ms);s.onWake?.()},
    async get(url,options){
      events.push('provider')
      s.request={url,options}
      s.duringFetch?.()
      const {payload}=Rain.example(s.forecastSlot??slot,s.sky)
      return Response.json({...payload,latitude:51.5,longitude:-0.1,...s.extra})
    }}
  s.run=()=>savedCheck(s.options)
  return s
}

for(const mode of ['weekly','cyclic'])test(mode+' compares once with the editor closed',async t=>{
  const s=await fixture(t,mode)
  if(mode==='cyclic')s.sky='dry'
  const result=await s.run()
  assert.equal(result.state,'advice',JSON.stringify(result))
  assert.equal(result.wet,mode==='weekly')
  assert.deepEqual(s.events,['catalog','city','prompt','wait','catalog','timer','provider'])
  assert.deepEqual(s.preview,{ending:'04:05',mode,zone:'UTC',slot,minutes:9,chance:60,minimum:2,tomorrow:false})
  assert.ok(Object.isFrozen(s.preview))
  assert.match(cityPrompt(s.preview),/Local review only/)
  assert.doesNotMatch(cityPrompt(s.preview),/51\.5|C2:|CHECK ONCE|Sample|config\.json|rain-owner/)
  assert.equal(s.proposal.due,slot-30*minute)
  assert.equal(s.proposal.area,'51.5, -0.1')
  assert.equal(s.proposal.slot,slot)
  assert.equal(s.command[1],'--program-status')
  assert.equal(s.input,JSON.stringify(peer)+'\n')
  const {url,options}=s.request
  assert.equal(url.origin,'https://api.open-meteo.com')
  assert.equal(url.searchParams.get('latitude'),'51.5')
  assert.equal(url.searchParams.get('longitude'),'-0.1')
  assert.equal(options.credentials,'omit')
  assert.equal(options.redirect,'error')
  assert.equal(options.referrerPolicy,'no-referrer')
  assert.doesNotMatch(url.href,/C2:01|Sample|UTC|2027|weekly|cyclic|config\.json/i)
  assert.doesNotMatch(describe(result)+JSON.stringify(result),/C2:|config\.json|51\.5|Sample|rain-owner/)
  assert.match(show(s.proposal),/CHECK ONCE/)
  assert.match(describe(result),/Open-Meteo/)
  s.unchanged()
})
for(const [mode,zone,start] of [
  ['weekly','America/Los_Angeles',Date.UTC(2027,0,1,15)],
  ['cyclic','Asia/Tokyo',Date.UTC(2026,11,31,22)]
])test(mode+' can request tomorrow once with a fresh comparison on the garden date',async t=>{
  // The server sees one UTC date throughout. The garden crosses New Year.
  const s=await fixture(t,mode,{zone,at:start-9*3600000})
  s.options.tomorrow=true
  s.forecastSlot=start
  const result=await s.run()
  assert.equal(result.state,'advice',JSON.stringify(result))
  assert.equal(result.wet,true)
  assert.deepEqual(s.events,['catalog','city','prompt','wait','catalog','timer','provider'])
  assert.deepEqual(s.catalogDates,['2026-12-31','2027-01-01'])
  assert.equal(s.preview.slot,start)
  assert.equal(s.proposal.due,start-30*minute)
  assert.match(cityPrompt(s.preview),/Tomorrow.*1 Jan.*07:00:00/)
  assert.match(show(s.proposal),/1 Jan.*06:30:00/)
  assert.match(show(s.proposal),/CHECK ONCE/)
  assert.doesNotMatch(s.request.url.href,/2027|2026|weekly|cyclic|Tokyo|Los_Angeles/i)
  assert.equal(s.command[1],'--program-status')
  s.unchanged()
})

for(const [why,arrange] of [
  ['still today',s=>s.at=slot-2*3600000],
  ['later than tomorrow',s=>s.at=slot-32*3600000],
  ['unrecognized choice',s=>s.options.tomorrow='yes'],
  ['another start today',s=>{s.at=slot-25*3600000;s.draft.plan.days.push(4);s.save()}],
  ['missing local time',s=>{
    s.at=Date.UTC(2027,2,14,1)
    s.draft.zone='America/New_York'
    s.draft.plan.starts[2]='02:30'
    s.save()
  }],
  ['ambiguous local time',s=>{
    s.at=Date.UTC(2027,10,7,1)
    s.draft.zone='America/New_York'
    s.draft.plan.starts[2]='01:30'
    s.save()
  }]
])test('tomorrow refuses '+why+' before asking for an area',async t=>{
  const s=await fixture(t,'weekly',{at:slot-8*3600000})
  s.options.tomorrow=true
  arrange(s)
  assert.equal((await s.run()).state,'blocked')
  assert.ok(s.events.every(e=>e==='catalog'))
})

for(const [why,arrange] of [
  ['consent crossing midnight',s=>{
    s.at=slot-7*3600000-1000
    s.options.confirm=()=>{s.advance(1000);return true}
  }],
  ['clocks straddling midnight',s=>{
    s.at=slot-7*3600000-1000
    s.options.confirm=()=>{s.tick+=1050;return true}
  }],
  ['a cancelled wait',s=>s.onWake=()=>s.controller.abort()],
  ['a replaced plan',s=>s.onWake=()=>{s.draft.minutes=8;s.save()}],
  ['a new pending save',s=>s.onWake=()=>s.catalog='catalog:1:weekly:weekly-14'],
  ['a missed minute',s=>s.onWake=()=>s.advance(minute)],
  ['a changed clock',s=>s.onWake=()=>s.at+=2500],
  ['the next day again',s=>s.onWake=()=>s.advance(86400000)]
])test('tomorrow stops before Bluetooth after '+why,async t=>{
  const s=await fixture(t,'weekly',{at:slot-8*3600000})
  s.options.tomorrow=true
  arrange(s)
  const result=await s.run()
  assert.equal(result.sent,false)
  assert.equal(s.events.includes('prompt'),why!=='consent crossing midnight'&&why!=='clocks straddling midnight')
  assert.ok(!s.events.includes('timer')&&!s.events.includes('provider'))
})

test('an overnight Cyclic check never assumes the stored first day advanced',async t=>{
  const s=await fixture(t,'cyclic',{at:slot-8*3600000})
  s.options.tomorrow=true
  s.reply=cyclic.replace('Delay 0','Delay 1')
  assert.deepEqual(await s.run(),{state:'blocked',phase:'timer',sent:false})
  assert.deepEqual(s.events,['catalog','city','prompt','wait','catalog','timer'])
  s.unchanged()
})

for(const [why,arrange] of [
  ['missing rain history',s=>fs.renameSync(s.folder,join(s.folder,'..','backup'))],
  ['outstanding receipt',s=>s.catalog='catalog:1:weekly:weekly-14'],
  ['manual access',s=>{s.record.enableControl=true;s.save()}],
  ['rain advice off',s=>{s.draft.rain.enabled=false;s.save()}],
  ['more than one start',s=>{s.draft.plan.starts[0]='04:45';s.save()}],
  ['unsupported first hour',s=>{s.at=slot-7*60*minute;s.draft.plan.starts[2]='00:30';s.save()}],
  ['too close',s=>s.at=slot-4*minute],
  ['tomorrow',s=>s.at=slot-8*3600000]
])test(why+' stops before a city is requested',async t=>{
  const s=await fixture(t)
  arrange(s)
  const result=await s.run()
  assert.equal(result.state,'blocked')
  assert.equal(result.sent,false)
  assert.ok(s.events.every(e=>e==='catalog'))
  assert.equal(s.preview,undefined)
  assert.doesNotMatch(describe(result),/51\.5|C2:|config\.json|rain-owner|Sample/)
})

for(const [why,choose,phase] of [
  ['review only',()=>null],
  ['cancel during review',s=>s.controller.abort()],
  ['expired review',s=>s.advance(minute),'review'],
  ['late start',s=>s.advance(16000),'start'],
  ['settings changed',s=>{s.draft.minutes=7;s.save()},'review'],
  ['clock change',s=>{s.at+=3000},'review'],
  ['invalid city',()=>({latitude:91,longitude:0}),'area'],
  ['too precise',()=>parseArea('51.55, -0.1'),'area']
])test(why+' never reaches the forecast consent prompt',async t=>{
  const s=await fixture(t)
  if(why==='late start')s.at=slot-5*minute-15000
  const input=s.options.chooseArea
  s.options.chooseArea=p=>{
    const area=input(p)
    const answer=choose(s)
    return answer===undefined?area:answer
  }
  const result=await s.run()
  assert.deepEqual(result,phase?{state:'blocked',phase,sent:false}:{state:'cancelled',sent:false})
  assert.deepEqual(s.events,['catalog','city'])
  assert.match(describe(result),/No forecast request sent/)
  if(why!=='settings changed')s.unchanged()
})

test('a check close to the start is immediate and honors the saved threshold',async t=>{
  const s=await fixture(t)
  s.at=slot-15*minute
  s.draft.rain.minimum=5
  s.save()
  const reply=await s.run()
  assert.deepEqual(reply,{state:'advice',wet:false,mm:3.2,peak:80,sent:true})
  assert.equal(s.events.includes('wait'),false)
})

for(const [why,arrange] of [
  ['explicit refusal',s=>s.options.confirm=()=>false],
  ['unrecognized approval',s=>s.options.confirm=()=>'yes'],
  ['expired approval',s=>s.options.confirm=()=>{s.advance(minute);return true}],
  ['aborted',s=>s.controller.abort()],
  ['terminal closed',s=>s.onWake=()=>s.controller.abort()],
  ['plan replaced',s=>s.onWake=()=>{s.draft.minutes=10;s.save()}],
  ['same plan copied back',s=>s.onWake=()=>{fs.renameSync(s.file,s.file+'.old');s.save()}],
  ['new catalog',s=>s.onWake=()=>fs.mkdirSync(join(s.folder,'..','.galcon-program'),{mode:0o700})],
  ['new owner marker',s=>s.onWake=()=>{const p=join(s.folder,'rain-owner')
    fs.renameSync(p,p+'.old');fs.copyFileSync(p+'.old',p);fs.unlinkSync(p+'.old')}],
  ['clock jump',s=>s.onWake=()=>s.at+=3000],
  ['missed minute',s=>s.onWake=()=>s.advance(minute)],
  ['too late for the required samples',s=>s.onWake=()=>s.advance(59000)],
  ['less than 2.6 seconds to compare',s=>s.duringInstall=()=>s.advance(47400)],
  ['expired reader during verification',s=>s.duringInstall=()=>s.advance(50000)],
  ['slow installed file check',s=>s.duringInstall=()=>s.advance(52400)],
  ['cancel during installed file check',s=>s.duringInstall=()=>s.controller.abort()],
  ['peer changed during installed file check',s=>s.duringInstall=()=>{
    s.record.address='C2:01:02:03:04:06';s.save()
  }],
  ['early wake',s=>s.options.wait=async()=>{}]
])test(why+' prevents all radio and provider activity',async t=>{
  const s=await fixture(t)
  arrange(s)
  const reply=await s.run()
  assert.ok(['blocked','cancelled'].includes(reply.state))
  assert.equal(reply.sent,false)
  assert.equal(s.events.includes('timer'),false)
  assert.equal(s.events.includes('provider'),false)
})

for(const [why,arrange,expected='blocked'] of [
  ['possible existing pause',s=>{s.code=77;s.reply=''},'possible-pause'],
  ['a Cyclic counter without a verified start',s=>s.reply='Garden Cyclic counter | 3\n'],
  ['wrong stored schedule',s=>s.reply=weekly.replace('9 min','8 min')],
  ['connection lost',s=>{s.code=76;s.reply=''},'no-link'],
  ['reader busy',s=>{s.code=75;s.reply=''},'reader-busy'],
  ['connection failure with output',s=>{s.code=76}],
  ['busy with output',s=>{s.code=75}],
  ['late reply',s=>s.readMs=50000],
  ['interrupted read',s=>s.duringRead=()=>s.controller.abort(),'cancelled'],
  ['saved config changed',s=>s.duringRead=()=>{s.record.enabled=false;s.save()}]
])test(why+' stops after one status comparison',async t=>{
  const s=await fixture(t)
  arrange(s)
  assert.deepEqual((await s.run()).state,expected)
  assert.deepEqual(s.events.slice(5),['timer'])
})

for(const [why,arrange] of [
  ['unavailable',s=>s.options.get=async()=>{s.events.push('provider');throw Error('private')}],
  ['wrong area',s=>s.extra={latitude:0}],
  ['invalid units',s=>s.extra={hourly_units:{}}],
  ['slow',s=>s.duringFetch=()=>s.advance(8000)],
  ['revoked',s=>s.duringFetch=()=>{s.record.enabled=false;s.save()}],
  ['cancelled',s=>s.duringFetch=()=>s.controller.abort()]
])test(why+' forecast cannot produce advice or a second dispatch',async t=>{
  const s=await fixture(t)
  arrange(s)
  const result=await s.run()
  assert.ok(['blocked','cancelled'].includes(result.state))
  assert.equal(result.sent,true)
  assert.deepEqual(s.events.slice(5),['timer','provider'])
  assert.doesNotMatch(describe(result),/private|No forecast request sent/)
})

for(const [mode,change] of [['cyclic',{every:4}],['cyclic',{every:6}],
  ['cyclic',{at:'07:05'}],['cyclic',{first:'2026-12-29'}],['cyclic',null],['weekly',null]]){
  test(mode+' '+JSON.stringify(change)+' cannot be compared and must stop before consent',async t=>{
    const s=await fixture(t,mode)
    if(change)Object.assign(s.draft.plan,change)
    else s.draft.minutes=60
    s.save()
    assert.equal((await s.run()).sent,false)
    assert.deepEqual(s.events,['catalog'])
  })
}

test('the provider gets its own eight seconds after the final installation check',async t=>{
  const s=await fixture(t)
  const original=AbortSignal.timeout.bind(AbortSignal)
  const timers=[]
  t.mock.method(AbortSignal,'timeout',ms=>{
    if(ms===8000)timers.push(s.at)
    return original(ms)
  })
  let verified
  s.options.readerOptions.verify=()=>{s.advance(8200);verified=s.at}
  s.duringFetch=()=>s.advance(50)
  assert.equal((await s.run()).state,'advice')
  assert.ok(verified)
  assert.deepEqual(timers,[verified])
  assert.equal(s.events.filter(e=>e==='provider').length,1)
})

for(const ms of [45001,53000])test('a final scan of '+ms+' ms expires the timer match before any request',async t=>{
  const s=await fixture(t)
  s.options.readerOptions.verify=()=>s.advance(ms)
  const res=await s.run()
  assert.equal(res.state,'blocked')
  assert.equal(res.sent,false)
  assert.ok(s.events.includes('timer')&&!s.events.includes('provider'))
  s.unchanged()
})

test('a package change after a matching read stops the forecast before dispatch',async t=>{
  const s=await fixture(t)
  let changed=false
  s.duringRead=()=>{changed=true}
  s.options.readerOptions.verify=()=>{if(changed)throw Error('replaced')}
  const res=await s.run()
  assert.equal(res.state,'blocked')
  assert.equal(res.sent,false)
  assert.ok(s.events.includes('timer')&&!s.events.includes('provider'))
  s.unchanged()
})

test('console accepts only an approximate area, interactive review and fixed reader operations',()=>{
  assert.deepEqual(parseArea('51.5, -0.1'),{latitude:51.5,longitude:-0.1})
  assert.throws(()=>parseArea('51.51, -0.12'))
  const cli=join(__dirname,'..','tools','check-saved-rain.cjs')
  for(const args of [[],['--saved-once','test'],['--tomorrow-once','test'],['--save'],
    ['--saved-once','test','51.5,-0.1'],['--tomorrow-once','test','51.5,-0.1']]){
    const reply=spawnSync(process.execPath,[cli,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']})
    assert.equal(reply.status,args.length?1:0)
    assert.equal(reply.signal,null)
    assert.equal(reply.stderr,'')
    assert.match(reply.stdout,/ordinary Linux user/)
  }
  const reader=localReader('none','none',new AbortController().signal)
  for(const action of ['capture','open','recover','check_first','view_catalog']){
    assert.throws(()=>reader.launch('none',{action}))
  }
  assert.throws(()=>reader.start('other',['--save']))
})

// Read-only checks of the stored program and control field. These text
// fixtures are paired with the packet-level tests in test_rain_fields.py.
const {verifyRainPlan}=require('../tools/saved-rain.cjs')
async function rainReview(t,mode='weekly'){
  const s=await fixture(t,mode)
  const reader=s.options.readerOptions
  reader.verify=()=>true
  const first=s.reply
  const original=reader.start
  let count=0
  reader.start=(cmd,args,options,permit)=>{
    assert.equal(args.at(-1),'--rain-plan-status')
    s.reply='Rain fields clear | '+first
    s.visit?.(++count)
    return original(cmd,args,options,permit)
  }
  s.count=what=>s.events.filter(e=>e===what).length
  s.review=()=>verifyRainPlan(s.options)
  return s
}

for(const mode of ['weekly','cyclic'])test(mode+' reads twice more after one wet forecast without changing history',async t=>{
  const s=await rainReview(t,mode)
  const result=await s.review()
  assert.equal(result.state,'reviewed')
  assert.equal(s.proposal.due,slot-90*minute)
  assert.equal(result.slot,slot)
  assert.equal(result.following,slot+(mode==='weekly'?2:3)*86400000)
  assert.equal(result.comparisons,3)
  assert.match(show(s.proposal),/Type REVIEW ONCE/)
  assert.match(describe(result),/Watering is unchanged/)
  assert.doesNotMatch(describe(result),/C2:|51\.5|config\.json|rain-owner/)
  assert.equal(s.count('provider'),1)
  assert.equal(s.count('timer'),3)
  s.unchanged()
})
test('dry review is finished after one weather request',async t=>{
  const s=await rainReview(t)
  s.sky='dry'
  assert.equal((await s.review()).wet,false)
  assert.equal(s.count('provider'),1)
  assert.equal(s.count('timer'),1)
  s.unchanged()
})
for(const mode of ['weekly','cyclic'])for(const n of [1,2,3]){
  for(const [code,state,notice] of [[76,'no-link',/could not confirm a Bluetooth connection/],[75,'reader-busy',/timer reader is busy or unavailable/i]]){
    test(mode+' '+state+' at comparison '+n+' ends only that review',async t=>{
      const s=await rainReview(t,mode)
      s.visit=i=>{if(i===n){s.reply='';s.code=code}}
      const result=await s.review()
      assert.deepEqual(result,{state,sent:n>1})
      const text=describe(result)
      assert.match(text,notice)
      assert.match(text,n>1?/may already have left/:/No forecast request sent/)
      assert.doesNotMatch(text,/pause may be active|threshold reached|C2:|51\.5|config\.json|rain-owner/i)
      assert.equal(s.count('provider'),n>1?1:0)
      assert.equal(s.count('timer'),n)
      s.unchanged()
    })
  }
}
for(const n of [1,2,3]){
  for(const issue of ['unconfirmed','different','ordinary','aborted']){
    test(issue+' at review connection '+n+' stops all remaining work',async t=>{
      const s=await rainReview(t)
      s.visit=i=>{
        if(i!==n)return
        if(issue==='unconfirmed'){s.reply='';s.code=77}
        if(issue==='different')s.reply=s.reply.replace('9 min','8 min')
        if(issue==='ordinary')s.reply=weekly
        if(issue==='aborted')s.duringRead=()=>s.controller.abort()
      }
      const r=await s.review()
      assert.equal(r.state,issue==='unconfirmed'?'possible-pause':issue==='aborted'?'cancelled':'blocked')
      assert.equal(s.count('provider'),n===1?0:1)
      assert.equal(s.count('timer'),n)
      s.unchanged()
    })
  }
}
for(const drift of [100,1950])test('verified review separates the connections even with '+drift+' ms clock drift',async t=>{
  const s=await rainReview(t)
  s.duringFetch=()=>{s.at+=drift}
  assert.equal((await s.review()).state,'reviewed')
  assert.equal(s.count('wait'),3)
  s.unchanged()
})
for(const review of [false,true]){
  for(const change of ['profile','catalog','journal']){
    test((review?'review':'advice')+' stops on a queued '+change+' change before weather',async t=>{
      const s=review?await rainReview(t):await fixture(t)
      s.options.readerOptions.verify=()=>{
        queueMicrotask(()=>{
          if(change==='profile'){s.record.enabled=false;s.save()}
          if(change==='catalog')fs.mkdirSync(join(s.folder,'..','.galcon-program'),{mode:0o700})
          if(change==='journal'){
            const head=join(s.folder,fs.readdirSync(s.folder).find(n=>/^rain-[a-f0-9]{64}$/.test(n)),'head')
            const copy=head+'.new'
            fs.writeFileSync(copy,fs.readFileSync(head),{mode:0o600})
            fs.renameSync(copy,head)
          }
        })
        return true
      }
      const result=await (review?s.review():s.run())
      assert.equal(result.state,'blocked')
      assert.equal(result.sent,false)
      assert.ok(s.events.includes('timer')&&!s.events.includes('provider'))
    })
  }
}
test('the post-forecast review requires a synchronous installation check',async t=>{
  const s=await rainReview(t)
  s.options.readerOptions.verify=()=>Promise.resolve(true)
  assert.equal((await s.review()).sent,false)
  assert.equal(s.count('provider'),0)
})

test('pre-aborted new probe does not even create the helper',async()=>{
  const {inspect}=require('../homebridge-ui/weekly')
  const abort=new AbortController()
  abort.abort()
  let starts=0
  const r=await inspect(peer,abort.signal,()=>{starts++;throw Error()},'rain-plan-status').catch(()=>null)
  assert.equal(r,null)
  assert.equal(starts,0)
})
