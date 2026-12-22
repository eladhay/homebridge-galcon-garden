'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {open,saved,deferred}=require('./weekly-editor-fixture.cjs')
const {platform,...scoped}=saved
const qualified={...saved,platform:'homebridge-galcon-garden.GalconGarden'}

test('an unavailable program reader still lets the host open settings without a server',async()=>{
  const source=require('node:fs').readFileSync(require.resolve('../homebridge-ui/server.js'),'utf8')
  const launch=require('node:vm').compileFunction(source,['module','require','process'])
  for(const when of ['connected','disconnected','library']){
    const module={},messages=[],calls=[]
    const proc={connected:true,send:m=>messages.push(m)}
    const load=Object.assign(name=>{
      calls.push(name)
      if(when==='disconnected')proc.connected=false
      throw Error('unavailable reader')
    },{main:when==='library'?{}:module})
    launch(module,load,proc)
    await new Promise(resolve=>setImmediate(resolve))
    a.deepEqual(calls,when==='library'?[]:['./weekly'])
    a.deepEqual(messages,when==='connected'?[{action:'ready',payload:{server:false}}]:[])
  }
})

// The native client scopes a normal platform to the plugin, omitting both
// platform and plugin_map. Its request method alone cannot identify UI X.
function noChecks({field,state,offered,hasButton}){
  for(const button of ['check-host','time-idle','read-countdown'])a.equal(field(button).onclick,undefined)
  a.equal(offered(),false)
  for(const button of ['readWeekly','refreshWeekly','readCycleDays','refreshCycleDays'])a.equal(hasButton(button),false)
  a.deepEqual(state.calls,[])
  a.equal(state.writes,0)
}

test('a scoped timer describes saved access separately from proposed edits or live status',async()=>{
  for(const [change,advice] of [
    [{},/saved.*status only.*bridge.*Apple Home twice/i],
    [{enableControl:true},/saved.*manual watering.*Apple Home.*valve/i],
    [{enabled:false},/status is off.*save status only/i],
    [{disabled:true},/plugin or bridge.*disabled/i],
    [{_bridge:{disabled:true}},/plugin or bridge.*disabled/i],
    [{enableControl:undefined},/check the saved name and permissions/i],
    [{enabled:undefined},/check the saved name and permissions/i],
    [{name:' '},/check the saved name and permissions/i]
  ]){
    const ui=await open({blocks:[{...scoped,...change}],saveGuard:false})
    const {field,state}=ui,help=field('status-first')
    a.equal(help.hidden,false)
    a.match(help.textContent,/this editor can’t check the timer/i)
    a.match(help.textContent,advice)
    a.doesNotMatch(help.textContent,/reported idle|connected|C2:C2|[0-9]+ min/i)
    a.equal(field('enabled')['aria-describedby'],'gg-status-first')
    a.equal(state.reads,1)
    noChecks(ui)
    const original=help.textContent
    field('control').checked=!field('control').checked
    field('fields').oninput({type:'input',target:field('control')})
    a.equal(help.textContent,original)
    noChecks(ui)
  }
})

test('a scoped link or a missing Save guard prevents sending the timer address to the host service',async()=>{
  for(const options of [{blocks:[scoped]},{blocks:[saved],saveGuard:false},{blocks:[qualified],saveGuard:false}]){
    const ui=await open(options)
    noChecks(ui)
    a.match(ui.field('status-first').textContent,/saved.*status only/i)
  }
  for(const blocks of [[scoped,{...scoped}],[{...scoped,addressType:undefined}],[{...scoped,enabled:'true'}]]){
    const ui=await open({blocks,saveGuard:false})
    a.equal(ui.field('fields').disabled,true)
    a.match(ui.field('intro').textContent,/check the existing configuration/i)
    noChecks(ui)
  }
})

test('the host warning covers the whole bridge, including prior to linking or applying',async()=>{
  for(const options of [{blocks:[],saveGuard:false},{blocks:[scoped]},{blocks:[{...scoped,enableControl:true}],saveGuard:false}]){
    const ui=await open(options)
    const intro=ui.field('intro').textContent
    a.match(intro,/whole bridge/i)
    a.match(intro,/close without saving/i)
    a.match(intro,/reopen.*manual/i)
    noChecks(ui)
  }
  for(const options of [{blocks:[saved]},{blocks:[saved],saveGuard:false,practice:true}]){
    const ui=await open(options)
    a.doesNotMatch(ui.field('intro').textContent,/whole bridge/i)
  }
})

test('locked screens still warn against a host Save after a stale read or malformed settings',async()=>{
  for(const blocks of [[scoped],[scoped,scoped]]){
    const {field,state}=await open({blocks,saveGuard:false})
    if(blocks.length===1){
      state.blocks[0].name='Another name'
      await field('apply').onclick()
      a.match(field('intro').textContent,/Settings changed/i)
    }
    a.equal(field('fields').disabled,true)
    a.equal(state.canSave,true)
    for(const id of ['intro','message']){
      a.match(field(id).textContent,/close without saving/i)
      a.match(field(id).textContent,/whole bridge/i)
    }
    a.equal(state.writes,0)
    a.deepEqual(state.calls,[])
  }
})

test('an unguarded host still stages the first link for status only and warns before Save',async()=>{
  const ui=await open({blocks:[],saveGuard:false})
  const {field,state,host}=ui
  noChecks(ui)
  field('result').value=JSON.stringify({...saved,maximumDuration:300,duration:60})
  field('fields').oninput({type:'input',target:field('result')})
  a.equal(field('enabled').checked,true)
  a.equal(field('control').disabled,true)
  a.equal(field('control').checked,false)
  noChecks(ui)
  let staged
  host.updatePluginConfig=async blocks=>{staged=structuredClone(blocks);return blocks}
  await field('apply').onclick()
  a.equal(staged.length,1)
  a.equal(staged[0].platform,platform)
  a.equal(staged[0].enableControl,false)
  a.equal(staged[0].enabled,true)
  a.match(field('message').textContent,/Ready to save.*water is off.*restart/i)
  a.match(field('message').textContent,/reopen.*manual/i)
  a.deepEqual(state.calls,[])
  a.equal(state.writes,0)
})

test('UI X keeps timer checks for both aliases and rechecks the host before sending an address',async()=>{
  for(const record of [saved,qualified]){
    const {field,state,host,offered}=await open({blocks:[record]})
    a.equal(field('status-first').hidden,true)
    a.equal(offered(),true)
    a.equal(field('snapshot').hidden,false)
    a.equal(field('placement').hidden,false)
    a.deepEqual(state.calls,[])
    const wait=deferred()
    host.getPluginConfig=()=>wait.promise
    field('placement').open=true
    const timing=field('time-idle').onclick()
    delete host.disableSaveButton
    wait.resolve([record])
    await timing
    a.deepEqual(state.calls,[])
    a.equal(state.writes,0)
  }
})
