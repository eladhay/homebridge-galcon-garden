'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {
  trusted,peer,current,plans,names,record,expected,catalog,read,confirm,lookup,copied,
  unchanged,closed
}=require('./program-alternatives-fixture.cjs')

test('catalogs that omit the 15-minute daily plan preserve the independently remembered peer in either direction',async()=>{
  for(const [seed,mask,left,right] of [
    [5,40,'weekly-sun-mon-tue','weekly-mon-wed-fri'],[9,768,'tomorrow-3','tomorrow-4'],
    [11,6144,'weekly-1','today-3-short'],[12,6144,'weekly-1','today-3-short'],
    [11,2050,'weekly-14','weekly-1']
  ]){
    for(const [from,to] of [[left,right],[right,left]]){
      const ui=await copied(from)
      await ui.request({...catalog(mask),seed})
      const calculated=from==='weekly-1'&&!(mask&4096)
      const options=['',to]
      if(calculated)options.push('short-cycle-1')
      if(from==='weekly-1')options.push('short-next-cycle-1')
      if(from==='today-3-short')options.push('short-delay-1')
      a.deepEqual(ui.list(),options)
      ui.choose(to)
      a.equal(ui.preview.disabled,false)
      await ui.preview.onclick(trusted)
      a.deepEqual(JSON.parse(ui.panel.encode()),expected(to))
      unchanged(ui)
    }
    const ui=await copied(right)
    await ui.request({...catalog(1<<seed),seed})
    if(seed===11)a.deepEqual(ui.list(),right==='weekly-1'?['','short-cycle-1','short-next-cycle-1']:['','short-cycle-0','short-delay-1'])
    else closed(ui)
    unchanged(ui)
  }
})
test('Use this reading fills a matching first or second plan, then waits for a separate capture',async()=>{
  for(const name of names){
    const ui=await copied(name),{f,state,panel}=ui
    const fill=f('alternative-fill'),remember=f('learn-action')
    a.equal(fill.hidden,true)
    await ui.request(name==='tomorrow-6'?{...catalog(512),seed:9}:catalog(0))
    a.equal(fill.hidden,false,name)
    a.equal(fill.disabled,false)
    await fill.onclick({isTrusted:false})
    a.equal(f('learn-from').value,'')
    a.equal(f('learn-hour').value,'')
    await fill.onclick(trusted)
    a.equal(f('learn').open,true)
    a.equal(f('learn-task').value,'capture')
    a.equal(f('learn-from').value,name)
    a.equal(/individual edits only/.test(f('learn-effect').textContent),name==='tomorrow-3-short')
    a.equal(f('learn-hour').value,'6')
    a.equal(f('learn-to').value,'')
    a.equal(fill.hidden,true)
    a.equal(f('change-check').disabled,true)
    a.equal(remember.disabled,false)
    a.deepEqual(JSON.parse(panel.encode()),expected(name))
    await fill.onclick(trusted)
    await remember.onclick({isTrusted:false})
    unchanged(ui)
    state.answer=()=>({state:'captured'})
    await remember.onclick(trusted)
    unchanged(ui,[read,confirm,lookup,['/capture-program',{...peer,...current,name,confirm:'capture-program'}]])
    a.match(f('learn-result').textContent,/remembered on this server/)
    a.equal(f('learn-from').value,'')
    a.equal(f('learn-hour').value,'')
    a.equal(f('learn-list').disabled,true)
    a.equal(remember.disabled,true)
  }
})
test('filling an already open panel leaves the open attribute untouched',async()=>{
  const ui=await copied('weekly'),{f}=ui
  await ui.request(catalog(0))
  let writes=0
  // Reassigning an open attribute can notify the same observer as closing it.
  Object.defineProperty(f('learn'),'open',{configurable:true,get:()=>true,set(){writes++}})
  await f('alternative-fill').onclick(trusted)
  a.equal(writes,0)
  a.equal(f('learn-from').value,'weekly')
  a.equal(f('learn-hour').value,'6')
  unchanged(ui)
})

test('missing, pending, unsupported, already captured and comparison-only plans cannot supply a prefill',async()=>{
  for(const [reply,offset] of [[null],[{state:'pending'}],[catalog(2)],[catalog(1)],
    [{...catalog(768),seed:9,before:'tomorrow-3',after:'tomorrow-4'}],[catalog(0),6*3600000]]){
    const ui=await copied('weekly',offset),{f}=ui
    await ui.request(reply)
    const fill=f('alternative-fill')
    a.equal(fill.hidden,true)
    fill.hidden=fill.disabled=false
    await fill.onclick(trusted)
    a.equal(f('learn-from').value,'')
    a.equal(f('learn-hour').value,'')
    unchanged(ui)
  }
})
test('a prefill never replaces user choices, a recovery or a stale reading',async()=>{
  for(const reason of ['from','hour','task','late','changed','lookup','close']){
    const ui=await copied('tomorrow-4'),{f,pageEvents}=ui
    if(reason==='from')f('learn-from').value='weekly-14'
    if(reason==='task')f('learn-task').value='recover'
    await ui.request(catalog(0))
    if(reason==='hour')f('learn-hour').value='4'
    if(reason==='late')await ui.advance(300000)
    if(reason==='changed')ui.$('startIn').value='0'
    if(reason==='lookup')await ui.request({state:'pending'})
    if(reason==='close')pageEvents.programs([{attributeName:'open',oldValue:''}])
    await f('alternative-fill').onclick(trusted)
    a.equal(f('learn-from').value,reason==='from'?'weekly-14':'',reason)
    a.equal(f('learn-hour').value,reason==='hour'?'4':'',reason)
    a.equal(f('learn-task').value,reason==='task'?'recover':'capture')
    unchanged(ui,reason==='lookup'?[read,confirm,lookup,lookup]:undefined)
  }
})
test('a new confirmed copy retires the earlier suggestion without selecting its replacement',async()=>{
  const ui=await copied(),{f,state}=ui
  await ui.request(catalog(0))
  await f('alternative-fill').onclick(trusted)
  a.equal(f('learn-from').value,'weekly')
  state.answer=()=>record(plans['tomorrow-4'])
  await f('read-program').onclick()
  f('review-copy').onclick()
  await f('copy-draft').onclick()
  await ui.request({...catalog(256),seed:8})
  a.equal(f('learn-from').value,'')
  a.equal(f('alternative-fill').hidden,false)
  await f('alternative-fill').onclick(trusted)
  a.equal(f('learn-from').value,'tomorrow-4')
  unchanged(ui,[read,confirm,lookup,read,confirm,lookup])
})
test('dismissal or expiry retires suggested fields and preserves a manually selected hour',async()=>{
  for(const mode of ['dismiss','expire','edit']){
    const ui=await copied(),{f,pageEvents}=ui
    f('learn-hour').value='6'
    await ui.request(catalog(0))
    await f('alternative-fill').onclick(trusted)
    a.equal(f('learn-from').value,'weekly')
    if(mode==='dismiss')pageEvents.learn([{attributeName:'open',oldValue:''}])
    if(mode==='expire')await ui.advance(300000)
    if(mode==='edit'){
      f('learn-hour').value='7'
      f('fields').onchange({target:f('learn-hour')})
    }
    await f('learn-action').onclick(trusted)
    a.equal(f('learn-hour').value,mode==='edit'?'7':'6')
    a.equal(f('learn-from').value,'')
    unchanged(ui)
  }
})
test('Find alternatives is a separate lookup bound to the copied reading',async()=>{
  const {state,panel,request,choice,preview,list}=await copied()
  await request(catalog(385))
  a.deepEqual(state.calls,[read,confirm,lookup])
  a.deepEqual(list(),['','today-3','tomorrow-3'])
  a.equal(choice.value,'')
  a.equal(preview.disabled,true)
  a.deepEqual(JSON.parse(panel.encode()),expected('weekly'))
  a.equal(state.writes,0)
})
