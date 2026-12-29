'use strict'
// Fictional timer settings and dates. All interaction stays inside the editor test fixture.
const test=require('node:test')
const a=require('node:assert/strict')
const {open,saved,settle,deferred}=require('./weekly-editor-fixture.cjs')
const trusted={isTrusted:true}
const initial=Date.UTC(2027,0,1)
const peer={address:saved.address.toUpperCase(),addressType:saved.addressType}
const current={date:'2027-01-01',hour:6,zone:'UTC'}
const week=(mask=127,minutes=15,at='06:00')=>({mode:'weekly',minutes,plan:{
  days:[0,1,2,3,4,5,6].filter(i=>mask&(1<<i)),starts:[null,null,null,at]}})
const cycle=(every=3,today=false)=>({mode:'cyclic',minutes:15,
  plan:{first:today?'2027-01-01':'2027-01-02',at:'06:00',unit:'days',every}})
const plans={
  weekly:week(),'weekly-14':week(127,14),'weekly-05':week(127,15,'06:05'),
  'weekly-sun-mon-tue':week(7),'weekly-sun-wed-thu':week(25),
  'weekly-mon-wed-fri':week(42),'weekly-mon-sat':week(126),
  'today-3':cycle(3,true),'tomorrow-3':cycle(),'tomorrow-4':cycle(4),'tomorrow-6':cycle(6),
  'weekly-1':week(127,1),'today-3-short':{...cycle(3,true),minutes:1},
  'tomorrow-3-short':{...cycle(),minutes:1}
}
const names=Object.keys(plans)
function record({mode:pattern,minutes,plan}){
  if(pattern==='cyclic')return {state:'program',pattern,days:plan.every,delay:plan.first==='2027-01-01'?0:1,at:plan.at,minutes}
  const days=plan.days.map(i=>'Sun Mon Tue Wed Thu Fri Sat'.split(' ')[i]).join(' ')
  return {state:'program',pattern,line:'Garden Weekly estimate | '+days+' | Start 4 | '+plan.starts[3]+' | '+minutes+' min'}
}
const expected=name=>({version:1,zone:'UTC',...plans[name],rain:{enabled:false,chance:60,minimum:2}})
const catalog=(mask=16383)=>({state:'catalog',mask,before:'-',after:'-'})
const read=['/program-status',{...peer,confirm:'program-status'}]
const confirm=['/confirm-program',{...peer,confirm:'copy-draft'}]
const lookup=['/catalog-program',{...peer,...current,confirm:'catalog-program'}]
async function start(options={}){
  const pageEvents={}
  const ui=await open({integrated:true,pageEvents,...options}),{field:f,state}=ui
  f('stored').open=true
  const find=f('alternative-find'),choice=f('alternative-choice'),preview=f('alternative-preview')
  function choose(value,event=trusted){
    choice.value=value
    f('fields').oninput({...event,type:'input',target:choice})
    choice.onchange({...event,target:choice})
    f('fields').onchange({...event,type:'change',target:choice})
  }
  return {...ui,f,pageEvents,find,choice,preview,choose,box:f('alternatives'),
    list:()=>Array.from(choice.options,item=>item.value),
    request(reply=catalog()){
      state.answer=()=>reply
      return find.onclick(trusted)
    }}
}
async function copied(from='weekly',offset=0){
  const ui=await start(),{f,state,panel,box}=ui
  if(offset)await ui.advance(offset)
  state.answer=()=>record(plans[from])
  await f('read-program').onclick()
  f('review-copy').onclick()
  await f('copy-draft').onclick()
  a.deepEqual(state.calls,[read,confirm])
  a.deepEqual(JSON.parse(panel.encode()),expected(from))
  a.equal(box.hidden,false,'the confirmed copy offers alternatives')
  return ui
}
function unchanged({state,f},calls=[read,confirm,lookup]){
  a.deepEqual(state.calls,calls)
  a.deepEqual(state.blocks,[{...saved,enableScheduleEdits:true}])
  a.equal(state.writes,0)
  a.equal(state.canSave,false)
  a.equal(f('control').checked,false)
  a.equal(f('draftAction').value,'keep')
}
function closed({preview,list,choice}){
  a.equal(choice.value,'')
  a.ok(list().every(value=>value===''))
  a.equal(preview.disabled,true)
}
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
const six=6*3600000
// Linux retains a 30-minute verification margin, its 145-second save budget
// and at least two seconds for an approval to reach the editor.
const lastReview=six-(30*60+145+2)*1000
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
// An enrollment bit only names a saved pattern. These are the independent
// one-field families for which the editor can ask for a separate check.
const families=[
  ['duration',{weekly:15,'weekly-14':14,'weekly-1':1}],
  ['minute',{weekly:0,'weekly-05':5}],
  ['weekdays',{weekly:127,'weekly-sun-mon-tue':7,'weekly-sun-wed-thu':25,
    'weekly-mon-wed-fri':42,'weekly-mon-sat':126}],
  ['interval',{'tomorrow-3':3,'tomorrow-4':4,'tomorrow-6':6}],
  ['day_mode',{weekly:0,'today-3':1}],
  ['day_mode',{weekly:0,'tomorrow-3':1}],
  ['one_minute_mode',{'weekly-1':0,'today-3-short':1}]
]
async function interruptedPair(before,after,offset=0){
  const ui=await open({integrated:true}),{field:f,state}=ui
  if(offset)await ui.advance(offset)
  f('learn').open=true
  f('learn-hour').value='6'
  f('fields').onchange({target:f('learn-hour')})
  state.answer=()=>({...catalog(),before,after})
  await f('learn-list').onclick(trusted)
  a.equal(f('learn-task').value,'recover')
  a.equal(f('learn-action').disabled,false)
  return {...ui,f,verify:()=>f('learn-action').onclick(trusted)}
}
const deadline=/same garden day as the save attempt/
function switchDeadline(text){
  a.ok(text.includes('Verify a Cyclic result on the same garden day as the save attempt. After midnight, only a verified Weekly plan can close this receipt. The first day of a cycle is uncertain.'),text)
  a.doesNotMatch(text,/even when returning to Weekly|This includes cycles starting tomorrow|Today and tomorrow refer to/)
}
const shortNames=['weekly-1','today-3-short']
const weeklyReference={...catalog(2048),seed:11}
const shortChange=n=>({field:'short_cycle',current:n,proposed:1-n})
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
const ticket='cd'.repeat(24)
const matched=n=>({state:'matched',...shortChange(n),challenge:ticket,seconds:35})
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
test('recovery distinguishes an exact late cycle from a complete independent Weekly return',async()=>{
  for(const before of [0,1])for(const testCase of ['restored','cycle-pending','wrong seed','other first','extra']){
    const ui=await start(),{f,state}=ui
    await ui.advance(86400000)
    f('learn').open=true
    f('learn-hour').value='6'
    f('fields').onchange({target:f('learn-hour')})
    const eligible=!['wrong seed','other first'].includes(testCase)
    const book=testCase==='wrong seed'?weeklyReference:
      testCase==='other first'?{...catalog(2049),seed:11}:catalog(2049)
    state.answer=()=>({...book,before:'sc-'+before,after:'sc-'+(1-before)})
    await f('learn-list').onclick(trusted)
    const effect=f('learn-effect').textContent
    a.equal(effect.includes('Older editors cannot read that outcome'),eligible)
    a.equal(effect.includes('first captured Weekly plan (15 min)'),eligible)
    state.answer=()=>testCase==='extra'?{state:'restored',more:true}:
      {state:testCase==='cycle-pending'?'cycle-pending':'restored'}
    await f('learn-action').onclick(trusted)
    const note=f('learn-result').textContent
    if(testCase==='restored'){
      a.match(note,/first captured Weekly plan · 15 min per run.*receipt is closed.*did not change the timer or confirm the interrupted save/)
      a.doesNotMatch(note,/original program|proposed program|1 min per run/)
      a.equal(f('learn-action').disabled,true)
      a.equal(f('learn-from').value,'')
    }else{
      a.doesNotMatch(note,/receipt is closed|15 min per run|Program stored/)
      if(testCase==='cycle-pending'){
        a.match(note,/Cyclic · 1 min every 3 days.*first day is unknown.*receipt stays open.*Do not repeat Save.*Galcon BT/)
        a.doesNotMatch(note,/today|tomorrow|20\d\d-|:\d\d/)
      }else a.match(note,/Do not repeat Save.*Keep the receipt/)
    }
    const day={...peer,...current,date:'2027-01-02'}
    unchanged(ui,[['/catalog-program',{...day,confirm:'catalog-program'}],
      ['/recover-program',{...day,...shortChange(before),nextDay:false,firstWeekly:eligible,confirm:'recover-program'}]])
  }
})
test('a fresh lookup the following day can verify either Weekly side without a new save',async()=>{
  for(const before of [0,1])for(const found of [true,false]){
    const ui=await start(),{f,state}=ui
    await ui.advance(86400000)
    f('learn').open=true
    f('learn-hour').value='6'
    f('fields').onchange({target:f('learn-hour')})
    state.answer=()=>({...weeklyReference,before:'sc-'+before,after:'sc-'+(1-before)})
    await f('learn-list').onclick(trusted)
    const intro=f('learn-intro').textContent
    a.match(intro,/Lookup date 2027-01-02.*Wait nine minutes/)
    switchDeadline(intro)
    const side=before?'proposed':'original'
    state.answer=()=>({state:found?side:'blocked'})
    await f('learn-action').onclick(trusted)
    const note=f('learn-result').textContent
    if(found){
      const plan=side==='original'?'plan from before this save':'requested plan'
      a.ok(note.includes('match the '+plan+'. The receipt is closed. Weekly · 1 min per run.'))
      a.match(note,/A longer duration requires a separate change/)
      a.equal(f('learn-action').disabled,true)
    }else{
      a.match(note,/Do not repeat Save.*Keep the receipt/)
      switchDeadline(note)
      a.doesNotMatch(note,/receipt is closed|Program stored|1 min per run/)
    }
    const day={...peer,...current,date:'2027-01-02'}
    unchanged(ui,[['/catalog-program',{...day,confirm:'catalog-program'}],
      ['/recover-program',{...day,...shortChange(before),nextDay:false,firstWeekly:false,confirm:'recover-program'}]])
  }
})
test('only an exact sc receipt with a remembered short Weekly reference enables verification',async()=>{
  for(const n of [0,1])for(const savedPlans of [weeklyReference,{...catalog(6144),seed:12},catalog(2049)]){
    const ui=await start(),{f,state}=ui
    f('learn').open=true
    f('learn-hour').value='6'
    f('fields').onchange({target:f('learn-hour')})
    state.answer=()=>({...savedPlans,before:'sc-'+n,after:'sc-'+(1-n)})
    await f('learn-list').onclick(trusted)
    a.equal(f('learn-task').value,'recover')
    a.ok(f('learn-from').disabled&&f('learn-to').disabled)
    switchDeadline(f('learn-intro').textContent)
    const listing=f('learn-list-result').textContent
    switchDeadline(listing)
    a.match(listing,/Weekly .*Start 4 only .*1 min/)
    a.match(listing,/Cyclic .*Every 3 days .*Original delay 0 days .*1 min/)
    a.doesNotMatch(listing,/sc-[01]/)
    state.answer=()=>({state:'proposed'})
    await f('learn-action').onclick(trusted)
    unchanged(ui,[lookup,['/recover-program',{...peer,...current,...shortChange(n),nextDay:false,firstWeekly:!savedPlans.seed,confirm:'recover-program'}]])
    a.match(f('learn-result').textContent,/receipt is closed/)
  }
  for(const fields of [{before:'sc-01'},{after:'sc-0'},{after:'sc-2'},{before:'wm-1'},
    {after:'today-3-short'},{before:0},{seed:12,mask:4096},{seed:12,mask:4097}]){
    const ui=await start(),{f,state}=ui
    f('learn').open=true
    f('learn-hour').value='6'
    f('fields').onchange({target:f('learn-hour')})
    state.answer=()=>({...weeklyReference,before:'sc-0',after:'sc-1',...fields})
    await f('learn-list').onclick(trusted)
    a.equal(f('learn-task').value,'capture')
    a.match(f('learn-list-result').textContent,/Could not verify/)
    unchanged(ui,[lookup])
  }
})
test('both pending switch directions retain the deadline through lookup and unsuccessful verification',async()=>{
  for(const n of [0,1]){
    const pending={...weeklyReference,before:'sc-'+n,after:'sc-'+(1-n)}
    const choice=await copied(shortNames[n])
    await choice.request(pending)
    closed(choice)
    const note=choice.f('alternative-note').textContent
    a.match(note,/Find remembered plans/)
    switchDeadline(note)
    unchanged(choice)
    for(const reason of ['pending','wait','blocked','date']){
      const ui=await start(),{f,state}=ui
      f('learn').open=true
      f('learn-hour').value='6'
      f('fields').onchange({target:f('learn-hour')})
      state.answer=()=>pending
      await f('learn-list').onclick(trusted)
      if(reason==='date')await ui.advance(86400000)
      state.answer=()=>({state:reason})
      await f('learn-action').onclick(trusted)
      const message=f('learn-result').textContent
      switchDeadline(message)
      a.match(message,/next irrigation in Galcon BT/)
      a.doesNotMatch(message,/receipt is closed/)
      a.deepEqual(state.calls.map(([route])=>route),reason==='date'?['/catalog-program']:['/catalog-program','/recover-program'])
      a.equal(state.writes,0)
    }
  }
})
test('manual status cannot display switch receipt details or offer recovery',async()=>{
  const {f,state}=await start({blocks:[{...saved,enableControl:true}]})
  f('saved-hour').value='6'
  f('fields').onchange({target:f('saved-hour')})
  for(const reply of [{state:'pending'},{...weeklyReference,before:'sc-0',after:'sc-1'}]){
    state.answer=()=>reply
    await f('saved-find').onclick(trusted)
    const text=f('saved-list').textContent
    a.match(text,reply.state==='pending'?/unfinished save.*Do not repeat Save/:/Could not verify/)
    a.doesNotMatch(text,/sc-|Weekly|Cyclic/)
    a.equal(f('learn-action').onclick,undefined)
    a.equal(f('alternative-find').onclick,undefined)
  }
  a.deepEqual(state.calls.map(([path])=>path),['/view-catalog','/view-catalog'])
  a.equal(state.writes,0)
})
test('all remembered Cyclic directions warn before Save, after a lost reply and on a later receipt lookup',async()=>{
  let count=0
  for(const [field,group] of families){
    for(const from of Object.keys(group))for(const to of Object.keys(group)){
      if(from===to||![from,to].some(id=>plans[id].mode==='cyclic'))continue
      const ui=await copied(from),{f,state}=ui
      await ui.request()
      ui.choose(to)
      await ui.preview.onclick(trusted)
      f('change').open=true
      state.answer=()=>({state:'matched',field,current:group[from],proposed:group[to],
        challenge:'ab'.repeat(24),seconds:35})
      await f('change-check').onclick(trusted)
      a.equal(f('change-review').hidden,false)
      a.match(f('change-alert').textContent,deadline,from+' to '+to)
      const target=f('change-agree')
      target.checked=true
      target.onchange({target,isTrusted:true})
      state.answer=()=>{throw Error('lost reply')}
      await f('change-save').onclick(trusted)
      await f('change-save').onclick(trusted)
      const note=f('change-note').textContent
      a.match(note,/Do not repeat Save/)
      a.match(note,deadline)
      a.match(note,/next irrigation in Galcon BT/)
      a.equal(state.calls.filter(([path])=>path==='/save-change').length,1)
      const lookup=await interruptedPair(from,to,86400000)
      const intro=lookup.f('learn-intro').textContent
      a.match(intro,deadline)
      a.match(intro,/lookup.*deadline/i)
      lookup.state.answer=()=>({state:'blocked'})
      await lookup.verify()
      const result=lookup.f('learn-result').textContent
      a.match(result,deadline)
      a.match(result,/Do not repeat Save.*Keep the receipt.*next irrigation in Galcon BT/)
      a.doesNotMatch(result,/receipt is closed|Find remembered plans again/)
      a.deepEqual(lookup.state.calls.map(([path])=>path),['/catalog-program','/recover-program'])
      a.equal(lookup.state.writes+state.writes,0)
      count++
    }
  }
  a.equal(count,12)
})
test('blocked or incomplete Cyclic checks retain the deadline and never offer to repeat a save',async()=>{
  for(const reason of ['wait','pending','malformed','failure','timeout','midnight']){
    const {state,verify,advance,f}=await interruptedPair('tomorrow-4','tomorrow-6',
      reason==='midnight'?86400000-1000:0)
    const gate=deferred()
    state.answer=()=>{
      if(reason==='failure')throw Error('untrusted')
      if(reason==='timeout'||reason==='midnight')return gate.promise
      return reason==='malformed'?{state:'proposed',unknown:true}:{state:reason}
    }
    const pending=verify()
    await settle()
    if(reason==='timeout')await advance(110001)
    if(reason==='midnight')await advance(1001)
    gate.resolve({state:'proposed'})
    await pending
    const result=f('learn-result').textContent
    a.match(result,deadline,reason)
    if(reason==='wait')a.match(result,/nine minutes/)
    a.doesNotMatch(result,/receipt is closed|untrusted/)
    a.deepEqual(state.calls.map(([path])=>path),['/catalog-program','/recover-program'])
    a.equal(state.writes,0)
  }
})
test('the same-day warning leaves late exact Weekly recovery to the verifier',async()=>{
  for(const [before,after,reply] of [
    ['today-3-short','weekly-1','proposed'],['weekly','tomorrow-3','original'],['weekly','weekly-14','proposed']
  ]){
    const {state,verify,advance,f}=await interruptedPair(before,after)
    if(after==='weekly-14')a.doesNotMatch(f('learn-intro').textContent,deadline)
    await advance(86400000)
    state.answer=()=>({state:reply})
    await verify()
    a.match(f('learn-result').textContent,/receipt is closed/)
    a.doesNotMatch(f('learn-result').textContent,deadline)
    a.deepEqual(state.calls.map(([path])=>path),['/catalog-program','/recover-program'])
    a.equal(state.calls[1][1].date,'2027-01-02')
    a.equal(state.writes,0)
  }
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
test('only the compatible remembered drafts appear and all 40 directions preserve the original reading',async()=>{
  let count=0
  for(const from of names){
    const options=names.filter(to=>from!==to&&families.some(([,family])=>from in family&&to in family))
    for(const to of options){
      const ui=await copied(from),{f,choice,list,choose,preview,panel}=ui
      await ui.request()
      const visible=['',...options]
      if(from==='weekly-1')visible.push('short-next-cycle-1')
      if(from==='today-3-short')visible.push('short-delay-1')
      a.deepEqual(list(),visible,from)
      a.equal(choice.value,'')
      a.equal(preview.disabled,true)
      choose(to)
      a.equal(preview.disabled,false,from+' → '+to)
      const label=choice.options[list().indexOf(to)].label
      const displayed=f('alternative-note').textContent
      const chosen=plans[to]
      if(chosen.mode==='cyclic'){
        const first=chosen.plan.first==='2027-01-01'?'Today':'Tomorrow'
        a.equal(label,first+' · Cyclic every '+chosen.plan.every+' days · '+chosen.minutes+' min')
        a.ok(displayed.includes(chosen.plan.first))
      }else if(chosen.plan.days.length===7){
        a.equal(label,'Weekly · '+chosen.plan.starts[3]+' · '+chosen.minutes+' min')
      }else{
        a.equal(label,'Weekly · '+chosen.plan.days.map(i=>'Sun Mon Tue Wed Thu Fri Sat'.split(' ')[i]).join(', '))
      }
      a.equal(new Set(choice.options.map(o=>o.label)).size,visible.length)
      a.equal(preview.hidden,false)
      a.deepEqual(JSON.parse(panel.encode()),expected(from))
      await preview.onclick(trusted)
      a.deepEqual(JSON.parse(panel.encode()),expected(to),from+' → '+to)
      closed(ui)
      a.equal(f('change-review').hidden,true)
      a.equal(f('change-agree').checked,false)
      a.equal(f('change-save').disabled,true)
      await f('change-save').onclick(trusted)
      const pair=panel.programChange(record(plans[from]),initial,true)
      a.equal(pair.after,displayed)
      const [field,family]=families.find(([,g])=>from in g&&to in g)
      a.deepEqual({...pair.request},{...current,field,current:family[from],proposed:family[to],
        nextDay:[from,to].some(id=>id.startsWith('tomorrow-'))})
      a.ok(pair.current())
      unchanged(ui)
      count++
    }
  }
  a.equal(count,40)
})
test('one-minute reviews show both real durations and require separate assent for every direction',async()=>{
  for(const other of ['weekly','weekly-14','today-3-short'])for(const out of [true,false]){
    const [from,to]=out?['weekly-1',other]:[other,'weekly-1']
    const ui=await copied(from),{f,state}=ui
    await ui.request()
    ui.choose(to)
    await ui.preview.onclick(trusted)
    const simple=other!=='today-3-short'
    const change=simple?{field:'duration',current:plans[from].minutes,proposed:plans[to].minutes}:
      {field:'one_minute_mode',current:Number(!out),proposed:Number(out)}
    f('change').open=true
    const challenge='ba'.repeat(24)
    state.answer=()=>({state:'matched',...change,challenge,seconds:35})
    await f('change-check').onclick(trusted)
    const payload={...peer,...current,...change,nextDay:false}
    const calls=[read,confirm,lookup,['/review-change',{...payload,confirm:'review-change'}]]
    unchanged(ui,calls)
    a.equal(f('change-review').hidden,false)
    for(const [side,name] of [['before',from],['after',to]]){
      const text=f('change-'+side).textContent
      a.ok(text.includes(' · 06:00 · '+plans[name].minutes+' min · UTC'),text)
      a.match(text,plans[name].mode==='cyclic'?/^Cyclic .*Delay 0 days/:/^Weekly .*Start 4 only/)
    }
    const agree=f('change-agree'),button=f('change-save')
    a.ok(button.disabled&&!agree.checked)
    await button.onclick(trusted)
    unchanged(ui,calls)
    agree.checked=true
    agree.onchange({target:agree,isTrusted:true})
    state.answer=()=>({state:'stored'})
    await button.onclick(trusted)
    await button.onclick(trusted)
    unchanged(ui,[...calls,['/save-change',{...payload,confirm:'save-change',challenge}]])
    const note=f('change-note').textContent
    a.match(note,/Program stored/)
    a.ok(note.includes((to==='today-3-short'?'Cyclic':'Weekly')+' · '+plans[to].minutes+' min per run.'),note)
    a.equal(note.includes('A longer duration requires a separate change.'),!simple&&!out)
  }
})
test('previewing either direction of a day switch leaves Check, agreement and Save separate',async()=>{
  for(const delayed of [false,true])for(const outward of [false,true]){
    const cycleId=delayed?'tomorrow-3':'today-3'
    const ui=await copied(outward?'weekly':cycleId),{f,state,choose,preview}=ui
    await ui.request()
    choose(outward?cycleId:'weekly')
    await preview.onclick(trusted)
    unchanged(ui)
    const change={field:'day_mode',current:outward?0:1,proposed:outward?1:0}
    f('change').open=true
    state.answer=()=>({state:'matched',...change,challenge:'ab'.repeat(24),seconds:35})
    await f('change-check').onclick(trusted)
    const check=['/review-change',{...peer,...current,...change,nextDay:delayed,confirm:'review-change'}]
    unchanged(ui,[read,confirm,lookup,check])
    const agree=f('change-agree'),save=f('change-save')
    a.equal(f('change-review').hidden,false)
    a.match(f(outward?'change-after':'change-before').textContent,delayed?/Delay 1 day/:/Delay 0 days/)
    a.equal(save.disabled,true)
    agree.checked=true
    agree.onchange({target:agree,isTrusted:false})
    await save.onclick(trusted)
    a.equal(save.disabled,true)
    agree.onchange({target:agree,isTrusted:true})
    a.equal(save.disabled,false)
    await save.onclick({isTrusted:false})
    await ui.request()
    await preview.onclick(trusted)
    unchanged(ui,[read,confirm,lookup,check])
  }
})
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

// Changes to the displayed duration warning invalidate a pending confirmation.
for(const [from,to] of [[1,14],[1,15],[14,1],[15,1]]){
  for(const integrated of [true,false]){
    test('review '+from+' > '+to+', '+(integrated?'altered impact':'unmarked editor'),async()=>{
      const {field:f,state,$}=await open({integrated})
      f('stored').open=true
      state.answer=()=>({state:'program',pattern:'weekly',
        line:'Garden Weekly estimate | Sun Mon Tue Wed Thu Fri Sat | Start 4 | 06:00 | '+from+' min'})
      await f('read-program').onclick()
      f('review-copy').onclick()
      await f('copy-draft').onclick()
      $('planMinutes').value=String(to)
      $('planMinutes').oninput()
      f('fields').oninput({type:'input',target:f('planner')})
      f('change').open=true
      state.answer=()=>({state:'matched',challenge:'af'.repeat(24),seconds:65,field:'duration',current:from,proposed:to})
      await f('change-check').onclick?.(trusted)
      if(integrated){
        a.match(f('change-alert').textContent,new RegExp('Each daily run '+(from===1?'increases':'decreases')+' from '+from+' minutes? to '+to+' minutes?\\. Saving replaces'))
        a.equal(f('change-save').disabled,true)
        const target=f('change-agree')
        target.checked=true
        target.onchange({target,isTrusted:true})
        a.equal(f('change-save').disabled,false)
        f('change-alert').textContent='This does something else'
      }else{
        a.equal(f('change-check').onclick,undefined)
        a.equal(f('change-save').onclick,undefined)
        a.ok(!state.calls.some(([path])=>path==='/review-change'))
      }
      await f('change-save').onclick?.(trusted)
      a.ok(!state.calls.some(([path])=>path==='/save-change'))
      a.equal(state.writes,0)
    })
  }
}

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
