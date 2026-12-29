'use strict'
// Exercise both editor scripts with the local UI X, clock and timer doubles.
const test=require('node:test')
const a=require('node:assert/strict')
const {open,saved,settle,deferred}=require('./weekly-editor-fixture.cjs')
const click={isTrusted:true},challenge='5e'.repeat(24)
const context={address:saved.address.toUpperCase(),addressType:saved.addressType,date:'2027-01-01',hour:6,zone:'UTC'}
const names=mask=>'Sun Mon Tue Wed Thu Fri Sat'.split(' ').filter((_,i)=>mask&(1<<i))
const weekly=(mask,minutes)=>({state:'program',pattern:'weekly',
  line:'Garden Weekly estimate | '+names(mask).join(' ')+' | Start 4 | 06:00 | '+minutes+' min'})
const cycle=(days,minutes)=>({state:'program',pattern:'cyclic',days,delay:1,at:'06:00',minutes})
const describe=(cyclic,repeat)=>cyclic?'Every '+repeat+' days':repeat===127?'Every day':names(repeat).join(', ')
async function editor(cyclic,options={}){
  const ui=await open({integrated:true,...options}),{state,$,field:f}=ui
  let reading
  return {...ui,
    paths:()=>state.calls.map(([path])=>path),
    async copy(repeat,minutes){
      reading=(cyclic?cycle:weekly)(repeat,minutes)
      f('stored').open=true
      state.answer=()=>reading
      await f('read-program').onclick()
      a.ok(f('duration-check').disabled&&f('repeat-check').disabled)
      f('review-copy').onclick()
      await f('copy-draft').onclick()
      f('change').open=true
      a.equal(f('duration-check').disabled,false)
      a.equal(f('repeat-check').disabled,false)
    },
    edit(kind,value){
      if(kind==='duration'){
        if(cyclic){
          $('cycleDuration').value='00:'+String(value).padStart(2,'0')
          $('cycleTime').oninput()
        }else{
          $('planMinutes').value=String(value)
          $('planMinutes').oninput()
        }
      }else if(cyclic){
        $('interval').value=String(value)
        $('interval').oninput()
      }else{
        for(let i=0;i<7;i++){
          const day=$('day'+i)
          if(day['aria-pressed']!==String(!!(value&(1<<i))))day.onclick()
        }
      }
      f('fields').oninput({type:'input',target:f('planner')})
    },
    review:kind=>f(kind+'-check').onclick(click),
    match(field,current,proposed){
      state.answer=()=>({state:'matched',field,current,proposed,seconds:65,challenge})
    },
    accept(){
      const target=f('change-agree')
      target.checked=true
      target.onchange({...click,target})
      f('fields').onchange({type:'change',target})
    },
    save:()=>f('change-save').onclick(click)
  }
}

// Each step deliberately crosses into or back out of an existing direct
// format. The previous approval, reading and copied draft must all be spent.
for(const cyclic of [false,true])for(const durationFirst of [false,true]){
  test((cyclic?'Cyclic':'Weekly')+' can change '+(durationFirst?'duration then repeat':'repeat then duration')+
      ' and return to the original plan, one fresh copy and consent per save',async()=>{
    const {field:f,state,copy,edit,review,match,accept,save,paths}=await editor(cyclic)
    const base=cyclic?3:127,other=cyclic?4:42,mode=cyclic?'cycle':'weekly'
    const steps=durationFirst?
      [[base,15],[base,14],[other,14],[other,15],[base,15]]:
      [[base,15],[other,15],[other,14],[base,14],[base,15]]
    for(let i=0;i<4;i++){
      const [r,m]=steps[i],[s,n]=steps[i+1],duration=r===s
      const kind=duration?'duration':'repeat',composed=i===1||i===2
      const field=mode+(composed?'_plan':duration?'_minutes':'_days')
      const current=composed?r*100+m:duration?m:r,proposed=composed?s*100+n:duration?n:s
      const body={...context,field,current,proposed,nextDay:cyclic}
      const count=state.calls.length
      await copy(r,m)
      edit(kind,duration?n:s)
      await review(duration?'repeat':'duration')
      a.deepEqual(paths().slice(count),['/program-status','/confirm-program'])
      match(field,current,proposed)
      await review(kind)
      a.deepEqual(state.calls.at(-1),['/review-change',{...body,confirm:'review-change'}])
      a.equal(f('change-zone').textContent,'2027-01-01 · UTC')
      for(const [id,x,y] of [['before',r,m],['after',s,n]]){
        const label=f('change-'+id).textContent
        a.ok(label.includes(describe(cyclic,x)),label)
        a.ok(label.includes('06:00 · '+y+' min · UTC'),label)
        a.match(label,cyclic?/First day 2027-01-02 · Delay 1 day/:/Start 4 only/)
      }
      const notice=f('change-alert').textContent
      a.ok(notice.includes('Experimental '+kind+' change.'),notice)
      a.ok(notice.includes('Saving replaces the program stored on the timer.'))
      if(cyclic)a.match(notice,/reset.*same garden day/)
      if(composed){
        a.ok(notice.includes(describe(cyclic,s))||notice.includes(describe(cyclic,s).toLowerCase()),notice)
        a.ok(notice.includes(n+' min'),notice)
        a.ok(!notice.includes(String(proposed)),notice)
      }
      a.equal(f('change-save').disabled,true)
      await save()
      a.equal(state.calls.length,count+3)
      accept()
      state.answer=()=>({state:'stored'})
      await Promise.all([save(),save()])
      await review(kind)
      a.deepEqual(state.calls.slice(count+3),[['/save-change',{...body,confirm:'save-change',challenge}]])
      a.equal(f('change-agree').checked,false)
      a.ok(f('repeat-only').hidden&&f('duration-only').hidden)
      a.match(f('change-note').textContent,/Program stored.*read the timer again/i)
      a.ok(f('change-note').textContent.includes((cyclic?'Cyclic':'Weekly')+' · '+n+' min per run.'))
    }
    a.equal(state.writes,0)
  })
}

test('one-field guard rejects mixed values, a changed hour, weather edits and substituted copies',async()=>{
  for(const cyclic of [false,true])for(const cause of ['mixed','hour','weather','load','expired']){
    const {copy,edit,review,paths,save,panel,$,advance,field:f}=await editor(cyclic)
    await copy(cyclic?4:42,14)
    edit('duration',59)
    if(cause==='mixed')edit('repeat',cyclic?6:1)
    if(cause==='hour'){$(cyclic?'cycleTime':'time4').value='07:00';$('recalculate').onclick()}
    if(cause==='weather'){$('rainOpt').checked=true;$('rainOpt').oninput()}
    if(cause==='load')panel.load(panel.encode())
    if(cause==='expired')await advance(300000)
    await review('duration')
    if(cause==='mixed')a.match(f('change-note').textContent,/only the duration/)
    await review('repeat')
    if(cause==='mixed')a.match(f('change-note').textContent,/only Weekly days/)
    await save()
    a.deepEqual(paths(),['/program-status','/confirm-program'],cause)
  }
})

test('a mismatch or loss of approval while checking a composed plan prevents dispatch',async()=>{
  for(const cause of ['format','direction','alert','copy','permission','expiry']){
    const {copy,edit,match,review,accept,save,paths,field:f,panel,state,advance}=await editor(true)
    await copy(6,59)
    edit('repeat',3)
    match(cause==='format'?'cycle_days':'cycle_plan',cause==='direction'?359:659,cause==='direction'?659:359)
    await review('repeat')
    if(cause==='format'||cause==='direction'){
      a.equal(f('change-save').disabled,true)
      await save()
    }else{
      accept()
      const gate=deferred()
      state.pauseConfig=gate.promise
      const pending=save()
      await settle()
      if(cause==='alert')f('change-alert').textContent=''
      if(cause==='copy')panel.load(panel.encode())
      if(cause==='permission')state.blocks[0]._bridge={disabled:true}
      if(cause==='expiry')await advance(65000)
      gate.resolve()
      await pending
    }
    a.ok(!paths().includes('/save-change'),cause)
    a.equal(paths().filter(p=>p==='/cancel-change').length,1,cause)
  }
})

test('a missing Cyclic save result keeps the same-day warning for both kinds of change',async()=>{
  for(const kind of ['duration','repeat']){
    const {field:f,copy,edit,match,review,accept,save,state,paths}=await editor(true)
    await copy(4,14)
    edit(kind,kind==='duration'?1:6)
    match('cycle_plan',414,kind==='duration'?401:614)
    await review(kind)
    accept()
    state.answer=()=>{throw Error('missing reply')}
    await save()
    await save()
    a.equal(paths().filter(p=>p==='/save-change').length,1)
    a.ok(!paths().includes('/cancel-change'))
    a.match(f('change-note').textContent,/Do not repeat Save.*same garden day/)
  }
})

async function receipt(before,after,mask=1,options={}){
  const ui=await open({integrated:true,...options}),{field:f,state}=ui
  f('learn').open=true
  f('learn-hour').value='6'
  f('fields').onchange({target:f('learn-hour')})
  state.answer=()=>({state:'catalog',before,after,mask,...(mask===256?{seed:8}:{})})
  await f('learn-list').onclick(click)
  return {...ui,verify:()=>f('learn-action').onclick(click)}
}
for(const side of ['original','proposed'])for(const [prefix,current,proposed,kind] of [
  ['wp',101,159,'duration'],['wp',12759,6459,'repeat'],
  ['cp',615,601,'duration'],['cp',302,402,'repeat']
])test(prefix+' '+kind+' receipt describes the '+side+' plan and only offers the original direction',async()=>{
  const cyclic=prefix==='cp',field=cyclic?'cycle_plan':'weekly_plan'
  const before=prefix+'-'+current,after=prefix+'-'+proposed
  const {field:f,verify,state}=await receipt(before,after,cyclic?256:1)
  a.equal(f('learn-task').value,'recover')
  a.match(f('learn-intro').textContent,new RegExp('check the '+kind+' change'))
  if(cyclic)a.match(f('learn-intro').textContent,/same garden day.*tomorrow/)
  for(const [id,label,n] of [['from','From',current],['to','To',proposed]]){
    const desc=cyclic?'Cyclic · Every '+Math.floor(n/100)+' days · Original delay 1 day':
      'Weekly · '+describe(false,Math.floor(n/100))+' · Start 4 only'
    const text=desc+' · '+n%100+' min'
    a.equal(f('learn-'+id).options.at(-1).text,text)
    a.equal(f('learn-'+id).disabled,true)
    a.ok(f('learn-list-result').textContent.includes(label+' '+text))
  }
  a.equal(f('learn-from-label').textContent,'Plan before this save')
  state.answer=()=>({state:side})
  await verify()
  a.deepEqual(state.calls,[['/catalog-program',{...context,confirm:'catalog-program'}],
    ['/recover-program',{...context,field,current,proposed,nextDay:cyclic,confirm:'recover-program'}]])
  a.equal(state.writes,0)
  const prior=side==='original',value=prior?current:proposed
  const note=f('learn-result').textContent
  a.ok(note.includes((cyclic?'Cyclic':'Weekly')+' · '+value%100+' min per run.'))
  if(kind==='duration')a.ok(note.includes((prior?'Requested':'Previous')+' duration was '+(prior?proposed:current)%100+' min.'))
  else a.doesNotMatch(note,/duration was/)
  const repeat=Math.floor(value/100)
  const matched=cyclic?'Every '+repeat+' days':describe(false,repeat)
  a.ok(f('learn-result').textContent.includes(matched+'.'))
  a.ok(!f('learn-from').options.some(item=>item.value===before))
  a.ok(!f('learn-to').options.some(item=>item.value===after))
})

test('unremembered, mixed, malformed and noncanonical packed receipts cannot become recoveries',async()=>{
  for(const [before,after,mask,missing] of [
    ['wp-102','wp-102'],['wp-101','wp-202'],['wp-0','wp-1'],['wp-59','wp-159'],
    ['wp-101','wp-100'],['wp-102','wp-160'],['wp-12801','wp-12802'],['wp-102','wp-99999'],
    ['wp-0101','wp-102'],['wp-101','wp-102\n'],['wp-101','wp-+102'],['wp-101','wm-2'],
    ['wp-12715','wp-12714'],['wp-101','wp-201'],['wp-115','wp-215'],['wp-101','wp-102',256],
    ['cp-302','cp-502',257],['cp-301','cp-302',257],['cp-415','cp-615',257],
    ['cp-401','cp-601',257],['cp-414','cp-615',257],['cp-401','cp-402',129],
    ['cp-401','wp-402',257],['cp-401','cp-402',256,'duration-check'],['wp-102','wp-202',1,'repeat-check']
  ]){
    const {field:f,verify,state}=await receipt(before,after,mask,{missing})
    a.match(f('learn-list-result').textContent,/Could not verify/,before+' → '+after)
    await verify()
    a.deepEqual(state.calls.map(([p])=>p),['/catalog-program'])
  }
})

test('recovery rejects a new day, edited label, changed direction or capture task',async()=>{
  for(const cause of ['date','label','direction','task']){
    const {field:f,verify,state,advance}=await receipt('cp-659','cp-359',256)
    if(cause==='date')await advance(86400000)
    if(cause==='label')f('learn-from').options.at(-1).text='A different program'
    if(cause==='direction'){f('learn-from').value='cp-359';f('learn-to').value='cp-659'}
    if(cause==='task')f('learn-task').value='capture'
    await verify()
    if(cause==='date')a.match(f('learn-result').textContent,/same garden day/)
    a.deepEqual(state.calls.map(([p])=>p),['/catalog-program'],cause)
  }
})
