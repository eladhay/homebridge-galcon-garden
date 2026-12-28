'use strict'

// Real settings reader with an isolated synthetic configuration and in-memory
// helper. Never start a process, contact a timer or create a program catalog.
const {test}=require('node:test')
const a=require('node:assert/strict')
const fs=require('node:fs')
const {join}=require('node:path')
const {tmpdir}=require('node:os')
const {reader}=require('../homebridge-ui/weekly')

const peer={address:'C2:01:02:03:04:05',addressType:'random'}
const block={...peer,platform:'GalconGarden',name:'Sample',enabled:true,enableControl:false}
const clock={date:'2032-02-29',zone:'UTC',hour:8}
const request={...peer,...clock,name:'weekly',confirm:'check-first-plan'}
const blocked={state:'blocked'}
const start=Date.parse('2032-02-29T05:00:00Z')
function fixture(t){
  const dir=fs.mkdtempSync(join(tmpdir(),'garden-first-')),file=join(dir,'config.json')
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const f={file,wall:start,tick:0,allowed:true,calls:[],cancelled:0,approved:0,
    write(settings){fs.writeFileSync(file,JSON.stringify({platforms:[settings]}),{mode:0o600})},
    result:'first-match',elapsed:9500}
  f.write(block)
  t.mock.method(Date,'now',()=>f.wall)
  t.mock.method(performance,'now',()=>f.tick)
  f.open=()=>{
    const api=reader(file,{allowed:()=>f.allowed,launch(path,input){
      f.calls.push({path,input})
      f.tick+=f.elapsed
      f.wall+=f.elapsed
      return {done:Promise.resolve(f.result),cancel(){f.cancelled++},authorize(){f.approved++;return false}}
    }})
    t.after(()=>api.close())
    return api
  }
  f.api=f.open()
  return f
}

test('first-plan requests pass only the named reference and binding and return one state',async t=>{
  const f=fixture(t)
  const st=fs.statSync(f.file,{bigint:true})
  const revision=[st.dev,st.ino,st.ctimeNs,st.size].join('/')
  for(const name of ['weekly','weekly-14','weekly-05','weekly-sun-mon-tue','weekly-sun-wed-thu',
    'weekly-mon-wed-fri','weekly-mon-sat','today-3','tomorrow-3','tomorrow-4','tomorrow-6',
    'weekly-1','today-3-short','tomorrow-3-short']){
    a.deepEqual(await f.api.checkFirstPlan({...request,name}),{state:'first-match'})
    a.deepEqual(f.calls.splice(0),[{path:f.file,input:{action:'check_first',...clock,...peer,name,revision}}])
  }
  for(const state of ['different','weekly-short','pending','blocked']){
    f.result=state
    a.deepEqual(await f.api.checkFirstPlan(request),{state})
  }
  f.result='weekly-short'
  a.deepEqual(await f.api.checkFirstPlan({...request,name:'weekly-1'}),blocked)
  for(f.result of ['captured','clear','ready','original','stored','matched','first-match\n','catalog:1:-:-',
    {state:'first-match'},null,undefined])a.deepEqual(await f.api.checkFirstPlan(request),blocked)
  a.equal(f.approved,0)
})

test('manual, scoped, changed, stale or unconfirmed requests cannot start the check',async t=>{
  const f=fixture(t)
  let touched=false
  for(const body of [undefined,null,Object.create(request),{...request,get name(){touched=true}},
    ...[{confirm:'capture-program'},{confirm:'catalog-program'},{offerDraft:false},{name:'unknown'},
      {name:'__proto__'},{name:0},{date:'2032-02-28'},{zone:'bad'},{hour:1},{hour:-0},
      {addressType:'public'},{field:'duration'},{action:'capture'},{[Symbol()]:1}].map(x=>({...request,...x}))])
    a.deepEqual(await f.api.checkFirstPlan(body),blocked)
  a.equal(touched,false)
  for(const patch of [{enabled:false},{disabled:true},{enableControl:true},{enableControl:undefined},
    {plugin_map:{}},{_bridge:{disabled:true}},{_bridge:{disabled:0}}]){
    f.write({...block,...patch})
    a.deepEqual(await f.open().checkFirstPlan(request),blocked)
  }
  a.equal(f.calls.length,0)
})

test('read-only checks retire old copy offers and never issue a new offer',async t=>{
  const f=fixture(t)
  f.result='captured'
  const {copyId}=await f.api.captureProgram({...request,confirm:'capture-program',offerDraft:true})
  a.match(copyId,/^[0-9a-f]{32}$/)
  f.result='first-match'
  a.deepEqual(await f.api.checkFirstPlan(request),{state:'first-match'})
  a.deepEqual(f.api.confirmProgram({...peer,confirm:'copy-draft',copyId}),{state:'configuration'})
  a.deepEqual(f.calls.map(x=>x.input.action),['capture','check_first'])
  a.equal(f.approved,0)
})

test('two observations, access, revision and remaining window are checked on return',async t=>{
  const f=fixture(t)
  for(const ms of [9499,105000]){
    f.elapsed=ms
    a.deepEqual(await f.api.checkFirstPlan(request),blocked)
  }
  f.elapsed=0
  f.result='pending'
  a.deepEqual(await f.api.checkFirstPlan(request),{state:'pending'})
  f.elapsed=9500
  f.result='different'
  let waiting=f.api.checkFirstPlan(request)
  f.allowed=false
  a.deepEqual(await waiting,blocked)
  f.allowed=true
  waiting=f.api.checkFirstPlan(request)
  f.wall=Date.parse('2032-02-29T07:30:00Z')
  a.deepEqual(await waiting,blocked)
  f.wall=start
  waiting=f.api.checkFirstPlan(request)
  fs.renameSync(f.file,f.file+'.prior')
  f.write(block)
  a.deepEqual(await waiting,blocked)
  a.deepEqual(await f.api.checkFirstPlan(request),blocked)
  a.equal(f.calls.length,6)
})

test('overlap or closing the settings child withdraws an unfinished first check',async t=>{
  const f=fixture(t)
  for(const close of [false,true]){
    const task=f.api.checkFirstPlan(request)
    if(close)f.api.close()
    else a.deepEqual(await f.api.checkFirstPlan(request),blocked)
    a.deepEqual(await task,blocked)
  }
  a.deepEqual(await f.api.checkFirstPlan(request),blocked)
  a.deepEqual([f.calls.length,f.cancelled,f.approved],[2,2,0])
})

test('the integrated settings child routes an explicit check and retires rain reviews',async t=>{
  const f=fixture(t),handlers=new Map(),withdrawn=[]
  const source=fs.readFileSync(require.resolve('../homebridge-ui/server'),'utf8')
  const open=require('node:vm').compileFunction(source.replace(
    "await import('./vendor/plugin-ui-utils.mjs')",'vendor')+'\nreturn open',
    ['module','require','process','vendor'])
  let server
  class UI {
    onRequest(path,handler){handlers.set(path,handler)}
    ready(){server=this}
    processRequest({path,body}){return handlers.get(path)(body)}
    sendResponse(){a.fail('route was not admitted')}
  }
  const imports={
    './weekly':{reader:()=>f.api},
    './program-child':{enabled:()=>true},
    './rain/session.cjs':{rainSetup:()=>({cancel(){withdrawn.push('setup')}})},
    './rain/advice.cjs':{savedAdvice:()=>({cancel(){withdrawn.push('advice')}})}
  }
  await open({},id=>imports[id],{connected:true,prependOnceListener(){}},{HomebridgePluginUiServer:UI})()
  a.equal(f.calls.length,0)
  a.deepEqual(await server.processRequest({requestId:'one',path:'/check-first-plan',body:request}),
    {state:'first-match'})
  a.deepEqual(withdrawn,['setup','advice'])
  a.deepEqual(f.calls.map(x=>x.input.action),['check_first'])
})

test('only remembering a plan can return a capture refusal and it has no draft or receipt',async t=>{
  const f=fixture(t)
  for(const hint of ['capture-link','capture-relink','capture-busy']){
    f.result=hint
    const capture={...request,confirm:'capture-program'}
    a.deepEqual(await f.api.captureProgram({...capture,offerDraft:true}),{state:hint})
    a.deepEqual(await f.api.captureProgram({...capture,name:'today-3'}),{state:hint})
    a.deepEqual(await f.api.checkFirstPlan(request),blocked)
    const {name,...payload}=request
    a.deepEqual(await f.api.recoverProgram({...payload,field:'duration',current:15,proposed:14,
      nextDay:false,confirm:'recover-program'}),blocked)
  }
  a.equal(f.approved,0)
  a.equal(f.calls.length,12)
})
