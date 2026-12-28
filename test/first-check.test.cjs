'use strict'
// Fictional records. The browser must never receive the stored bytes.
const {test}=require('node:test')
const a=require('node:assert/strict')
const {open,saved,deferred,settle}=require('./weekly-editor-fixture.cjs')
const click={isTrusted:true}
const listed={state:'catalog',mask:2049,before:'-',after:'-'}
const base={address:saved.address.toUpperCase(),addressType:saved.addressType,date:'2027-01-01',zone:'UTC',hour:6}
async function visit(result=listed){
  const pageEvents={}
  const ui=await open({integrated:true,pageEvents})
  const {field:f,state}=ui
  f('first-check').textContent='Check first saved plan'
  f('learn').open=true
  const choose=(name,value)=>{
    const target=f('learn-'+name)
    target.value=value
    f('fields').onchange({target})
  }
  choose('hour','6')
  choose('from','weekly-1') // Deliberately not the seed.
  const find=()=>f('learn-list').onclick(click)
  const button=f('first-check'),output=f('first-report')
  a.ok(button.hidden&&button.disabled)
  state.answer=()=>result
  await find()
  a.deepEqual(state.calls,[['/catalog-program',{...base,confirm:'catalog-program'}]])
  return {...ui,find,choose,pageEvents,button,output,check:()=>button.onclick(click)}
}
test('one explicit two-read comparison targets the catalog seed, never the selected plan',async()=>{
  const {state,field:f,button,check,output,advance}=await visit()
  a.match(f('first-help').textContent,/15 min · 06:00 · UTC/)
  a.equal(button.hidden,false)
  await button.onclick({isTrusted:false})
  a.equal(state.calls.length,1)
  const gate=deferred()
  state.answer=()=>gate.promise
  const pending=check()
  await settle()
  for(const id of ['apply','learn-action','learn-list','first-check'])a.equal(f(id).disabled,true,id)
  await check()
  a.deepEqual(state.calls.slice(1),[['/check-first-plan',{...base,name:'weekly',confirm:'check-first-plan'}]])
  await advance(9500)
  gate.resolve({state:'first-match'})
  await pending
  a.match(output.textContent,/match all 20 bytes.*15 min.*cannot confirm the next run or water flow/)
  a.equal(output.hidden,false)
  a.equal(button.hidden,true)
  await check()
  a.equal(state.calls.length,2)
  a.equal(state.writes,0)
  await advance(120001)
  a.equal(output.hidden,true)
  a.equal(output.textContent,'')
})
test('one minute after switching back is distinct from returning to a longer Weekly plan',async()=>{
  const {state,check,output,field:f,advance}=await visit()
  state.answer=async()=>{await advance(9700);return {state:'weekly-short'}}
  await check()
  a.match(output.textContent,/Weekly at 1 minute.*15 minutes.*Only the duration differs/)
  a.doesNotMatch(output.textContent,/match all 20/)
  a.equal(f('learn-from').value,'weekly-1')
  a.equal(state.writes,0)
})
test('a different first remembered plan is honored even when a daily 15-minute entry exists',async()=>{
  for(const [seed,name,label] of [[11,'weekly-1','1 min'],[2,'weekly-05','06:05'],[13,'tomorrow-3-short','original delay 1 day']]){
    const {state,field:f,check,output,advance}=await visit({...listed,mask:1|(1<<seed),seed})
    a.ok(f('first-help').textContent.includes(label))
    state.answer=async()=>{await advance(9700);return {state:'first-match'}}
    await check()
    a.equal(state.calls[1][1].name,name)
    a.ok(output.textContent.includes(label))
    a.match(output.textContent,/match all 20/)
  }
})
test('no enrollment, a pending receipt or an invalid lookup never offers a comparison',async()=>{
  for(const data of [{...listed,mask:0},{...listed,before:'weekly',after:'weekly-1'},
      {...listed,seed:6},{...listed,extra:'yes'},null]){
    const {button,check,state}=await visit(data)
    a.ok(button.hidden&&button.disabled)
    await check()
    a.equal(state.calls.length,1)
  }
})
test('a different plan or a new receipt gets a distinct outcome without opening recovery',async()=>{
  for(const [answer,pattern] of [['different',/program differs/],['pending',/Do not repeat Save/]]){
    const {state,check,output,field:f,advance}=await visit()
    state.answer=async()=>{if(answer==='different')await advance(10000);return {state:answer}}
    await check()
    a.match(output.textContent,pattern)
    a.equal(f('learn-task').value,'capture')
    a.equal(state.calls.length,2)
    a.equal(state.writes,0)
  }
})
test('unknown, inconsistent, late or malformed evidence never displays a match',async()=>{
  for(const answer of [()=>({state:'first-match',bytes:20}),()=>({state:'weekly-short'}),()=>({state:'restored'}),
      ()=>({get state(){throw Error()}}),()=>null,()=>Promise.reject(Error()),()=>({state:'blocked'})]){
    const {state,check,output,advance}=await visit({...listed,seed:11})
    state.answer=async()=>{await advance(9600);return answer()}
    await check()
    a.match(output.textContent,/Comparison incomplete/)
    a.equal(state.writes,0)
  }
})
test('a new selection, hidden page, changed copy, elapsed window or changed host prevents a read',async()=>{
  for(const change of [u=>u.choose('hour','7'),u=>{u.field('learn-list-result').textContent='other'},
    u=>{u.field('learn-hour').value='8'},u=>{u.field('first-help').textContent='other'},
    u=>{u.button.textContent='Change plan'},u=>u.advance(120001,true),u=>{u.state.blocks[0].enableControl=true},u=>{u.pageEvents.pagehide()}]){
    const ui=await visit()
    await change(ui)
    await ui.check()
    a.equal(ui.state.calls.length,1)
    a.equal(ui.state.writes,0)
  }
})
test('late evidence is retired on a new visit, clock expiry or configuration change',async()=>{
  for(const change of [u=>u.choose('hour','7'),u=>{u.state.blocks[0].enableControl=true},
    u=>{u.pageEvents.pagehide()},u=>{u.pageEvents.learn([{oldValue:''}])},u=>u.advance(110001)]){
    const ui=await visit()
    const gate=deferred()
    ui.state.answer=()=>gate.promise
    const work=ui.check()
    await settle()
    await change(ui)
    gate.resolve({state:'first-match'})
    await work
    a.doesNotMatch(ui.output.textContent,/match all 20/)
    a.equal(ui.state.writes,0)
  }
})

test('a lookup close to the chosen hour stays local and explains the time limit',async()=>{
  const {advance,find,field:f,state,button}=await visit()
  await advance(331*60000)
  await find()
  a.ok(button.hidden&&button.disabled)
  a.match(f('first-help').textContent,/30 minutes/)
  a.deepEqual(state.calls.map(([path])=>path),['/catalog-program','/catalog-program'])
})
test('the two-reading result must fit the measured helper window',async()=>{
  for(const [state,ms] of [['first-match',9499],['weekly-short',0],['different',9400],['first-match',105001]]){
    const ui=await visit()
    ui.state.answer=async()=>{await ui.advance(ms);return {state}}
    await ui.check()
    a.match(ui.output.textContent,/Comparison incomplete/)
  }
})
test('validation waiting on Homebridge cannot dispatch after expiry or a new cutoff',async()=>{
  for(const scenario of ['expiry','cutoff','caption']){
    const ui=await visit()
    if(scenario==='cutoff'){
      await ui.advance(330*60000-1000)
      await ui.find()
    }
    const gate=deferred()
    ui.state.pauseConfig=gate.promise
    const job=ui.check()
    await settle()
    if(scenario==='caption')ui.button.textContent='Other'
    else await ui.advance(scenario==='cutoff'?2000:120001,true)
    gate.resolve()
    await job
    a.ok(ui.state.calls.every(([path])=>path==='/catalog-program'))
  }
})
