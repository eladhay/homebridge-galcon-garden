'use strict'

const test=require('node:test')
const a=require('node:assert/strict')
const fs=require('node:fs')
const {join}=require('node:path')
const {tmpdir}=require('node:os')
const {reader}=require('../homebridge-ui/weekly')
const {open,saved,settle,deferred}=require('./weekly-editor-fixture.cjs')
const click={isTrusted:true}
const peer={address:saved.address.toUpperCase(),addressType:saved.addressType}
const request={confirm:'check-schedule',...peer,manual:false,zone:'UTC',date:'2027-01-01',hour:15}

test.beforeEach(t=>t.mock.method(Date,'now',()=>Date.parse('2027-01-01T10:00:00Z')))

function local(t,fn,manual=false,options={}){
  const dir=fs.mkdtempSync(join(tmpdir(),'local-check-'))
  const file=join(dir,'config.json')
  const setup=data=>fs.writeFileSync(file,JSON.stringify({platforms:[data]}),{mode:0o600})
  const link={...saved,enableControl:manual}
  setup(link)
  const inputs=[],unexpected=[]
  const fail=id=>()=>{unexpected.push(id);throw Error('unexpected')}
  const handler=reader(file,{allowed:()=>true,probe:fail('radio'),start:fail('spawn'),
    launch:fail('writer'),makeLinkAdapter:fail('link'),inspectSchedule:(path,body,signal)=>{
      inputs.push({path,body,signal})
      return fn(body,signal)
    },...options})
  t.after(()=>{
    handler.close()
    fs.rmSync(dir,{force:true,recursive:true})
    a.deepEqual(unexpected,[])
  })
  return {handler,inputs,file,setup,link,call:(r={...request,manual})=>handler.checkSchedule(r)}
}

test('a schedule diagnostic forwards only local fields and never sends a timer request',async t=>{
  for(const manual of [false,true]){
    const result=manual?'manual':'status'
    const {inputs,call,file}=local(t,()=>result,manual)
    const before=fs.readFileSync(file)
    a.deepEqual(await call(),{state:'schedule',result})
    a.equal(inputs.length,1)
    const {path,body,signal}=inputs[0]
    a.equal(signal.aborted,false)
    a.equal(path,file)
    a.ok(Object.isFrozen(body))
    a.match(body.revision,/^\d+\/\d+\/\d+\/\d+$/)
    a.deepEqual(body,{zone:request.zone,hour:15,date:request.date,manual,revision:body.revision})
    a.deepEqual(fs.readFileSync(file),before)
    a.deepEqual(fs.readdirSync(join(file,'..')),['config.json'])
  }
})

test('an otherwise valid local check honors the real save window and nearby clock changes',async t=>{
  const fixture=local(t,()=> 'status')
  let ms
  Date.now.mock.mockImplementation(()=>ms)
  for(const [now,zone,hour,result] of [
    ['2032-03-14T07:15:00Z','America/New_York',5,'offset'],
    ['2032-03-14T07:15:00Z','America/New_York',8,'status'],
    ['2032-03-14T05:27:33Z','UTC',6,'status'],
    ['2032-03-14T05:27:33.001Z','UTC',6,'too-close'],
    ['2032-03-14T05:27:34Z','UTC',6,'too-close'],
    ['2032-03-14T06:00:00Z','UTC',6,'too-close'],
    ['2032-03-15T00:00:00Z','UTC',6,'clock']
  ]){
    ms=Date.parse(now)
    a.deepEqual(await fixture.call({...request,zone,hour,date:'2032-03-14'}),{state:'schedule',result})
  }
})

test('reject ambiguous settings and unknown request data without forwarding it',async t=>{
  const fixture=local(t,()=>a.fail())
  const denied={state:'configuration'}
  let accessed=false
  const getter={...request,get hour(){accessed=true;return 15}}
  for(const invalid of [undefined,null,[],{},getter,Object.create(request),
    Object.defineProperty({...request},'zone',{enumerable:false}),
    {...request,manual:true},{...request,manual:0},{...request,manual:'false'},
    {...request,confirm:'save-change'},{...request,address:'other'},{...request,addressType:'random'},
    {...request,hour:-0},{...request,hour:'15'},{...request,hour:24},{...request,hour:1.2},
    {...request,zone:'UTC\n'},{...request,zone:'../bad'},{...request,date:'invalid'},
    {...request,revision:'1'},{...request,command:'open'},{...request,[Symbol()]:true}]){
    a.deepEqual(await fixture.handler.checkSchedule(invalid),denied)
  }
  a.equal(accessed,false)
  a.equal(fixture.inputs.length,0)
  for(const invalid of [{_bridge:{disabled:true}},{disabled:0},{plugin_map:{}},{accessory:'x'},
    {enabled:false},{enableControl:true},{enableControl:null},{_bridge:null}]){
    fixture.setup({...fixture.link,...invalid})
    const handler=reader(fixture.file,{allowed:()=>true,inspectSchedule:()=>{accessed=true}})
    a.deepEqual(await handler.checkSchedule(request),denied)
    handler.close()
  }
  a.equal(accessed,false)
})

test('only known diagnostics for the same access mode return to the browser',async t=>{
  let code
  const fixture=local(t,async()=>{if(code==='throw')throw Error('private details');return code})
  for(code of ['account','layout','system','python','timezone','path','folder','busy','clock',
    'offset','too-close','status'])a.deepEqual(await fixture.call(),{state:'schedule',result:code})
  for(code of ['manual','status\n','throw',null,undefined,'constructor','__proto__',{state:'status'}])
    a.deepEqual(await fixture.call(),{state:'unavailable'})
  code='configuration'
  a.deepEqual(await fixture.call(),{state:'configuration'})
  const missing=local(t,()=>{},false,{inspectSchedule:undefined})
  a.deepEqual(await missing.call(),{state:'unsupported'})
})

test('a changed or replaced saved block overrides success and failure, even with a cached modal',async t=>{
  for(const code of ['status','layout']){
    const gate=deferred()
    const {call,inputs,link,setup}=local(t,()=>gate.promise)
    const reply=call()
    a.equal(inputs.length,1)
    setup({...link,name:'Another name'})
    gate.resolve(code)
    a.deepEqual(await reply,{state:'configuration'})
    a.deepEqual(await call(),{state:'configuration'})
    a.equal(inputs.length,1)
  }
})

test('a diagnostic owns its slot until close and overlapping work retires its answer',async t=>{
  for(const overlap of ['timer','duplicate','close','timeout']){
    const gate=deferred()
    const {handler,inputs,call}=local(t,()=>gate.promise,false,{limit:overlap==='timeout'?25:4000})
    const reply=call()
    if(overlap==='timer')a.deepEqual(await handler.read(peer),{state:'busy'})
    if(overlap==='duplicate')a.deepEqual(await call(),{state:'busy'})
    if(overlap==='close')handler.close()
    if(overlap==='timeout'){
      a.deepEqual(await reply,{state:'unavailable'})
      a.deepEqual(await call(),{state:'busy'})
    }
    a.equal(inputs[0].signal.aborted,['close','timeout'].includes(overlap))
    gate.resolve('status')
    a.deepEqual(await reply,{state:'unavailable'})
    a.equal(inputs.length,1)
  }
})

async function linked(manual=false,extra={}){
  const view=await open({integrated:true,blocks:[{...saved,enableControl:manual}],...extra})
  const {field:f}=view, button=f('check-schedule'), box=f('schedule-check')
  const hour=f('schedule-hour'),report=f('schedule-report')
  a.equal(button.disabled,true)
  box.open=true
  hour.value='15'
  f('fields').onchange({target:hour})
  a.equal(button.disabled,false)
  return {...view,button,box,hour,report}
}

test('explicit editor check explains both modes without staging or granting access',async()=>{
  for(const manual of [true,false]){
    const {button,state,field:f,report,advance}=await linked(manual)
    const initial=structuredClone(state.blocks)
    const result=manual?'manual':'status'
    state.answer=()=>({state:'schedule',result})
    await button.onclick({isTrusted:'true'})
    a.deepEqual(state.calls,[])
    await button.onclick(click)
    a.deepEqual(state.calls,[['/check-schedule',{...request,manual}]])
    a.match(report.textContent,/Local checks passed/)
    if(manual)a.match(report.textContent,/Home loses Start and Stop.*watering has stopped.*clear Allow manual watering.*save and reopen.*Find remembered plans.*pending save before editing/)
    else a.match(report.textContent,/Status only.*Find remembered plans.*pending save/)
    a.equal(f('control').checked,manual)
    a.equal(state.writes,0)
    a.equal(state.canSave,false)
    a.deepEqual(state.blocks,initial)
    await advance(60001)
    a.equal(report.textContent,'')
  }
})

test('no scheduling diagnostic on the demo, incomplete editor or a scoped host',async()=>{
  const {platform,...scoped}=saved
  for(const opt of [{practice:true},{blocks:[]},{blocks:[scoped]},{blocks:[{...saved,plugin_map:{}}]},
    {blocks:[{...saved,enabled:false}]},{blocks:[{...saved,programDraft:'unreadable'}]},
    {request:false},{scheduleMarker:'0'},{saveGuard:false},{missing:'schedule-zone'}]){
    const {state,field:f}=await open({integrated:true,...opt})
    a.equal(f('check-schedule').onclick,undefined)
    a.deepEqual(state.calls,[])
    a.equal(state.writes,0)
  }
})

test('a stale, dismissed, duplicated or expired editor check never displays a new success',async()=>{
  for(const scenario of ['closed','input','mode','changed','rejected','hidden','expired','clock']){
    const pageEvents={}
    const {state,field:f,document,button,report,box,hour,advance}=await linked(false,{pageEvents})
    const gate=deferred()
    state.answer=()=>gate.promise
    const first=button.onclick(click)
    await settle()
    a.equal(state.calls.length,1)
    a.equal(f('apply').disabled,true)
    await button.onclick(click)
    a.equal(state.calls.length,1)
    if(scenario==='closed'){box.open=false;box.ontoggle();box.open=true}
    if(scenario==='input'){hour.value='17';f('fields').onchange({target:hour})}
    if(scenario==='mode'){f('control').checked=true;f('fields').onchange({target:f('control')})}
    if(scenario==='changed')state.blocks[0].enableControl=true
    if(scenario==='hidden'){document.hidden=true;pageEvents.visibilitychange();document.hidden=false}
    if(scenario==='expired')await advance(10001)
    if(scenario==='clock')await advance(10001,true)
    gate.resolve(scenario==='rejected'?{state:'configuration'}:{state:'schedule',result:'status'})
    await first
    a.doesNotMatch(report.textContent,/passed/i)
    if(['changed','rejected','expired','clock'].includes(scenario))a.equal(f('apply').disabled,true)
    a.equal(state.writes,0)
  }
})

test('never echo unexpected data or a misleading success from a local check',async()=>{
  for(const manual of [false,true]){
    const {button,state,report}=await linked(manual)
    for(const response of [{state:'schedule',result:manual?'status':'manual'},
      {state:'schedule',result:'status',extra:'secret'},{state:'schedule',result:'secret'},
      {state:'schedule',result:'toString'},null]){
      state.answer=()=>response
      await button.onclick(click)
      a.doesNotMatch(report.textContent,/passed|secret/i)
      a.match(report.textContent,/Could not verify/)
    }
    for(const [result,pattern] of [['clock',/date/],['layout',/permissions/],['timezone',/zone/],
      ['folder',/receipts/],['path',/path/],['account',/\broot\b/],['python',/Python 3\.9/],
      ['offset',/clock/],['too-close',/window/],['busy',/review/]]){
      state.answer=()=>({state:'schedule',result})
      await button.onclick(click)
      a.match(report.textContent,pattern)
    }
  }
})
