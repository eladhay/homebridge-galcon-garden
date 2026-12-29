'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {
  trusted,initial,peer,current,plans,names,record,expected,catalog,read,confirm,lookup,
  start,copied,unchanged,closed,lastReview,interruptedPair,switchDeadline,weeklyReference,
  ticket,matched
}=require('./program-alternatives-fixture.cjs')

test('a delayed one-minute reference never supplies a named alternative or a switch request',async()=>{
  const name='tomorrow-3-short'
  const ui=await copied(name)
  await ui.request({...catalog(8192),seed:13})
  closed(ui)
  a.match(ui.f('alternative-note').textContent,/No compatible alternative/)
  const source=record(plans[name])
  for(const target of names){
    ui.panel.load(JSON.stringify(expected(target)))
    ui.panel.observeStored(source,initial)
    a.throws(()=>ui.panel.programChange(source,initial))
    const from=record(plans[target])
    ui.panel.load(JSON.stringify(expected(name)))
    ui.panel.observeStored(from,initial)
    a.throws(()=>ui.panel.programChange(from,initial))
  }
  unchanged(ui)
})

const tomorrowChange=n=>({field:'short_next_cycle',current:n,proposed:1-n})
const nextNames=['weekly-1','tomorrow-3-short']
const matchedNext=n=>({state:'matched',...tomorrowChange(n),challenge:ticket,seconds:35})
async function nextPreview(n,reply=weeklyReference){
  const ui=await copied(nextNames[n]),{f,panel,choice}=ui
  await ui.request(reply)
  const id='short-next-cycle-'+(1-n)
  a.equal(choice.value,'')
  a.equal(ui.preview.disabled,true)
  a.match(choice.options[ui.list().indexOf(id)].label,n?/Calculated · Weekly.*1 min/:/Calculated · Tomorrow.*every 3 days.*1 min/)
  ui.choose(id)
  const text=f('alternative-note').textContent
  a.match(text,/remembered one-minute Weekly plan/)
  a.match(text,n?/Weekly · Every day · Start 4 only/:/First day 2027-01-02 · Delay 1 day/)
  a.deepEqual(JSON.parse(panel.encode()),expected(nextNames[n]))
  await ui.preview.onclick(trusted)
  a.deepEqual(JSON.parse(panel.encode()),expected(nextNames[1-n]))
  closed(ui)
  a.ok(f('change-review').hidden&&f('change-save').disabled)
  unchanged(ui)
  f('change').open=true
  return ui
}
test('a distinct one-day delay can be selected in either direction only from a short Weekly reference',async()=>{
  for(const n of [0,1])for(const reply of [weeklyReference,catalog(),{...catalog(10240),seed:13}]){
    const ui=await nextPreview(n,reply),{f,state}=ui
    const body={...peer,...current,...tomorrowChange(n),nextDay:true}
    const check=['/review-change',{...body,confirm:'review-change'}]
    state.answer=()=>matchedNext(n)
    await f('change-check').onclick(trusted)
    a.equal(f('change-review').hidden,false)
    const alert=f('change-alert').textContent
    a.match(alert,n?/bring the next run forward to today/:/replaces today’s Weekly start.*delay of 1 day/)
    a.match(alert,/Earlier editors cannot reopen/)
    switchDeadline(alert)
    a.match(f(n?'change-before':'change-after').textContent,/Every 3 days · First day 2027-01-02 · Delay 1 day · 06:00 · 1 min · UTC/)
    a.match(f(n?'change-after':'change-before').textContent,/Every day · Start 4 only · 06:00 · 1 min · UTC/)
    const target=f('change-agree'),save=f('change-save')
    a.ok(!target.checked&&save.disabled)
    await save.onclick(trusted)
    unchanged(ui,[read,confirm,lookup,check])
    target.checked=true
    target.onchange({target,isTrusted:true})
    state.answer=()=>({state:'stored'})
    await save.onclick(trusted)
    await save.onclick(trusted)
    unchanged(ui,[read,confirm,lookup,check,['/save-change',{...body,confirm:'save-change',challenge:ticket}]])
    const note=f('change-note').textContent
    a.match(note,/Program stored/)
    a.ok(note.includes(n?'Weekly · 1 min per run.':'Cyclic · 1 min per run.'))
    a.equal(note.includes('A longer duration requires a separate change.'),n===1)
    a.doesNotMatch(note,/\d\d:\d\d|UTC|\b(tomorrow|today)\b|short_next_cycle/i)
  }
})
test('a delayed switch never accepts a same-day reply, changed preview, lost save or relabelled choice',async()=>{
  for(const n of [0,1]){
    for(const problem of ['today','stale','direction','withdrawn','lost','date','clock','altered','rain']){
      const ui=await nextPreview(n),{f,state,panel}=ui
      if(problem==='stale')panel.load(panel.encode())
      if(problem==='date')ui.$('startIn').value='2'
      if(problem==='rain')ui.$('rainOpt').checked=true
      if(problem==='clock')await ui.advance(300001)
      state.answer=()=>problem==='today'?matched(n):problem==='direction'?matchedNext(1-n):matchedNext(n)
      await f('change-check').onclick(trusted)
      if(problem==='withdrawn')f('change-cancel').onclick(trusted)
      if(problem==='altered')f(n?'change-before':'change-after').textContent='Today'
      const target=f('change-agree')
      target.checked=true
      target.onchange({target,isTrusted:true})
      state.answer=()=>{throw Error('lost')}
      await f('change-save').onclick(trusted)
      await f('change-save').onclick(trusted)
      const calls=state.calls.filter(([p])=>p==='/save-change')
      a.equal(calls.length,Number(problem==='lost'),problem+' '+n)
      if(problem==='lost'){
        a.equal(calls[0][1].field,'short_next_cycle')
        a.equal(calls[0][1].nextDay,true)
        a.match(f('change-note').textContent,/Do not repeat Save/)
        switchDeadline(f('change-note').textContent)
      }
    }
    const ui=await copied(nextNames[n])
    await ui.request(weeklyReference)
    const id='short-next-cycle-'+(1-n)
    ui.choice.options[ui.list().indexOf(id)].label='Calculated · Today'
    ui.choose(id)
    await ui.preview.onclick(trusted)
    a.deepEqual(JSON.parse(ui.panel.encode()),expected(nextNames[n]))
    unchanged(ui)
  }
})
test('a delayed switch needs a fresh copy, today’s editing window and the actual short Weekly anchor',async()=>{
  for(const n of [0,1]){
    for(const reply of [catalog(0),catalog(1),{...catalog(8192),seed:13},{...catalog(4096),seed:12},
        {...weeklyReference,before:'sn-0',after:'sn-1'}]){
      const ui=await copied(nextNames[n])
      await ui.request(reply)
      a.ok(!ui.list().includes('short-next-cycle-'+(1-n)))
      ui.choose('short-next-cycle-'+(1-n))
      await ui.preview.onclick(trusted)
      a.deepEqual(JSON.parse(ui.panel.encode()),expected(nextNames[n]))
      unchanged(ui)
    }
  }
  for(const from of names.filter(id=>!nextNames.includes(id))){
    const ui=await copied(from)
    await ui.request()
    a.ok(!ui.list().some(id=>id.startsWith('short-next-')),from)
  }
  const ui=await copied('weekly-1',lastReview+1)
  await ui.request()
  a.ok(!ui.list().includes('short-next-cycle-1'))
})
test('delayed receipts keep the original delay and deadline on both sides of midnight',async()=>{
  for(const n of [0,1])for(const outcome of ['cycle-pending','restored','wait','original','proposed']){
    const ui=await interruptedPair('sn-'+n,'sn-'+(1-n),86400000)
    const {f,state}=ui
    switchDeadline(f('learn-list-result').textContent)
    a.match(f('learn-list-result').textContent,/Original delay 1 day/)
    a.doesNotMatch(f('learn-list-result').textContent,/Original delay 0|sn-[01]/)
    a.ok(f('learn-from').disabled&&f('learn-to').disabled)
    state.answer=()=>({state:outcome})
    await ui.verify()
    const note=f('learn-result').textContent
    a.deepEqual(state.calls[1],['/recover-program',{...peer,...current,date:'2027-01-02',...tomorrowChange(n),
      nextDay:true,firstWeekly:true,confirm:'recover-program'}])
    if(outcome==='cycle-pending')a.match(note,/first day is unknown.*receipt stays open.*Do not repeat Save/)
    if(outcome==='restored')a.match(note,/first captured Weekly plan · 15 min per run.*receipt is closed/)
    if(outcome==='wait')switchDeadline(note)
    if(['original','proposed'].includes(outcome))a.ok(note.includes((outcome==='original'?n:1-n)?'Cyclic · 1 min':'Weekly · 1 min'))
    a.deepEqual(state.calls.map(([p])=>p),['/catalog-program','/recover-program'])
    a.equal(state.writes,0)
  }
  for(const [before,after,book] of [['sn-0','sc-1'],['sc-0','sn-1'],['sn-1','sn-1'],
      ['sn-0','sn-1',catalog(1)],['sn-0','sn-1',{...catalog(8192),seed:13}],['sn-2','sn-1']]){
    const {f,state}=await start()
    f('learn').open=true
    f('learn-hour').value='6'
    f('fields').onchange({target:f('learn-hour')})
    state.answer=()=>({...book||weeklyReference,before,after})
    await f('learn-list').onclick(trusted)
    a.equal(f('learn-task').value,'capture')
    a.equal(f('learn-from').value,'')
    a.equal(state.calls.length,1)
  }
})

const delays=['today-3-short','tomorrow-3-short']
const delayChange=n=>({field:'short_delay',current:n,proposed:1-n})
async function delayPreview(n,reply=weeklyReference){
  const ui=await copied(delays[n]),{f,choice,panel}=ui
  await ui.request(reply)
  const id='short-delay-'+(1-n)
  a.ok(ui.list().includes(id))
  a.equal(choice.value,'')
  a.equal(ui.preview.disabled,true)
  a.match(choice.options[ui.list().indexOf(id)].label,n?/Calculated · Today · Cyclic/:/Calculated · Tomorrow · Cyclic/)
  ui.choose(id)
  const detail=f('alternative-note').textContent
  a.ok(detail.includes('First day '+plans[delays[1-n]].plan.first))
  a.match(detail,/remembered one-minute Weekly plan/)
  a.deepEqual(JSON.parse(panel.encode()),expected(delays[n]))
  await ui.preview.onclick(trusted)
  a.deepEqual(JSON.parse(panel.encode()),expected(delays[1-n]))
  closed(ui)
  unchanged(ui)
  f('change').open=true
  return ui
}
test('change only the delay of a three-day one-minute cycle with one explicit save and no Weekly detour',async()=>{
  for(const n of [0,1])for(const reply of [weeklyReference,catalog(),{...catalog(10240),seed:13}]){
    const ui=await delayPreview(n,reply),{f,state}=ui
    const body={...peer,...current,...delayChange(n),nextDay:true}
    state.answer=()=>({state:'matched',...delayChange(n),challenge:ticket,seconds:35})
    await f('change-check').onclick(trusted)
    const check=['/review-change',{...body,confirm:'review-change'}]
    a.equal(f('change-review').hidden,false)
    for(const [key,i] of [['before',n],['after',1-n]]){
      const text=f('change-'+key).textContent
      a.ok(text.includes('Cyclic · Every 3 days · First day '+plans[delays[i]].plan.first))
      a.ok(text.includes('Delay '+(i?'1 day':'0 days')+' · 06:00 · 1 min · UTC'))
    }
    const alert=f('change-alert').textContent
    a.match(alert,n?/forward to today/:/until tomorrow/)
    a.match(alert,/Earlier editors cannot reopen/)
    switchDeadline(alert)
    const target=f('change-agree'),save=f('change-save')
    a.ok(!target.checked&&save.disabled)
    await save.onclick(trusted)
    unchanged(ui,[read,confirm,lookup,check])
    target.checked=true
    target.onchange({target,isTrusted:true})
    state.answer=()=>({state:'stored'})
    await save.onclick(trusted)
    await save.onclick(trusted)
    unchanged(ui,[read,confirm,lookup,check,['/save-change',{...body,challenge:ticket,confirm:'save-change'}]])
    const note=f('change-note').textContent
    a.ok(note.includes('Program stored')&&note.includes('Cyclic · 1 min per run.'))
    a.ok(note.includes('Stored delay '+(n?'0 days':'1 day')+'.'))
    a.doesNotMatch(note,/Weekly|short_delay|today|tomorrow/i)
  }
})
test('cycle delay changes reject a different route, stale preview, changed controls and uncertain save replay',async()=>{
  for(const n of [0,1]){
    for(const problem of ['weekly','direction','duration','date','hidden','expired','altered','lost']){
      const ui=await delayPreview(n),{f,state,panel}=ui
      if(problem==='date')ui.$('startIn').value='2'
      if(problem==='duration')panel.load(JSON.stringify({...expected(delays[1-n]),minutes:15}))
      if(problem==='expired')await ui.advance(300001)
      state.answer=()=>problem==='weekly'?matchedNext(n):
        {state:'matched',...delayChange(problem==='direction'?1-n:n),challenge:ticket,seconds:35}
      await f('change-check').onclick(trusted)
      if(problem==='hidden')f('change-review').hidden=true
      if(problem==='altered')f('change-alert').textContent='Delay'
      const target=f('change-agree')
      target.checked=true
      target.onchange({target,isTrusted:true})
      state.answer=()=>{throw Error('lost')}
      await f('change-save').onclick(trusted)
      await f('change-save').onclick(trusted)
      const calls=state.calls.filter(([route])=>route==='/save-change')
      a.equal(calls.length,Number(problem==='lost'),problem+' '+n)
      if(problem==='lost'){
        a.equal(calls[0][1].field,'short_delay')
        a.match(f('change-note').textContent,/Do not repeat Save/)
        switchDeadline(f('change-note').textContent)
      }
    }
  }
})
test('a cycle delay change depends on the one-minute Weekly reference, exact source and open window',async()=>{
  for(const n of [0,1])for(const reply of [catalog(0),catalog(1),{...catalog(8192),seed:13},
    {...catalog(12288),seed:12},{...weeklyReference,before:'sd-1',after:'sd-0'}]){
    const ui=await copied(delays[n])
    await ui.request(reply)
    a.ok(!ui.list().some(id=>id.startsWith('short-delay-')))
    ui.choose('short-delay-'+(1-n))
    await ui.preview.onclick(trusted)
    a.deepEqual(JSON.parse(ui.panel.encode()),expected(delays[n]))
    unchanged(ui)
  }
  for(const source of names.filter(id=>!delays.includes(id))){
    const ui=await copied(source)
    await ui.request()
    a.ok(!ui.list().some(id=>id.startsWith('short-delay-')),source)
  }
  for(const source of delays){
    const ui=await copied(source,lastReview+1)
    await ui.request()
    a.ok(!ui.list().some(id=>id.startsWith('short-delay-')))
  }
})
test('delay receipts identify both Cyclic sides, verified Weekly returns and indeterminate late readings',async()=>{
  for(const n of [0,1])for(const outcome of ['cycle-pending','weekly-short','restored','original','proposed']){
    const ui=await interruptedPair('sd-'+n,'sd-'+(1-n),['original','proposed'].includes(outcome)?0:86400000)
    const {f,state}=ui
    const details=f('learn-list-result').textContent
    switchDeadline(details)
    a.match(details,/Delay at review 0 days/)
    a.match(details,/Delay at review 1 day/)
    a.doesNotMatch(details,/sd-[01]/)
    a.ok(f('learn-from').disabled&&f('learn-to').disabled)
    state.answer=()=>({state:outcome})
    await ui.verify()
    const note=f('learn-result').textContent
    a.deepEqual(state.calls[1],['/recover-program',{...peer,...current,
      date:['original','proposed'].includes(outcome)?current.date:'2027-01-02',...delayChange(n),
      nextDay:true,firstWeekly:true,confirm:'recover-program'}])
    if(outcome==='cycle-pending')a.match(note,/first day is unknown.*receipt stays open.*Do not repeat Save/)
    if(outcome==='restored')a.match(note,/first captured Weekly plan · 15 min per run.*receipt is closed/)
    if(outcome==='weekly-short')a.match(note,/Weekly plan · 1 min per run.*receipt is closed.*longer duration/)
    if(['original','proposed'].includes(outcome)){
      const delay=outcome==='original'?n:1-n
      a.ok(note.includes('Cyclic · 1 min per run. Stored delay '+(delay?'1 day':'0 days')+'.'))
      a.doesNotMatch(note,/Weekly/)
    }
    a.deepEqual(state.calls.map(([p])=>p),['/catalog-program','/recover-program'])
    a.equal(state.writes,0)
  }
  for(const [before,after,book] of [['sd-0','sn-1'],['sc-0','sd-1'],['sd-0','sd-0'],
      ['sd-0','sd-1',catalog(1)],['sd-0','sd-1',{...catalog(8192),seed:13}],['sd-2','sd-1']]){
    const {f,state}=await start()
    f('learn').open=true
    f('learn-hour').value='6'
    f('fields').onchange({target:f('learn-hour')})
    state.answer=()=>({...book||weeklyReference,before,after})
    await f('learn-list').onclick(trusted)
    a.equal(f('learn-task').value,'capture')
    a.equal(f('learn-from').value,'')
    a.equal(state.calls.length,1)
  }
})
