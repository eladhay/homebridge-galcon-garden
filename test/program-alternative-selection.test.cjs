'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {saved,settle,deferred}=require('./weekly-editor-fixture.cjs')
const {
  trusted,plans,record,expected,catalog,read,confirm,lookup,copied,unchanged,closed
}=require('./program-alternatives-fixture.cjs')

test('Preview rechecks the settings and the exact selection after a delayed host reply',async()=>{
  for(const reason of ['link','selection','draft','timeout','close']){
    const ui=await copied(),{state,panel,$,choice,preview,pageEvents}=ui,gate=deferred()
    await ui.request(catalog(385))
    ui.choose('today-3')
    const reads=state.reads
    state.pauseConfig=gate.promise
    const loading=preview.onclick(trusted)
    await settle()
    a.equal(state.reads,reads+1)
    a.equal(preview.disabled,true)
    a.deepEqual(JSON.parse(panel.encode()),expected('weekly'))
    if(reason==='link')state.blocks[0].addressType='random'
    if(reason==='selection')choice.value='tomorrow-3'
    if(reason==='draft')$('day1').onclick()
    if(reason==='timeout')await ui.advance(10001)
    if(reason==='close')pageEvents.programs([{attributeName:'open',oldValue:''},{attributeName:'open',oldValue:null}])
    const draft=panel.encode()
    gate.resolve()
    await loading
    if(reason==='link')state.blocks[0].addressType=saved.addressType
    await preview.onclick(trusted)
    a.equal(panel.encode(),draft,reason)
    closed(ui)
    unchanged(ui)
  }
})
test('a lookup checks the saved timer before sending and cannot reuse a changed link',async()=>{
  const ui=await copied(),{state,preview,panel}=ui
  state.blocks[0].addressType='random'
  await ui.request()
  state.blocks[0].addressType=saved.addressType
  await preview.onclick(trusted)
  a.deepEqual(JSON.parse(panel.encode()),expected('weekly'))
  unchanged(ui,[read,confirm])
})
test('an identical new reading retires the selected plan and needs a new confirmation',async()=>{
  const ui=await copied(),{f,state,panel,preview,find}=ui
  await ui.request(catalog(385))
  ui.choose('today-3')
  a.equal(preview.disabled,false)
  state.answer=()=>record(plans.weekly)
  await f('read-program').onclick()
  closed(ui)
  await preview.onclick(trusted)
  await find.onclick(trusted)
  a.deepEqual(JSON.parse(panel.encode()),expected('weekly'))
  unchanged(ui,[read,confirm,lookup,read])
})
test('a late catalog cannot follow edits, a different timer, restored selection or a lost visit',async()=>{
  for(const reason of ['timeout','sleep','binding','selection','draft','zone','close','hide','clock']){
    const ui=await copied(),{f,$,find,choice,state,panel,preview,pageEvents,document}=ui
    const gate=deferred(),job=ui.request(gate.promise)
    await settle()
    a.equal(f('read-program').disabled,true)
    a.equal(f('apply').disabled,true)
    await find.onclick(trusted)
    await preview.onclick(trusted)
    unchanged(ui)
    if(reason==='timeout'||reason==='sleep')await ui.advance(15001,reason==='sleep')
    if(reason==='clock')await ui.advance(-1,true)
    if(reason==='binding')state.blocks[0].addressType='random'
    if(reason==='selection')choice.value='today-3'
    if(reason==='draft'){$('day1').onclick();$('day1').onclick()}
    if(reason==='zone')$('planZone').value='Europe/Paris'
    if(reason==='close'){
      f('stored').open=false
      f('stored').open=true
      pageEvents.stored([{attributeName:'open',oldValue:''},{attributeName:'open',oldValue:null}])
      f('stored').ontoggle()
    }
    if(reason==='hide'){
      document.hidden=true
      pageEvents.visibilitychange()
      document.hidden=false
      pageEvents.visibilitychange()
    }
    gate.resolve(catalog())
    await job
    if(reason==='binding')state.blocks[0].addressType=saved.addressType
    if(reason==='zone')$('planZone').value='UTC'
    closed(ui)
    await preview.onclick(trusted)
    a.deepEqual(JSON.parse(panel.encode()),expected('weekly'),reason)
    unchanged(ui)
  }
})
test('a trusted choice is consumed and cannot overwrite a later edit or survive expiry',async()=>{
  for(const reason of ['draft','silent','zone','away','slept','elapsed','retired','margin']){
    const ui=await copied('weekly',reason==='margin'?327*60000:0),{f,$,preview,panel}=ui
    // The original read has a five-minute limit, even with a recent inventory response.
    if(reason==='elapsed')await ui.advance(240000)
    await ui.request(catalog(385))
    ui.choose('tomorrow-3')
    a.equal(preview.disabled,false,reason)
    if(reason==='draft')$('day1').onclick()
    if(reason==='silent')$('cycleTime').value='04:00'
    if(reason==='zone'){$('planZone').value='Europe/Paris';$('planZone').oninput()}
    if(reason==='away'){f('stored').open=false;f('stored').ontoggle();f('stored').open=true}
    if(reason==='slept')await ui.advance(2500,true)
    if(reason==='elapsed')await ui.advance(60000)
    if(reason==='retired')panel.interruptedStored()
    if(reason==='margin')await ui.advance(180001)
    const edited=panel.encode()
    await preview.onclick(trusted)
    a.equal(panel.encode(),edited,reason)
    closed(ui)
    unchanged(ui)
  }
})
