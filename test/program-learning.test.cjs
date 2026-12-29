'use strict'
// Fictional timer settings and dates. All interaction stays inside the editor test fixture.
const {test}=require('node:test')
const a=require('node:assert/strict')
const {open,saved,settle,deferred}=require('./weekly-editor-fixture.cjs')
const click={isTrusted:true}
const shape={address:saved.address.toUpperCase(),addressType:saved.addressType,date:'2027-01-01',zone:'UTC',hour:6}
async function view(options={}){
  const ui=await open({integrated:true,...options})
  const {field:f}=ui
  a.equal(f('learn').hidden,false)
  f('learn').open=true
  const button=f('learn-action')
  function choose(field,value){
    const target=f('learn-'+field)
    target.value=value
    f('fields').onchange({target})
  }
  choose('hour','6')
  choose('from','weekly')
  return {...ui,choose,run:()=>button.onclick(click),button,message:()=>f('learn-result').textContent}
}
test('unmarked or unlinked dashboards cannot enable enrollment from a form',async()=>{
  for(const args of [{},{integrated:true,practice:true},{integrated:true,blocks:[]},
      {integrated:true,blocks:[{...saved,enableControl:true}]},{integrated:true,missing:'learn-hour'}]){
    const {field,state}=await open(args)
    a.equal(field('learn-action').onclick,undefined)
    a.deepEqual(state.calls,[])
  }
})
test('remembering is an explicit read for one named plan and never saves the settings',async()=>{
  const {state,button,run,message,field:f}=await view()
  const response=deferred()
  state.answer=()=>response.promise
  await button.onclick({isTrusted:false})
  a.deepEqual(state.calls,[])
  const result=run()
  await settle()
  a.equal(f('apply').disabled,true)
  await run()
  a.deepEqual(state.calls,[['/capture-program',{...shape,name:'weekly',confirm:'capture-program',offerDraft:true}]])
  response.resolve({state:'captured'})
  await result
  a.match(message(),/remembered on this server/)
  a.equal(state.writes,0)
})
for(const [before,after,field,current,proposed,nextDay] of [
  ['weekly','weekly-05','minute',0,5,false],
  ['weekly-mon-wed-fri','weekly-mon-sat','weekdays',42,126,false],
  ['weekly-14','weekly','duration',14,15,false],
  ['weekly-1','weekly','duration',1,15,false],
  ['weekly','weekly-1','duration',15,1,false],
  ['weekly-1','weekly-14','duration',1,14,false],
  ['weekly-14','weekly-1','duration',14,1,false],
  ['weekly-1','today-3-short','one_minute_mode',0,1,false],
  ['today-3-short','weekly-1','one_minute_mode',1,0,false],
  ['weekly','today-3','day_mode',0,1,false],
  ['tomorrow-3','weekly','day_mode',1,0,true],
  ['tomorrow-6','tomorrow-3','interval',6,3,true]
])test('recovery names the original direction '+before+' to '+after,async()=>{
  const {choose,state,run,message}=await view()
  choose('task','recover')
  choose('from',before)
  choose('to',after)
  state.answer=()=>({state:'original'})
  await run()
  a.deepEqual(state.calls,[['/recover-program',{...shape,field,current,proposed,nextDay,confirm:'recover-program'}]])
  a.match(message(),/plan from before this save/)
  a.doesNotMatch(message(),/original program|first captured/)
  if(field==='minute')a.ok(message().includes('Start 4 at 06:0'+current))
  if(field==='interval')a.ok(message().includes('Every '+current+' days.'))
  const mode=before.startsWith('weekly')?'Weekly':'Cyclic'
  const minutes=before==='weekly-1'||before==='today-3-short'?1:before==='weekly-14'?14:15
  a.ok(message().includes(mode+' · '+minutes+' min per run.'),message())
  a.equal(message().includes('A longer duration requires a separate change.'),before==='weekly-1'&&field==='one_minute_mode')
})
test('changing the timer selection or result schema cannot certify a capture',async()=>{
  const {state,field:f,run,message,button,choose}=await view()
  state.answer=()=>({state:'captured',extra:1})
  await run()
  a.doesNotMatch(message(),/remembered on this server/)
  state.answer=()=>{f('learn-hour').value='8';return {state:'captured'}}
  await run()
  a.match(message(),/page changed/)
  choose('task','recover')
  choose('to','tomorrow-6')
  a.equal(button.disabled,true)
  choose('to','weekly')
  a.equal(button.disabled,true)
  choose('to','weekly-14')
  a.equal(button.disabled,false)
  state.answer=()=>({state:'wait'})
  await run()
  a.match(message(),/nine minutes/)
  a.equal(state.writes,0)
})
test('late capture explains the margin and leaves recovery available',async()=>{
  const {button,advance,choose,message,run,state}=await view()
  await advance(331*60000)
  choose('hour','6')
  a.equal(button.disabled,true)
  a.match(message(),/30 minutes/)
  await run()
  a.deepEqual(state.calls,[])
  choose('task','recover')
  choose('to','weekly-14')
  a.equal(button.disabled,false)
})

const listing={state:'catalog',mask:259,before:'weekly',after:'tomorrow-3'}
test('find remembered plans is a separate deliberate local check, even after the start margin',async()=>{
  const {state,field:f,choose,advance,run,message}=await view()
  choose('from','')
  await advance(331*60000)
  choose('hour','6')
  const button=f('learn-list')
  a.equal(button.disabled,false)
  const gate=deferred()
  state.answer=()=>gate.promise
  await button.onclick({isTrusted:false})
  a.deepEqual(state.calls,[])
  const job=button.onclick(click)
  await settle()
  a.equal(f('apply').disabled,true)
  a.equal(f('learn-action').disabled,true)
  await button.onclick(click)
  await run()
  a.deepEqual(state.calls,[['/catalog-program',{...shape,confirm:'catalog-program'}]])
  gate.resolve(listing)
  await job
  const box=f('learn-list-result')
  a.equal(box.hidden,false)
  a.match(box.textContent,/Interrupted save/)
  a.match(box.textContent,/original selections/)
  a.equal(message(),'')
  a.match(box.textContent,/Weekly · Every day · 14 min/)
  a.match(box.textContent,/Cyclic · Every 3 days · tomorrow/)
  a.doesNotMatch(box.textContent,/Every 6 days|Every 4 days|C2:/)
  a.equal(f('learn-task').value,'recover')
  a.equal(f('learn-from').value,'weekly')
  a.equal(f('learn-to').value,'tomorrow-3')
  a.equal(f('learn-action').textContent,'Verify without saving')
  a.equal(state.calls.length,1)
  a.equal(state.writes,0)
  state.answer=()=>({state:'proposed'})
  await run()
  a.deepEqual(state.calls[1],['/recover-program',{...shape,field:'day_mode',current:0,proposed:1,nextDay:true,confirm:'recover-program'}])
  a.match(message(),/receipt is closed/)
  a.equal(f('learn-to').value,'')
  a.equal(f('learn-action').disabled,true)
  a.equal(box.textContent,'')
  a.equal(box.hidden,true)
  a.equal(state.writes,0)
})
test('a first capture can be any listed weekday or Cyclic plan without the daily plan',async()=>{
  for(const [seed,mask,before,after,label] of [
    [5,40,'weekly-sun-mon-tue','weekly-mon-wed-fri',/Mon, Wed, Fri.*First captured/],
    [9,768,'tomorrow-3','tomorrow-4',/Every 4 days.*First captured/]
  ]){
    const {state,field:f,choose,run}=await view()
    choose('from',after)
    state.answer=()=>({state:'captured'})
    await run()
    a.deepEqual(state.calls,[['/capture-program',{...shape,name:after,confirm:'capture-program',offerDraft:true}]])
    state.answer=()=>({state:'catalog',seed,mask,before,after})
    await f('learn-list').onclick(click)
    const list=f('learn-list-result').textContent
    a.match(list,label)
    a.equal(list.split('First captured').length,2)
    a.doesNotMatch(list,/Every day/)
    a.equal(f('learn-task').value,'recover')
    a.equal(f('learn-from').value,before)
    a.equal(f('learn-to').value,after)
    a.equal(state.calls.length,2)
    a.equal(state.writes,0)
  }
})
test('empty and settled catalogs never suggest a change or open a receipt',async()=>{
  for(const mask of [0,1,2047,8191,16383]){
    const {state,field:f,choose}=await view()
    state.answer=()=>({state:'catalog',mask,before:'-',after:'-'})
    await f('learn-list').onclick(click)
    a.equal(f('learn-task').value,'capture')
    a.equal(f('learn-from').value,'weekly')
    a.match(f('learn-list-result').textContent,/No pending receipt/)
    a.match(f('learn-list-result').textContent,mask?/Remembered on this server/:/No enrollment found/)
    a.equal(f('learn-to').value,'')
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
    choose('hour','8')
    a.equal(f('learn-list-result').textContent,'')
  }
})
test('an invalid catalog never supplies a recovery pair, even from the trusted host',async()=>{
  const {state,field:f}=await view()
  for(const patch of [{seed:0},{seed:'1'},{seed:1.5},{seed:11},{seed:12},{seed:13},{seed:2},{seed:undefined},{mask:0,seed:3},
    {seed:1,after:'weekly-14',before:'tomorrow-3'},{mask:0},{mask:2},{mask:2048},{mask:16387},{mask:3.1},
    {mask:16383,seed:14},{mask:16383,before:'tomorrow-3-short',after:'weekly-1'},
    {mask:16383,before:'today-3-short',after:'tomorrow-3-short'},
    {mask:16383,before:'tomorrow-3',after:'tomorrow-3-short'},
    {mask:8191,before:'weekly',after:'today-3-short'},{mask:8191,before:'weekly-1',after:'today-3'},
    {mask:8191,before:'weekly-1',after:'tomorrow-3'},{mask:8191,before:'today-3-short',after:'weekly-14'},{mask:'259'},{before:'-'},
    {before:'weekly-14',after:'tomorrow-3'},{after:'today-3'},{after:'weekly'},{address:'hidden'},
    {state:'proposed'},{mask:2047,before:'tomorrow-6',after:'weekly'},{after:'__proto__'}]){
    state.answer=()=>({...listing,...patch})
    await f('learn-list').onclick(click)
    a.match(f('learn-list-result').textContent,/Could not verify/)
    a.equal(f('learn-task').value,'capture')
    a.equal(f('learn-to').value,'')
  }
  a.ok(state.calls.every(call=>call[0]==='/catalog-program'))
  a.equal(state.writes,0)
})
test('closing, switching access or editing while a catalog request is open drops the reply',async()=>{
  for(const alter of [f=>{f('learn-hour').value='9'},f=>{f('learn').open=false},
    f=>{f('control').checked=true},f=>{f('learn-from').value='today-3'},(_,state)=>{state.blocks[0].name='New'}]){
    const {state,field:f}=await view()
    state.answer=()=>{alter(f,state);return listing}
    await f('learn-list').onclick(click)
    a.equal(f('learn-task').value,'capture')
    a.equal(f('learn-to').value,'')
    a.equal(f('learn-list-result').textContent,'')
    a.equal(state.writes,0)
  }
})

test('a second lookup or a change of context withdraws suggested plans',async()=>{
  for(const edit of ['empty','blocked','hour','close','zone','manual']){
    const {state,field:f,choose,button,$}=await view()
    const find=()=>f('learn-list').onclick(click)
    state.answer=()=>listing
    await find()
    a.equal(button.disabled,false)
    if(edit==='empty'||edit==='blocked'){
      state.answer=()=>edit==='empty'?{state:'catalog',mask:1,before:'-',after:'-'}:{state:'blocked'}
      await find()
      a.match(f('learn-list-result').textContent,edit==='empty'?/No pending receipt/:/Could not verify/)
    }else if(edit==='close'){
      f('learn').open=false
      f('learn').ontoggle()
      f('learn').open=true
    }else if(edit==='zone'){
      $('planZone').value='Europe/Paris'
      f('fields').onchange({target:f('planner')})
    }else if(edit==='manual')choose('from','weekly-14')
    else choose('hour','8')
    a.equal(f('learn-from').value,edit==='manual'?'weekly-14':'')
    a.equal(f('learn-to').value,'')
    a.equal(button.disabled,true)
    a.ok(state.calls.every(call=>call[0]==='/catalog-program'))
    a.equal(state.writes,0)
  }
})
test('closing and reopening or editing and reverting invalidates an in-flight listing',async()=>{
  for(const mode of ['close','edit']){
    const {state,field:f,choose}=await view()
    const gate=deferred()
    state.answer=()=>gate.promise
    const job=f('learn-list').onclick(click)
    await settle()
    if(mode==='close'){
      f('learn').open=false
      f('learn').ontoggle()
      f('learn').open=true
    }else{
      choose('hour','7')
      choose('hour','6')
    }
    gate.resolve(listing)
    await job
    a.equal(f('learn-list-result').textContent,'')
    a.equal(f('learn-task').value,'capture')
    a.equal(f('learn-to').value,'')
    a.equal(state.calls.length,1)
  }
})

test('the delayed one-minute Cyclic record is capture only and never a named switch',async()=>{
  const {field:f,state,choose,run,button}=await view()
  const name='tomorrow-3-short',label='Cyclic · Every 3 days · tomorrow · 1 min'
  const first=f('learn-from').options.find(option=>option.value===name)
  a.equal(first.text,label)
  const effect=f('learn-effect'),original=effect.textContent
  a.doesNotMatch(original,/individual edits only/)
  choose('from',name)
  a.ok(effect.textContent.startsWith(original))
  a.match(effect.textContent,/individual edits only.*cannot switch.*Earlier editors may be unable to reopen/)
  choose('from','weekly')
  a.equal(effect.textContent,original)
  choose('from',name)
  state.answer=()=>({state:'captured'})
  await run()
  a.deepEqual(state.calls,[['/capture-program',{...shape,name,confirm:'capture-program',offerDraft:true}]])
  state.answer=()=>({state:'catalog',seed:13,mask:8192,before:'-',after:'-'})
  await f('learn-list').onclick(click)
  a.ok(f('learn-list-result').textContent.includes(label+' · First captured'))
  choose('task','recover')
  a.doesNotMatch(effect.textContent,/individual edits only/)
  a.ok(first.disabled&&first.hidden)
  const second=f('learn-to').options.find(option=>option.value===name)
  a.ok(second.disabled&&second.hidden)
  a.equal(f('learn-from').value,'')
  for(const option of f('learn-from').options){
    if(!option.value)continue
    for(const [from,to] of [[option.value,name],[name,option.value]]){
      choose('from',from)
      choose('to',to)
      a.ok(button.disabled)
      await run()
    }
  }
  a.equal(state.calls.length,2)
  a.equal(state.writes,0)
})

test('pending direct edits recover from a short reference with their exact duration and delay',async()=>{
  const cases=[
    [11,'wm','weekly_minutes',1,19,'Every day · 19 min'],
    [11,'wd','weekly_days',127,42,'Mon, Wed, Fri · Start 4 only · 15 min'],
    [11,'ws','weekly_days_1',127,42,'Mon, Wed, Fri · Start 4 only · 1 min'],
    [11,'wp','weekly_plan',4201,4219,'Mon, Wed, Fri · Start 4 only · 19 min'],
    [12,'ct','cycle_minutes',1,19,'Every 3 days · today · 19 min'],
    [13,'cn','cycle_minutes',1,19,'Every 3 days · tomorrow · 19 min'],
    [13,'cd','cycle_days',3,4,'Every 4 days · Original delay 1 day · 15 min'],
    [13,'cs','cycle_days_1',3,4,'Every 4 days · Original delay 1 day · 1 min'],
    [13,'cp','cycle_plan',401,419,'Every 4 days · Original delay 1 day · 19 min']
  ]
  for(const [seed,prefix,field,current,proposed,text] of cases){
    const {field:f,state,run}=await view()
    const before=prefix+'-'+current,after=prefix+'-'+proposed
    const ask=async which=>{
      state.answer=()=>({state:'catalog',seed:which,mask:1<<which,before,after})
      await f('learn-list').onclick(click)
    }
    for(const wrong of [11,12,13].filter(which=>which!==seed)){
      await ask(wrong)
      a.match(f('learn-list-result').textContent,/Could not verify/)
    }
    await ask(seed)
    a.ok(f('learn-list-result').textContent.includes('To '+(seed===11?'Weekly':'Cyclic')+' · '+text),prefix)
    a.equal(f('learn-from').value,before)
    a.equal(f('learn-to').value,after)
    a.ok(f('learn-from').disabled&&f('learn-to').disabled)
    state.answer=()=>({state:'original'})
    await run()
    a.deepEqual(state.calls.at(-1),['/recover-program',{...shape,field,current,proposed,
      nextDay:seed===13,confirm:'recover-program'}])
    a.equal(state.calls.length,4)
    a.equal(state.writes,0)
  }
})

const copyId='de'.repeat(16)
const weekly={state:'program',pattern:'weekly',line:'Garden Weekly estimate | Sun Mon Tue Wed Thu Fri Sat | Start 4 | 06:00 | 15 min'}
const cyclic={state:'program',pattern:'cyclic',at:'06:00',minutes:1,days:3,delay:0}
const offered=(program=weekly)=>({state:'captured',copyId,program})
const confirm=['/confirm-program',{address:shape.address,addressType:shape.addressType,confirm:'copy-draft',copyId}]
test('a matching Remember offers a deliberate draft copy without another read or a catalog lookup',async()=>{
  for(const [name,record] of [
    ['weekly',weekly],
    ['weekly-05',{...weekly,line:weekly.line.replace('06:00','06:05')}],
    ['weekly-1',{...weekly,line:weekly.line.replace('15 min','1 min')}],
    ['weekly-sun-wed-thu',{...weekly,line:weekly.line.replace('Sun Mon Tue Wed Thu Fri Sat','Sun Wed Thu')}],
    ['today-3-short',cyclic],
    ['tomorrow-3-short',{...cyclic,delay:1}],
    ['tomorrow-4',{...cyclic,delay:1,minutes:15,days:4}]
  ]){
    const {panel,state,run,field:f,message,choose}=await view()
    const initial=panel.encode()
    choose('from',name)
    state.answer=()=>offered(record)
    await run()
    a.match(message(),/remembered on this server/)
    a.equal(f('stored').open,true)
    a.equal(f('stored-copy').hidden,false)
    a.equal(f('change').hidden,true)
    a.equal(panel.encode(),initial)
    f('review-copy').onclick(click)
    a.equal(f('copy-review').hidden,false)
    a.match(f('copy-calendar').textContent,/06:0[05]/)
    f('copy-cancel').onclick(click)
    a.equal(f('copy-review').hidden,true)
    a.equal(panel.encode(),initial)
    a.equal(state.calls.length,1)
    f('review-copy').onclick(click)
    state.answer=()=>record
    await Promise.all([f('copy-draft').onclick(click),f('copy-draft').onclick(click)])
    a.deepEqual(state.calls,[['/capture-program',{...shape,name,confirm:'capture-program',offerDraft:true}],confirm])
    const draft=JSON.parse(panel.encode())
    a.equal(draft.mode,record.pattern)
    a.equal(draft.rain.enabled,false)
    if(record.pattern==='weekly'){
      a.deepEqual(draft.plan.starts,[null,null,null,name==='weekly-05'?'06:05':'06:00'])
      a.deepEqual(draft.plan.days,name==='weekly-sun-wed-thu'?[0,3,4]:[0,1,2,3,4,5,6])
      a.equal(draft.minutes,name==='weekly-1'?1:15)
    }else{
      a.equal(draft.minutes,record.minutes)
      a.equal(draft.plan.every,record.days)
      a.equal(draft.plan.first,record.delay?'2027-01-02':'2027-01-01')
    }
    a.equal(f('stored-copy').hidden,true)
    a.equal(f('duration-check').disabled,false)
    a.equal(f('change-review').hidden,true)
    a.equal(f('change-agree').checked,false)
    a.equal(f('draftAction').value,'keep')
    a.equal(state.writes,0)
  }
})
test('Remember requires the exact selected projection and a canonical opaque copy identifier',async()=>{
  for(const result of [{...offered(),copyId:copyId.toUpperCase()},{...offered(),copyId:copyId+'\n'},
    {...offered(),copyId:undefined},{...offered(),extra:true},{state:'captured',program:weekly},
    offered({...weekly,state:'estimate'}),offered({...weekly,extra:true}),offered(cyclic),
    offered({...weekly,line:weekly.line.replace('06:00','06:05')}),
    offered({...weekly,line:weekly.line.replace('15 min','1 min')}),
    offered({...weekly,line:weekly.line.replace('Start 4','Start 1')}),
    offered({...weekly,line:weekly.line.replace('Sun Mon','Mon')}),
    offered({...weekly,line:weekly.line+' '}),offered({...cyclic,delay:-0}),
    offered(Object.defineProperty({...weekly},'line',{get(){throw Error('do not read')}}))]){
    const {state,run,field:f,choose,panel,message}=await view()
    if(Object.is(result.program?.delay,-0))choose('from','today-3-short')
    const initial=panel.encode()
    state.answer=()=>result
    await run()
    a.doesNotMatch(message(),/remembered on this server/)
    a.equal(f('stored-copy').hidden,true)
    f('review-copy').onclick(click)
    await f('copy-draft').onclick(click)
    a.equal(panel.encode(),initial)
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
  }
})

test('the capture window starts before Remember and never survives a clock correction or a late confirmation',async()=>{
  for(const reason of ['deadline','sleep','late confirmation','backwards','drift']){
    const {state,run,advance,field:f,panel}=await view()
    const initial=panel.encode(),slow=deferred()
    state.answer=()=>slow.promise
    const pending=run()
    await settle()
    await advance(45000)
    slow.resolve(offered())
    await pending
    f('review-copy').onclick(click)
    a.equal(f('copy-review').hidden,false)
    const confirming=deferred()
    state.answer=()=>confirming.promise
    const late=reason==='late confirmation'
    if(late)await advance(254000)
    const check=late&&f('copy-draft').onclick(click)
    await settle()
    await advance(late?1000:reason==='drift'?3500:reason==='backwards'?-1000:255000,reason==='sleep'||reason==='drift')
    confirming.resolve(weekly)
    if(late)await check
    await f('copy-draft').onclick(click)
    a.equal(state.calls.length,late?2:1,reason)
    a.equal(f('stored-copy').hidden,true,reason)
    a.equal(panel.encode(),initial)
    a.equal(state.writes,0)
  }
})
test('a hidden, replaced or edited offer never continues, even across a coalesced close and reopen',async()=>{
  for(const phase of ['capturing','review','confirming']){
    for(const reason of ['form','hour','label','hidden','page','section','selection','marker','draft','inactive tab','inactive delay','modal']){
      const pageEvents={}
      const {state,field:f,run,choose,document,$}=await view({pageEvents})
      const gate=deferred()
      state.answer=()=>phase==='capturing'?gate.promise:offered()
      const start=run()
      await settle()
      if(phase!=='capturing'){
        await start
        f('review-copy').onclick(click)
        a.equal(f('copy-review').hidden,false)
      }
      state.answer=()=>gate.promise
      const confirming=phase==='confirming'&&f('copy-draft').onclick(click)
      await settle()
      if(reason==='form'){choose('from','today-3');choose('from','weekly')}
      if(reason==='hour')f('learn-hour').value='8'
      if(reason==='label')f('learn-from').options[1].label='Another plan'
      if(reason==='hidden'){
        document.hidden=true
        pageEvents.visibilitychange()
        document.hidden=false
        pageEvents.visibilitychange()
      }
      if(reason==='page')pageEvents.pagehide()
      if(reason==='section')pageEvents.learn([{attributeName:'open',oldValue:''}])
      if(reason==='selection')f('learn-from').hidden=true
      if(reason==='marker')delete f('learn').dataset.scheduleEditor
      if(reason==='draft')$('planMinutes').value='8'
      if(reason==='inactive tab')$('cycleTime').value='03:55'
      if(reason==='inactive delay')$('startIn').value='2'
      if(reason==='modal')state.blocks=[{...saved,enableControl:true}]
      const original=$('planMinutes').value
      gate.resolve(phase==='capturing'?offered():weekly)
      await start
      if(confirming)await confirming
      f('review-copy').onclick(click)
      await f('copy-draft').onclick(click)
      const note=phase+' '+reason
      a.equal($('planMinutes').value,original,note)
      a.equal(state.calls.length,phase==='confirming'?2:1,note)
      a.ok(f('stored-copy').hidden,note)
      a.equal(state.writes,0,note)
    }
  }
})
test('explicit status-only confirmation must return the same flat record exactly once',async()=>{
  for(const reply of [{state:'configuration'},{state:'current'},offered(cyclic),weekly,
    {...cyclic,delay:-0},{...cyclic,extra:1},{...cyclic,minutes:15},null]){
    const {state,panel,field:f,run,choose}=await view()
    const initial=panel.encode()
    choose('from','today-3-short')
    state.answer=()=>offered(cyclic)
    await run()
    f('review-copy').onclick({isTrusted:false})
    a.equal(f('copy-review').hidden,true)
    f('review-copy').onclick(click)
    state.answer=()=>reply
    await f('copy-draft').onclick({isTrusted:false})
    a.equal(state.calls.length,1)
    await f('copy-draft').onclick(click)
    await f('copy-draft').onclick(click)
    a.deepEqual(state.calls.slice(1),[confirm])
    a.equal(panel.encode(),initial)
    a.ok(f('stored-copy').hidden)
    a.ok(f('apply').disabled)
    a.equal(state.writes,0)
  }
})
test('a second request retires the Remember offer and a normal Read retains its original confirmation',async()=>{
  const {state,panel,field:f,run}=await view()
  state.answer=()=>offered()
  await run()
  f('review-copy').onclick(click)
  state.answer=()=>({state:'catalog',mask:1,before:'-',after:'-'})
  await f('learn-list').onclick(click)
  a.ok(f('stored-copy').hidden)
  await f('copy-draft').onclick(click)
  a.equal(state.calls.length,2)
  state.answer=()=>weekly
  await f('read-program').onclick()
  f('review-copy').onclick()
  await f('copy-draft').onclick()
  a.deepEqual(state.calls.map(c=>c[0]),['/capture-program','/catalog-program','/program-status','/confirm-program'])
  a.equal(Object.hasOwn(state.calls.at(-1)[1],'copyId'),false)
  a.equal(JSON.parse(panel.encode()).minutes,15)
  a.equal(state.writes,0)
})
test('Remember and its explicit replacement preserve an existing pause warning',async()=>{
  const {state,run,field:f,$}=await view()
  f('rain-check').open=true
  state.answer=()=>({state:'rain-indicator',indicator:7})
  await f('rain-read').onclick(click)
  const held=()=>{
    a.equal($('programDifference').hidden,false)
    a.match($('differenceText').textContent,/A pause may be active/)
    a.ok($('discardCheck').hidden)
    a.notEqual(f('stored-rain').hidden,false)
  }
  held()
  state.answer=()=>offered()
  await run()
  held()
  f('review-copy').onclick(click)
  state.answer=()=>weekly
  await f('copy-draft').onclick(click)
  held()
  a.deepEqual(state.calls.map(call=>call[0]),['/rain-status','/capture-program','/confirm-program'])
  a.equal(state.writes,0)
})

test('capture and confirmed copy never replace a fresh change review or its separate assent',async()=>{
  const {run,field:f,state,$}=await view()
  state.answer=()=>offered()
  await run()
  a.ok(f('change').hidden)
  f('review-copy').onclick(click)
  state.answer=()=>weekly
  await f('copy-draft').onclick(click)
  $('planMinutes').value='9'
  $('planMinutes').oninput()
  f('fields').oninput({type:'input',target:f('planner')})
  f('change').open=true
  const change={field:'weekly_minutes',current:15,proposed:9}
  state.answer=()=>({state:'matched',...change,seconds:65,challenge:'de'.repeat(24)})
  await f('duration-check').onclick(click)
  a.deepEqual(state.calls.at(-1),['/review-change',{...shape,...change,nextDay:false,confirm:'review-change'}])
  a.equal(f('change-review').hidden,false)
  a.equal(f('change-agree').checked,false)
  a.equal(f('change-save').disabled,true)
  await f('change-save').onclick(click)
  f('change-cancel').onclick(click)
  a.deepEqual(state.calls.map(call=>call[0]),['/capture-program','/confirm-program','/review-change','/cancel-change'])
  a.equal(state.writes,0)
})
test('visible copy details cannot be hidden or relabelled to import a different plan',async()=>{
  for(const id of ['copy-heading','copy-calendar','stored-days','stored-time','stored-length','learn-zone']){
    const {state,panel,field:f,run}=await view()
    const initial=panel.encode()
    state.answer=()=>offered()
    await run()
    f('review-copy').onclick(click)
    f(id).textContent='Changed'
    state.answer=()=>weekly
    await f('copy-draft').onclick(click)
    a.equal(state.calls.length,1,id)
    a.equal(f('stored-copy').hidden,true,id)
    a.equal(panel.encode(),initial)
  }
})

for(const [hint,match] of [['capture-link',/connect over Bluetooth for the first reading/],
  ['capture-relink',/reconnect for the second reading/],['capture-busy',/reserve Bluetooth/]]){
  test('Remember reports '+hint+' without a copy, save or repeated check',async()=>{
    const {state,run,message,field}=await view()
    state.answer=()=>({state:hint})
    await run()
    a.match(message(),match)
    a.match(message(),/No program was saved/)
    a.doesNotMatch(message(),/time zone|plan already on|copy it|repeat Save/i)
    a.equal(state.writes,0)
    a.deepEqual(state.calls.map(c=>c[0]),['/capture-program'])
    a.equal(field('learn-result').textContent,message())
  })
}
test('unverified capture replies never suggest a connection diagnosis',async()=>{
  for(const result of [{state:'capture-link',program:{}},{state:'review-link'},{state:'capture-relink',copyId:'private'},
      {state:'save-link'},{state:'capture-link\n'},{state:'blocked'}]){
    const {state,run,message}=await view()
    state.answer=()=>result
    await run()
    a.doesNotMatch(message(),/Bluetooth|reconnect|private|successfully|Program remembered/)
    a.equal(state.writes,0)
    a.equal(state.calls.length,1)
  }
})
