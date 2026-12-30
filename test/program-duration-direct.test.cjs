'use strict'
// Fictional timer settings and dates. All interaction stays inside the editor test fixture.
const test=require('node:test')
const a=require('node:assert/strict')
const {open,saved,settle,deferred}=require('./weekly-editor-fixture.cjs')
const click={isTrusted:true}
const challenge='af'.repeat(24)
const context={address:saved.address.toUpperCase(),addressType:saved.addressType,date:'2027-01-01',zone:'UTC',hour:6}
const weekly=(minutes=15,days='Sun Mon Tue Wed Thu Fri Sat',at='06:00')=>({
  state:'program',pattern:'weekly',line:'Garden Weekly estimate | '+days+' | Start 4 | '+at+' | '+minutes+' min'})
const cyclic=(delay=0,minutes=15,days=3)=>({state:'program',pattern:'cyclic',days,delay,at:'06:00',minutes})
async function edited(record,proposed,opts={}){
  const ui=await open({integrated:true,...opts})
  const {field:f,$,state}=ui
  a.equal(f('duration-only').hidden,true)
  f('stored').open=true
  state.answer=()=>record
  await f('read-program').onclick()
  f('review-copy').onclick()
  await f('copy-draft').onclick()
  if(record.pattern==='weekly'){
    $('planMinutes').value=String(proposed)
    $('planMinutes').oninput()
  }else{
    $('cycleDuration').value='00:'+String(proposed).padStart(2,'0')
    // The DOM double creates this input after listeners are installed.
    // Recalculate the same preview through the common schedule handler.
    $('cycleTime').oninput()
  }
  f('fields').oninput({type:'input',target:f('planner')})
  f('change').open=true
  return {...ui,review:()=>f('duration-check').onclick(click),submit:()=>f('change-save').onclick(click),
    paths:()=>state.calls.map(([path])=>path),
    accept(){
      const target=f('change-agree')
      target.checked=true
      target.onchange({target,isTrusted:true})
      f('fields').onchange({type:'change',target})
    }}
}

test('no direct check on unmarked, unbound, simulated or manual-control dashboards',async()=>{
  for(const options of [{integrated:false},{practice:true},{blocks:[]},{saveGuard:false},
    {blocks:[{...saved,enableControl:true}]},{missing:'duration-help'}]){
    const {field:f,state}=await open({integrated:true,...options})
    a.equal(f('duration-check').onclick,undefined)
    a.deepEqual(state.calls,[])
  }
})

for(const [record,field,current,proposed,nextDay] of [
  [weekly(),'weekly_minutes',15,14,false],[weekly(59),'weekly_minutes',59,1,false],
  [cyclic(),'cycle_minutes',15,59,false],[cyclic(1,1),'cycle_minutes',1,17,true]
])test('explicit '+field+' '+current+' to '+proposed+' retains hour and delay, requires assent and saves once',async()=>{
  const {field:f,state,paths,accept,review,submit}=await edited(record,proposed)
  const body={...context,field,current,proposed,nextDay}
  state.answer=()=>({state:'matched',field,current,proposed,seconds:65,challenge})
  await f('duration-check').onclick({isTrusted:false})
  a.ok(!paths().includes('/review-change'))
  await review()
  a.deepEqual(state.calls.at(-1),['/review-change',{...body,confirm:'review-change'}])
  a.match(f('change-before').textContent,new RegExp('06:00 · '+current+' min'))
  a.match(f('change-after').textContent,new RegExp('06:00 · '+proposed+' min'))
  a.match(f('change-alert').textContent,/Experimental/)
  a.match(f('change-alert').textContent,nextDay||record.pattern==='cyclic'?/every 3 days.*reset/:/every day/)
  if(record.pattern==='cyclic')a.match(f('change-alert').textContent,/same garden day/)
  a.equal(f('change-save').disabled,true)
  await submit()
  a.ok(!paths().includes('/save-change'))
  accept()
  state.answer=()=>({state:'stored'})
  await Promise.all([submit(),submit()])
  a.deepEqual(state.calls.at(-1),['/save-change',{...body,confirm:'save-change',challenge}])
  a.equal(paths().filter(p=>p==='/save-change').length,1)
  a.equal(f('duration-only').hidden,true)
  a.equal(state.writes,0)
})

test('remembered duration routes keep their original field and never fall back to direct review',async()=>{
  for(const n of [14,17]){
    const {state,field:f,paths}=await edited(weekly(),n)
    state.answer=()=>({state:'blocked'})
    await f('change-check').onclick(click)
    if(n===14)a.equal(state.calls.find(([path])=>path==='/review-change')[1].field,'duration')
    else a.ok(!paths().includes('/review-change'))
    a.ok(!paths().includes('/save-change'))
  }
})
test('direct review excludes unchanged duration, unsupported shapes and simultaneous changes',async()=>{
  for(const [record,minutes,edit] of [
    [weekly(),15],[weekly(),60],[weekly(60),15],[weekly(60,'Mon Wed Fri'),12],
    [weekly(15,undefined,'06:05'),12],[cyclic(0,15,4),14],[cyclic(2),14],
    [cyclic(),16,$=>{$('startIn').value='1';$('startIn').oninput()}],
    [cyclic(),16,$=>{$('cycleTime').value='07:00';$('cycleTime').oninput()}],
    [weekly(),16,$=>{$('rainOpt').checked=true;$('rainOpt').oninput()}]
  ]){
    const {review,paths,$,state}=await edited(record,minutes)
    edit?.($)
    await review()
    a.ok(!paths().includes('/review-change'),JSON.stringify(record))
    a.equal(state.writes,0)
  }
})
test('missing anchor, mismatched reply and elapsed reading never enable a save',async()=>{
  for(const cause of ['blocked','stale','field']){
    const {review,accept,submit,paths,state,advance,field:f}=await edited(weekly(),14)
    state.answer=()=>cause==='field'?{state:'matched',field:'duration',current:15,proposed:14,challenge,seconds:65}:{state:'blocked'}
    if(cause==='stale')await advance(300000)
    await review()
    if(cause==='stale')a.ok(!paths().includes('/review-change'))
    if(cause==='blocked')a.match(f('change-note').textContent,/remembered 1- or 15-minute plan/)
    accept()
    await submit()
    a.ok(!paths().includes('/save-change'))
  }
})
test('changing the selection, leaving, losing permissions or expiring during approval withdraws direct assent',async()=>{
  for(const cause of ['delay','expiry','hidden','marker','guard','close']){
    const {review,accept,submit,paths,state,host,advance,field:f,$}=await edited(cyclic(),17)
    state.answer=()=>({state:'matched',field:'cycle_minutes',current:15,proposed:17,challenge,seconds:65})
    await review()
    accept()
    const gate=deferred()
    state.pauseConfig=gate.promise
    const pending=submit()
    await settle()
    if(cause==='delay')$('startIn').value='1'
    if(cause==='expiry')await advance(65000)
    if(cause==='hidden')f('duration-only').hidden=true
    if(cause==='marker')delete f('learn').dataset.scheduleEditor
    if(cause==='guard')delete host.disableSaveButton
    if(cause==='close'){f('change').open=false; f('change').ontoggle(); f('change').open=true}
    gate.resolve()
    await pending
    await submit()
    a.ok(!paths().includes('/save-change'),cause)
    a.equal(state.writes,0)
  }
})

async function lookup(before,after,mask=1,extra={}){
  const ui=await open({integrated:true}),{field:f,state}=ui
  f('learn').open=true
  f('learn-hour').value='6'
  f('fields').onchange({target:f('learn-hour')})
  state.answer=()=>({state:'catalog',mask,before,after,...extra})
  await f('learn-list').onclick(click)
  return {...ui,verify:()=>f('learn-action').onclick(click)}
}
for(const [prefix,mask,field,nextDay,extra] of [
  ['wm',1,'weekly_minutes',false],['ct',1<<7,'cycle_minutes',false,{seed:7}],
  ['cn',1|(1<<8),'cycle_minutes',true]
])test('pending '+prefix+' receipt uses only its exact direction for read-only verification',async()=>{
  const {state,verify,field:f}=await lookup(prefix+'-59',prefix+'-1',mask,extra)
  a.equal(f('learn-task').value,'recover')
  a.equal(f('learn-from').disabled,true)
  a.equal(f('learn-to').disabled,true)
  a.match(f('learn-list-result').textContent,/From .*59 min\nTo .*1 min/)
  if(field==='cycle_minutes')a.match(f('learn-intro').textContent,/same garden day.*tomorrow/)
  state.answer=()=>({state:'proposed'})
  await verify()
  a.deepEqual(state.calls,[['/catalog-program',{...context,confirm:'catalog-program'}],
    ['/recover-program',{...context,field,current:59,proposed:1,nextDay,confirm:'recover-program'}]])
  a.ok(f('learn-result').textContent.includes((field==='cycle_minutes'?'Cyclic':'Weekly')+' · 1 min per run.'))
  a.ok(!f('learn-from').options.some(item=>item.value===prefix+'-59'))
  a.ok(!f('learn-to').options.some(item=>item.value===prefix+'-1'))
  a.equal(state.writes,0)
})
for(const reply of ['original','proposed'])test('interrupted Weekly return shows the timer duration after verification · '+reply,async()=>{
  const {state,verify,field:f}=await lookup('wm-1','wm-15')
  a.match(f('learn-list-result').textContent,/From .*1 min\nTo .*15 min/)
  state.answer=()=>({state:reply})
  await verify()
  const note=f('learn-result').textContent
  a.doesNotMatch(note,/original program|first captured|Program stored|restored/i)
  if(reply==='original'){
    a.match(note,/before this save.*receipt is closed.*Weekly · 1 min per run[.] Requested duration was 15 min[.]/)
  }else{
    a.match(note,/requested plan.*receipt is closed.*Weekly · 15 min per run[.] Previous duration was 1 min[.]/)
  }
  a.equal(f('learn-action').disabled,true)
  await verify()
  a.deepEqual(state.calls,[['/catalog-program',{...context,confirm:'catalog-program'}],
    ['/recover-program',{...context,field:'weekly_minutes',current:1,proposed:15,nextDay:false,confirm:'recover-program'}]])
  a.equal(state.writes,0)
})

test('unknown duration receipts, unremembered anchors and mixed routes produce no recovery',async()=>{
  for(const [before,after,mask] of [
    ['wm-01','wm-2'],['wm-0','wm-1'],['wm-1','wm-60'],['wm-15','wm-15'],['wm-15','weekly-14'],
    ['wm-15','ct-1',129],['cn-15','cn-1',129],['ct-15','ct-1'],['ct-1','cn-1',385],['wm-15','wm-1',0]
  ]){
    const {verify,field:f,state}=await lookup(before,after,mask)
    a.match(f('learn-list-result').textContent,/Could not verify/)
    await verify()
    a.deepEqual(state.calls.map(([path])=>path),['/catalog-program'])
  }
})
test('an interrupted direct save cannot become a capture or be verified after a direction, clock or form change',async()=>{
  for(const cause of ['capture','reverse','label','hour','date','close']){
    const {state,verify,field:f,advance}=await lookup('wm-15','wm-1')
    if(cause==='capture')f('learn-task').value='capture'
    if(cause==='reverse'){f('learn-from').value='wm-1';f('learn-to').value='wm-15'}
    if(cause==='label')f('learn-to').options.at(-1).text='Different program'
    if(cause==='hour')f('learn-hour').value='7'
    if(cause==='date')await advance(86400000)
    if(cause==='close'){f('learn').open=false;f('learn').ontoggle();f('learn').open=true}
    await verify()
    a.deepEqual(state.calls.map(([path])=>path),['/catalog-program'],cause)
  }
})
test('a preloaded draft never substitutes for confirmation of the current reading',async()=>{
  const {field:f,panel,state}=await open({integrated:true})
  panel.load(JSON.stringify({version:1,mode:'weekly',zone:'UTC',minutes:37,
    plan:{days:[0,1,2,3,4,5,6],starts:[null,null,null,'06:00']},
    rain:{enabled:false,chance:60,minimum:2}}))
  f('stored').open=true
  state.answer=()=>weekly()
  await f('read-program').onclick()
  f('change').open=true
  a.equal(f('duration-check').disabled,true)
  f('duration-check').disabled=false
  await f('duration-check').onclick(click)
  a.deepEqual(state.calls.map(([p])=>p),['/program-status'])
})

test('a day change retires verification and a blocked result leaves the save uncertain',async()=>{
  for(const [prefix,mask,help] of [['wm',1,/Find remembered plans/],['ct',129,/same garden day/]]){
    const {state,field:f,verify,advance}=await lookup(prefix+'-15',prefix+'-1',mask)
    await advance(86400000)
    await verify()
    a.equal(f('learn-action').disabled,true)
    a.match(f('learn-result').textContent,help)
    a.match(f('learn-result').textContent,/unconfirmed.*Do not repeat/)
    a.deepEqual(state.calls.map(([p])=>p),['/catalog-program'])
    await f('learn-list').onclick(click)
    state.answer=()=>({state:'blocked'})
    await verify()
    a.deepEqual(state.calls.map(([p])=>p),['/catalog-program','/catalog-program','/recover-program'])
    a.match(f('learn-result').textContent,help)
    a.match(f('learn-result').textContent,/unconfirmed.*Do not repeat/)
    a.equal(state.writes,0)
  }
})

const reviewHelp=[
  ['review-link',/could not confirm its Bluetooth connection to the timer.*Disconnect Galcon BT.*Bluetooth range from the server/],
  ['review-busy',/could not confirm Bluetooth was free.*Wait.*Read stored program/],
  ['review-mismatch',/timer reading differed.*Read stored program.*compare.*draft/],
  ['review-idle',/Could not confirm idle.*Galcon BT.*Rain off.*intentional or unfamiliar pauses in place/]
]
async function refusedReview(reply,record=weekly(),hold=false){
  const {field:f,state,paths,review,accept,submit,panel}=await edited(record,17)
  const draft=f('planner').gardenPlanner.encode()
  state.answer=()=>reply
  await review()
  await settle()
  a.equal(panel.hasRainHold(),hold)
  a.equal(f('change-review').hidden,true)
  a.equal(f('change-agree').checked,false)
  a.equal(f('change-save').disabled,true)
  a.equal(f('change-time').textContent,'')
  const note=f('change-note').textContent
  a.equal(f('change').hidden,false)
  a.deepEqual(state.calls.at(-1),['/cancel-change',{}])
  accept()
  await submit()
  f('change-cancel').onclick()
  await review()
  a.equal(f('change-save').disabled,true)
  a.deepEqual(paths(),['/program-status','/confirm-program','/review-change','/cancel-change'])
  a.equal(state.canSave,false)
  a.equal(state.writes,0)
  a.equal(f('planner').gardenPlanner.encode(),draft)
  return note
}

test('an interrupted Weekly or Cyclic review explains how to reopen without implying Save was sent',async()=>{
  for(const record of [weekly(),cyclic(1)])for(const interruption of ['before','lost','late','after']){
    const {field:f,state,review,paths,accept,submit,advance}=await edited(record,17)
    const gate=deferred()
    const matched={state:'matched',field:record.pattern==='weekly'?'weekly_minutes':'cycle_minutes',
      current:15,proposed:17,seconds:65,challenge}
    if(interruption==='before')state.pauseConfig=gate.promise
    state.answer=()=>{
      if(interruption==='lost')throw Error('private error detail')
      if(interruption==='after')state.pauseConfig=gate.promise
      return interruption==='late'?gate.promise:matched
    }
    const pending=review()
    await settle()
    if(interruption!=='lost')await advance(55000)
    await pending
    const note=f('change-note').textContent
    a.match(note,/No save requested\..*Reopen Plugin Config.*Read stored program/,interruption)
    a.match(f('intro').textContent,/No save requested\..*Close without applying changes/,interruption)
    a.doesNotMatch(note,/private error detail|Save unconfirmed|Do not repeat Save/)
    gate.resolve(matched)
    await settle()
    a.equal(f('change-note').textContent,note)
    a.equal(f('change-review').hidden,true)
    a.equal(f('change-save').disabled,true)
    a.equal(f('apply').disabled,true)
    accept()
    await submit()
    await review()
    const expected=['/program-status','/confirm-program']
    if(interruption!=='before')expected.push('/review-change','/cancel-change')
    a.deepEqual(paths(),expected)
    a.equal(state.writes,0)
  }
})

test('specific pre-save refusals explain the next check and retire the review without unlocking Save',async()=>{
  for(const [state,advice] of reviewHelp)for(const record of [weekly(),cyclic(1)]){
    const note=await refusedReview({state},record,state==='review-idle')
    a.match(note,advice)
    a.match(note,/No save requested\.$/)
    a.doesNotMatch(note,/repeat Save|timer is paused|watering is paused|cancel rain off/i)
  }
})
test('an idle refusal during review holds rain advice on both tabs until a fresh full read',async()=>{
  for(const record of [weekly(),cyclic(1)]){
    const {field:f,$,state,panel,review,paths}=await edited(record,17,{weather:true})
    a.equal(panel.hasRainHold(),false)
    state.answer=()=>({state:'review-idle'})
    await review()
    a.equal(f('change-save').disabled,true)
    a.equal(panel.hasRainHold(),true)
    f('change').open=false
    f('change').ontoggle()
    $('rainOpt').checked=true
    $('rainOpt').oninput()
    $('pauseCheck').open=true
    $('pauseCheck').ontoggle()
    for(const tab of ['weeklyMode','cyclicMode']){
      $(tab).onclick()
      $('discardCheck').onclick()
      a.equal($('discardCheck').hidden,true)
      a.equal($('programDifference').hidden,false)
      a.match($('differenceText').textContent,/Could not confirm idle.*Rain off.*Read stored program/)
      a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
      a.equal($('pauseCompare').hidden,true)
    }
    $(record.pattern+'Mode').onclick()
    f('rain-check').open=true
    state.answer=()=>({state:'rain-indicator',indicator:0})
    await f('rain-read').onclick(click)
    a.equal(panel.hasRainHold(),true)
    f('stored').open=true
    state.answer=()=>record
    await f('read-program').onclick()
    a.equal(panel.hasRainHold(),false)
    a.doesNotMatch($('differenceText').textContent,/Could not confirm idle/)
    a.deepEqual(paths(),['/program-status','/confirm-program','/review-change','/cancel-change',
      '/rain-status','/program-status'])
    a.equal(state.writes,0)
  }
})
test('only an exact data field identifies a specific review refusal',async()=>{
  const generic='The timer or proposed program could not be verified. No save requested.'
  let called=0
  for(const [state] of reviewHelp){
    for(const reply of [{state,challenge},Object.defineProperty({state},'extra',{value:true}),
      {state,[Symbol('extra')]:1},Object.create({state}),Object.defineProperty({},'state',{value:state}),
      {get state(){called++;return state}},{state:[state]},{state:'unknown'}]){
      a.equal(await refusedReview(reply),generic)
    }
  }
  a.equal(called,0)
})
test('pending review retains the receipt instructions and other existing refusal notices remain distinct',async()=>{
  a.equal(await refusedReview({state:'pending'}),'A previous save is pending. Choose Find remembered plans to identify it. No new save requested.')
  a.match(await refusedReview({state:'window'}),/approve at least 33 minutes/)
  a.match(await refusedReview({state:'blocked'}),/remembered 1- or 15-minute plan/)
  a.match(await refusedReview({state:'unavailable'}),/Schedule review unavailable/)
})
test('a review refusal label after dispatch cannot replace the unconfirmed Save warning',async()=>{
  for(const [label] of reviewHelp){
    const {field:f,state,paths,review,accept,submit}=await edited(weekly(),17)
    state.answer=()=>({state:'matched',field:'weekly_minutes',current:15,proposed:17,seconds:65,challenge})
    await review()
    accept()
    state.answer=()=>({state:label})
    await submit()
    await submit()
    a.match(f('change-note').textContent,/Save unconfirmed\. Do not repeat Save/)
    a.equal(f('change-save').disabled,true)
    a.deepEqual(paths(),['/program-status','/confirm-program','/review-change','/save-change'])
    a.equal(state.writes,0)
  }
})

test('a late refusal cannot replace an explicit cancellation or reopen the review',async()=>{
  const {field:f,state,paths,review,accept,submit,panel}=await edited(weekly(),17)
  const gate=deferred()
  state.answer=()=>gate.promise
  const checking=review()
  await settle()
  a.equal(paths().at(-1),'/review-change')
  a.equal(f('change-save').disabled,true)
  f('change').open=false
  f('change').ontoggle()
  gate.resolve({state:'review-idle'})
  await checking
  a.equal(panel.hasRainHold(),false)
  a.equal(f('change-note').textContent,'Review cancelled. No save requested.')
  a.equal(f('change-review').hidden,true)
  accept()
  await submit()
  a.equal(f('change-save').disabled,true)
  a.deepEqual(paths(),['/program-status','/confirm-program','/review-change','/cancel-change'])
  a.equal(state.writes,0)
})
