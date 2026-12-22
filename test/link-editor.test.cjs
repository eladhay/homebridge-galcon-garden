'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {open,saved,deferred,settle}=require('./weekly-editor-fixture.cjs')
const name='GL7001A--'+'B'.repeat(7),linkId='ea'.repeat(16)
const config={...saved,address:saved.address.toUpperCase(),duration:60,maximumDuration:300}
const result={state:'verified',config,elapsedMs:8910,linkId}
const proof={state:'current',config}
const draft={platform:saved.platform,name:'Front garden',enabled:false,enableControl:false}
const click={isTrusted:true}
function type(field,text,trusted=true){
  const target=field('identifier')
  target.value=text
  const event={type:'input',target,isTrusted:trusted}
  target.oninput(event)
  field('fields').oninput(event)
}
async function begin(blocks=[],route='check-discovery'){
  const ui=await open({blocks})
  const {state,field}=ui
  const find=field('link-timer')
  a.ok(field('identify').hidden&&find.disabled)
  state.answer=()=>({state:'host',result:route})
  await field('check-host').onclick()
  a.deepEqual(state.calls,[['/check-host',{}]])
  a.ok(!field('identify').hidden&&find.disabled)
  type(field,name.toLowerCase())
  a.equal(find.disabled,false)
  state.answer=()=>state.calls.at(-1)[0]==='/link-timer'?result:proof
  return {...ui,find}
}

test('a first link needs a full UI, an explicit identifier and a fresh trusted action',async()=>{
  for(const options of [{practice:true},{saveGuard:false},{request:false},{restricted:true},
    {blocks:[saved]},{blocks:[{...draft,disabled:true}]},{blocks:[{name:'Scoped'}]},{missing:'identifier'}]){
    const {field,state}=await open({blocks:[],...options})
    a.equal(field('link-timer').onclick,undefined)
    a.equal(state.calls.length,0)
  }
  const {field,find,state}=await begin([],'selection-needed')
  a.match(field('host-report').textContent,/BlueZ/)
  await find.onclick()
  for(const text of ['',name.slice(1),name+'0','00000000',name+' ',name.replace('--','-'),config.address]){
    type(field,text)
    a.ok(find.disabled)
    await find.onclick(click)
  }
  type(field,name,false)
  a.ok(find.disabled)
  field('identifier').value=name
  await find.onclick(click)
  a.deepEqual(state.calls,[['/check-host',{}]])
  a.ok(!state.canSave&&!state.writes)
})

test('only a matching one-use proof stages status, preserving a previous draft and no control',async()=>{
  for(const blocks of [[],[draft]]){
    const {field,state,find}=await begin(blocks)
    await find.onclick(click)
    a.deepEqual(state.calls.at(-1),['/link-timer',{name,confirm:'link-timer'}])
    a.equal(field('identifier').value,'')
    a.equal(field('result').value,'')
    a.match(field('status-first').textContent,/C2:C2 .*Status only/)
    a.match(field('link-note').textContent,/Idle verified.*slow reply/)
    a.ok(field('paste').hidden&&field('control').disabled&&!field('control').checked)
    a.ok(!state.canSave&&field('enabled').checked&&!field('apply').disabled)
    a.equal(state.writes,0)
    // The minimal fixture's host records writes and echoes the updated modal.
    state.echoUpdates=true
    await field('apply').onclick()
    a.deepEqual(state.calls.at(-1),['/confirm-link',{linkId}])
    a.equal(state.writes,1)
    a.ok(state.canSave)
    a.deepEqual(state.blocks,[{...config,name:blocks[0]?.name||config.name}])
    await field('apply').onclick()
    a.equal(state.writes,1)
  }
})

test('a discarded link cannot populate the terminal fallback or a draft',async()=>{
  const {field,state,find}=await begin()
  await find.onclick(click)
  await field('link-clear').onclick(click)
  a.ok(!field('paste').hidden&&!field('enabled').checked&&field('apply').disabled)
  a.ok(field('link-feedback').hidden&&field('identify').hidden)
  a.equal(field('result').value,'')
  a.equal(state.writes,0)
})

test('stale modal, deadline, disclosure and binding changes prevent Apply',async()=>{
  for(const change of ['stale','clock','changed','missing','extra','substitute','alias','hidden','remount','update']){
    const {field,state,find,advance,host}=await begin([draft])
    await find.onclick(click)
    if(change==='stale')state.blocks=[saved]
    if(change==='clock')await advance(300001,true)
    if(change==='changed')state.answer=()=>({state:'configuration'})
    if(change==='missing')state.answer=()=>({state:'current'})
    if(change==='extra')state.answer=()=>({...proof,leak:name})
    if(change==='substitute')state.answer=()=>({...proof,config:{...config,address:Array(6).fill('C4').join(':')}})
    if(change==='alias')delete state.blocks[0].platform
    if(change==='hidden')field('result').value=JSON.stringify(config)
    if(change==='remount')field('planner').gardenPlanner={}
    if(change==='update')host.updatePluginConfig=async()=>state.writes++
    await field('apply').onclick()
    a.equal(state.writes,0,change)
    a.equal(state.canSave,false,change)
    a.ok(!field('message').textContent.includes(name))
  }
})

test('an already scoped or changed modal cannot receive the identifier',async()=>{
  const {field,state,find}=await begin([draft])
  delete state.blocks[0].platform
  await find.onclick(click)
  a.deepEqual(state.calls,[['/check-host',{}]])
  a.ok(field('apply').disabled&&!state.canSave&&!state.writes)
})

test('an incomplete or malformed result offers no link and no private text',async()=>{
  for(const reply of [null,{},new Error(name),{state:'not-found'},{state:'expired'},{state:'busy'},
    {state:name}, {...result,leak:name},{...result,linkId:'other'},{...result,elapsedMs:39000},
    {...result,config:{...config,enableControl:true}},{...result,config:{...config,address:'bad'}}]){
    const {state,field,find}=await begin()
    state.answer=()=>{if(reply instanceof Error)throw reply;return reply}
    await find.onclick(click)
    a.ok(!field('enabled').checked&&field('apply').disabled&&!state.canSave&&!state.writes)
    a.equal(field('identifier').value,'')
    a.ok(!field('link-note').textContent.includes(name))
  }
})

test('an in-flight search locks competing actions and a stale reply cannot select anything',async()=>{
  for(const change of ['sleep','timeout','edit','modal','config','paste','release']){
    const {state,field,find,advance,host}=await begin()
    const gate=deferred()
    state.answer=()=>gate.promise
    const pending=find.onclick(click)
    await settle()
    a.ok(find.disabled&&field('apply').disabled&&field('check-host').disabled)
    await find.onclick(click)
    await field('check-host').onclick()
    await field('apply').onclick()
    if(change==='sleep'||change==='timeout')await advance(95001,change==='sleep')
    if(change==='edit')field('fields').oninput()
    if(change==='modal')field('planner').gardenPlanner={}
    if(change==='config')state.blocks=[saved]
    if(change==='paste')field('result').value=JSON.stringify(config)
    if(change==='release')delete host.request
    gate.resolve(result)
    await pending
    a.ok(!state.writes&&!state.canSave&&!field('enabled').checked,change)
    a.equal(state.calls.length,2)
  }
})
