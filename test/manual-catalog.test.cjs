'use strict'
// Fictional timer settings and dates. All interaction stays inside the editor test fixture.
const {test}=require('node:test')
const a=require('node:assert/strict')
const {open,saved,settle,deferred}=require('./weekly-editor-fixture.cjs')
const click={isTrusted:true}
const manual={...saved,enableControl:true}
const inventory=(mask=259)=>({state:'catalog',mask,before:'-',after:'-'})
const week=(minutes=15,days='Sun Mon Tue Wed Thu Fri Sat',at='06:00',slot=4)=>({
  state:'program',pattern:'weekly',line:'Garden Weekly estimate | '+days+' | Start '+slot+' | '+at+' | '+minutes+' min'
})
const cycle=(days=3,delay=1,minutes=15)=>({state:'program',pattern:'cyclic',days,delay,at:'06:00',minutes})
async function visit(){
  const ui=await open({blocks:[manual],integrated:true})
  const {field:f,state}=ui
  f('stored').open=true
  const hour=f('saved-hour'),find=f('saved-find')
  a.equal(f('remembered').hidden,false)
  a.equal(find.disabled,true)
  a.equal(f('learn-action').onclick,undefined)
  a.equal(f('change-check').onclick,undefined)
  a.deepEqual(state.calls,[])
  function choose(v='6'){
    hour.value=v
    f('fields').onchange({type:'change',target:hour})
  }
  async function lookup(value=inventory()){
    state.answer=()=>value
    await find.onclick(click)
  }
  async function read(value=week()){
    state.answer=()=>value
    await f('read-program').onclick(click)
  }
  return {...ui,f,choose,lookup,read,find,hour,
    list:()=>f('saved-list').textContent,match:()=>f('saved-match').textContent}
}

test('manual listing needs the installed editor, saved permission, Save guard and complete UI',async()=>{
  for(const args of [{integrated:false},{blocks:[saved]},{blocks:[]},{blocks:[manual,manual]},
    {practice:true},{restricted:true},{saveGuard:false},{request:false},
    ...['saved-list','saved-match','saved-find','saved-hour','remembered','learn'].map(missing=>({missing}))]){
    const {field,state}=await open({integrated:true,blocks:[manual],...args})
    a.equal(field('saved-find').onclick,undefined)
    a.equal(state.writes,0)
    a.deepEqual(state.calls,[])
  }
})

test('manual access lists local records independently of the timer, with no actions on open',async()=>{
  const {choose,lookup,find,match,list,state,f}=await visit()
  await find.onclick(click)
  choose()
  await find.onclick({isTrusted:false})
  a.deepEqual(state.calls,[])
  await lookup()
  a.deepEqual(state.calls,[['/view-catalog',{address:saved.address.toUpperCase(),addressType:'public',zone:'UTC',
    hour:6,date:'2027-01-01',confirm:'view-catalog'}]])
  a.match(list(),/Weekly.*15 min/)
  a.match(list(),/Weekly.*14 min/)
  a.match(list(),/Cyclic.*3 days.*delay 1 day/)
  a.doesNotMatch(list(),/tomorrow|today|weekly-14|14:00|attempt/i)
  a.equal(match(),'')
  a.equal(state.writes,0)
  a.equal(state.canSave,false)
  a.equal(f('control').checked,true)
  a.deepEqual(state.blocks,[manual])
})

test('a seeded manual comparison preserves numbering and offers no changes',async()=>{
  for(const [seed,mask,timer,label] of [
    [5,40,week(15,'Mon Wed Fri'),/2\. Weekly .*Mon, Wed, Fri.*First captured/],
    [9,768,cycle(4),/2\. Cyclic .*4 days.*First captured/]
  ]){
    const {read,lookup,choose,match,list,f,state}=await visit()
    choose()
    await lookup({...inventory(mask),seed})
    a.match(list(),label)
    a.doesNotMatch(list(),/Every day|tomorrow|today/i)
    await read(timer)
    a.match(match(),/match plan 2\b/)
    a.deepEqual(state.calls.map(([route])=>route),['/view-catalog','/view-program'])
    a.equal(f('learn-action').onclick,undefined)
    a.equal(f('change-check').onclick,undefined)
    a.equal(state.writes,0)
  }
})
test('matching is display only in either order and counts the visible subset',async()=>{
  for(const first of ['timer','server']){
    const {read,lookup,choose,match,hour,f,state}=await visit()
    if(first==='timer'){
      await read(cycle())
      a.equal(hour.value,'6')
      a.equal(match(),'')
      await lookup()
    }else{
      choose()
      await lookup()
      await read(cycle())
    }
    a.match(match(),/match plan 3\b/)
    a.match(match(),/cached/i)
    a.equal(f('stored-card').hidden,false)
    for(const [i,value] of [week(),week(14),cycle()].entries()){
      await read(value)
      a.match(match(),new RegExp('match plan '+(i+1)))
    }
    for(const value of [week(13),week(15,undefined,'06:05'),week(15,'Sun Mon Tue'),week(15,undefined,'06:00',2),
        week(15,undefined,'07:00'),cycle(3,0),cycle(4),{...cycle(),minutes:17}]){
      await read(value)
      a.doesNotMatch(match(),/match plan \d/)
      a.match(match(),/No .*match/)
    }
    await read({state:'busy'})
    a.equal(match(),'')
    a.equal(f('stored-card').hidden,true)
    a.equal(state.writes,0)
    a.equal(state.calls.filter(([key])=>key==='/view-catalog').length,1)
    a.ok(state.calls.every(([route])=>['/view-program','/view-catalog'].includes(route)))
  }
})

test('every known shape has one matching position, no commands, no changes to the draft',async()=>{
  const {choose,lookup,read,match,state,f}=await visit()
  choose()
  await lookup(inventory(16383))
  const values=[week(),week(14),week(15,undefined,'06:05'),week(15,'Sun Mon Tue'),week(15,'Sun Wed Thu'),
    week(15,'Mon Wed Fri'),week(15,'Mon Tue Wed Thu Fri Sat'),cycle(3,0),cycle(),cycle(4),cycle(6),week(1),cycle(3,0,1),cycle(3,1,1)]
  for(const [i,v] of values.entries()){
    await read(v)
    a.match(match(),new RegExp('match plan '+(i+1)+'\\b'))
  }
  await read(cycle(4,1,1))
  a.doesNotMatch(match(),/match plan /)
  await lookup({...inventory(8192),seed:13})
  a.match(f('saved-list').textContent,/Every 3 days · Original delay 1 day · 1 min · First captured/)
  for(const wrong of [cycle(3,0,1),cycle(),cycle(4,1,1),week(1)]){
    await read(wrong)
    a.doesNotMatch(match(),/match plan /)
  }
  await read(cycle(3,1,1))
  a.match(match(),/match plan 1\b/)
  a.deepEqual(state.blocks,[manual])
  a.equal(f('draftAction').value,'keep')
  a.equal(state.writes,0)
})

test('absence, incomplete results and pending replies cannot offer a recovery or a match',async()=>{
  const {choose,lookup,read,list,match,state,f}=await visit()
  choose()
  await read()
  await lookup()
  a.match(match(),/match plan 1/)
  await lookup({state:'pending'})
  a.match(list(),/unfinished/i)
  a.ok(!match())
  await lookup(inventory(0))
  a.match(list(),/No remembered/)
  const getter=Object.defineProperty(inventory(),'mask',{enumerable:true,get:()=>a.fail('getter called')})
  for(const reply of [inventory(2),inventory(-0),inventory(2048),inventory(8192),inventory(16385),{...inventory(16383),seed:14},inventory(1.2),inventory('3'),getter,
      {...inventory(768),seed:0},{...inventory(768),seed:7},{...inventory(768),seed:'9'},
      {...inventory(768),seed:9,before:'tomorrow-3',after:'tomorrow-4'},
      {...inventory(),after:'weekly-14',before:'weekly'},{state:'pending',extra:'x'},null,{state:'blocked'}]){
    await lookup(reply)
    a.match(list(),/Could not verify/)
    a.equal(match(),'')
  }
  a.deepEqual(state.blocks,[manual])
  a.equal(f('learn-action').onclick,undefined)
  a.equal(state.writes,0)
})

test('discard a late response on edits, close and reopen, replacement, hidden tab or expiry',async()=>{
  for(const change of [
    ui=>ui.choose('7'),
    ui=>{ui.state.blocks[0].name='changed'},
    ui=>{ui.f('control').checked=false},
    ui=>{ui.document.hidden=true},
    ui=>{ui.f('stored').open=false;ui.f('stored').ontoggle();ui.f('stored').open=true},
    ui=>{ui.host.request=()=>{}},
    ui=>ui.advance(16000,true)
  ]){
    const ui=await visit()
    const {choose,lookup,find,list,match,state,f}=ui
    choose()
    const wait=deferred()
    const begun=lookup(wait.promise)
    await settle()
    a.equal(find.disabled,true)
    await lookup()
    await f('read-program').onclick(click)
    a.equal(state.calls.length,1)
    await change(ui)
    wait.resolve(inventory())
    await begun
    a.doesNotMatch(list(),/Weekly|Cyclic|Checking/)
    a.equal(match(),'')
    a.equal(state.writes,0)
  }
})
test('clear a comparison on expiry, close or access change',async()=>{
  for(const stop of ['expiry','close','access']){
    const {choose,lookup,read,advance,match,list,f}=await visit()
    choose()
    await read()
    await lookup()
    a.match(match(),/match plan 1/)
    if(stop==='expiry')await advance(301000)
    if(stop==='close'){ f('stored').open=false;f('stored').ontoggle() }
    if(stop==='access'){
      f('control').checked=false
      f('fields').oninput({type:'input',target:f('control')})
    }
    a.equal(match(),'')
    a.equal(list(),'')
  }
})
test('an interrupted or unverified listing invalidates any earlier timer comparison',async()=>{
  for(const problem of [{state:'pending'},{state:'blocked'},{...inventory(),extra:true}]){
    const {choose,read,lookup,f,list,match}=await visit()
    choose()
    await read()
    await lookup(problem)
    a.equal(f('stored-card').hidden,true)
    a.doesNotMatch(list(),/Weekly|Cyclic/)
    await lookup()
    a.ok(list().includes('Weekly'))
    a.equal(match(),'')
    await read()
    a.match(match(),/match plan 1/)
  }
})
test('the manual time and catalog displays exclude one another and retire old comparisons',async()=>{
  const {choose,lookup,read,find,match,state,f}=await visit()
  choose()
  await lookup()
  await read()
  a.match(match(),/match plan 1/)
  f('snapshot').open=true
  const readTime=()=>f('read-countdown').onclick(click)
  const wait=deferred()
  state.answer=()=>wait.promise
  const fetching=readTime()
  await settle()
  a.equal(find.disabled,true)
  await find.onclick(click)
  a.equal(match(),'')
  a.equal(f('stored-card').hidden,true)
  wait.resolve({state:'countdown',kind:'manual',seconds:95})
  await fetching
  a.equal(f('countdown-value').textContent,'1 min 35 s')
  const reply=deferred()
  const finding=lookup(reply.promise)
  await settle()
  a.equal(f('countdown-value').textContent,'')
  a.equal(f('read-countdown').disabled,true)
  await readTime()
  reply.resolve(inventory())
  await finding
  a.deepEqual(state.calls.map(([route])=>route),['/view-catalog','/view-program','/view-countdown','/view-catalog'])
  a.equal(state.writes,0)
  a.equal(state.canSave,false)
  a.equal(f('control').checked,true)
})

test('a later lookup never renews the earlier timer reading',async()=>{
  const {read,lookup,match,advance}=await visit()
  await read()
  await advance(250000)
  await lookup()
  a.match(match(),/match plan 1/)
  await advance(51000)
  a.equal(match(),'')
})
