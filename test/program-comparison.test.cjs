'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {saved,settle,deferred}=require('./weekly-editor-fixture.cjs')
const {
  trusted,initial,peer,current,week,cycle,plans,names,record,expected,catalog,read,confirm,
  lookup,start,copied,unchanged,closed,six,lastReview,families
}=require('./program-alternatives-fixture.cjs')

function comparisonOnly({f,preview}){
  const warning=f('alternative-limit')
  a.equal(warning.hidden,false)
  a.match(warning.textContent,/^Comparison only\./)
  for(const text of ['Reading date 2027-01-01','UTC','06:00','33 minutes','Read the timer again on a new day'])
    a.ok(warning.textContent.includes(text),warning.textContent)
  a.equal(preview.hidden,false)
  a.equal(preview.disabled,true)
  a.equal(f('change-check').disabled,true)
  a.equal(f('change-review').hidden,true)
  a.equal(f('change-agree').checked,false)
  a.equal(f('change-save').disabled,true)
}
test('a fresh Weekly copy after the selected hour can compare an enrolled duration without changing the draft',async()=>{
  const ui=await copied('weekly',390*60000),{f,choice,list,preview,panel}=ui
  unchanged(ui,[read,confirm])
  await ui.request(catalog(3))
  a.deepEqual(list(),['','weekly-14'])
  a.equal(choice.value,'')
  ui.choose('weekly-14')
  comparisonOnly(ui)
  const detail=f('alternative-note').textContent
  for(const text of ['UTC','06:00','14 min','Weekly'])a.ok(detail.includes(text),detail)
  await preview.onclick(trusted)
  a.deepEqual(JSON.parse(panel.encode()),expected('weekly'))
  unchanged(ui)
})
test('the complete Linux review window stays eligible through the last millisecond',async()=>{
  for(const when of [six-33*60000,lastReview]){
    const ui=await copied('weekly',when)
    await ui.request(catalog(3))
    ui.choose('weekly-14')
    a.equal(ui.f('alternative-limit').hidden,true)
    a.equal(ui.preview.disabled,false)
    await ui.preview.onclick(trusted)
    a.deepEqual(JSON.parse(ui.panel.encode()),expected('weekly-14'))
    unchanged(ui)
  }
})
test('a comparison states the stored Cyclic delay without inferring a first run or offering a past start',async()=>{
  for(const when of [lastReview+1,six-1,six,six+1]){
    const ui=await copied('weekly',when)
    await ui.request(catalog(385))
    const options=when<six?['today-3','tomorrow-3']:['tomorrow-3']
    a.deepEqual(ui.list(),['',...options],String(when))
    for(const id of options){
      const label=id==='today-3'?'Delay 0 days':'Delay 1 day'
      a.equal(ui.choice.options[ui.list().indexOf(id)].label,label+' · Cyclic every 3 days · 15 min')
      ui.choose(id)
      comparisonOnly(ui)
      const text=ui.f('alternative-note').textContent
      for(const part of ['UTC','06:00','15 min',label])a.ok(text.includes(part),text)
      a.doesNotMatch(text,/\b(?:Today|Tomorrow|First day)\b|\d{4}-\d{2}-\d{2}/i)
      a.deepEqual(JSON.parse(ui.panel.encode()),expected('weekly'))
      unchanged(ui)
    }
  }
})
test('a comparison cannot load a preview, open a change review or save by forcing disabled controls',async()=>{
  for(const when of [lastReview+1,six+1]){
    const ui=await copied('weekly',when),{f,state,preview}=ui
    await ui.find.onclick({isTrusted:false})
    unchanged(ui,[read,confirm])
    await ui.request(catalog(3))
    ui.choose('weekly-14')
    comparisonOnly(ui)
    const reads=state.reads
    preview.disabled=false
    await preview.onclick(trusted)
    a.equal(state.reads,reads)
    a.deepEqual(JSON.parse(ui.panel.encode()),expected('weekly'))
    // Even a later valid manual edit plus restored controls cannot recover
    // a review using the copy that was limited to comparison.
    ui.$('planMinutes').value='14'
    ui.$('planMinutes').oninput()
    f('fields').oninput({type:'input',target:f('planner')})
    f('change').hidden=false
    f('change').open=true
    f('change-check').hidden=false
    f('change-check').disabled=false
    await f('change-check').onclick(trusted)
    a.equal(f('change-review').hidden,true)
    const agree=f('change-agree')
    agree.checked=true
    agree.onchange({target:agree,isTrusted:true})
    f('change-save').disabled=false
    await f('change-save').onclick(trusted)
    unchanged(ui)
  }
})
test('a fresh comparison after an expired review cannot reuse its agreement, challenge or offered plan',async()=>{
  const ui=await copied('weekly',six-33*60000),{f,state}=ui
  await ui.request(catalog(3))
  ui.choose('weekly-14')
  await ui.preview.onclick(trusted)
  f('change').open=true
  const change={field:'duration',current:15,proposed:14}
  state.answer=()=>({state:'matched',...change,challenge:'cd'.repeat(24),seconds:5})
  await f('change-check').onclick(trusted)
  const agree=f('change-agree')
  agree.checked=true
  agree.onchange({target:agree,isTrusted:true})
  a.equal(f('change-save').disabled,false)
  await ui.advance(34000)
  a.equal(f('change-save').disabled,true)
  state.answer=()=>record(plans.weekly)
  await f('read-program').onclick()
  f('review-copy').onclick()
  await f('copy-draft').onclick()
  await ui.request(catalog(3))
  ui.choose('weekly-14')
  comparisonOnly(ui)
  await f('change-save').onclick(trusted)
  a.deepEqual(JSON.parse(ui.panel.encode()),expected('weekly'))
  unchanged(ui,[read,confirm,lookup,['/review-change',{...peer,...current,...change,nextDay:false,confirm:'review-change'}],
    ['/cancel-change',{}],read,confirm,lookup])
})
test('after the selected hour only same-family remembered plans can be compared for every Weekly source',async()=>{
  for(const from of names.filter(id=>plans[id].mode==='weekly')){
    const ui=await copied(from,six+1)
    await ui.request()
    const options=names.filter(to=>from!==to&&!to.startsWith('today-')&&families.some(([,family])=>from in family&&to in family))
    a.deepEqual(ui.list(),['',...options],from)
    for(const to of options){
      ui.choose(to)
      comparisonOnly(ui)
      const plan=plans[to],details=ui.f('alternative-note').textContent
      a.ok(details.includes(plan.plan.starts?.[3]??plan.plan.at),details)
      a.ok(details.includes(plan.minutes+' min'),details)
      if(plan.plan.days?.length<7){
        const selected=plan.plan.days.map(i=>'Sun Mon Tue Wed Thu Fri Sat'.split(' ')[i])
        a.deepEqual(details.match(/Sun|Mon|Tue|Wed|Thu|Fri|Sat/g),selected)
      }
      a.deepEqual(JSON.parse(ui.panel.encode()),expected(from))
      unchanged(ui)
    }
  }
})
test('a cutoff never converts an existing selection or delayed lookup into a different offer',async()=>{
  for(const boundary of [lastReview,six-1])for(const pending of [false,true]){
    const ui=await copied('weekly',boundary),gate=deferred()
    const job=ui.request(pending?gate.promise:catalog(385))
    await settle()
    if(!pending){
      ui.choose('today-3')
      a.equal(ui.preview.disabled,boundary!==lastReview)
    }
    await ui.advance(1)
    ui.pageEvents.focus()
    gate.resolve(catalog(385))
    await job
    await ui.preview.onclick(trusted)
    await ui.find.onclick(trusted)
    closed(ui)
    a.equal(ui.box.hidden,true)
    a.equal(ui.f('alternative-limit').hidden,true)
    a.deepEqual(JSON.parse(ui.panel.encode()),expected('weekly'))
    unchanged(ui)
  }
})
test('a comparison cannot survive a date boundary, clock correction, lost visit, edit, or expired reading',async()=>{
  for(const reason of ['midnight','elapsed','back','sleep','hide','reopen','edit','silent','interrupt']){
    const ui=await copied('weekly',reason==='midnight'?86400000-1:six+1),{f,$,panel,pageEvents}=ui
    if(reason==='elapsed')await ui.advance(240000)
    await ui.request(catalog(3))
    ui.choose('weekly-14')
    comparisonOnly(ui)
    if(reason==='midnight')await ui.advance(1)
    if(reason==='elapsed')await ui.advance(60000)
    if(reason==='back')await ui.advance(-2100000,true)
    if(reason==='sleep')await ui.advance(2500,true)
    if(reason==='hide'){
      ui.document.hidden=true
      pageEvents.visibilitychange()
      ui.document.hidden=false
      pageEvents.visibilitychange()
    }
    if(reason==='reopen')pageEvents.programs([{attributeName:'open',oldValue:''},{attributeName:'open',oldValue:null}])
    if(reason==='edit'){$('day1').onclick();$('day1').onclick()}
    if(reason==='silent')$('cycleTime').value='04:00'
    if(reason==='interrupt')panel.interruptedStored()
    pageEvents.pageshow()
    closed(ui)
    a.equal(ui.box.hidden,true,reason)
    a.equal(f('alternative-limit').hidden,true)
    a.equal(f('alternative-note').textContent,'')
    const draft=panel.encode()
    await ui.preview.onclick(trusted)
    await ui.find.onclick(trusted)
    a.equal(panel.encode(),draft)
    unchanged(ui)
  }
})
test('a comparison rejects pending receipts and incomplete or foreign inventory without a recovery shortcut',async()=>{
  for(const reply of [{state:'pending'},{...catalog(3),before:'weekly',after:'weekly-14'},
    catalog(0),catalog(1),catalog(2),catalog(2048),catalog(16387),{...catalog(),extra:true}]){
    const ui=await copied('weekly',six+1)
    await ui.request(reply)
    closed(ui)
    a.equal(ui.f('learn-task').value,'capture')
    a.equal(ui.f('learn-to').value,'')
    await ui.preview.onclick(trusted)
    a.deepEqual(JSON.parse(ui.panel.encode()),expected('weekly'))
    unchanged(ui)
  }
})
test('a delayed comparison cannot revive a changed link, selection, draft or hidden visit',async()=>{
  for(const reason of ['wrong link','control','selection','draft','zone','hide','close','timeout','midnight']){
    const ui=await copied('weekly',reason==='midnight'?86400000-1:six+1)
    const {f,$,state,pageEvents}=ui,gate=deferred(),job=ui.request(gate.promise)
    await settle()
    unchanged(ui)
    if(reason==='wrong link')state.blocks[0].addressType='random'
    if(reason==='control')state.blocks[0].enableControl=true
    if(reason==='selection')ui.choice.value='weekly-14'
    if(reason==='draft'){$('day1').onclick();$('day1').onclick()}
    if(reason==='zone')$('planZone').value='Europe/Paris'
    if(reason==='hide'){ui.document.hidden=true;pageEvents.visibilitychange()}
    if(reason==='close')pageEvents.stored([{attributeName:'open',oldValue:''},{attributeName:'open',oldValue:null}])
    if(reason==='timeout')await ui.advance(15001)
    if(reason==='midnight')await ui.advance(1)
    gate.resolve(catalog(3))
    await job
    if(reason==='wrong link'||reason==='control')state.blocks=[{...saved,enableScheduleEdits:true}]
    if(reason==='zone')$('planZone').value='UTC'
    closed(ui)
    a.equal(f('change-review').hidden,true)
    await ui.preview.onclick(trusted)
    a.deepEqual(JSON.parse(ui.panel.encode()),expected('weekly'),reason)
    unchanged(ui)
  }
})
test('late comparisons require a supported Weekly reading and an unambiguous local hour, including past DST edges',async()=>{
  for(const [source,when,zone='UTC'] of [
    [week(63),six+1],[week(127,15,'06:13'),six+1],[week(127,12),six+1],
    [cycle(),six+1],[cycle(4),six+1],
    [week(127,15,'02:00'),Date.UTC(2027,2,14,12)-initial,'America/New_York'],
    [week(127,15,'01:00'),Date.UTC(2027,10,7,15)-initial,'America/New_York']
  ]){
    const ui=await start(),{f,$,state,panel}=ui
    await ui.advance(when)
    $('planZone').value=zone
    $('planZone').oninput()
    state.answer=()=>record(source)
    await f('read-program').onclick()
    f('review-copy').onclick()
    await f('copy-draft').onclick()
    a.deepEqual(JSON.parse(panel.encode()).plan,source.plan)
    await ui.find.onclick(trusted)
    a.equal(ui.box.hidden,true,zone)
    unchanged(ui,[read,confirm])
  }
})
test('late comparison uses the garden date and omits delayed Cyclic when tomorrow crosses a clock change',async()=>{
  const zone='America/New_York'
  for(const [when,date,options] of [
    [initial,'2026-12-31',['','weekly-14','tomorrow-3']],
    [Date.UTC(2027,2,14),'2027-03-13',['','weekly-14']]
  ]){
    const ui=await start(),{f,$,state}=ui
    await ui.advance(when-initial)
    $('planZone').value=zone
    $('planZone').oninput()
    f('learn-hour').value='8'
    state.answer=()=>record(week(127,15,'18:00'))
    await f('read-program').onclick()
    f('review-copy').onclick()
    await f('copy-draft').onclick()
    await ui.request(catalog(387))
    const data={...peer,date,hour:18,zone,confirm:'catalog-program'}
    unchanged(ui,[read,confirm,['/catalog-program',data]])
    a.deepEqual(ui.list(),options)
    ui.choose('weekly-14')
    const limit=f('alternative-limit').textContent
    for(const part of [zone,date,'18:00'])a.ok(limit.includes(part),limit)
    a.match(f('alternative-note').textContent,/18:00 · 14 min · America\/New_York/)
    a.equal(ui.preview.disabled,true)
    a.deepEqual(JSON.parse(ui.panel.encode()),{...expected('weekly'),...week(127,15,'18:00'),zone})
  }
})
test('a hidden warning, substituted selection or untrusted click cannot repurpose a comparison',async()=>{
  for(const reason of ['warning','wording','choice','label','untrusted','box']){
    const ui=await copied('weekly',six+1)
    await ui.request(catalog(259))
    ui.choose('weekly-14')
    comparisonOnly(ui)
    if(reason==='warning')ui.f('alternative-limit').hidden=true
    if(reason==='wording')ui.f('alternative-limit').textContent='Ready'
    if(reason==='choice')ui.choice.value='tomorrow-3'
    if(reason==='label')ui.choice.options[1].label='Changed'
    if(reason==='untrusted')ui.choose('tomorrow-3',{isTrusted:false})
    if(reason==='box')ui.box.hidden=true
    await ui.preview.onclick(trusted)
    await ui.find.onclick(trusted)
    closed(ui)
    a.equal(ui.box.hidden,true)
    a.deepEqual(JSON.parse(ui.panel.encode()),expected('weekly'))
    unchanged(ui)
  }
})
