'use strict'
// Synthetic readings. The first capture is local to the test profile.
const test=require('node:test')
const a=require('node:assert/strict')
const {open,saved,settle,deferred}=require('./weekly-editor-fixture.cjs')
const trusted={isTrusted:true}
const ticket='be'.repeat(24)
const context={address:saved.address.toUpperCase(),addressType:saved.addressType,date:'2027-01-01',zone:'UTC',hour:6}
const week=(minutes=12,days='Sun Mon Tue Wed Thu Fri Sat',at='06:00')=>({
  state:'program',pattern:'weekly',line:'Garden Weekly estimate | '+days+' | Start 4 | '+at+' | '+minutes+' min'})
const cycle=(minutes,every=3,delay=1)=>({state:'program',pattern:'cyclic',days:every,delay,at:'06:00',minutes})
const catalog=(seed=0,mask=1<<seed)=>({state:'catalog',mask,...seed?{seed}:{},before:'-',after:'-'})
async function copied(record,settings={}){
  const pageEvents={}
  const ui=await open({integrated:true,pageEvents,...settings}),{state,field:f}=ui
  f('stored').open=true
  state.answer=()=>record
  await f('read-program').onclick()
  f('review-copy').onclick()
  await f('copy-draft').onclick()
  const paths=()=>state.calls.map(([p])=>p)
  a.deepEqual(paths(),['/program-status','/confirm-program'])
  return {...ui,f,paths,pageEvents,find:async value=>{
    state.answer=()=>value
    await f('alternative-find').onclick(trusted)
  },preview:()=>f('return-preview').onclick(trusted)}
}
test('a changed Weekly duration can preview the first capture without an edit or another timer reading',async()=>{
  const {panel,state,f,paths,find,preview}=await copied(week())
  a.equal(f('alternatives').hidden,false)
  await find(catalog())
  a.equal(f('return-preview').hidden,false)
  a.equal(JSON.parse(panel.encode()).minutes,12)
  a.match(f('return-detail').textContent,/12 min.*15 min/s)
  await preview()
  a.equal(JSON.parse(panel.encode()).minutes,15)
  a.deepEqual(paths(),['/program-status','/confirm-program','/catalog-program'])
  a.equal(f('change-agree').checked,false)
  a.ok(f('change-save').disabled&&f('return-preview').hidden)
  a.match(f('copy-result').textContent,/Check duration only/)
  a.equal(state.writes,0)
})

const savedPlan=(seed,anchor=seed)=>catalog(seed,(1<<anchor)|(1<<seed))
const rows=[
  [week(1),catalog(),'duration','weekly_minutes',1,15],
  [week(13),catalog(11),'duration','weekly_minutes',13,1],
  [week(15,'Tue Thu'),catalog(),'repeat','weekly_days',20,127],
  [week(1,'Wed Fri'),catalog(11),'repeat','weekly_days_1',40,127],
  [week(1,undefined,'06:05'),catalog(11),'start','weekly_start_1',5,0],
  [week(13,'Mon Wed Fri'),savedPlan(5,0),'duration','weekly_plan',4213,4215],
  [cycle(12,3,0),catalog(7),'duration','cycle_minutes',12,15],
  [cycle(9),catalog(13),'duration','cycle_minutes',9,1],
  [cycle(1,6),catalog(13),'repeat','cycle_days_1',6,3],
  [cycle(15,4),catalog(8),'repeat','cycle_days',4,3],
  [cycle(7,4),savedPlan(9,8),'duration','cycle_plan',407,415]
]
for(const [record,list,kind,field,current,proposed] of rows)
test('a first plan preview needs the exact '+field+' review and fresh assent for '+current+' to '+proposed,async()=>{
  const {f,find,preview,paths,state}=await copied(record)
  await find(list)
  const detail=f('return-detail').textContent
  a.equal(f('return-preview').disabled,false)
  if(record.pattern==='cyclic')a.match(detail,/first date is an estimate.*restart the cycle/)
  await preview()
  const check=f(kind+'-check'),approve=f('change-agree'),save=f('change-save')
  a.equal(check.disabled,false)
  a.equal(approve.checked,false)
  a.equal(save.disabled,true)
  f('change').open=true
  await f('change-check').onclick(trusted)
  await save.onclick(trusted)
  a.equal(paths().length,3)
  const nextDay=record.delay===1
  const choice={...context,field,current,proposed,nextDay}
  state.answer=()=>({state:'matched',field,current,proposed,challenge:ticket,seconds:62})
  await check.onclick(trusted)
  a.deepEqual(state.calls.at(-1),['/review-change',{...choice,confirm:'review-change'}])
  a.equal(f('change-review').hidden,false)
  a.ok(detail.includes(f('change-before').textContent)&&detail.includes(f('change-after').textContent))
  await save.onclick(trusted)
  a.ok(!paths().includes('/save-change'))
  approve.checked=true
  approve.onchange({target:approve,isTrusted:true})
  state.answer=()=>({state:'stored'})
  await Promise.all([save.onclick(trusted),save.onclick(trusted)])
  a.deepEqual(state.calls.at(-1),['/save-change',{...choice,confirm:'save-change',challenge:ticket}])
  a.equal(paths().filter(p=>p==='/save-change').length,1)
  a.equal(state.writes,0)
})
test('same plan, two differences, missing references, changed mode, malformed and pending catalogs give no return',async()=>{
  for(const [record,list] of [
    [week(15),catalog()],[week(12,'Tue Thu'),catalog()],[week(),catalog(7)],
    [week(7,'Mon Wed Fri'),catalog(5)],[week(7),catalog(1)],
    [week(15,undefined,'06:05'),catalog()],[week(1,undefined,'06:05'),catalog()],
    [cycle(9,4),catalog(9)],[cycle(9),catalog(7)],[cycle(9,3,0),catalog(8)],
    [cycle(9,4),catalog(8)],[week(),catalog(0,0)],[week(),catalog(0,8)],
    [week(),{...catalog(),seed:0}],[week(),{...catalog(),extra:1}],
    [week(),{...catalog(),before:'wm-15',after:'wm-12'}],
    [week(1),catalog(0,2049)] // Existing remembered-pair route takes priority.
  ]){
    const {panel,f,paths,find,preview}=await copied(record)
    const draft=panel.encode()
    await find(list)
    a.ok(f('return-preview').disabled&&f('return-preview').hidden,JSON.stringify([record,list]))
    f('return-preview').disabled=f('return-preview').hidden=false
    await preview()
    a.equal(panel.encode(),draft)
    a.ok(paths().every(path=>['/program-status','/confirm-program','/catalog-program'].includes(path)))
  }
})
test('status only with editing disabled can preview but never review a return',async()=>{
  const {panel,f,find,preview,paths}=await copied(cycle(8),{blocks:[saved]})
  await find(catalog(8))
  await preview()
  a.equal(JSON.parse(panel.encode()).minutes,15)
  a.match(f('copy-result').textContent,/editing is off/)
  f('change').open=true
  a.equal(f('duration-check').onclick,undefined)
  a.equal(f('change-check').onclick,undefined)
  a.ok(!paths().includes('/review-change'))
})
test('stale or hidden choices cannot replace a draft or turn into a timer request',async()=>{
  for(const reason of ['trusted','detail','label','inert','closed','lost','expired','hidden','link','draft','time','lookup','delayed']){
    const {f,preview,find,panel,state,document,advance,paths,$,pageEvents}=await copied(week())
    await find(catalog())
    const button=f('return-preview')
    a.equal(button.disabled,false)
    if(reason==='detail')f('return-detail').textContent+=' changed'
    if(reason==='label')button.textContent='Other plan'
    if(reason==='inert')f('return').inert=true
    if(reason==='closed')f('stored').open=false
    if(reason==='lost')button.isConnected=false
    if(reason==='expired')await advance(300001)
    if(reason==='hidden'){document.hidden=true;pageEvents.visibilitychange()}
    if(reason==='link')state.blocks[0].name='Changed'
    if(reason==='draft'){$('planMinutes').value='11';$('planMinutes').oninput()}
    if(reason==='time')$('cycleTime').value='04:00'
    if(reason==='lookup')await find(catalog(0,0))
    const draft=panel.encode()
    if(reason==='delayed'){
      const gate=deferred()
      state.pauseConfig=gate.promise
      const p=preview()
      await settle()
      await advance(300001)
      gate.resolve()
      await p
    }else await button.onclick({isTrusted:reason!=='trusted'})
    a.equal(panel.encode(),draft,reason)
    a.ok(paths().every(p=>['/program-status','/confirm-program','/catalog-program'].includes(p)))
  }
})
test('reopening another draft or changing the loaded preview cannot reuse the prepared return',async()=>{
  for(const reason of ['load','edit','silent']){
    const {f,preview,find,panel,paths,$}=await copied(week())
    await find(catalog())
    await preview()
    if(reason==='load')panel.load(panel.encode())
    else{
      $('planMinutes').value='19'
      if(reason==='edit')$('planMinutes').oninput()
    }
    f('change').open=true
    await f('duration-check').onclick(trusted)
    a.ok(!paths().includes('/review-change'))
  }
})

for(const [record,list,kind,field,current,proposed] of [rows[0],rows[8]])
test('a lost first plan reply for '+field+' requires a receipt check without replay',async()=>{
  const {f,find,preview,paths,state}=await copied(record)
  await find(list)
  await preview()
  const check=f(kind+'-check'),approve=f('change-agree'),save=f('change-save')
  f('change').open=true
  state.answer=()=>({state:'matched',field,current,proposed,challenge:ticket,seconds:62})
  await check.onclick(trusted)
  approve.checked=true
  approve.onchange({target:approve,isTrusted:true})
  state.answer=()=>{throw Error('reply lost')}
  await save.onclick(trusted)
  await save.onclick(trusted)
  await check.onclick(trusted)
  const message=f('change-note').textContent
  a.match(message,/Do not repeat Save.*Find remembered plans.*receipt/)
  if(record.pattern==='cyclic')a.match(message,/same garden day/)
  a.deepEqual(paths(),['/program-status','/confirm-program','/catalog-program','/review-change','/save-change'])
  a.equal(state.writes,0)
})
