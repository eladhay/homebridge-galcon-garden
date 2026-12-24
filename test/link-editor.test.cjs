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
const checkHost=['/check-host',{}],checkBluez=['/check-bluez',{confirm:'check-bluez-service'}]
const ready={state:'bluez',result:'bluez-registered'}
const noService={state:'bluez',result:'bluez-absent'}
const failedImport={state:'bluez',result:'bindings-unavailable'}
async function selection(options={}){
  const ui=await open({blocks:[],...options})
  const {field,state}=ui
  const check=field('check-bluez'),box=field('bluez-check'),find=field('link-timer')
  a.ok(box.hidden&&check.disabled&&field('identify').hidden&&field('identifier').disabled)
  await check.onclick(click)
  state.answer=()=>({state:'host',result:'selection-needed'})
  await field('check-host').onclick()
  a.deepEqual(state.calls,[checkHost])
  a.ok(!box.hidden&&!check.disabled&&field('identify').hidden&&field('identifier').disabled&&find.disabled)
  a.match(field('host-report').textContent,/BlueZ/)
  state.answer=()=>ready
  return {...ui,find,box,check}
}
async function begin(blocks=[]){
  const ui=await open({blocks})
  const {state,field}=ui
  const find=field('link-timer')
  a.ok(field('identify').hidden&&find.disabled)
  state.answer=()=>({state:'host',result:'check-discovery'})
  await field('check-host').onclick()
  a.deepEqual(state.calls,[['/check-host',{}]])
  a.ok(field('bluez-check').hidden&&field('check-bluez').disabled)
  await field('check-bluez').onclick(click)
  a.deepEqual(state.calls,[checkHost])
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
    a.equal(field('check-bluez').onclick,undefined)
    a.equal(state.calls.length,0)
  }
  const {field,find,state}=await begin()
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

test('optional BlueZ needs one trusted local check before entering a name or searching',async()=>{
  for(const blocks of [[],[draft]]){
    const {field,find,state,check,box,panel}=await selection({blocks})
    const before=panel.encode()
    await check.onclick()
    await check.onclick({isTrusted:false})
    await find.onclick(click)
    a.deepEqual(state.calls,[checkHost])
    await check.onclick(click)
    a.ok(box.hidden&&check.disabled&&!field('identify').hidden&&!field('identifier').disabled&&find.disabled)
    a.match(field('host-report').textContent,/BlueZ.*service.*range/i)
    await check.onclick(click)
    await find.onclick(click)
    a.deepEqual(state.calls,[checkHost,checkBluez])
    a.ok(!state.writes&&!state.canSave&&!field('enabled').checked&&field('apply').disabled)
    a.equal(panel.encode(),before)
    type(field,name)
    state.answer=()=>result
    await find.onclick(click)
    a.deepEqual(state.calls,[checkHost,checkBluez,['/link-timer',{name,confirm:'link-timer'}]])
    a.ok(field('enabled').checked&&!field('control').checked&&!state.writes)
    await field('link-clear').onclick(click)
    a.ok(box.hidden&&check.disabled&&find.disabled&&field('identify').hidden)
  }
})

test('only an explicit missing library or service offers a second scanner and never reveals host output',async()=>{
  let reads=0
  const getter={state:'bluez',get result(){reads++;return 'bluez-registered'}}
  const failedGetter={state:'bluez',get result(){reads++;return 'bindings-unavailable'}}
  for(const reply of [failedImport,noService,null,{state:'busy'},{state:'bluez',result:'bindings-ready'},
    {...noService,extra:name},{...noService,state:'host'},{...noService,result:[noService.result]},
    {state:'configuration'},{state:'unsupported'},{state:'expired'},{state:'unavailable'},new Error(name),
    {...failedImport,extra:name},{...failedImport,state:'host'},{...failedImport,result:[failedImport.result]},
    failedGetter,Object.defineProperty({...failedImport},'hidden',{value:name}),
    {state:'host',result:'bluez-registered'},{...ready,result:[ready.result]},getter,
    {...ready,extra:name},{...ready,[Symbol()]:name},Object.defineProperty({...ready},'hidden',{value:name})]){
    const {field,state,check,find,box}=await selection()
    const before=state.reads
    state.answer=()=>{if(reply instanceof Error)throw reply;return reply}
    await check.onclick(click)
    const message=field('host-report').textContent
    if(reply===failedImport){
      a.equal(state.reads,before+2)
      a.match(message,/could not load.*PyGObject \(gi\), Gio and GLib/)
      a.match(message,/Optional BlueZ discovery/)
    }else if(reply===noService){
      a.equal(state.reads,before+2)
      a.match(message,/BlueZ service is not registered/)
      a.doesNotMatch(message,/could not load|PyGObject/)
    }else{
      a.match(message,/could not be confirmed/)
      a.doesNotMatch(message,/could not load|PyGObject|Gio|GLib|second Linux scanner/)
    }
    a.equal(field('scanner-help').hidden,reply!==noService&&reply!==failedImport)
    a.match(message,/Keep existing links/)
    a.match(message,/Check this server/)
    a.ok(!message.includes(name))
    a.ok(box.hidden&&check.disabled&&field('identify').hidden&&field('identifier').disabled&&find.disabled)
    await check.onclick(click)
    await find.onclick(click)
    a.deepEqual(state.calls,[checkHost,checkBluez])
    a.ok(!state.canSave&&!state.writes&&!field('paste').hidden)
    field('scanner-help').open=true
    field('result').value=JSON.stringify(config)
    field('fields').oninput({type:'input',target:field('result')})
    a.ok(field('scanner-help').hidden&&!field('scanner-help').open)
    a.ok(field('enabled').checked&&!field('apply').disabled&&!field('control').checked)
  }
  a.equal(reads,0)
})

test('recheck this server replaces a failed or successful optional check and clears any entered name',async()=>{
  const {field,check,state,find}=await selection()
  for(const result of ['bindings-unavailable','bluez-absent','bluez-registered']){
    state.answer=()=>({state:'bluez',result})
    await check.onclick(click)
    if(result==='bluez-registered'){
      type(field,name)
      a.ok(!find.disabled)
    }
    a.equal(field('scanner-help').hidden,result==='bluez-registered')
    state.answer=()=>({state:'host',result:'selection-needed'})
    await field('check-host').onclick()
    a.ok(field('scanner-help').hidden)
    a.ok(!check.disabled&&find.disabled&&field('identify').hidden&&!field('identifier').value)
  }
  a.deepEqual(state.calls,[checkHost,checkBluez,checkHost,checkBluez,checkHost,checkBluez,checkHost])
  state.answer=()=>({state:'host',result:'check-discovery'})
  await field('check-host').onclick()
  a.ok(check.disabled&&!field('identify').hidden&&field('bluez-check').hidden)
})

test('an expired or discarded optional check cannot send or make a timer searchable',async()=>{
  for(const cause of ['timer','sleep','back','edit','paste','host','replace','remount','name','hide','config']){
    const {field,state,check,find,advance,host,document}=await selection()
    if(cause==='timer'||cause==='sleep')await advance(300000,cause==='sleep')
    if(cause==='back')await advance(-1,true)
    if(cause==='edit')field('fields').oninput()
    if(cause==='paste'){
      field('result').value='test'
      field('fields').oninput()
      field('result').value=''
      field('fields').oninput()
    }
    if(cause==='host')host.request=async()=>{throw Error('replaced')}
    if(cause==='replace')document.getElementById=()=>null
    if(cause==='remount')field('planner').gardenPlanner={}
    if(cause==='name')field('identifier').value=name
    if(cause==='hide')document.hidden=true
    if(cause==='config')state.blocks=[saved]
    await check.onclick(click)
    await find.onclick(click)
    a.deepEqual(state.calls,[checkHost],cause)
    a.ok(field('identify').hidden&&find.disabled&&!state.canSave&&!state.writes,cause)
  }
})

test('BlueZ support cannot be confirmed beyond the original five minutes, including after sleep',async()=>{
  for(const sleep of [false,true]){
    const {state,field,advance,check}=await selection()
    await advance(299999,sleep)
    const gate=deferred()
    state.answer=()=>gate.promise
    const pending=check.onclick(click)
    await settle()
    a.deepEqual(state.calls,[checkHost,checkBluez])
    await advance(1,sleep)
    gate.resolve(ready)
    await pending
    a.ok(field('identify').hidden&&check.disabled&&field('bluez-check').hidden)
    a.match(field('host-report').textContent,/Check this server/)
  }
})

test('replacing a support or link field invalidates a pending Python check',async()=>{
  for(const id of ['check-bluez','bluez-check','bluez-help','scanner-help','identifier','identify','link-timer','result','host-report']){
    const {field,check,document,state}=await selection()
    const gate=deferred()
    state.answer=()=>gate.promise
    const pending=check.onclick(click)
    await settle()
    const root=document.getElementById('gg'),original=root.querySelector
    root.querySelector=selector=>selector==='#gg-'+id?field('replacement'):original(selector)
    gate.resolve(ready)
    await pending
    a.ok(check.disabled&&field('identify').hidden&&field('link-timer').disabled,id)
    a.deepEqual(state.calls,[checkHost,checkBluez])
    a.ok(!state.writes&&!state.canSave)
  }
})

test('a stale, racing or timed out BlueZ response cannot enable discovery or consume another check',async()=>{
  for(const reply of [ready,failedImport,noService])for(const cause of ['sleep','timeout','edit','paste','remount','host','config','method','name','hide','closed','retry']){
    const events={}
    const {field,state,check,find,advance,host,window,document}=await selection({pageEvents:events})
    const gate=deferred()
    state.answer=()=>gate.promise
    const inFlight=check.onclick(click)
    await settle()
    a.ok(check.disabled&&find.disabled&&field('apply').disabled&&field('check-host').disabled)
    await check.onclick(click)
    await field('check-host').onclick()
    await field('apply').onclick()
    a.deepEqual(state.calls,[checkHost,checkBluez])
    if(cause==='sleep'||cause==='timeout'||cause==='retry')await advance(10001,cause==='sleep')
    if(cause==='edit')field('fields').oninput()
    if(cause==='paste')field('result').value='private text'
    if(cause==='remount')field('planner').gardenPlanner={}
    if(cause==='host')window.homebridge={}
    if(cause==='config')state.blocks=[saved]
    if(cause==='method')delete host.request
    if(cause==='name')field('identifier').value=name
    if(cause==='hide'){document.hidden=true;events.visibilitychange();document.hidden=false}
    if(cause==='closed')events.pagehide()
    if(cause==='retry'){
      state.answer=()=>({state:'host',result:'selection-needed'})
      await field('check-host').onclick()
      a.equal(check.disabled,false)
    }
    gate.resolve(reply)
    await inFlight
    a.ok(field('identify').hidden&&find.disabled&&!state.canSave&&!state.writes,cause)
    a.ok(field('scanner-help').hidden,cause)
    a.equal(check.disabled,cause!=='retry',cause)
    a.equal(state.calls.length,cause==='retry'?3:2)
    a.doesNotMatch(field('host-report').textContent,/can load|service is|support is ready|could not load|PyGObject/i)
  }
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

test('unverified idle explains how to check Rain off without guessing a cause or linking',async()=>{
  for(const reply of [{state:'unverified'},{state:'unverified',detail:name},{state:'not-found'}]){
    const {state,field,find}=await begin()
    state.answer=()=>reply
    await find.onclick(click)
    const note=field('link-note').textContent
    if(reply.state==='unverified'&&!reply.detail){
      a.match(note,/Idle could not be verified.*Bluetooth.*Galcon BT.*Rain off.*Status → Next irrigation/)
      a.match(note,/Keep intentional or unfamiliar pauses.*Disconnect.*idle/)
      a.doesNotMatch(note,/pause is active|Cancel Rain Off|Read stored program/i)
    }else a.doesNotMatch(note,/Rain off/)
    a.ok(!note.includes(name))
    a.deepEqual(state.calls.map(([route])=>route),['/check-host','/link-timer'])
    a.ok(!field('enabled').checked&&field('apply').disabled&&!state.canSave&&!state.writes)
    a.equal(field('identifier').value,'')
  }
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
