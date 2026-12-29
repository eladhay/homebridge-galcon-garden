'use strict'
// Synthetic readings, local editor, fake clock and UI X. No device access.
const test=require('node:test')
const a=require('node:assert/strict')
const {open,saved,settle,deferred}=require('./weekly-editor-fixture.cjs')
const click={isTrusted:true},challenge='df'.repeat(24)
const context={address:saved.address.toUpperCase(),addressType:saved.addressType,date:'2027-01-01',zone:'UTC',hour:6}
const weekdays=mask=>'Sun Mon Tue Wed Thu Fri Sat'.split(' ').filter((_,i)=>mask&(1<<i))
const names=mask=>mask===127?'Every day':weekdays(mask).join(', ')
function weekly(mask=127,minutes=15,slot=4,time='06:00'){
  return {state:'program',pattern:'weekly',line:'Garden Weekly estimate | '+weekdays(mask).join(' ')+
    ' | Start '+slot+' | '+time+' | '+minutes+' min'}
}
const cycle=(days=3,minutes=15,delay=1)=>({state:'program',pattern:'cyclic',days,delay,at:'06:00',minutes})
async function copy(record,when=0){
  const ui=await open({integrated:true}),{field:f,state,$}=ui
  if(when)await ui.advance(when)
  a.equal(f('repeat-only').hidden,true)
  f('stored').open=true
  state.answer=()=>record
  await f('read-program').onclick()
  a.equal(f('repeat-check').disabled,true)
  f('review-copy').onclick()
  await f('copy-draft').onclick()
  f('change').open=true
  return {...ui,
    paths:()=>state.calls.map(([p])=>p),
    edit(n){
      if(record.pattern==='weekly'){
        for(let i=0;i<7;i++){
          const button=$('day'+i)
          if(button['aria-pressed']!==String(!!(n&(1<<i))))button.onclick()
        }
      }else{
        $('interval').value=String(n)
        $('interval').oninput()
      }
      f('fields').oninput({type:'input',target:f('planner')})
    },
    match(field,current,proposed){state.answer=()=>({state:'matched',field,current,proposed,seconds:65,challenge})},
    review:()=>f('repeat-check').onclick(click),
    accept(){
      const target=f('change-agree')
      target.checked=true
      target.onchange({target,isTrusted:true})
      f('fields').onchange({type:'change',target})
    },
    save:()=>f('change-save').onclick(click)
  }
}

test('repeat is absent outside the complete status-only scheduling editor',async()=>{
  for(const options of [{integrated:false},{practice:true},{blocks:[]},{saveGuard:false},
    {blocks:[{...saved,enableControl:true}]},{blocks:[{...saved,_bridge:{disabled:true}}]},
    {missing:'repeat-check'},{missing:'repeat-help'},{missing:'repeat-only'},{restricted:true}]){
    const {field:f,state}=await open({integrated:true,...options})
    a.equal(f('repeat-check').onclick,undefined)
    a.deepEqual(state.calls,[])
  }
})

for(const [field,current,proposed,minutes,nextDay] of [
  ['weekly_days',127,65,15,false],['weekly_days_1',8,127,1,false],
  ['cycle_days',3,6,15,true],['cycle_days_1',6,4,1,true]
])test(field+' requires an explicit repeat review and saves only the confirmed direction once',async()=>{
  const {field:f,edit,match,paths,review,accept,save,state}=await copy(
    nextDay?cycle(current,minutes):weekly(current,minutes))
  a.equal(f('repeat-check').disabled,false)
  edit(proposed)
  match(field,current,proposed)
  await f('repeat-check').onclick({isTrusted:false})
  a.deepEqual(paths(),['/program-status','/confirm-program'])
  await review()
  const body={...context,field,current,proposed,nextDay}
  a.deepEqual(state.calls.at(-1),['/review-change',{...body,confirm:'review-change'}])
  a.equal(f('change-zone').textContent,'2027-01-01 · UTC')
  for(const [id,value] of [['before',current],['after',proposed]]){
    const label=f('change-'+id).textContent
    a.ok(label.includes(nextDay?'Every '+value+' days':names(value)+' · Start 4 only'))
    a.ok(label.includes('06:00 · '+minutes+' min · UTC'))
    a.match(label,nextDay?/First day 2027-01-02 · Delay 1 day/:/Next planned date 2027-01-0[1-7]/)
  }
  a.match(f('change-alert').textContent,nextDay?/tomorrow.*reset.*same garden day/:/Weekly days change.*next planned date/)
  a.equal(f('change-save').disabled,true)
  await save()
  a.ok(!paths().includes('/save-change'))
  accept()
  state.answer=()=>({state:'stored'})
  await Promise.all([save(),save()])
  a.deepEqual(state.calls.at(-1),['/save-change',{...body,confirm:'save-change',challenge}])
  a.equal(paths().filter(p=>p==='/save-change').length,1)
  a.equal(f('repeat-only').hidden,true)
  a.equal(state.writes,0)
})

test('all nonempty Weekly selections use Sunday first and show the chosen days',async()=>{
  const record=weekly(1),{edit,panel,state}=await copy(record)
  for(let mask=2;mask<=127;mask++){
    edit(mask)
    const change=panel.programRepeat(record,Date.UTC(2027,0,1))
    a.equal(change.request.current,1)
    a.equal(change.request.proposed,mask)
    a.ok(change.after.includes(names(mask)+' · Start 4 only'))
    a.ok(Object.isFrozen(change.request)&&Object.isFrozen(change))
  }
  a.equal(state.writes,0)
})
test('all supported Cyclic changes retain tomorrow and the original duration',async()=>{
  for(const minutes of [1,15])for(const current of [3,4,6]){
    const record=cycle(current,minutes),{edit,panel}=await copy(record)
    for(const proposed of [3,4,6]){
      if(current===proposed)continue
      edit(proposed)
      const change=panel.programRepeat(record,Date.UTC(2027,0,1))
      a.deepEqual({...change.request},{field:minutes===1?'cycle_days_1':'cycle_days',current,proposed,
        nextDay:true,date:'2027-01-01',zone:'UTC',hour:6})
      a.ok(change.current())
    }
  }
})
test('repeat cannot absorb a second edit or accept an unsupported plan',async()=>{
  for(const [record,target,modify] of [
    [weekly(),127],[weekly(),0],[weekly(127,60),1],[weekly(127,15,1),6],
    [weekly(127,15,4,'06:05'),64],[cycle(),5],[cycle(3,1,0),4],[cycle(6,60),3],
    [weekly(),64,$=>{$('planMinutes').value='1';$('planMinutes').oninput()}],
    [weekly(),64,$=>{$('time4').value='07:00';$('recalculate').onclick()}],
    [weekly(),64,$=>{$('enable1').checked=true;$('enable1').oninput()}],
    [weekly(),64,$=>{$('rainOpt').checked=true;$('rainOpt').oninput()}],
    [cycle(),4,$=>{$('cycleDuration').value='00:01';$('cycleTime').oninput()}],
    [cycle(),4,$=>{$('startIn').value='0';$('startIn').oninput()}],
    [cycle(),6,$=>{$('unit').value='hours';$('unit').oninput()}],
    [cycle(),6,$=>{$('amount').value='5 mm';$('amount').oninput()}],
    [cycle(),6,$=>{$('weeklyMode').onclick()}]
  ]){
    const {edit,review,paths,$,save,state}=await copy(record)
    edit(target)
    modify?.($)
    await review()
    await save()
    a.ok(!paths().includes('/review-change'),JSON.stringify(record))
    a.ok(!paths().includes('/save-change'))
    a.equal(state.writes,0)
  }
})

test('the draft must be a fresh confirmed replacement, never a file or remembered choice',async()=>{
  for(const source of ['preloaded','alternative','reloaded','stale','cutoff']){
    const record=weekly(),ui=await copy(record,source==='cutoff'?328*60000:0)
    const {edit,review,paths,panel,field:f,state}=ui
    if(source==='preloaded'){
      await f('read-program').onclick()
      f('repeat-check').disabled=false
    }else if(source==='alternative'){
      state.answer=()=>({state:'catalog',mask:1|(1<<5),before:'-',after:'-'})
      await f('alternative-find').onclick(click)
      const target=f('alternative-choice')
      target.value='weekly-mon-wed-fri'
      target.onchange({...click,target})
      await f('alternative-preview').onclick(click)
      a.match(f('copy-result').textContent,/Preview loaded/)
      a.equal(f('repeat-check').disabled,true)
      f('repeat-check').disabled=false
    }else if(source==='reloaded')panel.load(panel.encode())
    if(source!=='alternative')edit(42)
    if(source==='stale')await ui.advance(300000)
    await review()
    a.ok(!paths().includes('/review-change'),source)
  }
})

test('a lost Cyclic result keeps the same-day verification warning and never retries a save',async()=>{
  const {edit,match,review,accept,save,state,field:f,paths}=await copy(cycle(3,1))
  edit(4)
  match('cycle_days_1',3,4)
  await review()
  accept()
  state.answer=()=>{throw Error('reply lost')}
  await save()
  await save()
  await review()
  a.match(f('change-note').textContent,/Do not repeat Save.*same garden day/)
  a.equal(paths().filter(p=>p==='/save-change').length,1)
  a.ok(!paths().includes('/cancel-change'))
})

test('remembered choices stay distinct even for the same displayed values',async()=>{
  for(const [record,n,field] of [[weekly(),42,'weekdays'],[cycle(),4,'interval'],[weekly(),65,null],[cycle(3,1),6,null]]){
    const {edit,field:f,state,paths}=await copy(record)
    edit(n)
    state.answer=()=>({state:'blocked'})
    await f('duration-check').onclick(click)
    a.ok(!paths().includes('/review-change'))
    await f('change-check').onclick(click)
    a.equal(state.calls.find(([p])=>p==='/review-change')?.[1].field,field??undefined)
    a.ok(!paths().includes('/save-change'))
  }
})

test('missing reference, mismatched field, reversed change or unavailable host cannot reach Save',async()=>{
  for(const reason of ['blocked','wrong','reversed','child']){
    const {edit,match,review,field:f,state,accept,save,paths}=await copy(weekly())
    edit(61)
    match(reason==='wrong'?'weekly_days_1':'weekly_days',reason==='reversed'?61:127,reason==='reversed'?127:61)
    if(reason==='blocked')state.answer=()=>({state:'blocked'})
    if(reason==='child')state.blocks[0]._bridge={disabled:true}
    await review()
    if(reason==='blocked')a.match(f('change-note').textContent,/remembered 1- or 15-minute plan/)
    if(reason==='child')a.ok(!paths().includes('/review-change'))
    accept()
    await save()
    a.ok(!paths().includes('/save-change'))
  }
})

test('approval is withdrawn on edits, expiry, interference, or loss of host access before Save',async()=>{
  for(const cause of ['time','selection','expired','marker','guard','child','hidden','warning','label','close']){
    const {edit,match,review,accept,save,advance,state,field:f,$,host,paths}=await copy(cycle(4,1))
    edit(6)
    match('cycle_days_1',4,6)
    await review()
    accept()
    const held=deferred()
    state.pauseConfig=held.promise
    const pending=save()
    await settle()
    if(cause==='time')$('cycleTime').value='08:00'
    if(cause==='selection')$('interval').value='3'
    if(cause==='expired')await advance(65000)
    if(cause==='marker')delete f('learn').dataset.scheduleEditor
    if(cause==='guard')delete host.disableSaveButton
    if(cause==='child')state.blocks[0]._bridge={disabled:true}
    if(cause==='hidden')f('repeat-only').hidden=true
    if(cause==='warning')f('change-alert').textContent=''
    if(cause==='label')f('change-after').textContent=f('change-before').textContent
    if(cause==='close'){f('change').open=false;f('change').ontoggle();f('change').open=true}
    held.resolve()
    await pending
    await save()
    a.ok(!paths().includes('/save-change'),cause)
    a.equal(paths().filter(p=>p==='/cancel-change').length,1,cause)
    a.equal(state.writes,0)
  }
})

async function lookup(before,after,mask=1,seed){
  const ui=await open({integrated:true}),{field:f,state}=ui
  f('learn').open=true
  f('learn-hour').value='6'
  f('fields').onchange({target:f('learn-hour')})
  state.answer=()=>({state:'catalog',mask,before,after,...(seed?{seed}:{})})
  await f('learn-list').onclick(click)
  return {...ui,verify:()=>f('learn-action').onclick(click)}
}
for(const [prefix,field,current,proposed,minutes,nextDay] of [
  ['wd','weekly_days',1,127,15,false],['ws','weekly_days_1',126,97,1,false],
  ['cd','cycle_days',6,3,15,true],['cs','cycle_days_1',4,6,1,true]
])test('interrupted '+prefix+' change recovers only the displayed pair with its fixed duration',async()=>{
  const {verify,state,field:f}=await lookup(prefix+'-'+current,prefix+'-'+proposed,nextDay?256:1,nextDay?8:0)
  a.equal(f('learn-task').value,'recover')
  a.equal(f('learn-from').disabled,true)
  a.equal(f('learn-to').disabled,true)
  a.match(f('learn-intro').textContent,/Lookup date 2027-01-01 · Start 06:00 · UTC/)
  const text=f('learn-list-result').textContent
  for(const [label,value] of [['From',current],['To',proposed]]){
    const description=nextDay?'Cyclic · Every '+value+' days · Original delay 1 day':'Weekly · '+names(value)+' · Start 4 only'
    a.ok(text.includes(label+' '+description+' · '+minutes+' min'),text)
  }
  if(nextDay)a.match(f('learn-intro').textContent,/same garden day/)
  state.answer=()=>({state:'original'})
  await verify()
  a.deepEqual(state.calls,[['/catalog-program',{...context,confirm:'catalog-program'}],
    ['/recover-program',{...context,field,current,proposed,nextDay,confirm:'recover-program'}]])
  a.ok(f('learn-result').textContent.includes((nextDay?'Cyclic':'Weekly')+' · '+minutes+' min per run.'))
  const matched=nextDay?'Every '+current+' days':names(current)
  a.ok(f('learn-result').textContent.includes(matched+'.'))
  a.ok(!f('learn-from').options.some(o=>o.value.startsWith(prefix+'-')))
  a.ok(!f('learn-to').options.some(o=>o.value.startsWith(prefix+'-')))
  a.equal(state.writes,0)
})
test('malformed, mixed or unremembered repeat receipts are never offered for recovery',async()=>{
  for(const [before,after,mask,seed] of [
    ['wd-1','wd-128'],['ws-0','ws-1'],['ws-01','ws-3'],['wd-1','ws-2'],
    ['wd-1','weekly'],['wd-1','wm-2'],['ws-1','ws-1'],['wd-1','wd-127',256,8],
    ['cd-3','cd-6'],['cs-3','cs-5',257],['cd-3','cs-6',257],['cs-4','wd-6',257],
    ['cs-4','cs-06',257],['cs-4','cs-6\n',257],['cs-4','cs-3',129]
  ]){
    const {verify,field:f,state}=await lookup(before,after,mask,seed)
    a.match(f('learn-list-result').textContent,/Could not verify/)
    await verify()
    a.deepEqual(state.calls.map(([path])=>path),['/catalog-program'])
  }
})

test('recovery cannot become a capture or survive a new day or a changed direction',async()=>{
  for(const cause of ['capture','direction','label','hour','date','close']){
    const {field:f,state,verify,advance}=await lookup('cs-3','cs-4',257)
    if(cause==='capture')f('learn-task').value='capture'
    if(cause==='direction'){f('learn-from').value='cs-4';f('learn-to').value='cs-3'}
    if(cause==='label')f('learn-to').options.at(-1).text='Another plan'
    if(cause==='hour')f('learn-hour').value='7'
    if(cause==='date')await advance(86400000)
    if(cause==='close'){f('learn').open=false;f('learn').ontoggle();f('learn').open=true}
    await verify()
    if(cause==='date')a.match(f('learn-result').textContent,/same garden day/)
    a.deepEqual(state.calls.map(([p])=>p),['/catalog-program'],cause)
  }
})

for(const current of [0,5])test('one-minute daily Weekly can move Start 4 from minute '+current+' only',async()=>{
  const proposed=5-current,at=n=>'06:0'+n
  const {field:f,$,state,match,paths,accept,save}=await copy(weekly(127,1,4,at(current)))
  a.equal(f('start-only').hidden,false)
  a.equal(f('start-check').disabled,false)
  $('time4').value=at(proposed)
  $('recalculate').onclick()
  f('fields').oninput({type:'input',target:f('planner')})
  const field='weekly_start_1',body={...context,field,current,proposed,nextDay:false}
  match(field,current,proposed)
  await f('start-check').onclick({isTrusted:false})
  a.deepEqual(paths(),['/program-status','/confirm-program'])
  await f('start-check').onclick(click)
  a.deepEqual(state.calls.at(-1),['/review-change',{...body,confirm:'review-change'}])
  for(const [key,n] of [['before',current],['after',proposed]]){
    const line=f('change-'+key).textContent
    a.ok(line.includes('Every day · Start 4 only · '+at(n)+' · 1 min · UTC'),line)
  }
  a.match(f('change-alert').textContent,proposed?/five minutes later/:/five minutes earlier/)
  await save()
  a.ok(!paths().includes('/save-change'))
  accept()
  state.answer=()=>({state:'stored'})
  await Promise.all([save(),save()])
  a.deepEqual(state.calls.at(-1),['/save-change',{...body,confirm:'save-change',challenge}])
  a.equal(paths().filter(p=>p==='/save-change').length,1)
  a.equal(state.writes,0)
})

test('Start 4 shift is unavailable on different timer shapes or an unconfirmed copy',async()=>{
  for(const record of [weekly(),weekly(127,1,3),weekly(63,1),weekly(127,1,4,'06:10'),cycle(3,1)]){
    const {field:f,paths}=await copy(record)
    a.ok(f('start-only').hidden&&f('start-check').disabled)
    await f('start-check').onclick(click)
    a.ok(!paths().includes('/review-change'))
  }
})

test('Start 4 shift rejects another time, changed duration, different days or stale input',async()=>{
  for(const change of ['06:00','06:01','06:10','07:05','days','minutes','extra','stale']){
    const {field:f,$,paths,edit,advance}=await copy(weekly(127,1))
    $('time4').value=change.includes(':')?change:'06:05'
    if(change==='days')edit(62)
    if(change==='minutes')$('planMinutes').value='9'
    if(change==='extra')$('enable0').checked=true
    $('recalculate').onclick()
    if(change==='stale')await advance(300001)
    await f('start-check').onclick(click)
    a.ok(!paths().includes('/review-change'),change)
  }
})

for(const current of [0,5])test('a pending one-minute time change from '+current+' restores the exact direction',async()=>{
  const proposed=5-current
  const {verify,state,field:f}=await lookup('st-'+current,'st-'+proposed,2048,11)
  a.equal(f('learn-task').value,'recover')
  a.ok(f('learn-from').disabled&&f('learn-to').disabled)
  const text=f('learn-list-result').textContent
  for(const [word,n] of [['From',current],['To',proposed]])
    a.ok(text.includes(word+' Weekly · Every day · Start 4 only · 06:0'+n+' · 1 min'),text)
  state.answer=()=>({state:'proposed'})
  await verify()
  a.deepEqual(state.calls.at(-1),['/recover-program',{...context,field:'weekly_start_1',current,proposed,nextDay:false,confirm:'recover-program'}])
  a.match(f('learn-result').textContent,new RegExp('Start 4 at 06:0'+proposed))
  a.equal(state.writes,0)
})
