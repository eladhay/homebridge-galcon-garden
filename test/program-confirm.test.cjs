'use strict'
// Fictional timer settings and dates. All interaction stays inside the editor test fixture.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {open,saved,settle,deferred}=require('./weekly-editor-fixture.cjs')

const weekly={state:'program',pattern:'weekly',line:'Garden Weekly estimate | Sun Mon Tue Wed Thu Fri Sat | Start 4 | 06:00 | 15 min'}
const match={state:'matched',challenge:'af'.repeat(24),seconds:65,field:'duration',current:15,proposed:14}
const clicked={isTrusted:true}
async function edited({minutesBefore=360,preloaded=false,pageEvents}={}){
  const ui=await open({integrated:true,pageEvents})
  if(minutesBefore!==360)await ui.advance((360-minutesBefore)*60000)
  const {field:f,$,state}=ui
  // A draft already in the editor still needs the original window checks.
  // The separate late-copy shortcut below discards its review entirely.
  if(preloaded)ui.panel.load(JSON.stringify({version:1,zone:'UTC',mode:'weekly',minutes:15,
    plan:{days:[0,1,2,3,4,5,6],starts:[null,null,null,'06:00']},
    rain:{enabled:false,chance:60,minimum:2}}))
  f('stored').open=true
  state.answer=()=>weekly
  await f('read-program').onclick()
  if(!preloaded){
    f('review-copy').onclick()
    await f('copy-draft').onclick()
  }
  $('planMinutes').value='14'
  $('planMinutes').oninput()
  f('fields').oninput({type:'input',target:f('planner')})
  assert.equal(f('change').hidden,false)
  f('change').open=true
  state.answer=()=>match
  return {...ui,agree(){
    const target=f('change-agree')
    target.checked=true
    target.onchange({target,isTrusted:true})
    f('fields').onchange({type:'change',target})
  },review:()=>f('change-check').onclick(clicked),submit:()=>f('change-save').onclick(clicked),
  calls:()=>state.calls.map(v=>v[0])}
}
test('a closed, hidden or de-authorized review cannot send a save while the host rechecks settings',async()=>{
  for(const cause of ['close','toggle','hide','pagehide','still hidden','marker','marker restored','hidden field']){
    const pageEvents={}
    const {review,agree,submit,field:f,document,state,calls}=await edited({pageEvents})
    await review()
    agree()
    const gate=deferred()
    state.pauseConfig=gate.promise
    const waiting=submit()
    await settle()
    assert.match(f('change-time').textContent,/Checking settings/)
    assert.ok(!calls().includes('/save-change'))
    if(cause==='close'){f('change').open=false; f('change').ontoggle(); f('change').open=true}
    if(cause==='toggle')pageEvents.change?.([{attributeName:'open',oldValue:''},{attributeName:'open',oldValue:null}])
    if(cause==='hide'){document.hidden=true;pageEvents.visibilitychange();document.hidden=false}
    if(cause==='pagehide')pageEvents.pagehide()
    if(cause==='still hidden')document.hidden=true
    if(cause==='marker')delete f('learn').dataset.scheduleEditor
    if(cause==='marker restored')pageEvents.learn([{attributeName:'data-schedule-editor',oldValue:'1'}])
    if(cause==='hidden field')f('change-alert').hidden=true
    gate.resolve()
    await waiting
    await submit()
    assert.equal(calls().filter(p=>p==='/save-change').length,0,cause)
    assert.equal(calls().filter(p=>p==='/cancel-change').length,1,cause)
    assert.match(f('change-note').textContent,/No save requested/)
    assert.equal(state.writes,0)
  }
})

test('leaving during review retires the request before its reply can enable Save',async()=>{
  const pageEvents={}
  const {review,agree,submit,field:f,state,calls}=await edited({pageEvents})
  const gate=deferred()
  state.answer=()=>gate.promise
  const waiting=review()
  await settle()
  assert.ok(calls().includes('/review-change'))
  pageEvents.pagehide()
  gate.resolve(match)
  await waiting
  agree()
  await submit()
  assert.equal(f('change-review').hidden,true)
  assert.equal(calls().filter(p=>p==='/cancel-change').length,1)
  assert.ok(!calls().includes('/save-change'))
})

test('leaving after dispatch never retries or cancels, and the original reply determines the outcome',async()=>{
  for(const result of ['stored','uncertain']){
    const pageEvents={}
    const {review,agree,submit,state,calls,document,field:f}=await edited({pageEvents})
    await review()
    agree()
    const gate=deferred()
    state.answer=()=>gate.promise
    const waiting=submit()
    await settle()
    assert.equal(calls().at(-1),'/save-change')
    f('change').open=false
    f('change').ontoggle()
    document.hidden=true
    pageEvents.visibilitychange()
    pageEvents.pagehide()
    gate.resolve({state:result})
    await waiting
    await submit()
    assert.equal(calls().filter(p=>p==='/save-change').length,1)
    assert.ok(!calls().includes('/cancel-change'))
    assert.match(f('change-note').textContent,result==='stored'?/Program stored/:/Do not repeat/)
  }
})

test('the editor and server both enforce the review cutoff',async()=>{
  for(const [minutesBefore,reply,preloaded] of [[20,undefined,true],[32,'window',true],[33,'window']]){
    const {review,submit,field:f,state,calls}=await edited({minutesBefore,preloaded})
    assert.deepEqual(calls(),preloaded?['/program-status']:['/program-status','/confirm-program'])
    if(reply)state.answer=()=>({state:reply})
    await review()
    assert.equal(calls().includes('/review-change'),!!reply)
    const note=f('change-note').textContent
    assert.match(note,/approve at least 33 minutes.*Verification must finish at least 30 minutes/)
    assert.doesNotMatch(note,/15 minutes/)
    assert.equal(f('change-save').disabled,true)
    await submit()
    assert.equal(calls().includes('/save-change'),false)
  }
})

test('a late confirmed Weekly copy in the Linux editor is comparison only, even after a duration edit',async()=>{
  for(const minutesBefore of [32,20,0,-1]){
    const {field:f,$,state,advance}=await open({integrated:true})
    await advance((360-minutesBefore)*60000)
    f('stored').open=true
    state.answer=()=>weekly
    await f('read-program').onclick()
    f('review-copy').onclick()
    await f('copy-draft').onclick()
    assert.equal(f('alternative-limit').hidden,false)
    assert.match(f('alternative-limit').textContent,/Comparison only.*33 minutes/)
    assert.equal(f('change').hidden,true)
    $('planMinutes').value='14'
    $('planMinutes').oninput()
    f('fields').oninput({type:'input',target:f('planner')})
    assert.equal(f('change-check').disabled,true)
    f('change').open=true
    await f('change-check').onclick(clicked)
    assert.equal(f('change-review').hidden,true)
    assert.equal(f('change-save').disabled,true)
    await f('change-save').onclick(clicked)
    assert.deepEqual(state.calls.map(([path])=>path),['/program-status','/confirm-program'])
    assert.equal(state.writes,0)
  }
})

test('the editor cannot act on a one-second offer or on an expired countdown',async()=>{
  for(const seconds of [1,10]){
    const {review,agree,submit,state,field:f,calls,advance}=await edited({minutesBefore:33})
    state.answer=()=>({...match,seconds})
    await review()
    if(seconds===10){
      assert.match(f('change-time').textContent,/9 s/)
      agree()
      await advance(9000)
    }
    assert.equal(f('change-save').disabled,true)
    await submit()
    assert.equal(calls().includes('/save-change'),false)
  }
})

test('enrolled change uses its own check, assent and one explicit Save, even on double click',async()=>{
  const {agree,review,submit,field:f,calls,state}=await edited()
  assert.deepEqual(calls(),['/program-status','/confirm-program'])
  await review()
  assert.match(f('change-before').textContent,/Start 4 only.*15 min/)
  assert.match(f('change-after').textContent,/Start 4 only.*14 min/)
  const {address,addressType}=saved
  const terms={address:address.toUpperCase(),addressType,date:'2027-01-01',zone:'UTC',hour:6,field:'duration',nextDay:false,current:15,proposed:14}
  assert.deepEqual(state.calls[2],['/review-change',{...terms,confirm:'review-change'}])
  assert.equal(f('apply').disabled,true)
  f('change-agree').checked=true
  await submit()
  assert.equal(calls().length,3)
  agree()
  await f('change-save').onclick({isTrusted:false})
  assert.equal(calls().length,3)
  const barrier=deferred()
  state.answer=()=>barrier.promise
  const first=submit()
  await settle()
  await submit()
  f('change-cancel').onclick()
  await f('apply').onclick()
  assert.equal(state.writes,0)
  assert.equal(calls().length,4)
  assert.deepEqual(state.calls[3],['/save-change',{...terms,confirm:'save-change',challenge:match.challenge}])
  barrier.resolve({state:'stored'})
  await first
  await submit()
  assert.equal(calls().length,4)
  assert.match(f('change-note').textContent,/Program stored/)
  assert.equal(f('change-review').hidden,true)
  assert.equal(f('stored-card').hidden,true)
  assert.equal(state.writes,0)
  assert.equal(state.canSave,false)
})
test('an expired, refused, cancelled, replaced or edited review cannot save',async()=>{
  for(const cause of ['expire','sleep','cancel','close','edit','address','stale','swap','wrong field','extra','hidden field','rejection','lost','target','plan','warning','host']){
    const {agree,review,submit,field:f,$,state,calls,advance,host}=await edited()
    if(cause==='wrong field')state.answer=()=>({...match,proposed:16})
    if(cause==='hidden field')state.answer=()=>Object.defineProperty({...match},'extra',{value:3})
    if(cause==='extra')state.answer=()=>({...match,more:'untrusted'})
    if(cause==='rejection')state.answer=()=>({state:'blocked'})
    if(cause==='lost')state.answer=()=>{throw Error('private')}
    await review()
    agree()
    if(cause==='expire'||cause==='sleep')await advance(66000,cause==='sleep')
    if(cause==='cancel')f('change-cancel').onclick()
    if(cause==='close'){f('change').open=false;f('change').ontoggle()}
    if(cause==='edit')$('planMinutes').value='15'
    if(cause==='address')state.blocks[0].address='CC:CC:CC:CC:CC:CC'
    if(cause==='target')f('timer').textContent='Another timer'
    if(cause==='plan')f('change-after').textContent='Another program'
    if(cause==='warning')f('change-alert').hidden=true
    if(cause==='host')host.request=()=>({state:'stored'})
    if(cause==='stale')$('cycleTime').value='11:05'
    if(cause==='swap'){f('control').checked=true;f('fields').oninput({type:'input',target:f('control')})}
    await submit()
    assert.equal(calls().includes('/save-change'),false,cause)
    assert.equal(f('change-save').disabled,true,cause)
    assert.doesNotMatch(f('change-note').textContent,/private data|untrusted|Error:/)
  }
})
test('only exact confirmation of stored shows success, post-dispatch errors never retry',async()=>{
  for(const outcome of ['unknown','error','timeout','malformed','unsent','interrupted','uncertain','save-link','save-stopped']){
    const {field:f,review,agree,submit,state,calls,advance}=await edited()
    await review()
    agree()
    const barrier=deferred()
    state.answer=()=>{
      if(outcome==='error')throw Error('unexpected text')
      if(outcome==='timeout')return barrier.promise
      if(outcome==='malformed')return {state:'stored',payload:1}
      return {state:outcome}
    }
    const started=submit()
    await settle()
    if(outcome==='timeout'){await advance(156000);barrier.resolve({state:'stored'})}
    await started
    await submit()
    const text=f('change-note').textContent
    assert.equal(calls().filter(x=>x==='/save-change').length,1)
    assert.doesNotMatch(text,/Program stored|unexpected text|min per run|A longer duration|No save requested/)
    assert.match(text,/Do not repeat/)
    if(['unsent','interrupted','save-link','save-stopped'].includes(outcome)){
      assert.match(text,/Find remembered plans/)
      assert.match(text,/read the stored program/)
    }
    if(outcome==='save-link')assert.match(text,/Bluetooth could not connect for Save\. No program was sent/)
    else assert.doesNotMatch(text,/Bluetooth could not connect/)
    if(outcome==='unsent')assert.match(text,/Homebridge did not forward this Save approval/)
    else assert.doesNotMatch(text,/Homebridge did not forward/)
    if(outcome==='save-stopped')assert.match(text,/timer helper stopped/)
    assert.equal(f('change-check').hidden,true)
  }
})
test('the settings check counts against the lifetime of a matched response',async()=>{
  const {review,agree,submit,state,field:f,calls,advance}=await edited()
  state.answer=()=>({...match,seconds:3})
  await review()
  agree()
  const waiting=submit()
  await advance(3000)
  await waiting
  assert.equal(f('change-save').disabled,true)
  assert.equal(calls().includes('/save-change'),false)
})
test('a replaced timer or host during Save and a malformed receipt stay unconfirmed even after a new read',async()=>{
  for(const cause of ['timer','host','binding','hidden']){
    const {review,agree,submit,field:f,state,host,calls}=await edited()
    await review()
    agree()
    const barrier=deferred()
    state.answer=()=>barrier.promise
    const waiting=submit()
    await settle()
    if(cause==='timer')f('timer').textContent='Another timer'
    if(cause==='host')host.request=()=>({state:'stored'})
    if(cause==='binding')state.blocks[0].address='CC:CC:CC:CC:CC:CC'
    const response={state:'stored'}
    if(cause==='hidden')Object.defineProperty(response,'extra',{value:3})
    barrier.resolve(response)
    await waiting
    state.answer=()=>weekly
    await f('read-program').onclick()
    await submit()
    await f('apply').onclick()
    assert.equal(state.writes,0,cause)
    assert.equal(calls().filter(p=>p==='/save-change').length,1,cause)
    assert.match(f('change-note').textContent,/Do not repeat Save/,cause)
  }
})
test('a delayed review cannot attach after an edit or another settings revision',async()=>{
  for(const variant of ['edit','revision','cancel']){
    const {field:f,review,submit,agree,state,calls}=await edited()
    const barrier=deferred()
    state.answer=()=>barrier.promise
    const reading=review()
    await settle()
    if(variant==='revision')state.blocks[0].name='Replaced'
    if(variant==='cancel'){f('change').open=false;f('change').ontoggle()}
    if(variant==='edit')f('fields').oninput({type:'input',target:f('planner')})
    barrier.resolve(match)
    await reading
    agree()
    await submit()
    assert.equal(calls().includes('/save-change'),false)
    assert.equal(calls().includes('/cancel-change'),true)
  }
})
