'use strict'
// Real editor scripts, fictional dashboard and timer replies only.
const test=require('node:test')
const a=require('node:assert/strict')
const {open,saved,deferred,settle}=require('./weekly-editor-fixture.cjs')
const click={isTrusted:true}
const permitted={...saved,enableScheduleEdits:true}
const weekly={state:'program',pattern:'weekly',
  line:'Garden Weekly estimate | Sun Mon Tue Wed Thu Fri Sat | Start 4 | 06:00 | 15 min'}
async function visit(block=saved,options={}){
  const ui=await open({integrated:true,blocks:[block],...options})
  const {field:f,state}=ui
  state.mergeUpdates=true
  const change=(id,value=true,trusted=true)=>{
    const target=f(id)
    target.checked=value
    if(id==='schedule-edits'||id==='schedule-ack')
      target.onclick?.({currentTarget:target,target,type:'click',isTrusted:trusted})
    f('fields').oninput({target,type:'input',isTrusted:trusted})
  }
  async function copy(){
    f('stored').open=true
    state.answer=()=>weekly
    await f('read-program').onclick()
    f('review-copy').onclick()
    await f('copy-draft').onclick()
    a.equal(ui.$('planMinutes').value,'15')
    a.deepEqual(state.calls.map(([p])=>p),['/program-status','/confirm-program'])
  }
  return {...ui,f,change,copy,apply:()=>f('apply').onclick()}
}
test('older Status only links stay read only, with or without a malformed permission',async()=>{
  for(const block of [saved,...[false,1,'true',null].map(enableScheduleEdits=>({...saved,enableScheduleEdits}))]){
    const {f,copy}=await visit(block)
    a.equal(f('schedule-grant').hidden,false)
    a.equal(f('schedule-edits').checked,false)
    await copy()
    a.equal(f('change').hidden,true)
    a.equal(f('duration-only').hidden,true)
    for(const id of ['change-check','duration-check','change-save'])a.equal(f(id).onclick,undefined)
  }
})
test('a scripted click can produce trusted input and change events on both checkboxes',async()=>{
  for(const [block,id] of [[saved,'schedule-edits'],[permitted,'schedule-ack']]){
    const {f,state}=await visit(block)
    const target=f(id)
    target.checked=true
    target.onclick?.({currentTarget:target,target,type:'click',isTrusted:false})
    for(const type of ['input','change']){
      f('fields')['on'+type]({target,type,isTrusted:true})
      a.equal(target.checked,false)
    }
    a.equal(state.writes,0)
    a.equal(state.canSave,false)
    a.deepEqual(state.calls,[])
  }
})
test('grant requires deliberate input, Apply and a reopened saved link',async()=>{
  const {f,state,change,apply}=await visit()
  change('schedule-edits',true,false)
  a.equal(f('schedule-edits').checked,false)
  f('schedule-edits').checked=true
  await apply()
  a.equal(state.writes,0)
  change('schedule-edits')
  a.equal(f('schedule-retain').hidden,true)
  a.equal(f('change-check').onclick,undefined)
  await apply()
  a.equal(state.writes,1)
  a.equal(state.canSave,true)
  a.equal(state.blocks[0].enableScheduleEdits,true)
  a.equal(f('change-check').onclick,undefined)
  a.deepEqual(state.calls,[])
  const next=await visit(state.blocks[0])
  await next.copy()
  a.equal(next.f('change').hidden,false)
  a.equal(next.f('duration-check').disabled,false)
})
test('an unrelated Apply never silently renews an old permission, even on a stale modal',async()=>{
  const {f,state,change,apply}=await visit(permitted)
  f('name').value='Garden test'
  f('fields').oninput({target:f('name'),type:'input'})
  a.equal(f('apply').disabled,true)
  change('schedule-ack',true,false)
  a.equal(f('schedule-ack').checked,false)
  f('schedule-ack').checked=true
  f('apply').disabled=false
  await apply()
  a.equal(state.writes,0)
  change('schedule-ack')
  a.equal(f('apply').disabled,false)
  await apply()
  a.equal(state.canSave,true)
  a.equal(state.blocks[0].enableScheduleEdits,true)
  a.equal(state.blocks[0].name,'Garden test')
})
test('UI X block merge preserves a missing permission and explicitly clears a revoked one',async()=>{
  for(const block of [saved,permitted]){
    const {state,change,apply}=await visit(block)
    if(block===permitted)change('schedule-edits',false)
    await apply()
    a.equal(state.writes,1)
    a.equal(state.canSave,true)
    if(block===saved)a.equal(Object.hasOwn(state.blocks[0],'enableScheduleEdits'),false)
    else a.equal(state.blocks[0].enableScheduleEdits,false)
  }
})
test('disabled status and manual control withdraw permission and never restore it implicitly',async()=>{
  for(const [id,value] of [['enabled',false],['control',true]]){
    const {f,state,change,apply}=await visit(permitted)
    change('schedule-ack')
    change(id,value)
    a.equal(f('schedule-edits').checked,false)
    a.equal(f('schedule-grant').hidden,true)
    a.equal(f('schedule-ack').checked,false)
    change(id,!value)
    a.equal(f('schedule-edits').checked,false)
    change(id,value)
    if(id==='control')change('ack')
    await apply()
    a.equal(state.canSave,true)
    a.equal(state.blocks[0].enableScheduleEdits,false)
  }
})
test('a missing guard, manual or unsaved link, disabled bridge or unsupported editor cannot grant',async()=>{
  for(const opts of [{integrated:false},{saveGuard:false},{practice:true},{blocks:[]},
    {blocks:[{...permitted,enableControl:true}]},{blocks:[{...permitted,_bridge:{disabled:true}}]},
    {blocks:[{...permitted,enabled:false}]},{blocks:[{...permitted,plugin_map:{}}]}]){
    const {f,change}=await visit(permitted,opts)
    change('schedule-edits')
    a.equal(f('schedule-edits').checked,false)
    a.equal(f('change-check').onclick,undefined)
  }
})
test('a replaced timer or unconfirmed grant in the returned settings cannot enable Save',async()=>{
  for(const moved of [true,false]){
    const {state,change,apply}=await visit()
    change('schedule-edits')
    if(moved)state.blocks[0].address=Array(6).fill('c3').join(':')
    else state.mergeUpdates=false
    await apply()
    a.equal(state.writes,moved?0:1)
    a.equal(state.canSave,false)
  }
})
test('when a stale or partial host keeps the old grant, a failed revocation never unlocks Save',async()=>{
  const {state,change,apply}=await visit(permitted)
  state.mergeUpdates=false
  change('schedule-edits',false)
  await apply()
  a.equal(state.blocks[0].enableScheduleEdits,true)
  a.equal(state.writes,1)
  a.equal(state.canSave,false)
})
test('a settings change during Apply cannot carry a previous grant to a replacement timer',async()=>{
  const {state,change,apply}=await visit(permitted)
  change('schedule-ack')
  const gate=deferred()
  state.pauseConfig=gate.promise
  const applying=apply()
  await settle()
  state.blocks[0].addressType='random'
  gate.resolve()
  await applying
  a.equal(state.writes,0)
  a.equal(state.canSave,false)
})
test('revocation while a review is waiting makes a late offer unusable',async()=>{
  const {f,$,copy,change,state}=await visit(permitted)
  await copy()
  $('planMinutes').value='14'
  $('planMinutes').oninput()
  f('fields').oninput({type:'input',target:f('planner')})
  f('change').open=true
  const gate=deferred()
  state.answer=()=>gate.promise
  const checking=f('duration-check').onclick(click)
  await settle()
  change('schedule-edits',false)
  gate.resolve({state:'matched',field:'weekly_minutes',current:15,proposed:14,seconds:65,challenge:'af'.repeat(24)})
  await checking
  a.equal(f('change-review').hidden,true)
  a.equal(f('change-save').disabled,true)
  await f('change-save').onclick(click)
  a.deepEqual(state.calls.map(([p])=>p),['/program-status','/confirm-program','/review-change','/cancel-change'])
})
test('revocation cancels a reviewed change and the old approval cannot be reused',async()=>{
  const {f,$,copy,change,state}=await visit(permitted)
  await copy()
  $('planMinutes').value='14'
  $('planMinutes').oninput()
  f('fields').oninput({type:'input',target:f('planner')})
  f('change').open=true
  state.answer=()=>({state:'matched',field:'weekly_minutes',current:15,proposed:14,seconds:65,challenge:'af'.repeat(24)})
  await f('duration-check').onclick(click)
  const target=f('change-agree')
  target.checked=true
  target.onchange({target,isTrusted:true})
  a.equal(f('change-save').disabled,false)
  change('schedule-edits',false)
  a.equal(f('change-save').disabled,true)
  change('schedule-edits')
  await f('change-save').onclick(click)
  a.deepEqual(state.calls.map(([p])=>p),['/program-status','/confirm-program','/review-change','/cancel-change'])
})
test('permission off retains catalog, first-plan checks and interrupted save verification',async()=>{
  for(const pending of [true,false]){
    const {f,state,advance}=await visit()
    f('first-check').textContent='Check first saved plan'
    f('learn').open=true
    const target=f('learn-hour')
    target.value='6'
    f('fields').onchange({target})
    state.answer=()=>pending?{state:'catalog',mask:259,before:'weekly',after:'tomorrow-3'}:
      {state:'catalog',mask:2049,before:'-',after:'-'}
    await f('learn-list').onclick(click)
    if(pending){
      a.equal(f('learn-action').textContent,'Verify without saving')
      state.answer=()=>({state:'proposed'})
      await f('learn-action').onclick(click)
      a.match(f('learn-result').textContent,/receipt is closed/)
    }else{
      const check=deferred()
      state.answer=()=>check.promise
      const reading=f('first-check').onclick(click)
      await settle()
      await advance(9500)
      check.resolve({state:'first-match'})
      await reading
      a.match(f('first-report').textContent,/match all 20 bytes/)
    }
    a.deepEqual(state.calls.map(([p])=>p),['/catalog-program',pending?'/recover-program':'/check-first-plan'])
    a.equal(state.writes,0)
  }
})

test('opening permissions stay fixed as the form changes, without any timer request',async()=>{
  const {f,state,change,apply}=await visit()
  const rows=key=>['status','control','edits'].map(id=>f(key+'-'+id).textContent)
  a.equal(f('rights').hidden,false)
  a.deepEqual(rows('was'),['On','Off','Off'])
  a.deepEqual(rows('next'),rows('was'))
  change('schedule-edits',true,false)
  a.equal(f('next-edits').textContent,'Off')
  change('schedule-edits')
  a.deepEqual(rows('next'),['On','Off','On'])
  a.equal(f('next-edits')['data-change'],'yes')
  a.match(f('rights-note').textContent,/save and reopen/)
  a.equal(f('change-check').onclick,undefined)
  change('control')
  a.deepEqual(rows('next'),['On','On','Off'])
  a.equal(f('next-edits')['data-change'],'no')
  a.equal(f('apply').disabled,true)
  change('enabled',false)
  a.deepEqual(rows('next'),['Off','Off','Off'])
  a.deepEqual(rows('was'),['On','Off','Off'])
  a.equal(state.writes,0)
  await apply()
  a.equal(state.blocks[0].enabled,false)
  a.equal(state.blocks[0].enableControl,false)
  a.equal(Object.hasOwn(state.blocks[0],'enableScheduleEdits'),false)
  a.deepEqual(state.calls,[])
})
test('the comparison distinguishes keeping and withdrawing an existing permission',async()=>{
  const {change,f,state,apply}=await visit(permitted)
  const note=()=>f('rights-note').textContent
  a.equal(f('was-control').textContent,'Off')
  a.equal(f('was-edits').textContent,'On')
  a.match(note(),/Confirm below/)
  a.equal(f('apply').disabled,true)
  change('schedule-ack')
  a.match(note(),/review and Save to timer/)
  change('schedule-edits',false)
  a.match(note(),/turns off schedule edits/)
  a.equal(f('next-edits').textContent,'Off')
  a.equal(f('was-edits').textContent,'On')
  a.equal(f('next-edits')['data-change'],'yes')
  await apply()
  a.equal(state.blocks[0].enableScheduleEdits,false)
  a.deepEqual(state.calls,[])
})
test('the summary never grants editing, labels conflicting values and hides on unavailable hosts',async()=>{
  for(const block of [{...permitted,enableControl:true},{...saved,enableScheduleEdits:'true'}]){
    const {f,state}=await visit(block)
    a.equal(f('was-edits').textContent,'Invalid')
    a.equal(f('next-edits').textContent,'Off')
    a.equal(f('schedule-edits').checked,false)
    a.match(f('rights-note').textContent,/Check the saved/)
    a.deepEqual(state.calls,[])
  }
  for(const opts of [{practice:true},{saveGuard:false},{scheduleMarker:'0'},{request:false},{missing:'next-edits'}]){
    const {f,state}=await visit(saved,opts)
    a.equal(f('rights').hidden,true)
    a.deepEqual(state.calls,[])
  }
})
test('turning off manual access describes the future state until the bridge uses it',async()=>{
  const {f,state,change,apply}=await visit({...saved,enableControl:true})
  a.equal(f('was-control').textContent,'On')
  change('control',false)
  a.equal(f('rights').hidden,false)
  a.equal(f('was-control').textContent,'On')
  a.equal(f('next-control').textContent,'Off')
  a.equal(f('next-edits').textContent,'Off')
  a.match(f('rights-note').textContent,/After saving and restarting, Home will show status only/)
  a.equal(f('schedule-edits').checked,false)
  a.equal(state.writes,0)
  await apply()
  a.equal(state.blocks[0].enableControl,false)
  a.equal(Object.hasOwn(state.blocks[0],'enableScheduleEdits'),false)
  a.deepEqual(state.calls,[])
})
