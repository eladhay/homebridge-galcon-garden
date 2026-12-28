'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {open,saved,settle,deferred}=require('./weekly-editor-fixture.cjs')
const click={isTrusted:true}
const {platform,...scoped}=saved
const aliases=[platform,'homebridge-galcon-garden.GalconGarden']
const commands=['learn-list','learn-action','alternative-find','alternative-fill','alternative-preview',
  'change-check','duration-check','repeat-check','start-check','change-agree','change-save']

test('the scheduling controls require the installed page marker and an explicit, unambiguous UI X link',async()=>{
  const badBlocks=[scoped,{...saved,disabled:0},{...saved,plugin_map:{}},{...saved,_bridge:{disabled:null}},
    {...saved,_bridge:[]},{...saved,_bridge:null},{...saved,enabled:false},{...saved,enableControl:true},
    {...saved,enableControl:undefined},{...saved,enableControl:'false'},{...saved,programDraft:'unreadable'},
    {...saved,name:' '},{...saved,disabled:true},{...saved,_bridge:{disabled:true}}]
  for(const scenario of [
    ...badBlocks.map(block=>({blocks:[block]})),
    ...['0','false','yes',' 1','',1,true,false,null].map(scheduleMarker=>({scheduleMarker})),
    {integrated:false},{blocks:[]},{blocks:[saved,saved]},{saveGuard:false},{request:false},
    {restricted:true},{practice:true},...['change-alert','change-agree','learn','learn-task','learn-result',
      'change-help','change-cancel','change-note'].map(missing=>({missing}))
  ]){
    const {field:f,state}=await open({integrated:true,...scenario})
    for(const id of commands)assert.equal(f(id).onclick,undefined,id)
    assert.equal(f('change-agree').onchange,undefined)
    // A subsequent form edit cannot promote an unmarked settings page.
    f('learn').dataset={scheduleEditor:'1'}
    f('fields').onchange?.({target:f('control'),type:'change'})
    assert.equal(f('change-check').onclick,undefined)
    assert.equal(f('change-save').onclick,undefined)
    assert.equal(state.writes,0)
    assert.deepEqual(state.calls,[])
  }
})

test('an unmarked page retains read and copy without opening a review or capture route',async()=>{
  for(const integrated of [false,true]){
    const {field:f,state}=await open(integrated?{integrated,scheduleMarker:'0'}:{integrated})
    state.answer=()=>({state:'program',pattern:'cyclic',days:3,delay:1,at:'13:00',minutes:15})
    f('stored').open=true
    await f('read-program').onclick(click)
    f('review-copy').onclick()
    await f('copy-draft').onclick()
    assert.match(f('copy-result').textContent,/No changes saved/)
    for(const id of commands)assert.equal(f(id).onclick,undefined)
    assert.deepEqual(state.calls.map(([route])=>route),['/program-status','/confirm-program'])
    assert.equal(state.writes,0)
  }
})

test('each alias can capture one plan without enabling manual watering or staging bridge settings',async()=>{
  for(const platform of aliases){
    const {field:f,state}=await open({integrated:true,blocks:[{...saved,platform,_bridge:{disabled:false}}]})
    assert.deepEqual(state.calls,[])
    assert.equal(f('learn').hidden,false)
    f('learn').open=true
    f('learn-hour').value='13'
    f('learn-from').value='weekly-14'
    f('fields').onchange({target:f('learn-from')})
    state.answer=()=>({state:'captured'})
    await f('learn-action').onclick({isTrusted:'true'})
    assert.deepEqual(state.calls,[])
    await f('learn-action').onclick(click)
    assert.deepEqual(state.calls.map(([route])=>route),['/capture-program'])
    assert.equal(f('control').checked,false)
    assert.equal(state.writes,0)
  }
})

test('a late host check cannot send with a changed marker, guard, host, link or permission',async()=>{
  for(const change of ['marker','inherited marker','guard','update','hidden','practice','scoped','manual','address']){
    const {field:f,document,host,state}=await open({integrated:true})
    f('learn').open=true
    f('learn-hour').value='13'
    f('learn-from').value='weekly-14'
    f('fields').onchange({target:f('learn-from')})
    const gate=deferred()
    state.pauseConfig=gate.promise
    const waiting=f('learn-action').onclick(click)
    await settle()
    assert.equal(state.reads,2)
    if(change==='marker')f('learn').dataset.scheduleEditor='0'
    if(change==='inherited marker')f('learn').dataset=Object.create({scheduleEditor:'1'})
    if(change==='guard')host.enableSaveButton=()=>{}
    if(change==='update')host.updatePluginConfig=()=>{}
    if(change==='hidden')document.hidden=true
    if(change==='practice')f('paste').dataset.practice='true'
    if(change==='scoped')state.blocks=[scoped]
    if(change==='manual')state.blocks[0].enableControl=true
    if(change==='address')state.blocks[0].addressType='random'
    gate.resolve()
    await waiting
    assert.deepEqual(state.calls,[],change)
    assert.equal(state.writes,0)
  }
})

test('an untrusted event cannot request a change review even with a confirmed copy',async()=>{
  const {field:f,state,$}=await open({integrated:true})
  state.answer=()=>({state:'program',pattern:'weekly',line:'Garden Weekly estimate | Sun Mon Tue Wed Thu Fri Sat | Start 4 | 13:00 | 15 min'})
  f('stored').open=true
  await f('read-program').onclick(click)
  f('review-copy').onclick()
  await f('copy-draft').onclick()
  $('planMinutes').value='14'
  $('planMinutes').oninput()
  f('fields').oninput({type:'input',target:f('planner')})
  f('change').open=true
  for(const event of [undefined,{isTrusted:false},{isTrusted:'true'}]){
    await f('change-check').onclick(event)
    await f('duration-check').onclick(event)
  }
  assert.deepEqual(state.calls.map(([route])=>route),['/program-status','/confirm-program'])
  assert.equal(state.writes,0)
})
