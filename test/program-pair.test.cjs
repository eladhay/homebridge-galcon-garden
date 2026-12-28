'use strict'
// Fictional timer settings and dates. All interaction stays inside the editor test fixture.
const test=require('node:test')
const a=require('node:assert/strict')
const {open,deferred,settle}=require('./weekly-editor-fixture.cjs')
const initial=Date.UTC(2027,0,1)
const dayNames='Sun Mon Tue Wed Thu Fri Sat'.split(' ')
const weekdays=mask=>dayNames.map((_,i)=>i).filter(i=>mask&(1<<i))
function week(mask=127,minutes=15,at='06:00',slot=4){
  const names=weekdays(mask).map(i=>dayNames[i]).join(' ')
  return {state:'program',pattern:'weekly',line:'Garden Weekly estimate | '+names+' | Start '+slot+' | '+at+' | '+minutes+' min'}
}
const cycle=(days=3,delay=1)=>({state:'program',pattern:'cyclic',days,delay,at:'06:00',minutes:15})
function weekly(mask=127,minutes=15,at='06:00'){
  return {mode:'weekly',minutes,plan:{days:weekdays(mask),starts:[null,null,null,at]}}
}
const cyclic=(every=3,delay=1)=>({mode:'cyclic',minutes:15,
  plan:{first:'2027-01-0'+(delay+1),at:'06:00',unit:'days',every}})
function load(panel,draft,zone='UTC'){
  panel.load(JSON.stringify({version:1,zone,...draft,rain:{enabled:false,chance:60,minimum:2}}))
}
function pair(ui,stored,draft,started=initial,zone='UTC'){
  const {panel}=ui
  load(panel,draft,zone)
  panel.observeStored(stored,started)
  return panel.programChange(stored,started)
}

test('the 34 longer-duration directed pairs include the full selection, date and zone',async()=>{
  const ui=await open(),{panel,state}=ui
  const choices=[
    ['duration',[14,15],n=>week(127,n),n=>weekly(127,n),false],
    ['weekdays',[7,25,42,126,127],week,weekly,false],
    ['minute',[0,5],n=>week(127,15,'06:0'+n),n=>weekly(127,15,'06:0'+n),false],
    ['interval',[3,4,6],cycle,cyclic,true],
    ...[0,1].map(delay=>['day_mode',[0,1],n=>n?cycle(3,delay):week(),n=>n?cyclic(3,delay):weekly(),!!delay])
  ]
  let count=0
  for(const [field,values,source,target,nextDay] of choices)for(const current of values)for(const proposed of values){
    if(current===proposed)continue
    const preview=pair(ui,source(current),target(proposed))
    a.deepEqual({...preview.request},{field,current,proposed,nextDay,date:'2027-01-01',zone:'UTC',hour:6})
    a.ok(Object.isFrozen(preview)&&Object.isFrozen(preview.request)&&preview.current())
    a.notEqual(preview.before,preview.after)
    for(const text of [preview.before,preview.after]){
      a.match(text,/06:0[05] · 1[45] min · UTC/)
      if(text.startsWith('Weekly'))a.match(text,/Weekly · (Every day|[A-Za-z, ]+) · Start 4 only/)
      else a.match(text,/Cyclic · Every [346] days · First day 2027-01-0[12] · Delay (0 days|1 day)/)
    }
    a.equal(panel.programZone(),'UTC')
    count++
  }
  a.equal(count,34)
  a.deepEqual(state.calls,[])
  a.equal(state.writes,0)
})
test('one-minute plans never combine field changes',async()=>{
  const ui=await open({integrated:true}),{panel}=ui
  const short={...cyclic(3,0),minutes:1},readShort={...cycle(3,0),minutes:1}
  for(const [source,dest] of [[week(127,1),weekly()],[week(),weekly(127,1)],
    [readShort,weekly(127,1)],[week(127,1),short]]){
    load(panel,dest)
    panel.observeStored(source,initial)
    a.ok(panel.programChange(source,initial).current())
  }
  for(const [source,dest] of [[week(127,1),weekly(42,1)],[week(127,1),weekly(127,1,'06:05')],
    [week(127,1),cyclic(3,0)],[week(),short],[readShort,weekly()],
    [week(127,1),{...cyclic(3,1),minutes:1}],[readShort,{...cyclic(4,0),minutes:1}],
    [readShort,{...short,plan:{...short.plan,at:'07:00'}}],[cycle(3,0),short],
    [{...cycle(3,1),minutes:1},weekly(127,1)],[week(127,1),weekly(127,2)]]){
    load(panel,dest)
    panel.observeStored(source,initial)
    a.throws(()=>panel.programChange(source,initial))
  }
  a.equal(ui.state.writes,0)
  a.deepEqual(ui.state.calls,[])
})
test('read, review as draft, replace preview, then edit a single setting',async()=>{
  for(const record of [week(),cycle()]){
    const {field,state,panel,$}=await open()
    field('stored').open=true
    state.answer=()=>record
    await field('read-program').onclick()
    field('review-copy').onclick()
    await field('copy-draft').onclick()
    a.match(field('copy-result').textContent,/No changes saved/)
    a.throws(()=>panel.programChange(record,initial),/same/)
    const isWeek=record.pattern==='weekly',control=$(isWeek?'planMinutes':'interval')
    control.value=isWeek?'14':'4'
    control.oninput()
    field('fields').oninput({target:field('planner'),type:'input'})
    const change=panel.programChange(record,initial)
    a.ok(change.current())
    a.equal(change.request.field,isWeek?'duration':'interval')
    a.equal(change.request.proposed,isWeek?14:4)
    a.equal(state.writes,0)
    a.deepEqual(state.calls.map(([route])=>route),['/program-status','/confirm-program'])
  }
})
test('reject a different hour, slot, combined change, unsupported mask or delay, or unchanged plan',async()=>{
  const ui=await open()
  for(const [from,to] of [
    [week(),weekly()],[week(127,14),weekly(7)],[week(126),weekly(127,15,'06:05')],
    [week(127,15,'06:00',1),weekly(127,14)],[week(),weekly(127,15,'06:01')],
    [week(127,14),weekly(127,15,'07:00')],[week(),weekly(63)],[week(),weekly(127,16)],
    [week(127,15,'00:00'),weekly(127,14,'00:00')],[week(),cyclic(4)],[week(42),cyclic()],
    [cycle(6),weekly()],[cycle(3,0),cyclic(4)],[cycle(),cyclic(3,0)],[cycle(4),cyclic(6,0)],
    [cycle(),cyclic(4,2)],[cycle(6),{...cyclic(4),minutes:14}],
    [cycle(3),{...cyclic(4),plan:{...cyclic(4).plan,unit:'hours'}}],
    [week(),{...weekly(127,14),plan:{...weekly().plan,starts:['02:00',null,null,'06:00']}}],
    [{...week(),extra:1},weekly(127,14)],[{...cycle(),state:'estimate'},cyclic(4)]
  ])a.throws(()=>pair(ui,from,to),/same|shape|stale/)
  a.equal(ui.state.writes,0)
})
test('a reviewed change expires on edits, restored hidden fields, replacement evidence or clock drift',async()=>{
  for(const action of ['day','hidden','start','mode','zone','weather','interrupted','replaced','retired','access','mutated','settings','stale','clock','back']){
    const ui=await open(),{panel,$,advance}=ui
    const record=week(),change=pair(ui,record,weekly(127,14))
    if(action==='day'){$('day0').onclick();$('day0').onclick()}
    if(action==='hidden')$('cycleTime').value='16:00'
    if(action==='start')$('planTime').value='21:00'
    if(action==='mode')$('cyclicMode').onclick()
    if(action==='zone')$('planZone').value='Africa/Nairobi'
    if(action==='weather'){$('rainOpt').checked=true;$('rainOpt').oninput()}
    if(action==='interrupted')panel.interruptedStored()
    if(action==='replaced')panel.observeStored(record,initial)
    if(action==='retired')panel.retireTimerReview()
    if(action==='access')panel.setWeeklyReader(null)
    if(action==='mutated')record.line=week(127,14).line
    if(action==='settings')panel.holdAdvice()
    if(action==='stale'){await advance(299999);a.ok(change.current());await advance(1)}
    if(action==='clock')await advance(10000,true)
    if(action==='back')await advance(-1,true)
    a.equal(change.current(),false,action)
    $('cycleTime').value='07:00'
    a.equal(change.current(),false,action)
  }
})
test('Cyclic review also covers hidden Weekly controls and a return from another zone',async()=>{
  const ui=await open(),{panel,$}=ui,record=cycle()
  const edit=pair(ui,record,cyclic(4))
  $('enable0').checked=!$('enable0').checked
  a.equal(edit.current(),false)
  for(const zone of ['America/New_York','UTC']){
    $('planZone').value=zone
    $('planZone').oninput()
  }
  a.throws(()=>panel.programChange(record,initial),/stale/)
})
test('reject incomplete drafts, independent conflicts and outstanding imports',async()=>{
  const ui=await open(),{panel,$}=ui
  const record=week(),draft=weekly(127,14)
  pair(ui,record,draft)
  const review=()=>panel.programChange(record,initial)
  $('planMinutes').value='15'
  a.throws(review,/draft/)
  load(panel,draft)
  $('rainOpt').checked=true
  $('rainOpt').oninput()
  a.throws(review,/rain/)
  load(panel,draft)
  const gate=deferred(),input=$('draftFile')
  input.files=[{size:1,text:()=>gate.promise}]
  const opening=input.onchange({currentTarget:input})
  await settle()
  a.throws(review,/pending/)
  gate.resolve('!')
  await opening
  $('estimateText').value=week(7).line
  $('reviewEstimate').onclick()
  $('recalculate').onclick()
  a.throws(review,/conflict/)
})
test('use the garden day and stop at the whole-hour boundary even for a delayed or :05 start',async()=>{
  for(const [from,to] of [[week(127,15,'06:05'),weekly()],[cycle(),cyclic(6)]]){
    const ui=await open(),offset=330*60000
    await ui.advance(offset)
    const edit=pair(ui,from,to,initial+offset)
    a.ok(edit.current())
    await ui.advance(1)
    a.equal(edit.current(),false)
    a.throws(()=>pair(ui,from,to,initial+offset),/window/)
  }
  const ui=await open()
  const edit=pair(ui,week(127,15,'23:00'),weekly(127,14,'23:00'),initial,'America/New_York')
  a.equal(edit.request.date,'2026-12-31')
  a.equal(edit.request.zone,'America/New_York')
  a.throws(()=>pair(ui,week(),weekly(127,14),initial-1),/window/)
  a.throws(()=>pair(ui,week(),weekly(127,14),initial+1),/stale/)
  a.throws(()=>pair(ui,week(),weekly(127,14),initial,'Asia/Tokyo'),/window/)
  a.equal((await open({restricted:true})).panel.programChange,undefined)
})
test('reject a missing or repeated hour on the local garden day',async()=>{
  for(const [now,at] of [[Date.UTC(2027,2,14,5),'02:00'],[Date.UTC(2027,10,7,4),'01:00']]){
    const ui=await open()
    await ui.advance(now-initial)
    a.throws(()=>pair(ui,week(127,15,at),weekly(127,14,at),now,'America/New_York'),/window/)
  }
})
