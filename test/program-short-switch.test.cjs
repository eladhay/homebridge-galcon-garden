'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {
  trusted,peer,current,expected,catalog,read,confirm,lookup,start,copied,unchanged,closed,
  lastReview,switchDeadline,shortNames,weeklyReference,shortChange,ticket,matched
}=require('./program-alternatives-fixture.cjs')

async function switchPreview(n,reply=weeklyReference){
  const ui=await copied(shortNames[n]),{f,panel}=ui
  await ui.request(reply)
  const id='short-cycle-'+(1-n)
  a.deepEqual(ui.list(),n?['',id,'short-delay-1']:['',id,'short-next-cycle-1'])
  a.equal(ui.preview.disabled,true)
  a.match(ui.choice.options[1].label,/^Calculated · /)
  a.match(ui.choice.options[1].label,n?/Weekly.*1 min/:/Today.*every 3 days.*1 min/)
  ui.choose(id)
  const detail=f('alternative-note').textContent
  a.match(detail,/remembered one-minute Weekly plan/)
  a.match(detail,n?/Weekly · Every day · Start 4 only/:/Cyclic · Every 3 days · First day 2027-01-01 · Delay 0 days/)
  a.equal(f('alternative-fill').hidden,true)
  a.deepEqual(JSON.parse(panel.encode()),expected(shortNames[n]))
  await ui.preview.onclick(trusted)
  a.deepEqual(JSON.parse(panel.encode()),expected(shortNames[1-n]))
  closed(ui)
  a.ok(f('change-review').hidden&&f('change-save').disabled)
  unchanged(ui)
  f('change').open=true
  return ui
}
test('calculated one-minute alternatives require an exact check and new assent each way',async()=>{
  for(const n of [0,1]){
    const ui=await switchPreview(n),{f,state}=ui
    const body={...peer,...current,...shortChange(n),nextDay:false}
    const check=['/review-change',{...body,confirm:'review-change'}]
    state.answer=()=>matched(n)
    await f('change-check').onclick(trusted)
    const agree=f('change-agree'),save=f('change-save')
    a.equal(f('change-review').hidden,false)
    a.match(f('change-alert').textContent,/remembered one-minute Weekly plan/)
    switchDeadline(f('change-alert').textContent)
    a.match(f(n?'change-before':'change-after').textContent,/Every 3 days.*Delay 0 days.*06:00 · 1 min · UTC/)
    a.match(f(n?'change-after':'change-before').textContent,/Every day · Start 4 only · 06:00 · 1 min · UTC/)
    a.ok(!agree.checked&&save.disabled)
    agree.checked=true
    agree.onchange({target:agree,isTrusted:false})
    await save.onclick(trusted)
    unchanged(ui,[read,confirm,lookup,check])
    agree.onchange({target:agree,isTrusted:true})
    state.answer=()=>({state:'stored'})
    await save.onclick(trusted)
    await save.onclick(trusted)
    unchanged(ui,[read,confirm,lookup,check,['/save-change',{...body,confirm:'save-change',challenge:ticket}]])
    const note=f('change-note').textContent
    a.match(note,/Program stored/)
    a.ok(note.includes(n?'Weekly · 1 min per run.':'Cyclic · 1 min per run.'))
    a.equal(note.includes('A longer duration requires a separate change.'),n===1)
    a.doesNotMatch(note,/\d\d:\d\d|UTC|\b(tomorrow|today)\b|short_cycle/i)
  }
})
test('the calculated option needs the exact reference and cannot displace a named switch',async()=>{
  for(const n of [0,1]){
    for(const reply of [catalog(0),catalog(1),catalog(2048),{...weeklyReference,extra:1},
      {...catalog(4096),seed:12},{...catalog(8192),seed:13},
      {...weeklyReference,before:'sc-0',after:'sc-1'}]){
      const ui=await copied(shortNames[n])
      await ui.request(reply)
      closed(ui)
      ui.choose('short-cycle-'+(1-n))
      await ui.preview.onclick(trusted)
      a.deepEqual(JSON.parse(ui.panel.encode()),expected(shortNames[n]))
      unchanged(ui)
    }
    const ui=await copied(shortNames[n])
    await ui.request({...catalog(6144),seed:11})
    a.deepEqual(ui.list(),n?['','weekly-1','short-delay-1']:['','today-3-short','short-next-cycle-1'])
    ui.choose('short-cycle-'+(1-n))
    await ui.preview.onclick(trusted)
    a.deepEqual(JSON.parse(ui.panel.encode()),expected(shortNames[n]))
    unchanged(ui)
  }
  for(const [source,when] of [['weekly',0],['today-3',0],['tomorrow-3-short',lastReview+1],
    ['tomorrow-3',0],['weekly-1',lastReview+1]]){
    const ui=await copied(source,when)
    await ui.request(weeklyReference)
    closed(ui)
    unchanged(ui)
  }
})
test('calculated alternatives stay bound to the selected preview and visit',async()=>{
  for(const problem of ['replaced','same draft','elapsed','changed link','hidden','rain','changed clock']){
    const ui=await switchPreview(1),{f,state,panel}=ui
    if(problem==='replaced')panel.load(JSON.stringify(expected('weekly-14')))
    if(problem==='same draft')panel.load(panel.encode())
    if(problem==='elapsed')await ui.advance(300001)
    if(problem==='changed clock')await ui.advance(120000,true)
    if(problem==='changed link')state.blocks[0].addressType='random'
    if(problem==='hidden'){
      ui.document.hidden=true
      ui.pageEvents.visibilitychange()
      ui.document.hidden=false
    }
    if(problem==='rain')ui.$('rainOpt').checked=true
    state.answer=()=>matched(1)
    await f('change-check').onclick(trusted)
    a.equal(f('change-review').hidden,true,problem)
    a.deepEqual(state.calls,[read,confirm,lookup],problem)
    a.equal(state.writes,0)
  }
})
test('a cancelled, changed or mismatched switch cannot save and a lost reply cannot replay',async()=>{
  for(const n of [0,1])for(const problem of ['cancel','changed','wrong route','wrong direction','expired','lost','pending']){
    const ui=await switchPreview(n),{f,state}=ui
    state.answer=()=>problem==='wrong route'?{...matched(n),field:'one_minute_mode'}:
      problem==='pending'?{state:'pending'}:problem==='wrong direction'?matched(1-n):matched(n)
    await f('change-check').onclick(trusted)
    if(problem==='cancel')f('change-cancel').onclick(trusted)
    if(problem==='changed')f('change-alert').textContent='Different impact'
    if(problem==='expired')await ui.advance(35000)
    const target=f('change-agree')
    target.checked=true
    target.onchange({target,isTrusted:true})
    state.answer=()=>{throw Error('lost')}
    await f('change-save').onclick(trusted)
    await f('change-save').onclick(trusted)
    a.deepEqual(state.calls.map(([path])=>path),['/program-status','/confirm-program','/catalog-program',
      '/review-change',problem==='lost'?'/save-change':'/cancel-change'],problem)
    if(problem==='lost'){
      a.match(f('change-note').textContent,/Do not repeat Save/)
      a.match(f('change-note').textContent,/next irrigation in Galcon BT/)
    }
    if(problem==='lost')switchDeadline(f('change-note').textContent)
    if(problem==='pending'){
      const message=f('change-note').textContent
      a.match(message,/previous save is pending.*Find remembered plans.*No new save requested/)
      a.doesNotMatch(message,/Weekly|Cyclic|midnight|same garden day/)
    }
    a.equal(state.writes,0)
  }
})
test('a switch receipt names the verified side and clears the consumed choice',async()=>{
  for(const n of [0,1])for(const reply of ['original','proposed','clear','pending','wait','bad']){
    const ui=await start(),{f,state}=ui
    f('learn').open=true
    f('learn-hour').value='6'
    f('fields').onchange({target:f('learn-hour')})
    state.answer=()=>({...weeklyReference,before:'sc-'+n,after:'sc-'+(1-n)})
    await f('learn-list').onclick(trusted)
    state.answer=()=>reply==='bad'?{state:'proposed',extra:1}:{state:reply}
    await f('learn-action').onclick(trusted)
    const note=f('learn-result').textContent
    const matched=reply==='original'||reply==='proposed'
    const weekly=(reply==='original'?n:1-n)===0
    if(matched){
      a.ok(note.includes((weekly?'Weekly':'Cyclic')+' · 1 min per run.'),note)
      a.doesNotMatch(note,/\d\d:\d\d|UTC|\b(tomorrow|today)\b|short_cycle|sc-\d/i)
    }else a.doesNotMatch(note,/min per run|receipt is closed/)
    a.equal(note.includes('A longer duration requires a separate change.'),matched&&weekly)
    if(matched||reply==='clear'){
      a.equal(f('learn-action').disabled,true)
      a.equal(f('learn-from').value,'')
      a.equal(f('learn-to').value,'')
      a.equal(f('learn-list-result').textContent,'')
    }
    unchanged(ui,[lookup,['/recover-program',{...peer,...current,...shortChange(n),nextDay:false,firstWeekly:false,confirm:'recover-program'}]])
  }
})
