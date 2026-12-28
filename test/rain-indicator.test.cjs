'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {open,saved,line,settle,deferred}=require('./weekly-editor-fixture.cjs')
const press={isTrusted:true}
function reading(indicator){return {state:'rain-indicator',indicator}}
async function create(manual=false,changes={}){
  const pageEvents={}
  const ui=await open({pageEvents,integrated:true,blocks:[{...saved,enableControl:manual}],...changes})
  const {field:f,state}=ui
  f('rain-check').open=true
  return {...ui,pageEvents,f,async run(result){
    state.answer=()=>result
    await f('rain-read').onclick(press)
  }}
}

test('Rain off requires the installed UI, exact saved link, visible panel and deliberate click',async()=>{
  for(const changes of [{integrated:false},{practice:true},{restricted:true},{request:false},{saveGuard:false},
       {blocks:[]},{blocks:[saved,saved]},{blocks:[{...saved,enabled:false}]},{blocks:[{...saved,plugin_map:{}}]},
       {blocks:[{...saved,_bridge:{disabled:true}}]},{scheduleMarker:'2'},...['rain-help','rain-value','rain-check','rain-title','rain-report','rain-note'].map(missing=>({missing}))]){
    const {f,state}=await create(false,changes)
    a.ok(!f('rain-read').onclick||f('rain-read').disabled)
    a.deepEqual(state.calls,[])
  }
  for(const manual of [false,true]){
    const {f,state,document}=await create(manual)
    a.equal(f('rain-check').hidden,false)
    a.equal(f('rain-read').disabled,false)
    await f('rain-read').onclick()
    await f('rain-read').onclick({isTrusted:false})
    document.hidden=true
    await f('rain-read').onclick(press)
    document.hidden=false
    f('rain-check').open=false
    await f('rain-read').onclick(press)
    f('rain-check').open=true
    f('rain-help').textContent=''
    await f('rain-read').onclick(press)
    a.deepEqual(state.calls,[])
    a.equal(state.writes,0)
  }
})
test('One request per review in both access modes, preserve the value without inferring days or flow',async()=>{
  for(const manual of [false,true]){
    const {f,state,run}=await create(manual)
    const route=manual?'view-rain':'rain-status'
    for(const n of [0,1,2,254,255]){
      const before=state.calls.length
      await run(reading(n))
      a.equal(state.calls.length,before+1)
      a.deepEqual(state.calls.at(-1),['/'+route,{address:saved.address.toUpperCase(),addressType:saved.addressType,confirm:route}])
      a.equal(f('rain-report').hidden,false)
      a.match(f('rain-title').textContent,n?/Galcon BT/:/No pause signal/)
      a.match(f('rain-value').textContent,new RegExp('Indicator '+n+'\\.'))
      a.doesNotMatch(f('rain-value').textContent,/\d+ days?/)
      a.equal(f('rain-value').hidden,false)
      a.equal(f('rain-read').disabled,false)
      a.equal(f('control').checked,manual)
    }
    a.equal(state.writes,0)
  }
})
test('Unexpected results and refused reads replace the old reading without exposing rejected fields',async()=>{
  for(const value of [undefined,null,false,'0','1',-1,-0,1.1,NaN,256,[1],Infinity]){
    const {run,f,state}=await create()
    await run(reading(1))
    await run(reading(value))
    a.equal(f('rain-value').textContent,'')
    a.match(f('message').textContent,/Close without saving/)
    a.equal(f('apply').disabled,true)
    a.equal(state.calls.length,2)
  }
  const getter={state:'rain-indicator'}
  let used=false
  Object.defineProperty(getter,'indicator',{get(){used=true;return 1},enumerable:true})
  for(const reply of [getter,{...reading(0),extra:'private'},{state:'idle'},{state:'time'},{state:'busy'},
    {state:'expired'},{state:'unavailable'},{state:'unsupported'},null]){
    const {run,f,state}=await create()
    await run(reply)
    a.equal(f('rain-value').textContent,'')
    a.doesNotMatch(f('rain-note').textContent,/private/)
    a.equal(state.writes,0)
  }
  a.equal(used,false)
})
test('A read suspends other actions, discards the last program review and never repeats on a lost response',async()=>{
  const {run,f,state,advance}=await create()
  f('stored').open=true
  state.answer=()=>({state:'program',pattern:'weekly',line})
  await f('read-program').onclick()
  a.equal(f('stored-card').hidden,false)
  const slow=deferred(), work=run(slow.promise)
  await settle()
  a.equal(f('stored-card').hidden,true)
  a.equal(f('stored-copy').hidden,true)
  a.equal(f('rain-read').disabled,true)
  a.equal(f('read-program').disabled,true)
  await f('rain-read').onclick(press)
  await advance(55010)
  await work
  slow.resolve(reading(1))
  await settle()
  a.equal(f('rain-value').textContent,'')
  a.deepEqual(state.calls.map(([path])=>path),['/program-status','/rain-status'])
  a.equal(state.writes,0)
})
test('Closing, hiding, suspending or changing access retires a pending reading',async()=>{
  for(const why of ['hide','close','reopen','change','detach','revoked','changedHost']){
    const {run,f,pageEvents,document,state,host}=await create(true)
    const slow=deferred(), pending=run(slow.promise)
    await settle()
    if(why==='hide'){document.hidden=true;pageEvents.visibilitychange();document.hidden=false}
    if(why==='close'){f('rain-check').open=false;f('rain-check').ontoggle()}
    if(why==='reopen')pageEvents['rain-check']([{attributeName:'open',oldValue:''},{attributeName:'open',oldValue:null}])
    if(why==='detach')f('timer').textContent='Changed'
    if(why==='revoked')state.blocks[0].enableControl=false
    if(why==='change'){f('control').checked=false;f('fields').onchange({target:f('control')})}
    if(why==='changedHost')host.request=async()=>reading(1)
    slow.resolve(reading(1))
    await pending
    a.equal(f('rain-value').textContent,'',why)
    a.equal(state.calls.length,1)
    if(why==='revoked')a.equal(f('apply').disabled,true)
  }
})
test('Expired readings disappear on both clocks and cannot outlive a new timer check',async()=>{
  for(const event of ['time','focus','resume','pagehide','countdown']){
    const {run,f,state,advance,pageEvents}=await create()
    await run(reading(255))
    a.match(f('rain-value').textContent,/255/)
    if(event==='time')await advance(60001)
    else if(event==='countdown'){
      f('snapshot').open=true
      state.answer=()=>({state:'countdown',kind:'manual',seconds:55})
      await f('read-countdown').onclick(press)
    }else{
      await advance(61000,true)
      pageEvents[event]()
    }
    a.equal(f('rain-value').textContent,'',event)
    a.equal(state.writes,0)
    a.equal(state.calls.length,event==='countdown'?2:1)
  }
})

test('Applying settings retires a Rain off indication immediately even if the host changed',async()=>{
  for(const stale of [false,true]){
    const {run,f,state}=await create(false,{weather:true})
    await run(reading(1))
    a.equal(f('rain-report').hidden,false)
    if(stale)state.blocks[0].enabled=false
    await f('apply').onclick()
    a.equal(f('rain-report').hidden,true)
    a.equal(f('rain-value').textContent,'')
    if(stale){
      a.match(f('message').textContent,/Settings changed/)
      a.equal(state.writes,0)
    }
  }
})

test('A cached manual permission cannot be staged after losing a child refusal', async()=>{
  for(const how of ['configuration','lost','error','timeout','malformed','extra','unsupported']){
    const {f,state,advance}=await create(true,{weather:true})
    f('ack').checked=true
    f('fields').oninput({type:'input',target:f('ack')})
    state.echoUpdates=true
    a.equal(f('apply').disabled,false)
    const wait=deferred()
    state.answer=async()=>{
      if(how==='timeout')return wait.promise
      if(how==='lost')return null
      if(how==='error')throw Error('service closed')
      if(how==='malformed')return reading(256)
      if(how==='extra')return {state:'busy',extra:true}
      return {state:how}
    }
    const work=f('rain-read').onclick(press)
    await settle()
    if(how==='timeout')await advance(55001)
    wait.resolve({state:'configuration'})
    await work
    a.equal(f('apply').disabled,true,how)
    a.match(f('message').textContent,/Close without saving/,how)
    await f('apply').onclick()
    a.equal(state.writes,0,how)
    a.ok(!state.canSave,how)
    a.equal(state.calls.length,1)
  }
})

test('Rain Off recovery moves focus between the two checks without sending a request',async()=>{
  for(const manual of [false,true]){
    const {state,f,panel,run,document}=await create(manual)
    const from=f('show-rain'),back=f('show-program')
    const focus=[]
    for(const key of ['read-program','rain-read'])f(key).focus=()=>focus.push(key)
    f('rain-check').open=false
    f('stored').open=true
    state.answer=()=>({state:'check-rain'})
    await f('read-program').onclick()
    a.equal(panel.hasRainHold(),true)
    a.equal(from.hidden,false)
    a.equal(back.hidden,true)
    from.onclick({isTrusted:false})
    a.deepEqual(focus,[])
    from.onclick(press)
    a.equal(f('rain-check').open,true)
    a.deepEqual(focus,['rain-read'])
    a.equal(state.calls.length,1)
    await run(reading(1))
    a.equal(from.hidden,true)
    a.equal(back.hidden,true)
    await run(reading(0))
    a.equal(panel.hasRainHold(),true)
    a.equal(back.hidden,false)
    f('stored').open=false
    f('stored').ontoggle()
    document.hidden=true
    back.onclick(press)
    a.deepEqual(focus,['rain-read'])
    document.hidden=false
    back.onclick(press)
    a.equal(f('stored').open,true)
    a.deepEqual(focus,['rain-read','read-program'])
    a.equal(state.calls.length,3)
    a.equal(panel.hasRainHold(),true)
    state.answer=()=>({state:'program',pattern:'weekly',line})
    await f('read-program').onclick()
    a.equal(panel.hasRainHold(),false)
    a.equal(back.hidden,true)
    a.equal(f('stored-card').hidden,false)
    a.equal(state.writes,0)
    a.deepEqual(state.calls.map(([url])=>url),manual?
      ['/view-program','/view-rain','/view-rain','/view-program']:
      ['/program-status','/rain-status','/rain-status','/program-status'])
  }
})

test('Rain Off opening loss clears the indicator without clearing the hold or claiming a pause',async()=>{
  for(const manual of [false,true]){
    const {state,f,panel,run}=await create(manual)
    await run(reading(7))
    await run(reading(0))
    await run({state:'no-link'})
    a.equal(f('rain-title').textContent,'Bluetooth connection unavailable')
    a.match(f('rain-note').textContent,/No status request.*Galcon BT.*range/)
    a.equal(f('rain-value').hidden,true)
    a.equal(f('show-program').hidden,true)
    a.equal(panel.hasRainHold(),true)
    a.equal(state.calls.length,3)
    a.equal(state.writes,0)
    await run({state:'no-link',detail:'unexpected'})
    a.match(f('message').textContent,/Close without saving/)
    a.equal(f('apply').disabled,true)
  }
})

test('Rain Off shortcuts retire on expiry and do not enter hidden, disabled or detached controls',async()=>{
  const {run,f,advance,state}=await create()
  let count=0
  f('read-program').focus=()=>count++
  await run(reading(19))
  await run(reading(0))
  const back=f('show-program')
  a.equal(back.hidden,false)
  for(const [key,prop] of [['stored','hidden'],['stored','inert'],['read-program','disabled'],['rain-check','hidden']]){
    f(key)[prop]=true
    back.onclick(press)
    a.equal(count,0)
    f(key)[prop]=false
  }
  await advance(61000)
  a.equal(back.hidden,true)
  back.onclick(press)
  a.equal(count,0)
  a.equal(state.calls.length,2)
  a.equal(state.writes,0)
})
