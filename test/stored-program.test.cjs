'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {open,saved,line,estimate,settle,deferred}=require('./weekly-editor-fixture.cjs')
const weekly={state:'program',pattern:'weekly',line}
const cyclic={state:'program',pattern:'cyclic',days:3,delay:1,at:'06:00',minutes:17}
function start({field,state},reply){
  field('stored').open=true
  state.answer=()=>reply
  return field('read-program').onclick()
}
test('the stored view needs a linked host, explicit access and the full panel',async()=>{
  for(const options of [{practice:true},{restricted:true},{request:false},{saveGuard:false},{blocks:[]},{blocks:[saved,saved]},
    ...['stored','read-program','stored-help','stored-note','stored-time','stored-delay'].map(missing=>({missing})),
    ...[{enabled:false},{enableControl:undefined},{disabled:true},{_bridge:{disabled:true}}]
      .map(change=>({blocks:[{...saved,...change}]}))]){
    const {field,state}=await open(options)
    a.ok(!field('read-program').onclick||field('read-program').disabled)
    a.deepEqual(state.calls,[])
  }
})
test('manual access keeps its controls and offers a view without import, enrollment or save',async()=>{
  const blocks=[{...saved,enableControl:true}]
  for(const integrated of [false,true]){
    const ui=await open({blocks,integrated}),{field,state}=ui
    a.equal(field('stored').hidden,false)
    a.match(field('stored-help').textContent,/Manual watering stays enabled/)
    a.deepEqual(state.calls,[])
    for(const reply of [weekly,cyclic]){
      await start(ui,reply)
      a.equal(field('stored-card').hidden,false)
      a.equal(field('stored-kind').textContent,reply===weekly?'Weekly pattern':'Cyclic days pattern')
      a.ok(field('control').checked&&field('enabled').checked)
      for(const key of ['review-copy','copy-draft','change-check','change-save','learn-action','time-idle'])
        a.equal(field(key).onclick,undefined,key)
      a.equal(typeof field('read-countdown').onclick,'function')
      a.equal(state.canSave,false)
      a.equal(state.writes,0)
      a.deepEqual(state.blocks,blocks)
    }
    const body={address:saved.address.toUpperCase(),addressType:saved.addressType,confirm:'view-program'}
    a.deepEqual(state.calls,[['/view-program',body],['/view-program',body]])
  }
})
test('a view closes on changed access and a late or busy read cannot expose a stale plan',async()=>{
  const ui=await open({blocks:[{...saved,enableControl:true}]}),{field,state}=ui
  await start(ui,weekly)
  await start(ui,{state:'busy'})
  a.equal(field('stored-card').hidden,true)
  a.match(field('stored-note').textContent,/busy/)
  const gate=deferred(),pending=start(ui,gate.promise)
  await settle()
  const target=field('control')
  target.checked=false
  field('fields').oninput({type:'input',target})
  a.ok(field('stored').hidden)
  gate.resolve(cyclic)
  await pending
  a.equal(field('stored-card').hidden,true)
  a.ok(field('read-program').disabled)
  a.equal(state.writes,0)
  a.deepEqual(state.calls.map(c=>c[0]),Array(3).fill('/view-program'))
})
test('Cyclic counter notice clears the stored plan and offers no date, weather action or copy',async()=>{
  for(const enableControl of [false,true]){
    const ui=await open({blocks:[{...saved,enableControl}]}),{field,state}=ui
    await start(ui,cyclic)
    a.equal(field('stored-card').hidden,false)
    await start(ui,{state:'cycle-counter'})
    a.match(field('stored-note').textContent,/Start In 3/)
    a.match(field('stored-note').textContent,/Galcon BT/)
    a.ok(field('stored-card').hidden)
    a.equal(state.writes,0)
    a.deepEqual(state.calls.map(x=>x[0]),Array(2).fill(enableControl?'/view-program':'/program-status'))
    await start(ui,{state:'cycle-counter',delay:3})
    a.doesNotMatch(field('stored-note').textContent,/Start In 3/)
    a.ok(field('stored-card').hidden)
  }
})
test('one click identifies a stored program without a mode choice, import ticket or edit',async()=>{
  const ui=await open(),{field,$,state}=ui
  a.equal(field('stored').hidden,false)
  a.deepEqual(state.calls,[])
  const draft=()=>[$('planMinutes').value,$('planZone').value,$('cycleTime').value,$('interval').value,
    $('enable0').checked,$('enable3').checked,field('draftAction').value]
  const before=draft()
  const details=()=>['kind','repeat','days','slot','time','length'].map(x=>field('stored-'+x).textContent)
  await start(ui,weekly)
  const {address,addressType}=saved
  a.deepEqual(state.calls,[['/program-status',{address:address.toUpperCase(),addressType,confirm:'program-status'}]])
  a.equal(field('stored-card').hidden,false)
  a.deepEqual(details(),['Weekly pattern','Weekdays','Mon, Wed, Fri','Start 4','06:37','24 min'])
  a.equal(field('stored-delay-row').hidden,true)
  a.deepEqual(draft(),before)
  for(const [days,delay] of [[4,1],[6,1],[3,0],[3,1]]){
    await start(ui,{...cyclic,days,delay})
    a.equal(field('stored-card').hidden,false)
    a.deepEqual(details(),['Cyclic days pattern','Repeat','Every '+days+' days','Start at','06:00','17 min'])
    a.equal(field('stored-delay-row').hidden,false)
    a.equal(field('stored-delay').textContent,delay?'1 day':'0 days')
    a.deepEqual(draft(),before)
  }
  a.equal(state.calls.length,5)
  a.equal(state.writes,0)
  a.equal(state.canSave,false)
  a.notEqual($('estimateReview').hidden,false)
  a.match($('differenceText').textContent,/stored pattern differs/i)
  await start(ui,{state:'busy'})
  a.equal(field('stored-card').hidden,true)
  a.equal(field('stored-time').textContent,'')
  a.match(field('stored-note').textContent,/busy/)
})
test('incomplete, unexpected, or ambiguous programs leave no stored values',async()=>{
  for(const reply of [null,estimate,{...weekly,reviewId:estimate.reviewId},{...weekly,line:line+' '},
    {...weekly,line:'Garden Weekly estimate | Tue Thu | Start 3 | 25:00 | 15 min'},
    {...cyclic,at:'12:03'},{...cyclic,days:6,delay:0},{...cyclic,minutes:60},{...cyclic,days:2},
    {...cyclic,pattern:'weekly'},{...cyclic,line},{...cyclic,pattern:'invalid'},
    Object.defineProperty({...weekly},'line',{get(){throw Error('getter')}}),
    Object.defineProperty({...weekly},'extra',{value:0}),{...weekly,[Symbol()]:1}]){
    const ui=await open(),{field,state}=ui
    await start(ui,reply)
    a.equal(field('stored-card').hidden,true)
    a.match(field('stored-note').textContent,/confirm a supported pattern/)
    a.equal(state.writes,0)
  }
})
for(const enableControl of [false,true]){
  const route=enableControl?'/view-program':'/program-status'
  test(route+' names only confirmed opening failures and never retries or offers an edit',async()=>{
    const ui=await open({blocks:[{...saved,enableControl}],integrated:true}),{state,field}=ui
    const original=JSON.stringify(state.blocks)
    await start(ui,weekly)
    a.equal(field('stored-card').hidden,false)
    if(!enableControl)await field('review-copy').onclick()
    await start(ui,{state:'no-link'})
    a.match(field('stored-note').textContent,/could not confirm a Bluetooth connection to the timer in time\. No status request was sent.*Galcon BT.*range.*server/)
    a.ok(field('stored-card').hidden&&field('stored-copy').hidden)
    a.equal(field('stored-time').textContent,'')
    a.equal(field('control').checked,enableControl)
    a.equal(state.canSave,false)
    a.equal(state.writes,0)
    a.deepEqual(state.calls.map(row=>row[0]),[route,route])
    a.equal(JSON.stringify(state.blocks),original)
    await start(ui,cyclic)
    a.equal(field('stored-card').hidden,false)
    a.equal(field('stored-note').textContent,'')
    a.deepEqual(state.calls.map(row=>row[0]),[route,route,route])
  })
  test(route+' cannot infer a connection failure from a timeout, generic or malformed reply',async()=>{
    let access=0
    const bad={state:'no-link'}
    const ui=await open({blocks:[{...saved,enableControl}]}),{state,field}=ui
    const replies=[null,{state:'unavailable'},{state:'expired'},{...bad,line},{...bad,elapsedMs:1},
      {...bad,detail:'private'},Object.create(bad),Object.assign([],bad),Object.assign(new Date(),bad),
      {...bad,[Symbol()]:1},Object.defineProperty({...bad},'detail',{value:'private'}),
      {get state(){access++;return 'no-link'}}]
    for(const reply of replies){
      await start(ui,reply)
      a.doesNotMatch(field('stored-note').textContent,/Bluetooth connection|status request|private/)
      a.ok(field('stored-card').hidden)
    }
    a.equal(access,0)
    a.deepEqual(state.calls.map(row=>row[0]),Array(replies.length).fill(route))
    a.equal(state.writes,0)
  })
  for(const stateName of ['no-link','cycle-counter'])
  test(route+' discards '+stateName+' on a stale visit, edited form, revocation or expiry',async()=>{
    for(const reason of ['dismissed','coalesced','hidden','form','host','expired']){
      const pageEvents={}
      const ui=await open({blocks:[{...saved,enableControl}],pageEvents}),{state,field,document}=ui
      const gate=deferred(),pending=start(ui,gate.promise)
      await settle()
      if(reason==='dismissed'){field('stored').open=false;field('stored').ontoggle();field('stored').open=true}
      if(reason==='coalesced')pageEvents.stored([{attributeName:'open',oldValue:''},{attributeName:'open',oldValue:null}])
      if(reason==='hidden'){
        document.hidden=true
        pageEvents.visibilitychange()
        document.hidden=false
        pageEvents.visibilitychange()
      }
      if(reason==='form')field('name').value='Changed'
      if(reason==='host')state.blocks[0].enableControl=!enableControl
      if(reason==='expired')await ui.advance(55001)
      gate.resolve({state:stateName})
      await pending
      a.doesNotMatch(field('stored-note').textContent,/Bluetooth connection|status request|Start In 3/,reason)
      a.ok(field('stored-card').hidden)
      a.deepEqual(state.calls.map(row=>row[0]),[route])
      a.equal(state.writes,0)
    }
  })
}
test('a completed Cyclic counter notice expires with its visible visit',async()=>{
  for(const enableControl of [false,true]){
    const pageEvents={}
    const ui=await open({blocks:[{...saved,enableControl}],pageEvents}),{field,state}=ui
    for(const reason of ['visibilitychange','pagehide','coalesced']){
      await start(ui,{state:'cycle-counter'})
      a.match(field('stored-note').textContent,/Start In 3/)
      if(reason==='coalesced')pageEvents.stored([{attributeName:'open',oldValue:''},{attributeName:'open',oldValue:null}])
      else pageEvents[reason]()
      a.equal(field('stored-note').textContent,'',reason)
      a.ok(field('stored-card').hidden&&field('stored-copy').hidden)
      a.equal(field('control').checked,enableControl)
    }
    a.equal(state.writes,0)
    a.equal(state.calls.length,3)
  }
})
test('a second operation cannot race, reopen, or use a late stored result',async()=>{
  for(const reason of ['collapsed','binding','control','off','stale','changed','backwards','midnight']){
    const ui=await open(),{field,state,advance}=ui
    if(reason==='midnight')await advance(86400000-200)
    const gate=deferred()
    const pending=start(ui,gate.promise)
    await settle()
    a.equal(field('read-program').disabled,true)
    a.equal(field('read-countdown').disabled,true)
    a.equal(field('apply').disabled,true)
    await field('read-program').onclick()
    if(reason==='collapsed'){field('stored').open=false;field('stored').ontoggle();field('stored').open=true}
    if(reason==='binding')state.blocks[0].addressType='random'
    if(reason==='control'||reason==='off'){
      const item=field(reason==='control'?'control':'enabled')
      item.checked=!item.checked
      field('fields').oninput({type:'input',target:item})
    }
    if(reason==='changed')field('name').value='edited'
    if(reason==='stale')await advance(55001)
    if(reason==='backwards')await advance(-10,true)
    if(reason==='midnight')await advance(500)
    gate.resolve(cyclic)
    await pending
    a.equal(field('stored-card').hidden,true,reason)
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
  }
})
test('a snapshot retires a timer review and cannot erase an independent rain warning',async()=>{
  const ui=await open(),{field,$,read,state}=ui
  await read()
  a.equal($('estimateReview').hidden,false)
  a.equal($('programDifference').hidden,false)
  await start(ui,weekly)
  a.equal($('estimateReview').hidden,true)
  a.match($('differenceText').textContent,/Timer estimate/)
  a.match($('differenceText').textContent,/stored pattern/i)
  state.answer=()=>estimate
  await read()
  a.equal(field('stored-card').hidden,true)
  a.match($('differenceText').textContent,/Timer estimate/)
  a.doesNotMatch($('differenceText').textContent,/stored pattern/i)
  a.equal(state.writes,0)
})
test('applying the settings retires the snapshot even if another editor changed the link',async()=>{
  for(const changed of [true,false]){
    const ui=await open(),{field,state}=ui
    await start(ui,weekly)
    a.equal(field('stored-time').textContent,'06:37')
    ui.host.updatePluginConfig=async blocks=>{state.writes++;return structuredClone(blocks)}
    if(changed)state.blocks[0].addressType='random'
    await field('apply').onclick()
    a.equal(field('stored-card').hidden,true)
    a.equal(field('stored-time').textContent,'')
    a.equal(state.canSave,!changed)
    a.equal(state.writes,changed?0:1)
  }
})

async function offer(ui,program=cyclic){
  await start(ui,program)
  const {field}=ui
  a.ok(!field('stored-copy').hidden)
  field('review-copy').onclick()
  a.equal(field('copy-review').hidden,false)
}
test('only a second action can load the displayed program, with no timer or Homebridge save',async()=>{
  for(const program of [weekly,cyclic,{...cyclic,delay:0},{...cyclic,days:4},{...cyclic,days:6}]){
    const ui=await open(),{field,$,panel,state}=ui
    const choice=field('draftAction')
    choice.value='store'
    field('fields').oninput({type:'input',target:choice})
    $('rainOpt').checked=true
    $('rainOpt').oninput()
    const before=panel.encode()
    await offer(ui,program)
    const at=program.pattern==='weekly'?'Start 4 at 06:37':'Start at 06:00'
    a.ok(field('copy-calendar').textContent.includes(at))
    a.match(field('copy-heading').textContent,/UTC/)
    field('copy-cancel').onclick()
    await field('copy-draft').onclick()
    a.equal(panel.encode(),before)
    a.equal(state.calls.length,1)
    field('review-copy').onclick()
    await field('copy-draft').onclick()
    await field('copy-draft').onclick()
    a.equal(state.calls.length,2)
    a.deepEqual(state.calls[1],['/confirm-program',{address:saved.address.toUpperCase(),addressType:saved.addressType,confirm:'copy-draft'}])
    const draft=JSON.parse(panel.encode())
    a.equal(draft.mode,program.pattern)
    a.equal(draft.zone,'UTC')
    a.deepEqual(draft.rain,{enabled:false,chance:60,minimum:2})
    if(program===weekly){
      a.deepEqual(draft.plan,{days:[1,3,5],starts:[null,null,null,'06:37']})
      a.equal(draft.minutes,24)
    }else{
      a.deepEqual(draft.plan,{first:program.delay?'2027-01-02':'2027-01-01',at:'06:00',every:program.days,unit:'days'})
      a.equal(draft.minutes,17)
    }
    a.equal(field('programs').open,true)
    a.match(field('copy-result').textContent,/No changes saved/)
    a.ok($('programDifference').hidden)
    a.equal(choice.value,'keep')
    a.equal(state.writes,0)
    a.equal(state.canSave,false)
  }
})
test('a draft review expires when the calendar, settings or draft changes',async()=>{
  for(const reason of ['draft','changed back','zone','midnight','sleep','elapsed','backwards','binding','closed','store','read']){
    const ui=await open(),{field,$,advance,state}=ui
    if(reason==='midnight')await advance(86400000-500)
    await offer(ui)
    if(reason==='draft')$('planMinutes').value='7'
    if(reason==='changed back'){$('day0').onclick();$('day0').onclick()}
    if(reason==='zone')$('planZone').value='America/New_York'
    if(reason==='midnight')await advance(800)
    if(reason==='sleep'||reason==='elapsed')await advance(300000,reason==='sleep')
    if(reason==='backwards')await advance(-100,true)
    if(reason==='binding')state.blocks[0].addressType='random'
    if(reason==='closed'){field('stored').open=false;field('stored').ontoggle()}
    if(reason==='store')field('draftAction').value='store'
    if(reason==='read')await start(ui,weekly)
    await field('copy-draft').onclick()
    a.equal(state.calls.filter(([p])=>p==='/confirm-program').length,0,reason)
    if(reason==='binding'){
      a.ok(field('apply').disabled&&field('stored-card').hidden)
      a.equal(field('stored-time').textContent,'')
    }
    a.notEqual($('cyclicMode')['aria-pressed'],'true',reason)
    a.equal(state.writes,0)
    a.equal(state.canSave,false)
  }
})
test('a single confirmation must match the exact reading and the draft at completion',async()=>{
  for(const reason of ['mismatch','malformed','shape','host changed','edit','close','deadline','midnight','denied']){
    const ui=await open(),{field,$,state,panel,advance}=ui
    if(reason==='midnight')await advance(86400000-500)
    await offer(ui)
    const gate=deferred()
    state.answer=()=>gate.promise
    const task=field('copy-draft').onclick()
    await settle()
    a.ok(field('apply').disabled&&field('read-program').disabled)
    await field('copy-draft').onclick()
    if(reason==='edit')$('day2').onclick()
    if(reason==='close'){field('stored').open=false;field('stored').ontoggle()}
    if(reason==='deadline')await advance(10001,true)
    if(reason==='midnight')await advance(900)
    if(reason==='host changed')state.blocks[0].enabled=false
    const before=panel.encode()
    gate.resolve(reason==='denied'?{state:'configuration'}:
      reason==='mismatch'?{...cyclic,delay:0}:reason==='malformed'?{...cyclic,extra:1}:
      reason==='shape'?weekly:cyclic)
    await task
    a.equal(panel.encode(),before,reason)
    a.equal(state.calls.length,2)
    a.equal(state.writes,0)
    a.equal(state.canSave,false)
    a.equal(field('stored-copy').hidden,true)
    if(['denied','mismatch','malformed','shape','host changed','deadline'].includes(reason)){
      a.equal(field('apply').disabled,true,reason)
      a.equal(field('stored-card').hidden,true,reason)
      a.equal(field('stored-time').textContent,'',reason)
    }
  }
})
test('a copied reading cannot discard a conflicting focused comparison',async()=>{
  const ui=await open(),{field,$,read}=ui
  await read()
  a.match($('differenceText').textContent,/Timer estimate/)
  await offer(ui,weekly)
  await field('copy-draft').onclick()
  a.match(field('copy-result').textContent,/No changes saved/)
  a.match($('differenceText').textContent,/Timer estimate/)
  a.doesNotMatch($('differenceText').textContent,/stored pattern/i)
})
test('the review covers silent edits to both tabs and disabled rows',async()=>{
  for(const id of ['cycleTime','time2','planTime','cycleDuration']){
    const ui=await open(),{field,$,state}=ui
    $('cyclicMode').onclick()
    if(id!=='planTime')$('weeklyMode').onclick()
    await offer(ui,weekly)
    const gate=deferred()
    state.answer=()=>gate.promise
    const task=field('copy-draft').onclick()
    await settle()
    $(id).value='15:48'
    gate.resolve(weekly)
    await task
    a.equal($(id).value,'15:48')
    a.match(field('copy-result').textContent,/changed/)
    a.equal(state.writes,0)
  }
})
