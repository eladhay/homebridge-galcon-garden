'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {saved,settle,deferred}=require('./weekly-editor-fixture.cjs')
const {
  trusted,peer,week,cycle,plans,record,expected,catalog,read,confirm,lookup,start,copied,
  unchanged,closed
}=require('./program-alternatives-fixture.cjs')

test('manual, unlinked, disabled, incomplete and unmarked hosts never expose the lookup',async()=>{
  for(const options of [{integrated:false},{blocks:[]},{blocks:[{...saved,enabled:false}]},
    {blocks:[{...saved,enableControl:true}]},{practice:true},{request:false},{saveGuard:false},
    {missing:'learn-hour'},{missing:'alternative-note'},{missing:'alternative-fill'}]){
    const ui=await start(options),{f,find,preview,state,box}=ui
    a.equal(find.onclick,undefined)
    a.equal(f('alternative-fill').onclick,undefined)
    a.equal(preview.onclick,undefined)
    a.notEqual(box.hidden,false)
    if(options.integrated===false||options.blocks?.[0]?.enableControl){
      state.answer=()=>record(plans.weekly)
      await f('read-program').onclick()
      if(options.integrated===false){
        f('review-copy').onclick()
        await f('copy-draft').onclick()
        a.deepEqual(state.calls,[read,confirm])
      }else a.deepEqual(state.calls.map(([path])=>path),['/view-program'])
      a.equal(find.onclick,undefined)
      a.notEqual(box.hidden,false)
    }else a.deepEqual(state.calls,[])
    a.equal(state.writes,0)
  }
})
test('a missing or mismatched confirmation cannot authorize a lookup even while Copy is pending',async()=>{
  for(const bad of [null,{state:'busy'},record(plans['tomorrow-3'])]){
    const ui=await start(),{f,state,box,panel,find}=ui,gate=deferred()
    const draft=panel.encode()
    state.answer=()=>record(plans.weekly)
    await f('read-program').onclick()
    await find.onclick(trusted)
    f('review-copy').onclick()
    await find.onclick(trusted)
    unchanged(ui,[read])
    state.answer=()=>gate.promise
    const copy=f('copy-draft').onclick()
    await settle()
    await find.onclick(trusted)
    gate.resolve(bad)
    await copy
    await find.onclick(trusted)
    a.notEqual(box.hidden,false)
    a.equal(panel.encode(),draft)
    unchanged(ui,[read,confirm])
  }
})
test('non-preset plans can look up a return without prefilling a capture or providing automatic fallback',async()=>{
  for(const source of [week(63),week(127,15,'06:13'),week(127,13),{...cycle(),minutes:12},
    week(7,1),week(127,1,'06:05'),{...cycle(6),minutes:1},{...cycle(4),minutes:1}]){
    const ui=await start(),{state,f,panel,find,box}=ui
    state.answer=()=>record(source)
    await f('read-program').onclick()
    f('review-copy').onclick()
    await f('copy-draft').onclick()
    a.deepEqual(JSON.parse(panel.encode()).plan,source.plan)
    const outside=source.plan.starts?.[3]==='06:13'
    a.equal(box.hidden,!!outside)
    unchanged(ui,[read,confirm])
    state.answer=()=>catalog(0)
    await find.onclick(trusted)
    a.equal(f('alternative-fill').hidden,true)
    await f('alternative-fill').onclick(trusted)
    a.equal(f('learn-from').value,'')
    a.ok(f('return-preview').hidden&&f('return-preview').disabled)
    a.deepEqual(JSON.parse(panel.encode()).plan,source.plan)
    unchanged(ui,outside?[read,confirm]:[read,confirm,lookup])
  }
})
test('a zero-delay four-day response is outside the readable family even with one minute',async()=>{
  const {state,f,panel,box}=await start()
  const before=panel.encode()
  state.answer=()=>record({...cycle(4,true),minutes:1})
  await f('read-program').onclick()
  a.equal(f('stored-card').hidden,true)
  a.ok(box.hidden)
  a.equal(panel.encode(),before)
  a.deepEqual(state.calls,[read])
  a.equal(state.writes,0)
})
test('a delayed Copy does not restart the original reading lifetime',async()=>{
  const ui=await start(),{state,f,panel,find}=ui
  state.answer=()=>record(plans.weekly)
  await f('read-program').onclick()
  f('review-copy').onclick()
  await ui.advance(240000)
  await f('copy-draft').onclick()
  a.deepEqual(JSON.parse(panel.encode()),expected('weekly'))
  await ui.advance(60000)
  await find.onclick(trusted)
  closed(ui)
  unchanged(ui,[read,confirm])
})
test('the original local date, hour and zone govern lookup even with a different enrollment selector',async()=>{
  const ui=await start(),{f,$,state}=ui
  $('planZone').value='America/New_York'
  $('planZone').oninput()
  f('learn-hour').value='7'
  state.answer=()=>record(week(127,15,'23:05'))
  await f('read-program').onclick()
  f('review-copy').onclick()
  await f('copy-draft').onclick()
  await ui.request(catalog(5))
  unchanged(ui,[read,confirm,['/catalog-program',{...peer,date:'2026-12-31',hour:23,zone:'America/New_York',confirm:'catalog-program'}]])
  a.deepEqual(ui.list(),['','weekly'])
  ui.choose('weekly')
  await ui.preview.onclick(trusted)
  a.deepEqual(JSON.parse(ui.panel.encode()),{...expected('weekly'),...week(127,15,'23:00'),zone:'America/New_York'})
  a.equal(state.calls.length,3)
})
test('an interrupted, malformed or incomplete inventory offers no plan or recovery action',async()=>{
  const pending={...catalog(),before:'weekly',after:'tomorrow-3'}
  for(const result of [null,{state:'pending'},pending,{...pending,after:'-'},catalog(0),catalog(2),
    catalog(2048),catalog(16385),catalog(3.5),catalog('257'),{...catalog(),extra:true},
    // An enrolled destination without an enrolled source is insufficient.
    catalog(129),catalog(256)]){
    const ui=await copied('tomorrow-3'),{f,panel,preview}=ui
    await ui.request(result)
    closed(ui)
    if(result===pending)a.match(f('alternative-note').textContent,/pending.*Verify an interrupted save/)
    await preview.onclick(trusted)
    a.equal(f('learn-task').value,'capture')
    a.equal(f('learn-to').value,'')
    a.deepEqual(JSON.parse(panel.encode()),expected('tomorrow-3'))
    unchanged(ui)
  }
})
test('trust is separate for lookup, selection and preview, including tampered choices',async()=>{
  for(const action of ['untrusted selection','blank','not listed','silent','text','untrusted preview','label','note','disabled']){
    const ui=await copied(),{find,choice,choose,panel,preview}=ui
    await find.onclick({isTrusted:false})
    unchanged(ui,[read,confirm])
    await ui.request(catalog(385))
    a.deepEqual(ui.list(),['','today-3','tomorrow-3'])
    if(action==='untrusted selection')choose('today-3',{isTrusted:false})
    else if(action==='not listed')choose('tomorrow-6')
    else{
      choose('today-3')
      if(action==='blank')choose('')
      if(action==='silent')choice.value='tomorrow-3'
      if(action==='text'||action==='label')choice.options[1][action]=choice.options[2][action]
      if(action==='note')ui.f('alternative-note').textContent='Cyclic · Every 3 days · First day 2027-01-02 · Delay 1 day · 06:00 · 15 min · UTC'
      if(action==='disabled')choice.options[1].disabled=true
    }
    await preview.onclick({isTrusted:action!=='untrusted preview'})
    a.deepEqual(JSON.parse(panel.encode()),expected('weekly'),action)
    unchanged(ui)
  }
})
test('refreshing the inventory removes the previous choice before the replacement reply',async()=>{
  const ui=await copied(),{choice,list,choose,preview,panel}=ui,gate=deferred()
  await ui.request(catalog(385))
  choose('today-3')
  a.equal(preview.disabled,false)
  const refresh=ui.request(gate.promise)
  await settle()
  closed(ui)
  await preview.onclick(trusted)
  gate.resolve(catalog(257))
  await refresh
  a.deepEqual(list(),['','tomorrow-3'])
  a.equal(choice.value,'')
  a.equal(preview.disabled,true)
  await preview.onclick(trusted)
  a.deepEqual(JSON.parse(panel.encode()),expected('weekly'))
  unchanged(ui,[read,confirm,lookup,lookup])
})
