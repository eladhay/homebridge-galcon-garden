'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {open,saved,line,estimate,settle,deferred}=require('./weekly-editor-fixture.cjs')
const Rain=require('../demo/rain')
const pasted=line.replace('06:37','02:00')

async function reviewedWeek(edit=$=>{$('planMinutes').value='23'}){
  const ui=await open(),{$}=ui
  $('enable0').checked=false
  $('enable3').checked=true
  $('time4').value='06:37'
  $('planMinutes').value='24'
  $('pinWeek').onclick()
  edit($)
  $('planMinutes').oninput()
  $('prepareWeek').onclick()
  a.equal($('weekProposal').hidden,false)
  return ui
}

test('one reviewed Weekly change labels all three possible outcomes without importing or clearing another source',async()=>{
  for(const [edit,next] of [
    [$=>{$('planMinutes').value='23'},line.replace('24 min','23 min')],
    [$=>{$('time4').value='06:18'},line.replace('06:37','06:18')],
    [$=>$('day3').onclick(),line.replace('Mon Wed Fri','Mon Fri')]
  ]){
    const {$,panel,state,read}=await reviewedWeek(edit)
    const original=panel.encode()
    const paste=value=>{
      $('estimateText').value=value
      $('estimateText').oninput()
      $('reviewEstimate').onclick()
    }
    paste(line)
    a.match($('weeklyMatch').textContent,/^Matches the reference · Pasted estimate/)
    a.equal($('estimateReview')['data-diff'],'true')
    a.equal($('programDifference').hidden,false)
    a.deepEqual(state.calls,[])
    state.answer=()=>({...estimate,line:next})
    await read()
    a.match($('weeklyMatch').textContent,/^Matches the preview · Timer estimate/)
    a.equal($('estimateReview')['data-diff'],'false')
    a.match($('differenceText').textContent,/Pasted estimate/)
    a.deepEqual(state.calls,[['/weekly',{address:saved.address.toUpperCase(),addressType:saved.addressType}]])
    paste(next)
    a.equal($('programDifference').hidden,true)
    for(const other of ['Start 1','Start 2','Start 3']){
      paste(next.replace('Start 4',other))
      a.match($('weeklyMatch').textContent,/^Matches neither plan · Pasted estimate/)
      a.equal($('estimateReview')['data-diff'],'true')
      a.equal($('programDifference').hidden,false)
    }
    a.equal(panel.encode(),original)
    a.ok($('useEstimate').disabled&&!$('confirmEstimate').checked)
    a.equal(state.writes,0)
    $('clearWeek').onclick()
    a.equal($('weeklyMatch').textContent,'')
    a.ok($('weeklyMatch').hidden&&!$('programDifference').hidden)
  }
})

test('an estimate compares visible settings even when the file export excludes different inactive rain rules',async()=>{
  const {$,read}=await reviewedWeek($=>{
    $('rainOpt').checked=true
    $('rainOpt').oninput()
    $('chance').value='80%'
    $('rainOpt').checked=false
    $('planMinutes').value='23'
  })
  await read()
  a.match($('weeklyMatch').textContent,/^Matches the reference · Timer estimate/)
  a.equal($('rainOpt').checked,false)
})

test('a new or cleared review cannot reuse a pending Weekly reading even for identical inputs',async()=>{
  for(const change of ['renew','clear','remove','silently changed','no access','no review']){
    const {$,read,state,field}=await reviewedWeek(),wait=deferred()
    if(change==='no review')$('recalculate').onclick()
    state.answer=()=>wait.promise
    const job=read()
    await settle()
    a.equal(state.calls.length,1)
    if(change==='renew'||change==='no review')$('prepareWeek').onclick()
    if(change==='clear')$('clearWeek').onclick()
    if(change==='remove')$('weekLine').value=''
    if(change==='silently changed')$('time4').value='06:38'
    if(change==='no access'){
      field('control').checked=true
      field('fields').oninput({type:'input',target:field('control')})
    }
    wait.resolve(estimate)
    await job
    a.equal($('weeklyMatch').textContent,'',change)
    a.ok($('weeklyMatch').hidden,change)
    a.ok($('useEstimate').disabled)
    a.equal(state.writes,0)
  }
})

test('a valid Weekly match expires on access changes, restored values, edits, timeout or switching modes',async()=>{
  for(const change of ['mode','field','review','edited','restored','timeout','late']){
    const {$,advance,read,state,field}=await reviewedWeek()
    await read()
    a.equal($('weeklyMatch').hidden,false)
    if(change==='mode')$('cyclicMode').onclick()
    if(change==='field'){
      field('enabled').checked=false
      field('fields').oninput({type:'input',target:field('enabled')})
    }
    if(change==='review')$('prepareWeek').onclick()
    if(change==='edited')$('day3').onclick()
    if(change==='restored'){
      $('planMinutes').value='22'
      await advance(60001)
    }
    if(change==='timeout'||change==='late'){
      const pending=deferred()
      state.answer=()=>pending.promise
      const job=read()
      await settle()
      a.ok($('weeklyMatch').hidden)
      await advance(55001,change==='late')
      pending.resolve(estimate)
      await job
    }
    a.equal($('weeklyMatch').textContent,'',change)
    a.ok($('weeklyMatch').hidden,change)
    a.equal(state.writes,0)
  }
})

test('a passive browser restore or later host refusal withdraws timer results and preserves draft disagreements',async()=>{
  for(const change of ['status','manual','reader','timing','snapshot','response','settings','timeout','postflight']){
    const {$,advance,read,host,state,field}=await reviewedWeek()
    await read()
    acknowledge($)
    a.equal($('useEstimate').disabled,false)
    if(change==='status'||change==='manual'||change==='reader'){
      if(change==='status')field('enabled').checked=false
      if(change==='manual')field('control').checked=true
      if(change==='reader')delete host.request
      await advance(60001)
    }else{
      if(change==='settings')host.getPluginConfig=async()=>{throw Error('private error')}
      else if(change==='response')state.answer=()=>({state:'configuration'})
      else if(change==='timeout')state.answer=()=>deferred().promise
      else if(change==='postflight')state.answer=()=>{
        state.blocks[0].enabled=false
        return {state:'idle',elapsedMs:2000}
      }
      else state.blocks[0].enableControl=true
      const snapshot=change==='snapshot'
      field(snapshot?'snapshot':'placement').open=true
      const job=field(snapshot?'read-countdown':'time-idle').onclick()
      if(change==='timeout'){await settle();await advance(55001)}
      await job
    }
    a.ok($('weeklyMatch').hidden&&$('estimateReview').hidden,change)
    a.equal($('weeklyMatch').textContent,'')
    a.ok($('useEstimate').disabled&&!$('confirmEstimate').checked)
    a.match($('differenceText').textContent,/Timer estimate differs/)
    a.equal(state.writes,0)
  }
  const {$,state,field}=await reviewedWeek()
  $('estimateText').value=line
  $('reviewEstimate').onclick()
  state.blocks[0].enableControl=true
  field('placement').open=true
  await field('time-idle').onclick()
  a.match($('weeklyMatch').textContent,/Pasted estimate/)
  a.match($('differenceText').textContent,/Pasted estimate differs/)
})

test('placement needs a saved status-only timer, a full editor and an explicit request',async()=>{
  for(const options of [{practice:true},{restricted:true},{request:false},{blocks:[]},{blocks:[saved,saved]},
    ...['placement','time-idle','idle-report','idle-help'].map(missing=>({missing})),
    ...[{enabled:false},{enableControl:true},{enableControl:undefined},{platform:undefined},{disabled:true},
      {_bridge:{disabled:true}}].map(change=>({blocks:[{...saved,...change}]}))]){
    const {field,state}=await open(options)
    a.equal(field('time-idle').onclick,undefined)
    a.deepEqual(state.calls,[])
  }
  const {field,state,panel}=await open()
  const before=panel.encode(),button=field('time-idle')
  a.equal(field('placement').hidden,false)
  await button.onclick()
  a.deepEqual(state.calls,[])
  field('placement').open=true
  const args=['/time-idle',{address:saved.address.toUpperCase(),addressType:'public',confirm:'idle-only'}]
  for(const elapsedMs of [1200,7920,8749,8750,9400,50000]){
    state.answer=()=>({state:'idle',elapsedMs})
    const reads=state.reads,calls=state.calls.length
    await button.onclick()
    a.equal(state.reads,reads+2)
    a.equal(state.calls.length,calls+1)
    a.deepEqual(state.calls.at(-1),args)
    const result=field('idle-report').textContent
    a.match(result,/reported idle/i)
    a.ok(result.includes(elapsedMs+' ms'))
    a.match(result,elapsedMs<8750?/twice/i:/closer/i)
    a.equal(button.disabled,false)
    a.equal(panel.encode(),before)
    a.equal(field('control').checked,false)
    a.equal(state.canSave,false)
    a.equal(state.writes,0)
  }
})

test('a lost idle reply leaves the Bluetooth outcome open and holds earlier advice',async()=>{
  const {$,field,state,panel,advance,read}=await forecastEditor(friday)
  const before=panel.encode(),button=field('time-idle'),report=field('idle-report')
  state.answer=()=>({...estimate,line:fridayLine('00:30')})
  await read()
  acknowledge($)
  field('placement').open=true
  state.answer=()=>({state:'idle',elapsedMs:7350})
  await button.onclick()
  a.match(report.textContent,/reported idle.*7350/)
  state.answer=()=>{throw Error('private diagnostic')}
  await button.onclick()
  a.match(report.textContent,/Idle unconfirmed.*settings service.*dashboard.*Garden bridge/i)
  a.doesNotMatch(report.textContent,/private|7350|reported idle|No status request|Bluetooth could not connect|offline/i)
  heldAdvice($)
  a.ok($('estimateReview').hidden&&$('useEstimate').disabled)
  await advance(60000)
  a.deepEqual(state.calls.map(([path])=>path),['/weekly','/time-idle','/time-idle'])
  a.equal(panel.encode(),before)
  a.equal(state.writes,0)
  a.equal(state.canSave,false)
})

test('idle timing clears on leaving the page or closing the panel, even across a delayed reply',async()=>{
  for(const leave of [
    ({document,pageEvents})=>{document.hidden=true;pageEvents.visibilitychange();document.hidden=false},
    ({pageEvents})=>pageEvents.pagehide(),
    ({pageEvents})=>pageEvents.placement([{attributeName:'open',oldValue:''},{attributeName:'open',oldValue:null}]),
    ({pageEvents})=>pageEvents.placement([{attributeName:'hidden',oldValue:null}])
  ]){
    const pageEvents={}
    const {field,state,document}=await open({pageEvents})
    const check=field('time-idle'),report=field('idle-report')
    field('placement').open=true
    state.answer=()=>({state:'idle',elapsedMs:5300})
    await check.onclick()
    a.match(report.textContent,/reported idle/)
    leave({document,pageEvents})
    a.equal(report.textContent,'')
    const wait=deferred()
    state.answer=()=>wait.promise
    const work=check.onclick()
    await settle()
    leave({document,pageEvents})
    wait.resolve({state:'idle',elapsedMs:6000})
    await work
    a.equal(report.textContent,'')
    a.equal(state.calls.length,2)
    a.equal(state.writes,0)
    a.equal(check.disabled,false)
  }
})

test('a hidden placement check stays local and malformed idle reports cannot confirm idle',async()=>{
  const {field,state,document}=await open({pageEvents:{}})
  const button=field('time-idle'),report=field('idle-report')
  field('placement').open=true
  document.hidden=true
  await button.onclick()
  a.deepEqual(state.calls,[])
  document.hidden=false
  let accessed=false
  for(const reply of [
    {get state(){accessed=true;return 'idle'},elapsedMs:5200},
    {state:'idle',get elapsedMs(){accessed=true;return 5200}},
    Object.defineProperty({state:'idle',elapsedMs:5200},'detail',{value:'other'}),
    Object.assign([],{state:'idle',elapsedMs:5200}),
    {state:'unsupported',detail:'synthetic'}
  ]){
    state.answer=()=>reply
    await button.onclick()
    a.match(report.textContent,/Idle unconfirmed/)
    a.doesNotMatch(report.textContent,/reported idle|5200|settings service|ordinary Linux account/)
    a.equal(accessed,false)
  }
  a.equal(state.writes,0)
})

test('an explicit no-link timing result replaces idle and retires timer and rain advice without retries',async()=>{
  const {$,field,state,read,panel,advance}=await forecastEditor(friday)
  const before=panel.encode(),button=field('time-idle'),report=field('idle-report')
  state.answer=()=>({...estimate,line:fridayLine('00:30')})
  await read()
  acknowledge($)
  field('placement').open=true
  state.answer=()=>({state:'idle',elapsedMs:9400})
  await button.onclick()
  a.match(report.textContent,/reported idle.*9400 ms/)
  a.ok(!$('useEstimate').disabled)
  a.match($('occurrences').innerHTML,/Threshold met/)
  const reads=state.reads
  state.answer=()=>({state:'no-link'})
  await button.onclick()
  a.equal(state.reads,reads+2)
  a.match(report.textContent,/Idle unconfirmed.*Bluetooth could not connect.*No status request was sent.*direct Bluetooth range.*another app/)
  a.doesNotMatch(report.textContent,/reported idle|9400|closer|watering|offline/i)
  a.ok($('estimateReview').hidden&&$('useEstimate').disabled&&!$('confirmEstimate').checked)
  heldAdvice($)
  await advance(60000)
  a.deepEqual(state.calls.map(([path])=>path),['/weekly','/time-idle','/time-idle'])
  a.deepEqual(state.calls.at(-1)[1],{address:saved.address.toUpperCase(),addressType:'public',confirm:'idle-only'})
  a.equal(panel.encode(),before)
  a.ok(field('enabled').checked&&!field('control').checked&&!state.canSave&&!button.disabled)
  a.equal(state.writes,0)
  field('placement').open=false
  field('placement').ontoggle()
  a.equal(report.textContent,'')
})

test('a no-link reply cannot outlive the timing card, form, deadline or host settings',async()=>{
  for(const change of ['close','edit','restore','silent','timeout','host','extra']){
    const {$,state,host,field,advance}=await forecastEditor(friday)
    const box=field('placement'),report=field('idle-report')
    box.open=true
    const gate=deferred(),reply={state:'no-link'},name=field('name').value
    state.answer=()=>{
      host.getPluginConfig=()=>gate.promise
      if(change==='restore')field('name').value='Other'
      if(change==='extra')reply.detail='private'
      return reply
    }
    const pending=field('time-idle').onclick()
    await settle()
    a.equal(state.calls.length,1)
    if(change==='close'){box.open=false;box.ontoggle();box.open=true}
    if(change==='edit')field('fields').oninput({type:'input',target:field('name')})
    if(change==='restore')field('name').value=name
    if(change==='silent')field('name').value='Other'
    if(change==='timeout')await advance(55001,true)
    if(change==='host')state.blocks[0].enabled=false
    if(change==='extra')delete reply.detail
    gate.resolve(state.blocks)
    await pending
    a.doesNotMatch(report.textContent,/No status request|direct Bluetooth range|private|reported idle/i,change)
    if(change==='close'||change==='edit')a.equal(report.textContent,'')
    if(change==='host')a.match(report.textContent,/Settings changed/)
    if(change==='timeout')a.match(report.textContent,/expired/)
    heldAdvice($)
    a.equal(state.writes,0)
    a.equal(state.canSave,false)
  }
})

test('placement rejects unsolicited data and does not reveal messages from the host',async()=>{
  const {state,field}=await open()
  field('placement').open=true
  for(const result of [null,{},'secret',new Error('secret'),{state:'host',result:'check-discovery'},
    {state:'idle',elapsedMs:2000,other:'secret'}, {state:'estimate',line},
    {state:'no-link',elapsedMs:2000},{state:'no-link',detail:'secret'},Object.create({state:'no-link'}),
    Object.assign([],{state:'no-link'}),{get state(){return 'no-link'}},
    Object.assign(new Date(),{state:'no-link'}),{state:'no-link',get days(){delete this.days}},
    Object.assign(Object.create({extra:'secret'}),{state:'no-link'}),
    Object.defineProperty({state:'no-link'},'extra',{value:'secret'}),
    ...[0,-1,1,1199,1200.2,'1400',null,Infinity,NaN,50001].map(elapsedMs=>({state:'idle',elapsedMs})),
    ...['busy','unsupported','configuration','changed'].map(state=>({state}))]){
    state.answer=()=>{if(result instanceof Error)throw result;return result}
    await field('time-idle').onclick()
    const message=field('idle-report').textContent
    a.doesNotMatch(message,/reported idle|secret|passed|closer|No status request|direct Bluetooth range/i)
    a.match(message,/unconfirmed|busy|reopen|ordinary/i)
  }
  a.equal(state.writes,0)
})

test('an outstanding idle check excludes a second request, an estimate and Apply',async()=>{
  const {state,field,read}=await open()
  field('placement').open=true
  const gate=deferred()
  state.answer=()=>gate.promise
  const pending=field('time-idle').onclick()
  await settle()
  a.equal(field('time-idle').disabled,true)
  a.equal(field('apply').disabled,true)
  await field('time-idle').onclick()
  await read()
  await field('apply').onclick()
  a.equal(state.calls.length,1)
  a.equal(state.writes,0)
  gate.resolve({state:'idle',elapsedMs:7100})
  await pending
  a.equal(field('time-idle').disabled,false)
  a.equal(field('apply').disabled,false)
  a.equal(state.canSave,false)
})

test('a program request blocks timing and a change of access clears a completed check',async()=>{
  const {field,state,read,$}=await open()
  const wait=deferred(),button=field('time-idle'),report=field('idle-report')
  state.answer=()=>wait.promise
  field('placement').open=true
  const pending=read()
  await settle()
  a.equal(button.disabled,true)
  await button.onclick()
  a.equal(state.calls.length,1)
  wait.resolve(estimate)
  await pending
  a.equal(button.disabled,false)
  state.answer=()=>({state:'idle',elapsedMs:8350})
  await button.onclick()
  a.match(report.textContent,/8350 ms/)
  a.equal($('estimateReview').hidden,false)
  const control=field('control')
  for(const enabled of [true,false]){
    control.checked=enabled
    field('fields').oninput({type:'input',target:control})
    a.equal(field('placement').hidden,enabled)
    a.equal(field('placement').open,false)
    a.equal(report.textContent,'')
  }
  a.deepEqual(state.calls.map(([path])=>path),['/weekly','/time-idle'])
  a.equal(state.writes,0)
})

test('placement rejects stale access, a replacement panel and late replies',async()=>{
  for(const reason of ['before','during','after','off','manual','replaced','expired','asleep','backwards','collapsed']){
    const {host,state,field,advance}=await open()
    const box=field('placement'),button=field('time-idle'),report=field('idle-report')
    box.open=true
    const gate=deferred(),savedGet=host.getPluginConfig
    if(reason==='before')state.blocks=[{...saved,enableControl:true}]
    if(reason==='during')host.getPluginConfig=async()=>{await gate.promise;return savedGet()}
    state.answer=()=>gate.promise
    const pending=button.onclick()
    await settle()
    if(reason==='after')state.blocks=[{...saved,enableControl:true}]
    if(['during','off','manual'].includes(reason)){
      const item=field(reason==='manual'?'control':'enabled')
      const prior=item.checked
      item.checked=!prior
      field('fields').oninput({type:'input',target:item})
      a.equal(box.hidden,true)
      item.checked=prior
      field('fields').oninput({type:'input',target:item})
    }
    if(reason==='replaced')field('planner').gardenPlanner={}
    if(reason==='collapsed'){box.open=false;box.ontoggle()}
    if(reason==='expired'||reason==='asleep')await advance(55001,reason==='asleep')
    if(reason==='backwards')await advance(-1,true)
    gate.resolve({state:'idle',elapsedMs:7982})
    await pending
    a.doesNotMatch(report.textContent||'',/7982|reported idle/i,reason)
    a.equal(state.calls.length,['before','during'].includes(reason)?0:1,reason)
    a.equal(state.writes,0)
    a.equal(state.canSave,false)
  }
})

test('one explicit countdown snapshot needs a saved link and the full editor',async()=>{
  for(const options of [{practice:true},{restricted:true},{request:false},{blocks:[]},{blocks:[saved,saved]},
    ...['snapshot','read-countdown','countdown-report','countdown-help','countdown-value','countdown-note','countdown-label'].map(missing=>({missing})),
    ...[{enabled:false},{enableControl:1},{enableControl:undefined},{platform:undefined},{disabled:true},
      {_bridge:{disabled:true}}].map(change=>({blocks:[{...saved,...change}]}))]){
    const {field,state}=await open(options)
    a.equal(field('read-countdown').onclick,undefined)
    a.deepEqual(state.calls,[])
  }
  const {state,field,panel,advance}=await open()
  const before=panel.encode(),button=field('read-countdown'),note=field('countdown-note')
  const value=field('countdown-value'),box=field('snapshot')
  await button.onclick()
  box.open=true
  a.deepEqual(state.calls,[])
  for(const [kind,seconds,label] of [['manual',1,'1 s'],['unclassified',347,'5 min 47 s'],
    ['manual',3661,'1 h 1 min 1 s'],['unclassified',10800,'3 h 0 min 0 s']]){
    state.answer=()=>({state:'countdown',kind,seconds})
    const {reads,calls}=state,previous=calls.length
    await button.onclick()
    a.equal(state.reads,reads+2)
    a.equal(value.textContent,label)
    a.match(note.textContent,kind==='manual'?/manual/i:/unconfirmed/i)
    a.doesNotMatch(note.textContent,/weekly|idle|watering now/i)
    a.deepEqual(calls.at(-1),['/countdown',{address:saved.address.toUpperCase(),addressType:'public',confirm:'countdown-only'}])
    await advance(60000)
    a.equal(value.textContent,label,'a past observation never ticks or becomes Off')
    a.equal(calls.length,previous+1)
    a.equal(panel.encode(),before)
    a.equal(state.writes,0)
    a.equal(state.canSave,false)
  }
  box.open=false
  box.ontoggle()
  a.equal(value.textContent,'')
  a.equal(note.textContent,'')
})

const enabledLink={...saved,enableControl:true}
const snapshotClick={isTrusted:true}
const snapshotReading={state:'countdown',kind:'manual',seconds:95}
async function manualSnapshot(){
  const pageEvents={}
  const ui=await open({blocks:[enabledLink],pageEvents})
  const {field,state}=ui
  field('snapshot').open=true
  state.answer=()=>snapshotReading
  return {...ui,pageEvents,button:field('read-countdown'),value:field('countdown-value'),
    note:field('countdown-note'),check:()=>field('read-countdown').onclick(snapshotClick)}
}

test('manual access uses a trusted click for a single display request without granting copy or save',async()=>{
  for(const opts of [{practice:true},{restricted:true},{saveGuard:false},{request:false},
      {blocks:[{...enabledLink,platform:undefined}]},{blocks:[{...enabledLink,disabled:true}]},
      {blocks:[{...enabledLink,_bridge:{disabled:true}}]},{missing:'countdown-help'}]){
    const {field,state}=await open({blocks:[enabledLink],...opts})
    a.equal(field('read-countdown').onclick,undefined)
    a.deepEqual(state.calls,[])
  }
  const {button,state,value,note,field,check,panel,advance,offered}=await manualSnapshot()
  const draft=panel.encode()
  field('snapshot').ontoggle()
  await button.onclick()
  await button.onclick({isTrusted:false})
  a.deepEqual(state.calls,[])
  a.equal(offered(),false)
  a.equal(field('time-idle').onclick,undefined)
  a.equal(field('review-copy').onclick,undefined)
  for(const kind of ['manual','unclassified']){
    const before=state.reads,n=state.calls.length
    state.answer=()=>({...snapshotReading,kind})
    await check()
    a.equal(state.reads,before+2)
    a.deepEqual(state.calls.at(-1),['/view-countdown',{address:saved.address.toUpperCase(),
      addressType:saved.addressType,confirm:'view-countdown'}])
    a.equal(value.textContent,'1 min 35 s')
    a.match(note.textContent,kind==='manual'?/manual/i:/unconfirmed/i)
    await advance(59000)
    a.equal(value.textContent,'1 min 35 s')
    await advance(1000)
    a.equal(value.textContent,'')
    a.equal(state.calls.length,n+1)
  }
  a.deepEqual(state.blocks,[enabledLink])
  a.equal(panel.encode(),draft)
  a.equal(field('control').checked,true)
  a.equal(field('ack').checked,false)
  a.equal(state.canSave,false)
  a.equal(state.writes,0)
})

test('manual time left discards stale, malformed or expired replies without guessing valve state',async()=>{
  let accessed=false
  const getter=Object.defineProperty({...snapshotReading},'seconds',{get(){accessed=true;return 1}})
  const {check,state,value,note,advance}=await manualSnapshot()
  for(const response of [getter,{...snapshotReading,seconds:0},{...snapshotReading,seconds:10801},
      {...snapshotReading,kind:'unknown'},{...snapshotReading,extra:true},null,{state:'busy'},
      {state:'unavailable'},new Error('private')]){
    state.answer=()=>snapshotReading
    await check()
    a.ok(value.textContent)
    state.answer=()=>{if(response instanceof Error)throw response;return response}
    await check()
    a.equal(value.textContent,'')
    a.doesNotMatch(note.textContent,/private|idle|\boff\b/i)
  }
  a.equal(accessed,false)
  for(const elapsed of [1000,2000]){
    const pending=deferred()
    state.answer=()=>pending.promise
    const request=check()
    await settle()
    await advance(elapsed,true)
    pending.resolve({...snapshotReading,seconds:2})
    await request
    a.equal(value.textContent,elapsed===1000?'2 s':'')
    await advance(1000)
    a.equal(value.textContent,'')
    a.doesNotMatch(note.textContent,/idle|\boff\b/i)
  }
  a.equal(state.writes,0)
})

test('manual snapshot expires after sleep even when monotonic timers paused',async()=>{
  for(const wake of ['focus','resume','pageshow','timer']){
    const {pageEvents,advance,check,state,value,field}=await manualSnapshot()
    state.answer=()=>({...snapshotReading,seconds:2})
    await check()
    a.equal(value.textContent,'2 s')
    await advance(70000,true)
    if(wake==='timer')await advance(500)
    else pageEvents[wake]()
    a.equal(value.textContent,'')
    a.equal(field('countdown-report').hidden,true)
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
  }
})

test('manual time left stays cleared across hidden pages, coalesced close and reopen, and late replies',async()=>{
  for(const retire of [
    ({field})=>{field('snapshot').open=false;field('snapshot').ontoggle();field('snapshot').open=true},
    ({document,pageEvents})=>{document.hidden=true;pageEvents.visibilitychange();document.hidden=false},
    ({pageEvents})=>pageEvents.pagehide(),
    ({pageEvents})=>pageEvents.snapshot([{attributeName:'open',oldValue:''},{attributeName:'open',oldValue:null}]),
    ({pageEvents})=>pageEvents.snapshot([{attributeName:'hidden',oldValue:null}]),
    ({field})=>field('fields').onchange({type:'change',target:field('name')})
  ]){
    const ui=await manualSnapshot()
    const {check,state,value,field}=ui
    await check()
    a.ok(value.textContent)
    retire(ui)
    a.equal(value.textContent,'')
    const gate=deferred()
    state.answer=()=>gate.promise
    const job=check()
    await settle()
    retire(ui)
    gate.resolve(snapshotReading)
    await job
    a.equal(field('countdown-report').hidden,true)
    a.equal(value.textContent,'')
    a.equal(state.calls.length,2)
    a.equal(state.writes,0)
  }
})

test('manual snapshot checks the original saved link and excludes concurrent actions',async()=>{
  for(const reason of ['before','after','server','request','link','replaced','closed','timeout','sleep','success']){
    const {check,state,value,button,field,host,advance}=await manualSnapshot()
    const gate=deferred()
    if(reason==='before')state.blocks[0].enableControl=false
    state.answer=()=>gate.promise
    const job=check()
    await settle()
    if(reason!=='before'){
      a.equal(button.disabled,true)
      field('stored').open=true
      for(const id of ['read-countdown','read-program','apply']){
        a.equal(field(id).disabled,true)
        await field(id).onclick(snapshotClick)
      }
    }
    if(reason==='after')state.blocks[0].name='Updated'
    if(reason==='request')host.request=()=>a.fail('replaced host')
    if(reason==='link')field('timer').textContent='Changed'
    if(reason==='replaced')field('planner').gardenPlanner={}
    if(reason==='closed')field('snapshot').open=false
    if(reason==='timeout'||reason==='sleep')await advance(55001,reason==='sleep')
    gate.resolve(reason==='server'?{state:'configuration'}:snapshotReading)
    await job
    if(reason==='success'){
      a.equal(value.textContent,'1 min 35 s')
      state.answer=()=>({state:'busy'})
      await field('read-program').onclick(snapshotClick)
    }
    a.equal(value.textContent||'','',reason)
    a.equal(state.calls.length,reason==='before'?0:reason==='success'?2:1)
    if(['before','after','server'].includes(reason)){
      a.match(field('intro').textContent,/reopen/i)
      a.equal(button.disabled,true)
    }
    a.equal(state.writes,0)
    a.equal(state.canSave,false)
  }
})

test('countdown snapshots discard malformed, unsolicited or stale results and never imply Off',async()=>{
  const {field,state}=await open()
  const box=field('snapshot'),read=field('read-countdown')
  const receipt={state:'countdown',kind:'manual',seconds:127}
  box.open=true
  for(const reply of [null,[],new Error('secret'),estimate,{state:'idle',elapsedMs:9955},
    {...receipt,raw:'secret'}, {...receipt,kind:'program'}, {...receipt,kind:'idle'},
    ...[0,-1,0.5,'4',true,NaN,Infinity,10801,null].map(seconds=>({...receipt,seconds})),
    ...['unsupported','configuration','busy','no-link'].map(state=>({state}))]){
    state.answer=()=>receipt
    await read.onclick()
    a.equal(field('countdown-value').textContent,'2 min 7 s')
    state.answer=()=>{if(reply instanceof Error)throw reply;return reply}
    await read.onclick()
    a.equal(field('countdown-value').textContent,'')
    a.match(field('countdown-note').textContent,/unavailable|busy|reopen|ordinary/i)
    if(reply?.state==='busy')a.match(field('countdown-note').textContent,/local shutoff now/)
    a.doesNotMatch(field('countdown-note').textContent,/secret|\boff\b|idle|manual/i)
  }
  a.equal(state.writes,0)
})

test('a countdown reading excludes competing checks and disappears when the editor changes',async()=>{
  for(const reason of ['before','after','manual','replaced','collapsed','asleep','timeout','done']){
    const {field,state,read,advance}=await open()
    const gate=deferred(),box=field('snapshot'),value=field('countdown-value')
    box.open=true
    field('placement').open=true
    if(reason==='before')state.blocks=[{...saved,enableControl:true}]
    state.answer=()=>gate.promise
    const pending=field('read-countdown').onclick()
    await settle()
    if(reason!=='before'){
      for(const name of ['time-idle','read-countdown','apply']){
        a.equal(field(name).disabled,true)
        await field(name).onclick()
      }
      await read()
    }
    if(reason==='after')state.blocks=[{...saved,enableControl:true}]
    if(reason==='manual'){
      field('control').checked=true
      field('fields').onchange({type:'change',target:field('control')})
      a.equal(box.hidden,true)
    }
    if(reason==='replaced')field('planner').gardenPlanner={}
    if(reason==='collapsed'){box.open=false;box.ontoggle();box.open=true}
    if(reason==='asleep'||reason==='timeout')await advance(55001,reason==='asleep')
    gate.resolve({state:'countdown',kind:'unclassified',seconds:125})
    await pending
    if(reason==='done'){
      a.equal(value.textContent,'2 min 5 s')
      state.answer=()=>({state:'idle',elapsedMs:1543})
      await field('time-idle').onclick()
      a.match(field('idle-report').textContent,/1543 ms/)
    }
    a.equal(value.textContent||'','',reason)
    a.equal(state.calls.length,reason==='before'?0:reason==='done'?2:1)
    a.equal(state.writes,0)
    a.equal(state.canSave,false)
  }
})

test('another settings check retires a snapshot even if access was revoked elsewhere',async()=>{
  for(const revoked of ['modal','server','neither']){
    const {state,field,read}=await open()
    field('snapshot').open=true
    state.answer=()=>({state:'countdown',kind:'unclassified',seconds:347})
    await field('read-countdown').onclick()
    a.equal(field('countdown-value').textContent,'5 min 47 s')
    if(revoked==='modal')state.blocks=[{...saved,enableControl:true}]
    state.answer=()=>revoked==='server'?{state:'configuration'}:estimate
    await read()
    a.equal(field('countdown-value').textContent,'')
    a.equal(field('countdown-report').hidden,true)
    a.equal(state.calls.length,revoked==='modal'?1:2)
    a.equal(state.writes,0)
  }
})

test('an older settings page without the server checker still supports an unlinked draft',async()=>{
  for(const missing of ['host-check','check-host','host-report']){
    const {field,state}=await open({blocks:[],missing})
    a.equal(field('fields').disabled,false)
    a.equal(field('check-host').onclick,undefined)
    field('draftAction').value='store'
    field('fields').oninput({type:'input',target:field('draftAction')})
    a.equal(field('apply').disabled,false)
    a.deepEqual(state.calls,[])
  }
})

test('cached pages without the optional Python check retain direct setup and never assume BlueZ is available',async()=>{
  for(const missing of ['bluez-check','bluez-help','check-bluez','scanner-help']){
    const {field,state}=await open({blocks:[],missing})
    const run=field('check-host')
    a.equal(field('check-bluez').onclick,undefined)
    for(const result of ['check-discovery','selection-needed']){
      state.answer=()=>({state:'host',result})
      await run.onclick()
      a.equal(field('identify').hidden,result==='selection-needed')
      a.ok(!field('paste').hidden&&!state.canSave&&!state.writes)
    }
    a.deepEqual(state.calls,[['/check-host',{}],['/check-host',{}]])
  }
})

test('hiding and reopening a pending server check cannot offer a stale Python check',async()=>{
  const pageEvents={}
  const {field,state,document}=await open({blocks:[],pageEvents})
  const pending=deferred()
  state.answer=()=>pending.promise
  const task=field('check-host').onclick()
  document.hidden=true
  pageEvents.visibilitychange()
  document.hidden=false
  pending.resolve({state:'host',result:'selection-needed'})
  await task
  a.equal(field('host-report').textContent,'')
  a.ok(field('check-bluez').disabled&&field('bluez-check').hidden&&field('identify').hidden)
  a.ok(!field('check-host').disabled)
  a.deepEqual(state.calls,[['/check-host',{}]])
})

test('server checks need an explicit click before linking in full UI X and never transmit a draft',async()=>{
  for(const opts of [{blocks:[saved]},{practice:true},{restricted:true},{request:false}]){
    const {field,state}=await open({blocks:[],...opts})
    a.equal(field('check-host').onclick,undefined)
    a.equal(state.calls.length,0)
  }
  const {field,state,panel}=await open({blocks:[]})
  const before=panel.encode(),run=field('check-host')
  a.equal(state.calls.length,0)
  a.equal(field('host-check').hidden,false)
  for(const [result,expected] of [
    ['check-discovery',/passed the local check.*range/i],['one-adapter-needed',/hci0/],
    ['selection-needed',/BlueZ/],['radio-unavailable',/Bluetooth LE/],
    ['worker-unavailable',/socket/],['account',/ordinary account/],
    ['platform',/Linux/],['inspect-unavailable',/inspect/]
  ]){
    state.answer=()=>({state:'host',result})
    await run.onclick()
    a.match(field('host-report').textContent,expected)
    a.deepEqual(state.calls.at(-1),['/check-host',{}])
    a.equal(field('result').value,'')
    a.ok(!field('enabled').checked&&field('apply').disabled&&!state.canSave)
  }
  a.equal(state.calls.length,8)
  a.equal(state.reads,1)
  a.equal(state.writes,0)
  a.equal(panel.encode(),before)
})

test('server check drops late replies, avoids duplicate starts and never enables Save',async()=>{
  for(const change of ['paste','remount','timeout','wake','host']){
    const {field,window,state,advance}=await open({blocks:[]}),waiting=deferred()
    const button=field('check-host'),report=field('host-report')
    state.answer=()=>waiting.promise
    const work=button.onclick()
    a.ok(button.disabled)
    await button.onclick()
    await field('apply').onclick()
    if(change==='paste'){
      field('result').value='private text'
      field('fields').oninput()
      a.equal(field('host-check').hidden,true)
      field('result').value=''
      field('fields').oninput()
    }
    if(change==='remount')field('planner').gardenPlanner={}
    if(change==='host')window.homebridge={}
    if(change==='timeout'||change==='wake')await advance(10001,change==='wake')
    waiting.resolve({state:'host',result:'check-discovery'})
    await work
    a.doesNotMatch(report.textContent,/passed the local check/i)
    if(change==='timeout'||change==='wake')a.match(report.textContent,/10 seconds/)
    if(change==='paste')a.equal(report.textContent,'')
    a.deepEqual(state.calls,[['/check-host',{}]])
    a.equal(state.writes,0)
    a.equal(state.canSave,false)
  }
})

test('the server check returns only trusted copy and keeps the terminal fallback available',async()=>{
  const {field,state}=await open({blocks:[{platform:'GalconGarden',name:'Draft',enabled:false}]})
  for(const bad of [null,'secret',{state:'host',result:'secret'},{state:'host',result:'__proto__'},
    {state:'host',result:['check-discovery']},{state:'host',result:'check-discovery',identifier:'secret'},
    {state:'host',result:'constructor'},{state:'estimate',line:'secret'},
    {state:'busy'},{state:'unsupported'},new Error('secret')]){
    state.answer=()=>{if(bad instanceof Error)throw bad;return bad}
    await field('check-host').onclick()
    const message=field('host-report').textContent
    a.match(message,/terminal|ordinary|busy/i)
    a.doesNotMatch(message,/secret|passed the local check|function|object/i)
    a.ok(!field('check-host').disabled)
  }
  a.equal(state.writes,0)
})

test('only a saved, enabled, single status-only timer can offer a Weekly read',async()=>{
  for(const options of [{practice:true},{request:false},{restricted:true},{blocks:[]},{blocks:[saved,saved]},
    ...[{enabled:false},{enableControl:true},{enableControl:undefined},{addressType:'other'},
      {address:undefined},{disabled:true},{_bridge:{disabled:true}},{accessory:''},
      {name:undefined},{name:' '},{name:'a'.repeat(49)},{name:'a\nb'},
      {platform:undefined}].map(change=>({blocks:[{...saved,...change}]}))]){
    const {offered,state}=await open(options)
    a.equal(offered(),false)
    a.equal(state.calls.length,0)
  }
  const {offered,field,read,state,$}=await open()
  a.equal(offered(),true)
  a.match($('estimateMessage').inserted,/Linux.*Homebridge UI X.*idle.*disconnected.*one Bluetooth connection.*cached status shows idle.*twice.*No status write/)
  for(const id of ['control','enabled']){
    field(id).checked=id==='control'
    field('fields').oninput({type:'input',target:field(id)})
    a.equal(offered(),false)
    await read()
    field(id).checked=id==='enabled'
    field('fields').oninput({type:'input',target:field(id)})
    a.equal(offered(),true)
  }
  a.equal(state.calls.length,0)
})

test('one explicit request opens a validated review and only acknowledgment can replace the draft',async()=>{
  const {$,state,panel,read}=await open()
  $('estimateText').value=pasted
  $('estimateText').oninput()
  const before=panel.encode()
  a.equal(state.reads,1)
  a.equal(state.calls.length,0)
  await read()
  a.deepEqual(state.calls,[['/weekly',{address:saved.address.toUpperCase(),addressType:saved.addressType}]])
  a.equal(state.reads,3)
  a.equal($('estimateReview').hidden,false)
  a.match($('estimateWhen').textContent,/Start 4 at 06:37 · UTC/)
  a.match($('estimateDays').textContent,/Mon, Wed, Fri · 24 min/)
  a.equal($('confirmEstimate').checked,false)
  a.equal($('useEstimate').disabled,true)
  a.equal(panel.encode(),before)
  $('confirmEstimate').checked=true
  $('confirmEstimate').oninput()
  await $('useEstimate').onclick()
  a.equal(state.reads,4)
  a.deepEqual(state.calls.slice(1),[['/confirm-weekly',{reviewId:estimate.reviewId}]])
  a.deepEqual(JSON.parse(panel.encode()).plan.starts,[null,null,null,'06:37'])
  a.equal($('estimateText').value,pasted)
  $('reviewEstimate').onclick()
  a.match($('estimateWhen').textContent,/02:00/)
  a.equal(state.canSave,false)
  a.equal(state.writes,0)
})

function acknowledge($){
  $('confirmEstimate').checked=true
  $('confirmEstimate').oninput()
}

test('a cached modal cannot use a Weekly estimate after the saved timer changes',async t=>{
  const fs=require('node:fs'),{join}=require('node:path')
  const {reader}=require('../homebridge-ui/weekly')
  const root=fs.mkdtempSync(join(require('node:os').tmpdir(),'garden-preview-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const file=join(root,'config.json')
  const write=block=>fs.writeFileSync(file,JSON.stringify({platforms:[block]}),{mode:0o600})
  for(const change of ['other','disabled','manual','replaced','unchanged']){
    write(saved)
    let probes=0
    const server=reader(file,{allowed:()=>true,probe:async()=>{probes++;return line}})
    const {host,state,panel,read,$,field}=await open()
    const before=panel.encode(),paths=[]
    // The host keeps returning the original block while config.json changes.
    host.request=async(path,body)=>{
      paths.push(path)
      const data=structuredClone(body)
      return path==='/weekly'?server.read(data):server.confirmWeekly(data)
    }
    await read()
    a.equal($('estimateReview').hidden,false)
    acknowledge($)
    if(change==='other')write({...saved,address:Array(6).fill('C3').join(':')})
    if(change==='disabled')write({...saved,enabled:false})
    if(change==='manual')write({...saved,enableControl:true})
    if(change==='replaced'){fs.renameSync(file,file+'.old');write(saved)}
    await $('useEstimate').onclick()
    if(change==='unchanged')a.equal(JSON.parse(panel.encode()).minutes,24)
    else {
      a.equal(panel.encode(),before,change)
      a.match($('estimateMessage').textContent,/settings changed/i)
      field('name').value='Garden'
      field('fields').oninput({target:field('name'),type:'input'})
      await field('apply').onclick()
      a.equal(state.writes,0,change)
      a.ok(field('apply').disabled&&!state.canSave)
      a.match(field('intro').textContent,/close without saving/i)
    }
    a.equal($('estimateReview').hidden,true)
    a.deepEqual(paths,['/weekly','/confirm-weekly'])
    a.equal(probes,1)
    a.equal(state.writes,0)
    server.close()
  }
})

test('a missing or malformed review confirmation cannot authorize Apply or import',async()=>{
  for(const reply of [undefined,{state:'current',extra:'private'},{state:'configuration'},new Error('private')]){
    const {state,field,panel,read,$}=await open()
    const before=panel.encode()
    await read()
    acknowledge($)
    state.confirm=()=>{if(reply instanceof Error)throw reply;return reply}
    await $('useEstimate').onclick()
    a.equal(panel.encode(),before)
    a.match($('estimateMessage').textContent,/close without saving/i)
    a.doesNotMatch(field('message').textContent,/private/)
    a.ok(field('apply').disabled&&!state.canSave)
    a.equal(state.writes,0)
  }
})

test('the file check shares the ten second budget and cannot replace subsequent edits',async()=>{
  for(const change of ['time','draft']){
    const {state,field,panel,read,$,advance,host}=await open()
    await read()
    acknowledge($)
    const gate=deferred(),modal=deferred()
    host.getPluginConfig=()=>modal.promise
    state.confirm=()=>gate.promise
    const pending=$('useEstimate').onclick()
    await advance(9000)
    modal.resolve([saved])
    await settle()
    a.deepEqual(state.calls[1],['/confirm-weekly',{reviewId:estimate.reviewId}])
    a.ok(field('apply').disabled)
    if(change==='time')await advance(1000)
    else {$('planMinutes').value='19';$('planMinutes').oninput()}
    const expected=panel.encode()
    gate.resolve({state:'current'})
    await pending
    if(change==='time'){
      a.match($('estimateMessage').textContent,/10 seconds/)
      a.ok(field('apply').disabled)
    }
    a.equal(panel.encode(),expected)
    a.equal(state.writes,0)
    a.equal(state.canSave,false)
  }
})

test('accepting a timer estimate rejects a removed, changed or unreadable saved binding',async()=>{
  for(const change of [
    v=>{v.state.blocks=[]},
    v=>{v.state.blocks[0].enabled=false},
    v=>{v.state.blocks[0].enableControl=true},
    v=>{v.state.blocks[0].address=Array(6).fill('C3').join(':')},
    v=>{v.state.blocks[0].platform=undefined},
    v=>{v.host.getPluginConfig=async()=>{throw Error('PRIVATE')}}
  ]){
    const v=await open(),before=v.panel.encode()
    await v.read()
    acknowledge(v.$)
    change(v)
    await v.$('useEstimate').onclick()
    a.equal(v.panel.encode(),before)
    a.equal(v.$('estimateReview').hidden,true)
    a.match(v.$('estimateMessage').textContent,/settings changed/i)
    a.doesNotMatch(v.$('estimateMessage').textContent,/PRIVATE/)
    a.equal(v.field('apply').disabled,false)
    a.equal(v.state.calls.length,1)
    a.equal(v.state.writes,0)
  }
})

test('acceptance guards Apply, another read and duplicate clicks until settings return',async()=>{
  const {host,state,panel,field,$,read}=await open(),wait=deferred()
  await read()
  acknowledge($)
  const before=panel.encode()
  let checks=0
  host.getPluginConfig=()=>{checks++;return wait.promise}
  const job=$('useEstimate').onclick()
  a.equal(field('apply').disabled,true)
  a.equal($('useEstimate').disabled,true)
  a.equal($('readWeekly').disabled,true)
  await $('useEstimate').onclick()
  await read()
  await field('apply').onclick()
  a.equal(checks,1)
  a.equal(panel.encode(),before)
  a.equal(state.calls.length,1)
  a.equal(state.writes,0)
  wait.resolve([saved])
  await job
  a.equal(JSON.parse(panel.encode()).minutes,24)
  a.equal(field('apply').disabled,false)
  a.equal($('readWeekly').disabled,false)
  a.equal(state.canSave,false)
})

test('acceptance rechecks the review, local controls and mounted host after the wait',async()=>{
  for(const change of [
    v=>{v.window.homebridge={}},
    v=>{v.field('planner').gardenPlanner={}},
    v=>{v.field('control').checked=true;v.field('fields').oninput({type:'input',target:v.field('control')})},
    v=>{v.field('enabled').checked=false;v.field('fields').oninput()},
    v=>{v.field('name').value='Other';v.field('fields').oninput();v.field('name').value='Garden'},
    v=>{v.$('confirmEstimate').checked=false;v.$('confirmEstimate').oninput()},
    v=>{v.$('estimateText').value=pasted},
    v=>{v.$('planMinutes').value='17'},
    v=>{v.$('day1').onclick()},
    v=>{v.$('estimateText').isConnected=false},
    async v=>{const f=v.$('draftFile');f.files=[{size:1,text:async()=>'{'}];await f.onchange({currentTarget:f})}
  ]){
    const v=await open(),wait=deferred()
    await v.read()
    acknowledge(v.$)
    v.host.getPluginConfig=()=>wait.promise
    const job=v.$('useEstimate').onclick()
    await change(v)
    const after=v.$('planMinutes').value
    wait.resolve([saved])
    await job
    a.equal(v.$('planMinutes').value,after,String(change))
    a.notEqual(after,'24')
    a.equal(v.$('estimateReview').hidden,true)
    a.equal(v.state.calls.length,1)
    a.equal(v.state.writes,0)
  }
})

test('a newer pasted estimate stays local and wins over delayed confirmation',async()=>{
  const {$,host,panel,state,read}=await open(),wait=deferred()
  await read()
  acknowledge($)
  let checks=0
  host.getPluginConfig=()=>{checks++;return wait.promise}
  const job=$('useEstimate').onclick()
  $('estimateText').value=pasted
  $('estimateText').oninput()
  $('reviewEstimate').onclick()
  acknowledge($)
  await $('useEstimate').onclick()
  a.equal(checks,1)
  a.equal(JSON.parse(panel.encode()).plan.starts[3],'02:00')
  wait.resolve([])
  await job
  a.equal(JSON.parse(panel.encode()).plan.starts[3],'02:00')
  a.match($('estimateMessage').textContent,/No settings saved/)
  a.equal(state.calls.length,1)
  a.equal(state.writes,0)
})

test('the settings check expires after ten seconds including browser sleep',async()=>{
  for(const sleep of [false,true]){
    const {$,panel,host,advance,state,field,read}=await open(),wait=deferred()
    const before=panel.encode()
    await read()
    acknowledge($)
    host.getPluginConfig=()=>wait.promise
    const job=$('useEstimate').onclick()
    await advance(9999,sleep)
    a.equal(field('apply').disabled,true)
    await advance(1,sleep)
    if(sleep)wait.resolve([saved])
    await job
    wait.resolve([saved])
    await settle()
    a.match($('estimateMessage').textContent,/10 seconds/)
    a.equal($('estimateReview').hidden,true)
    a.equal($('readWeekly').disabled,false)
    a.equal(field('apply').disabled,false)
    a.equal(panel.encode(),before)
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
  }
})

test('unavailable, malformed and rejected replies never show unchecked host text',async()=>{
  const {$,state,read}=await open()
  const privateText='PRIVATE'
  for(const [answer,expected] of [
    [{state:'busy'},/busy/i],[{state:'unsupported'},/unavailable/i],
    [{state:'configuration'},/reopen/i],[{state:'unavailable'},/no weekly/i],
    [{...estimate,line:privateText},/complete Garden Weekly/],
    [{state:'estimate',line},/no weekly/i],[{...estimate,reviewId:'PRIVATE'},/no weekly/i],
    [{...estimate,extra:privateText},/no weekly/i],[{state:'__proto__'},/no weekly/i],
    [null,/no weekly/i],[()=>{throw Error(privateText)},/no weekly/i]
  ]){
    state.answer=typeof answer==='function'?answer:()=>answer
    await read()
    a.match($('estimateMessage').textContent,expected)
    a.doesNotMatch($('estimateMessage').textContent,/PRIVATE/)
    a.equal($('estimateReview').hidden,true)
    a.equal($('estimateText').value,'')
    a.equal($('readWeekly').disabled,false)
  }
})

test('the preflight and postflight both require the original configuration',async()=>{
  for(const after of [false,true]){
    const {$,read,state}=await open()
    const change=()=>{state.blocks[0].enableControl=true;return estimate}
    if(after)state.answer=change
    else change()
    await read()
    a.equal(state.calls.length,Number(after))
    a.match($('estimateMessage').textContent,/settings changed/i)
    a.equal($('estimateReview').hidden,true)
    a.equal(state.writes,0)
  }
})

test('duplicate clicks, Apply and local changes during preflight cannot send a read',async()=>{
  const {host,state,field,$,read}=await open(),wait=deferred()
  host.getPluginConfig=()=>wait.promise
  const job=read()
  a.equal($('readWeekly').disabled,true)
  a.equal(field('apply').disabled,true)
  await read()
  await field('apply').onclick()
  field('name').value='Changed'
  field('fields').oninput()
  wait.resolve([saved])
  await job
  a.equal(state.calls.length+state.writes,0)
  a.match($('estimateMessage').textContent,/settings changed/i)
  a.equal(field('apply').disabled,false)
})

test('edits, a replacement host or panel, and a new file supersede an outstanding result',async()=>{
  for(const change of [
    v=>{v.window.homebridge={}},v=>{v.document.getElementById=()=>null},
    v=>{v.field('planner').gardenPlanner={}},v=>{v.field('control').checked=true;v.field('fields').oninput({type:'input',target:v.field('control')})},
    v=>{v.$('planZone').value='Europe/Berlin'},v=>{v.$('day1').onclick()},
    v=>{v.$('estimateText').value=pasted;v.$('estimateText').oninput()},
    async v=>{const f=v.$('draftFile');f.files=[{size:1,text:async()=>'{'}];await f.onchange({currentTarget:f})}
  ]){
    const v=await open(),wait=deferred()
    v.state.answer=()=>wait.promise
    const job=v.read()
    await settle()
    await change(v)
    wait.resolve(estimate)
    await job
    a.equal(v.$('estimateReview').hidden,true,String(change))
    a.equal(v.state.calls.length,1)
    a.equal(v.state.writes,0)
  }
})

test('a pending draft or forecast blocks a read, and a pasted review wins over a late reply',async()=>{
  for(const id of ['draftFile','forecastFile']){
    const {$,state,read}=await open(),wait=deferred()
    $('rainOpt').checked=true
    $('rainOpt').oninput()
    const f=$(id)
    f.files=[{size:1,text:()=>wait.promise}]
    const job=f.onchange({currentTarget:f})
    await read()
    a.match($('estimateMessage').textContent,/Wait for the file/)
    a.equal(state.calls.length,0)
    wait.resolve('{')
    await job
  }
  const {$,read,state}=await open(),wait=deferred()
  state.answer=()=>wait.promise
  const job=read()
  await settle()
  $('estimateText').value=pasted
  $('estimateText').oninput()
  $('reviewEstimate').onclick()
  wait.resolve(estimate)
  await job
  a.match($('estimateWhen').textContent,/02:00/)
})

test('one 55 second budget covers preflight, request, readback and sleep',async()=>{
  for(const sleep of [true,false]){
    const {$,advance,read,state,host}=await open(),first=deferred(),last=deferred()
    let preflight=true
    host.getPluginConfig=()=>{if(preflight){preflight=false;return first.promise}return last.promise}
    const job=read()
    await advance(2000)
    first.resolve([saved])
    await advance(0)
    a.equal(state.calls.length,1)
    await advance(52999,sleep)
    a.equal($('readWeekly').disabled,true)
    await advance(1,sleep)
    if(sleep)last.resolve([saved])
    await job
    a.match($('estimateMessage').textContent,/55 seconds/)
    last.resolve([saved])
    await settle()
    a.equal($('estimateReview').hidden,true)
    a.equal($('readWeekly').disabled,false)
    a.equal(state.canSave,false)
  }
})

function checkDays({$},approved=true){
  $('confirmCycleDays').checked=approved
  $('confirmCycleDays').oninput()
  return $('readCycleDays').onclick()
}

for(const cyclic of [false,true]){
  const action=cyclic?'refreshCycleDays':'refreshWeekly'
  const passive=cyclic?'readCycleDays':'readWeekly'
  const route=cyclic?'cycle-days-status':'weekly-status'
  const answer=cyclic?{state:'interval',days:4}:estimate
  const review=cyclic?'cycleReadResult':'estimateReview'
  const confirm=$=>{
    if(!cyclic)return
    $('confirmCycleDays').checked=true
    $('confirmCycleDays').oninput()
  }
  test(action+' requires a separate click, preserves the preview and never changes the passive button',async()=>{
    for(const opts of [{practice:true},{restricted:true},{request:false},{blocks:[]},
      {blocks:[{...saved,enableControl:true}]},{blocks:[{...saved,enabled:false}]}]){
      const {$,state}=await open(opts)
      a.equal($(action).onclick,undefined)
      a.deepEqual(state.calls,[])
    }
    const {$,state,panel,field}=await open()
    if(cyclic)$('cyclicMode').onclick()
    const before=panel.encode()
    confirm($)
    await $(action).onclick()
    a.deepEqual(state.calls,[])
    $(action+'Option').open=true
    if(cyclic){
      $('confirmCycleDays').checked=false
      $('confirmCycleDays').oninput()
      $('confirmCycleDays').checked=true // a restored checkmark is insufficient
      await $(action).onclick()
      a.deepEqual(state.calls,[])
      confirm($)
    }
    const delay=deferred()
    state.answer=()=>delay.promise
    const pending=$(action).onclick()
    await settle()
    a.ok($(passive).disabled&&$(action).disabled&&field('apply').disabled)
    await $(passive).onclick()
    await $(action).onclick()
    delay.resolve(answer)
    await pending
    const peer={address:saved.address.toUpperCase(),addressType:saved.addressType}
    a.deepEqual(state.calls,[['/'+route,{...peer,confirm:route}]])
    a.equal($(review).hidden,false)
    a.equal(panel.encode(),before)
    if(cyclic){
      a.ok($('confirmCycleDays').checked===false&&$(action).disabled)
      a.match($('cycleReadValue').textContent,/4 days · Draft 3 days/)
    }else{
      a.ok(!$('confirmEstimate').checked&&$('useEstimate').disabled)
      a.match($('estimateWhen').textContent,/Start 4 at 06:37/)
    }
    confirm($)
    await $(passive).onclick({type:'click'})
    a.deepEqual(state.calls[1],[cyclic?'/cycle-days':'/weekly',peer])
    a.equal(state.writes,0)
  })
  test(action+' never retries an invalid reply or displays a result after a binding change',async()=>{
    const {$,state,panel}=await open()
    if(cyclic)$('cyclicMode').onclick()
    $(action+'Option').open=true
    const before=panel.encode()
    for(const bad of [{state:'busy'},null,{...answer,debug:'private'},cyclic?estimate:{state:'interval',days:3},
      {state:'configuration'},{state:'unsupported'},{state:'unavailable'}]){
      confirm($)
      state.answer=()=>bad
      const count=state.calls.length
      await $(action).onclick()
      a.equal(state.calls.length,count+1)
      a.equal(state.calls[count][0],'/'+route)
      a.ok($(review).hidden)
      a.doesNotMatch($(cyclic?'cycleReadMessage':'estimateMessage').textContent,/private/)
    }
    state.answer=()=>{state.blocks[0].enableControl=true;return answer}
    confirm($)
    await $(action).onclick()
    a.ok($(review).hidden)
    a.equal(panel.encode(),before)
    a.equal(state.writes,0)
  })
}

test('the interval check is an explicit, one-use action on a status-only link in Days mode',async()=>{
  for(const opts of [{practice:true},{restricted:true},{request:false},{blocks:[]},
    {blocks:[{...saved,enableControl:true}]},{blocks:[{...saved,enabled:false}]}]){
    const {$,state}=await open(opts)
    $('cyclicMode').onclick()
    a.equal($('readCycleDays').onclick,undefined)
    a.equal(state.calls.length,0)
  }
  const ui=await open(),{$,panel,state}=ui
  state.answer=()=>({state:'interval',days:3})
  $('cyclicMode').onclick()
  a.match($('cycleNote').inserted,/Galcon BT.*Cyclic.*Days/)
  a.ok($('readCycleDays').disabled)
  await checkDays(ui,false)
  $('unit').value='hours'
  $('unit').oninput()
  await checkDays(ui)
  $('unit').value='days'
  $('unit').oninput()
  $('interval').value='5'
  $('interval').oninput()
  await checkDays(ui)
  a.equal(state.calls.length,0)
  for(const [before,days] of [[3,3],[6,4],[4,6]]){
    state.answer=()=>({state:'interval',days})
    $('interval').value=String(before)
    $('interval').oninput()
    const draft=panel.encode()
    await checkDays(ui)
    a.equal(panel.encode(),draft)
    a.equal($('cycleReadTitle').textContent,before===days?'Day count matches':'Day counts differ')
    a.equal($('cycleReadValue').textContent,'Timer estimate '+days+' days · Draft '+before+' days')
    a.equal($('cycleReadResult').hidden,false)
    a.ok(!$('confirmCycleDays').checked&&$('readCycleDays').disabled)
    await $('readCycleDays').onclick()
  }
  a.deepEqual(state.calls,Array.from({length:3},()=>['/cycle-days',{address:saved.address.toUpperCase(),addressType:saved.addressType}]))
  a.equal(state.writes,0)
  $('weeklyMode').onclick()
  a.ok($('cycleReadResult').hidden)
})

const rainyCycle={version:1,mode:'cyclic',zone:'UTC',minutes:10,
  plan:{first:'2026-12-29',at:'00:30',every:3,unit:'days'},
  rain:{enabled:true,chance:60,minimum:2}}
test('stored plans require a weather choice even when saved with rain off, with examples available inline',async()=>{
  for(const enabled of [true,false])for(const restricted of [true,false]){
    const draft={...rainyCycle,rain:{...rainyCycle.rain,enabled}}
    const programDraft=JSON.stringify(draft)
    const {$,panel,state}=await open({blocks:[{...saved,programDraft}],restricted})
    a.deepEqual(JSON.parse(panel.encode()),draft)
    if(!enabled){
      $('rainOpt').checked=true
      $('rainOpt').oninput()
    }
    if(!restricted){
      a.match($('forecastMessage').textContent,/Open forecast.*Use sample/)
      a.match($('occurrences').innerHTML,/Review/)
      a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
      $('useSample').onclick()
    }
    a.match($('occurrences').innerHTML,/Threshold met.*Sample weather/)
    a.equal(state.writes,0)
    a.deepEqual(state.calls,[])
  }
})
async function wetForecast($,wetHourEnd=6,wait,received=Date.UTC(2027,0,1)){
  const {payload}=Rain.example(received,'dry')
  const time=Array.from({length:48},(_,i)=>received/1000+3600*(i+1))
  payload.hourly={time,rain:time.map((_,i)=>i+1===wetHourEnd?4:0),showers:time.map(()=>0),
    precipitation_probability:time.map((_,i)=>i+1===wetHourEnd?75:10)}
  const text=Rain.encodeForecast({received,payload})
  $('forecastFile').files=[{size:Buffer.byteLength(text),text:async()=>{if(wait)await wait.promise;return text}}]
  await $('forecastFile').onchange()
}

const friday={...rainyCycle,mode:'weekly',plan:{days:[5],starts:['00:30',null,null,null]}}
const fridayLine=at=>'Garden Weekly estimate | Fri | Start 1 | '+at+' | 10 min'

const forecastStart=Date.UTC(2027,0,1)
async function hourlyFile($,received=forecastStart,hours=48){
  const {payload}=Rain.example(received,'dry')
  const time=Array.from({length:hours},(_,i)=>received/1000+3600*(i+1))
  // The first 9 mm fall in a partial hour. The second full hour misses
  // the chance threshold. Only the first and last full hours count.
  payload.hourly={time,rain:time.map((_,i)=>[9,1.2,7][i]??0),
    showers:time.map((_,i)=>i===1?0.8:i===12?0.3:0),
    precipitation_probability:time.map((_,i)=>[99,60,59][i]??(i===12?90:10))}
  const text=Rain.encodeForecast({received,payload})
  $('forecastFile').files=[{size:text.length,text:async()=>text}]
  await $('forecastFile').onchange()
  return text
}
function noHours($){
  a.equal($('rainBreakdown').hidden,true)
  a.equal($('rainBreakdown').open,false)
  for(const id of ['rainHours','rainStart','rainRule','rainCaption'])a.equal($(id).innerHTML,'')
}
test('imported rain by start agrees with Rain Check for Weekly and Cyclic, including threshold and partial hours',async()=>{
  const Window=require('../demo/rain-window')(require('../demo/planner'),require('../demo/draft'),Rain)
  for(const draft of [{...friday,plan:{days:[5],starts:['01:30','00:30',null,'03:00']}},
    {...rainyCycle,plan:{first:'2027-01-01',at:'00:30',every:1,unit:'hours'}}]){
    const {$,panel,state}=await open({practice:true})
    panel.load(JSON.stringify(draft))
    const original=panel.encode(),text=await hourlyFile($)
    const report=Window.report(draft,forecastStart,text)
    const box=$('rainBreakdown'),picker=$('rainStart')
    a.equal(box.hidden,false)
    a.equal(box.open,false)
    a.equal((picker.innerHTML.match(/<option /g)||[]).length,3)
    if(draft.mode==='weekly')a.match(picker.innerHTML,/Start 2.*Start 1.*Start 4/)
    box.open=true
    box.ontoggle()
    a.match($('rainRule').textContent,/2\.3 mm.*2 mm.*60%/)
    a.match($('rainCaption').textContent,/00:30.*UTC.*Open-Meteo/)
    for(const row of report){
      picker.value=String(row.utc)
      picker.onchange()
      const lines=$('rainHours').innerHTML.match(/<tr[^>]*>.*?<\/tr>/g)
      a.equal(lines.length,12)
      for(const [h,{from,mm,chance}] of row.bars.entries()){
        const cells=Array.from(lines[h].matchAll(/<td>(.*?)<\/td>/g),match=>match[1])
        a.ok(lines[h].includes(new Date(from).toISOString().slice(11,16)))
        a.deepEqual(cells,[String(mm),chance+'%',!mm?'Dry':chance>=60?'Yes':'No'])
      }
      a.ok($('rainRule').textContent.includes(row.mm+' mm'))
      a.equal(/Recheck/.test($('rainRule').textContent),!!row.refreshBeforeStart)
      a.equal(box.open,true)
      a.equal(panel.encode(),original)
    }
    picker.value=String(report[0].utc)
    picker.onchange()
    $('chance').value='80%'
    $('chance').oninput()
    a.match($('rainRule').textContent,/0\.3 mm.*80%/)
    a.match($('rainHours').innerHTML,/<td>2<\/td><td>60%<\/td><td>No<\/td>/)
    a.deepEqual(state.calls,[])
    a.equal(state.writes,0)
  }
})

test('an open forecast follows an absolute start, then closes when that start passes or the draft changes',async()=>{
  const {$,panel,advance}=await open()
  panel.load(JSON.stringify({...friday,plan:{days:[5],starts:['01:20','00:10','00:30',null]}}))
  await hourlyFile($)
  const box=$('rainBreakdown'),picker=$('rainStart')
  box.open=true
  picker.value=String(forecastStart+30*60000)
  picker.onchange()
  await advance(10*60000)
  a.equal(box.open,true)
  a.match($('rainCaption').textContent,/00:30/)
  await advance(20*60000)
  a.equal(box.open,false)
  a.doesNotMatch(picker.innerHTML,/00:30/)
  a.match($('rainCaption').textContent,/01:20/)
  box.open=true
  $('planTime').value='01:40'
  $('planTime').oninput()
  a.equal(box.open,false)
  a.match($('rainCaption').textContent,/01:40/)
  $('planTime').value=''
  $('planTime').oninput()
  noHours($)
})

test('offset labels distinguish repeated hours, skipped hours and quarter-hour time zones',async()=>{
  for(const [zone,start,at,pattern] of [
    ['America/New_York','2027-11-07T04:00Z','00:30',/01:00 GMT-4.*01:00 GMT-5/],
    ['America/New_York','2027-03-14T06:00Z','01:30',/03:00 GMT-4.*04:00 GMT-4/],
    ['Asia\/Kathmandu','2027-01-01T00:00Z','06:00',/06:45 GMT\+5:45/]
  ]){
    const {$,panel,advance}=await open()
    const now=Date.parse(start)
    await advance(now-forecastStart)
    panel.load(JSON.stringify({...friday,zone,plan:{days:[new Date(now).getUTCDay()],starts:[at,null,null,null]}}))
    await hourlyFile($,now)
    a.match($('rainHours').innerHTML,pattern)
    a.ok($('rainCaption').textContent.includes(zone))
    a.equal(/Clock change/.test($('rainRule').textContent),zone==='America/New_York')
  }
})

test('no hourly details survive a failed or pending import, disabled or sample advice, incomplete coverage, conflicts or a bad clock',async()=>{
  for(const reason of ['forecast','draft','race','disabled','sample','coverage','conflict','clock','expiry','scenario']){
    const {$,panel,advance}=await open()
    panel.load(JSON.stringify(friday))
    await hourlyFile($)
    a.equal($('rainBreakdown').hidden,false)
    $('rainBreakdown').open=true
    if(['forecast','draft','race'].includes(reason)){
      const gate=deferred(),older=reason==='race'?wetForecast($,6,gate):null
      const file=$(reason==='forecast'?'forecastFile':'draftFile')
      file.files=[{size:2,text:async()=>{await gate.promise;return '{}'}}]
      const load=file.onchange({currentTarget:file})
      noHours($)
      gate.resolve()
      await Promise.all([older,load])
      await advance(60000)
    }
    if(reason==='disabled'){$('rainOpt').checked=false;$('rainOpt').oninput()}
    if(reason==='sample')$('useSample').onclick()
    if(reason==='coverage')await hourlyFile($,forecastStart,12)
    if(reason==='conflict'){$('estimateText').value=fridayLine('01:30');$('reviewEstimate').onclick()}
    if(reason==='clock'){await advance(3000,true);$('rainBreakdown').ontoggle()}
    if(reason==='expiry')await advance(Rain.maxAge+1)
    if(reason==='scenario'){$('planScenario').value='busy';$('planScenario').oninput()}
    noHours($)
  }
  const {hasButton,$}=await open({restricted:true})
  $('rainOpt').checked=true
  $('rainOpt').oninput()
  a.equal(hasButton('openForecast'),false)
  a.equal($('rainBreakdown').ontoggle,undefined)
})

async function forecastEditor(draft,options={}){
  const ui=await open({blocks:[{...saved,programDraft:JSON.stringify(draft)}],...options})
  const {$}=ui
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  await wetForecast($)
  a.match($('occurrences').innerHTML,/Threshold met/)
  a.match($('pauseRain').textContent,/1 at threshold/)
  return ui
}
function heldAdvice($){
  noHours($)
  a.match($('occurrences').innerHTML,/Review/)
  a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
  a.match($('forecastMessage').textContent,/reopen Plugin Config/i)
  a.match($('pauseNote').textContent,/reopen Plugin Config/i)
  a.equal($('pauseSummary').textContent,'Review the timing')
  for(const id of ['pauseRain','pauseNext','pauseTiming','pauseWhen'])a.equal($(id).textContent,'')
  a.equal($('pauseDays').children.length,0)
}

// Drive the real settings child’s reader and browser together. The modal
// keeps returning its opening block, even after another window saved a draft.
function diskReader(t,ui,options){
  const fs=require('node:fs'),{join}=require('node:path')
  const {reader}=require('../homebridge-ui/weekly')
  const root=fs.mkdtempSync(join(require('node:os').tmpdir(),'garden-draft-'))
  const file=join(root,'config.json')
  function replace(block){
    fs.writeFileSync(file+'.next',JSON.stringify({platforms:[block]}),{mode:0o600})
    fs.renameSync(file+'.next',file)
  }
  replace(ui.state.blocks[0])
  const server=reader(file,{allowed:()=>true,...options})
  t.after(()=>{server.close();fs.rmSync(root,{recursive:true,force:true})})
  ui.state.answer=()=>{
    const [path,body]=ui.state.calls.at(-1)
    return server[{'/weekly':'read','/cycle-days':'cycleDays','/time-idle':'timeIdle','/countdown':'countdown'}[path]](body)
  }
  return replace
}
test('a draft replaced before the first timer check holds rain advice and blocks stale Apply',async t=>{
  for(const mode of ['weekly','days','timing','countdown']){
    const draft=mode==='days'?rainyCycle:friday
    const ui=await forecastEditor(draft),{field,panel,$,state,read}=ui
    const before=panel.encode()
    let probes=0
    const replace=diskReader(t,ui,{probe:async()=>{probes++;return null}})
    replace({...state.blocks[0],programDraft:JSON.stringify({...draft,minutes:draft.minutes+1})})
    if(mode==='weekly')await read()
    else if(mode==='days')await checkDays(ui)
    else{
      field(mode==='timing'?'placement':'snapshot').open=true
      await field(mode==='timing'?'time-idle':'read-countdown').onclick()
    }
    a.equal(state.calls.length,1,mode)
    a.equal(probes,0,mode)
    heldAdvice($)
    a.equal(panel.encode(),before)
    a.match(field('intro').textContent,/close without saving/i)
    a.ok(field('apply').disabled&&!state.canSave)
    await field('apply').onclick()
    a.equal(state.writes,0)
  }
})

test('a server timeout holds advice even before the browser deadline and ignores a late result',async t=>{
  const ui=await forecastEditor(friday),{field,panel,$,state}=ui
  const before=panel.encode(),pending=deferred()
  let signal
  diskReader(t,ui,{limit:40,probe:(_peer,abort)=>{signal=abort;return pending.promise}})
  field('placement').open=true
  await field('time-idle').onclick()
  a.equal(signal?.aborted,true)
  pending.resolve(true)
  await settle()
  a.match(field('idle-report').textContent,/expired/i)
  heldAdvice($)
  a.equal(panel.encode(),before)
  a.equal(state.writes,0)
})

test('saved timer or program changes retire rain and pause advice for the whole editor visit',async()=>{
  for(const draft of [friday,rainyCycle])for(const change of ['timer','program','server','postflight','timeout','service-timeout']){
    const ui=await forecastEditor(draft),{$,state,field,panel,read,host,advance}=ui
    const before=panel.encode()
    state.answer=()=>draft===friday?{...estimate,line:fridayLine('00:30')}:{state:'interval',days:3}
    if(draft===friday)await read()
    else await checkDays(ui)
    a.match($('occurrences').innerHTML,/Threshold met/)
    if(change==='timer')state.blocks[0].address=Array(6).fill('C3').join(':')
    if(change==='program')state.blocks[0].programDraft=JSON.stringify({...draft,minutes:15})
    if(change==='server')state.answer=()=>({state:'configuration'})
    if(change==='postflight')state.answer=()=>{
      state.blocks[0].enabled=false
      return {state:'idle',elapsedMs:1800}
    }
    if(change==='timeout')host.getPluginConfig=()=>deferred().promise
    const pending=deferred()
    if(change==='service-timeout')state.answer=()=>pending.promise
    field('placement').open=true
    const job=change==='server'?read():field('time-idle').onclick()
    if(change==='timeout')await advance(55001)
    if(change==='service-timeout'){
      await settle()
      a.equal(state.calls.length,2)
      state.blocks[0].enabled=false
      await advance(55001)
      pending.resolve({state:'configuration'})
    }
    await job
    heldAdvice($)
    a.equal(panel.encode(),before)
    $('discardCheck').onclick()
    $('useSample').onclick()
    await advance(60000)
    heldAdvice($)
    panel.load(JSON.stringify(draft===friday?rainyCycle:friday))
    await wetForecast($)
    heldAdvice($)
    a.equal(state.calls.length,['server','postflight','service-timeout'].includes(change)?2:1)
    a.equal(state.writes,0)
  }
})

test('a failed timer check cannot hide a changed or unreadable host configuration',async()=>{
  for(const result of ['busy','unavailable','unsupported','malformed','rejected']){
    for(const mode of ['weekly','days','timing','countdown']){
      const ui=await forecastEditor(mode==='days'?rainyCycle:friday)
      const {$,state,field,host,panel}=ui
      const before=panel.encode()
      const timing=mode==='timing'
      field(timing?'placement':'snapshot').open=true
      state.answer=()=>{
        if(mode==='weekly')state.blocks[0].programDraft=JSON.stringify(rainyCycle)
        if(mode==='days')state.blocks[0].enableControl=true
        if(timing)state.blocks[0].enabled=false
        if(mode==='countdown')host.getPluginConfig=async()=>{throw Error('private')}
        if(result==='rejected')throw Error('private')
        return result==='malformed'?{state:'idle',elapsedMs:-1}:{state:result}
      }
      if(mode==='weekly')await ui.read()
      else if(mode==='days')await checkDays(ui)
      else await field(timing?'time-idle':'read-countdown').onclick()
      heldAdvice($)
      a.equal(panel.encode(),before)
      a.equal(state.calls.length,1)
      a.equal(state.writes,0)
    }
  }
})

test('a lost settings-service response cannot preserve old advice through a cached modal',async()=>{
  for(const reply of [null,{state:'busy',extra:'private'},()=>{throw Error('private')}]){
    const {$,state,read}=await forecastEditor(friday)
    state.answer=typeof reply==='function'?reply:()=>reply
    await read()
    heldAdvice($)
    a.doesNotMatch($('estimateMessage').textContent,/private/)
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
  }
})

test('an invalid Weekly line from the timer retires advice while invalid pasted text stays local',async()=>{
  const {$,state,read,panel}=await forecastEditor(friday)
  const before=panel.encode()
  $('estimateText').value='invalid'
  $('estimateText').oninput()
  $('reviewEstimate').onclick()
  a.match($('occurrences').innerHTML,/Threshold met/)
  a.ok($('estimateReview').hidden)
  a.equal(state.calls.length,0)
  state.answer=()=>({...estimate,line:'invalid'})
  await read()
  heldAdvice($)
  a.ok($('estimateReview').hidden)
  a.match($('estimateMessage').textContent,/complete Garden Weekly/)
  a.equal(panel.encode(),before)
  a.equal(state.calls.length,1)
  a.equal(state.writes,0)
})

test('a malformed timer reply cannot become a valid estimate during the host settings recheck',async()=>{
  const {$,state,read,host}=await forecastEditor(friday)
  const reply={},wait=deferred()
  state.answer=()=>{
    host.getPluginConfig=()=>wait.promise
    return reply
  }
  const pending=read()
  await settle()
  Object.assign(reply,{...estimate,line:fridayLine('00:30')})
  wait.resolve(state.blocks)
  await pending
  a.ok($('estimateReview').hidden)
  heldAdvice($)
  a.equal(state.calls.length,1)
  a.equal(state.writes,0)
})

test('a settings warning still retires advice after closing the timing panel, ordinary busy replies do not',async()=>{
  const {$,state,field}=await forecastEditor(friday)
  field('placement').open=true
  state.answer=()=>({state:'busy'})
  await field('time-idle').onclick()
  a.match(field('idle-report').textContent,/busy/i)
  a.match($('occurrences').innerHTML,/Threshold met/)
  const gate=deferred()
  state.answer=()=>gate.promise
  const job=field('time-idle').onclick()
  await settle()
  field('placement').open=false
  field('placement').ontoggle()
  gate.resolve({state:'configuration'})
  await job
  heldAdvice($)
  a.equal(field('idle-report').textContent,'')
  a.equal(state.calls.length,2)
  a.equal(state.writes,0)
})

test('collapsing a pending program check hides the result and retires stale rain and pause advice',async()=>{
  for(const draft of [friday,rainyCycle]){
    const {field,state,$}=await forecastEditor(draft)
    const gate=deferred()
    field('stored').open=true
    state.answer=()=>gate.promise
    const pending=field('read-program').onclick()
    await settle()
    field('stored').open=false
    field('stored').ontoggle()
    gate.resolve(draft===friday?
      {state:'program',pattern:'cyclic',days:4,delay:1,at:'08:00',minutes:15}:
      {state:'program',pattern:'weekly',line})
    await pending
    a.equal(field('stored-card').hidden,true)
    a.match($('differenceText').textContent,/closed before comparison/)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
    a.doesNotMatch($('pauseRain').textContent,/at threshold/)
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
  }
})

test('a late forecast cannot revive advice after a rejected binding check or affect another editor',async()=>{
  const stale=await forecastEditor(friday),{$,state,field}=stale
  const gate=deferred(),pending=wetForecast($,6,gate)
  state.blocks[0].enabled=false
  field('snapshot').open=true
  await field('read-countdown').onclick()
  const reopened=await forecastEditor(rainyCycle)
  const offline=await forecastEditor(friday,{practice:true})
  gate.resolve()
  await pending
  heldAdvice($)
  for(const ui of [reopened,offline]){
    await ui.advance(60000)
    a.match(ui.$('occurrences').innerHTML,/Threshold met/)
    a.match(ui.$('pauseRain').textContent,/1 at threshold/)
    a.deepEqual(ui.state.calls,[])
    a.equal(ui.state.writes,0)
  }
  a.deepEqual(state.calls,[])
})

test('Apply retires weather immediately across a stale tab, draft removal and an uncertain update',async()=>{
  for(const outcome of ['stale','remove','late']){
    const {$,state,host,field,advance}=await forecastEditor(friday)
    field('draftAction').value='clear'
    field('fields').oninput({type:'input',target:field('draftAction')})
    const gate=deferred()
    if(outcome==='stale')state.blocks[0].programDraft=JSON.stringify(rainyCycle)
    host.updatePluginConfig=async blocks=>{
      state.writes++
      if(outcome==='late')await gate.promise
      return JSON.parse(JSON.stringify(blocks))
    }
    const apply=field('apply').onclick()
    heldAdvice($)
    if(outcome==='late'){await settle();await advance(10001)}
    await apply
    gate.resolve()
    await advance(60000)
    heldAdvice($)
    a.equal(state.canSave,outcome==='remove')
    a.equal(state.writes,outcome==='stale'?0:1)
    a.deepEqual(state.calls,[])
  }
})
test('moving a matched start cannot turn a dry timer window into a Threshold met for a different hour',async()=>{
  const {$,panel,state,read}=await open()
  panel.load(JSON.stringify(friday))
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  // Rain from 13:00 to 14:00 counts at 01:30 but falls outside the
  // twelve complete hours following the timer's 00:30 start.
  await wetForecast($,14)
  state.answer=()=>({...estimate,line:fridayLine('00:30')})
  await read()
  a.match($('occurrences').innerHTML,/00:30.*0 mm counted/)
  a.match($('pauseRain').textContent,/1 below/)
  $('planTime').value='01:30'
  $('planTime').oninput()
  const held=()=>{
    a.match($('differenceText').textContent,/Timer estimate.*compare again/i)
    a.match($('occurrences').innerHTML,/01:30.*Review/)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
    a.match($('pauseNote').textContent,/Galcon BT/)
    a.equal($('pauseRain').textContent,'')
  }
  held()
  $('estimateText').value=fridayLine('01:30')
  $('reviewEstimate').onclick()
  held()
  a.equal(state.calls.length,1)
  state.answer=()=>({state:'unavailable'})
  await read()
  held()
  state.answer=()=>({...estimate,line:fridayLine('01:30')})
  await read()
  a.ok($('programDifference').hidden)
  a.match($('occurrences').innerHTML,/01:30.*Threshold met.*4 mm counted/)
  a.match($('pauseRain').textContent,/1 at threshold/)
  a.equal(JSON.parse(panel.encode()).plan.starts[0],'01:30')
  a.deepEqual(state.calls.map(call=>call[0]),['/weekly','/weekly','/weekly'])
  a.equal(state.writes,0)
})

function zoneHold($){
  a.match($('differenceText').textContent,/time zone.*compare again/i)
  a.equal($('programDifference').hidden,false)
  a.match($('occurrences').innerHTML,/Review/)
  a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
  noHours($)
  a.equal($('pauseRain').textContent,'')
  a.equal($('pauseTiming').textContent,'')
  a.match($('pauseNote').textContent,/Galcon BT/)
}

test('a Weekly estimate holds rain after a zone change until that source is checked again',async()=>{
  for(const direct of [true,false])for(const method of ['edit','silent','import','late draft','forecast']){
    const {$,panel,state,read,advance}=await open({practice:!direct})
    panel.load(JSON.stringify(friday))
    $('pauseCheck').open=true
    $('pauseHours').value='6'
    await wetForecast($,14)
    const line=fridayLine('00:30')
    state.answer=()=>({...estimate,line})
    const paste=()=>{$('estimateText').value=line;$('reviewEstimate').onclick()}
    const compare=direct?read:paste
    await compare()
    a.match($('occurrences').innerHTML,/0 mm counted/)
    a.match($('pauseRain').textContent,/1 below/)
    // 00:30 in the Azores is 01:30 UTC. Its last hour adds 4 mm.
    const zone='Atlantic/Azores'
    if(method==='import'||method==='late draft'){
      const file=$('draftFile'),gate=deferred(),late=method==='late draft'
      const text=JSON.stringify(late?friday:{...friday,zone})
      file.files=[{size:text.length,text:async()=>{await gate.promise;return text}}]
      const loading=file.onchange({currentTarget:file})
      if(late){$('planZone').value=zone;$('planZone').oninput()}
      gate.resolve()
      await loading
      if(late)a.match($('draftMessage').textContent,/changed during import/)
      await wetForecast($,14)
    }else{
      const gate=deferred(),pending=method==='forecast'?wetForecast($,14,gate):null
      $('planZone').value=zone
      if(method==='silent'){await advance(60000);zoneHold($);$('recalculate').onclick()}
      else $('planZone').oninput()
      gate.resolve()
      await pending
    }
    zoneHold($)
    a.equal(JSON.parse(panel.encode()).zone,zone)
    if(direct){
      paste()
      zoneHold($)
      state.answer=()=>({state:'unavailable'})
      await read()
      zoneHold($)
      state.answer=()=>({...estimate,line})
    }
    await compare()
    a.equal($('programDifference').hidden,true)
    a.match($('occurrences').innerHTML,/Threshold met.*4 mm counted/)
    a.match($('pauseRain').textContent,/1 at threshold/)
    a.match($('rainCaption').textContent,/Atlantic\/Azores/)
    a.equal(state.calls.length,direct?3:0)
    a.equal(state.writes,0)
  }
})

test('a zone change and reversal in Cyclic retires only the Weekly match, including one reviewed there',async()=>{
  for(const inCycle of [true,false]){
    const {$,panel,state}=await open({practice:true})
    panel.load(JSON.stringify(friday))
    $('pauseCheck').open=true
    $('pauseHours').value='6'
    await wetForecast($,14)
    if(inCycle)$('cyclicMode').onclick()
    $('estimateText').value=fridayLine('00:30')
    $('reviewEstimate').onclick()
    if(!inCycle)$('cyclicMode').onclick()
    $('cycleText').value='Garden Cyclic estimate | 3 days'
    $('compareEstimate').onclick()
    a.match($('cyclePasteMessage').textContent,/Only the count matches/)
    for(const zone of ['Atlantic/Azores','UTC']){
      $('planZone').value=zone
      $('planZone').oninput()
      a.equal($('programDifference').hidden,true)
    }
    $('weeklyMode').onclick()
    zoneHold($)
    $('discardCheck').onclick()
    a.match($('occurrences').innerHTML,/0 mm counted/)
    a.deepEqual(state.calls,[])
  }
})

test('two time zones with the same offset now can select different rain hours after a DST change',async()=>{
  const {$,panel,advance}=await open({practice:true})
  const now=Date.UTC(2027,2,14,6)
  await advance(now-forecastStart)
  panel.load(JSON.stringify({...friday,zone:'America/New_York',plan:{days:[0],starts:['03:00',null,null,null]}}))
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  await wetForecast($,14,null,now)
  $('estimateText').value=fridayLine('03:00').replace('Fri','Sun')
  $('reviewEstimate').onclick()
  a.match($('occurrences').innerHTML,/0 mm counted/)
  $('planZone').value='America/Bogota'
  $('planZone').oninput()
  zoneHold($)
  $('discardCheck').onclick()
  a.match($('occurrences').innerHTML,/Threshold met.*4 mm counted/)
})

test('Weekly evidence reviewed from Cyclic holds different rain advice without replacing the current draft',async()=>{
  for(const source of ['Timer','Pasted'])for(const prior of ['match','conflict','none','unchanged']){
    const {$,panel,state,read}=await open()
    panel.load(JSON.stringify(friday))
    await wetForecast($)
    const compare=async at=>{
      if(source==='Timer'){
        state.answer=()=>({...estimate,line:fridayLine(at)})
        await read()
      }else{
        $('estimateText').value=fridayLine(at)
        $('reviewEstimate').onclick()
      }
      a.ok(!$('estimateReview').hidden)
    }
    if(prior!=='none')await compare(prior==='conflict'?'02:30':'00:30')
    $('cyclicMode').onclick()
    const previous=panel.encode()
    await compare(['conflict','unchanged'].includes(prior)?'00:30':'01:30')
    a.equal(panel.encode(),previous)
    a.ok($('programDifference').hidden)
    $('weeklyMode').onclick()
    a.equal($('programDifference').hidden,prior==='unchanged')
    if(prior!=='unchanged'){
      a.ok($('differenceText').textContent.includes(source+' estimate'))
      a.match($('occurrences').innerHTML,/Review/)
      a.doesNotMatch($('occurrences').innerHTML,/Threshold met/)
      await compare('00:30')
    }
    a.ok($('programDifference').hidden)
    a.match($('occurrences').innerHTML,/Threshold met/)
    a.equal(state.writes,0)
  }
})

test('a pasted Weekly match follows numbered times, weekdays and duration, independently of rain settings',async()=>{
  for(const edit of ['row','day','length','restore']){
    const {$,panel,state,advance}=await open({practice:true})
    panel.load(JSON.stringify(friday))
    $('estimateText').value=fridayLine('00:30')
    $('reviewEstimate').onclick()
    $('amount').value='3 mm'
    $('amount').oninput()
    await wetForecast($)
    a.ok($('programDifference').hidden)
    a.match($('occurrences').innerHTML,/Threshold met/)
    if(edit==='row'){
      $('enable0').checked=false
      $('enable3').checked=true
      $('time4').value='00:30'
      $('recalculate').onclick()
    }else if(edit==='day')$('day1').onclick()
    else if(edit==='length'){$('planMinutes').value='12';$('planMinutes').oninput()}
    else{
      for(const at of ['00:40','00:30']){
        $('planTime').value=at
        await advance(60000)
        a.ok(!$('programDifference').hidden)
      }
    }
    a.match($('differenceText').textContent,/Pasted estimate.*compare again/i)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
    $('discardCheck').onclick()
    a.ok($('programDifference').hidden)
    if(edit==='restore'){
      // Setting aside the estimate leaves a silently restored preview unreviewed.
      a.match($('occurrences').innerHTML,/Review.*Refresh/)
      noHours($)
      $('recalculate').onclick()
    }
    a.match($('occurrences').innerHTML,/Threshold met/)
    a.deepEqual(state.calls,[])
    a.equal(state.writes,0)
  }
})

for(const [draft,field] of [[friday,'enable0'],[rainyCycle,'cycleRepeats']]){
  test(draft.mode+' keeps advice on hold after disabling and restoring a matched setting',async()=>{
    for(const source of ['Timer','Pasted']){
      const ui=await forecastEditor(draft),{$,panel,state,advance}=ui
      const weekly=draft.mode==='weekly'
      const paste=()=>{
        $(weekly?'estimateText':'cycleText').value=weekly?fridayLine('00:30'):'Garden Cyclic estimate | 3 days'
        $(weekly?'reviewEstimate':'compareEstimate').onclick()
      }
      state.answer=()=>weekly?{...estimate,line:fridayLine('00:30')}:{state:'interval',days:3}
      const compare=()=>source==='Pasted'?paste():weekly?ui.read():checkDays(ui)
      await compare()
      a.ok($('programDifference').hidden)
      a.match($('occurrences').innerHTML,/Threshold met/)
      for(const checked of [false,true]){
        $(field).checked=checked
        if(source==='Pasted')await advance(60000)
        else $('recalculate').onclick()
        a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
        a.equal($('pauseRain').textContent,'')
        noHours($)
      }
      $('recalculate').onclick()
      if(source==='Timer')paste()
      a.equal($('programDifference').hidden,false)
      a.ok($('differenceText').textContent.includes(source+' estimate matched an earlier draft'))
      a.match($('occurrences').innerHTML,/Review/)
      a.match($('pauseNote').textContent,/Galcon BT/)
      await compare()
      a.ok($('programDifference').hidden)
      a.match($('occurrences').innerHTML,/Threshold met/)
      a.match($('pauseRain').textContent,/1 at threshold/)
      a.deepEqual(JSON.parse(panel.encode()),draft)
      a.equal(state.calls.length,source==='Timer'?2:0)
      a.equal(state.writes,0)
    }
  })
}

test('an invalid Cyclic duration neither changes a day match nor hides a changed interval',async()=>{
  const {$,state}=await forecastEditor(rainyCycle)
  $('cycleText').value='Garden Cyclic estimate | 3 days'
  $('compareEstimate').onclick()
  for(const change of [false,true]){
    $('cycleDuration').value='00:00'
    $('recalculate').onclick()
    if(change){
      $('interval').value='4'
      $('interval').oninput()
      $('interval').value='3'
    }
    $('cycleDuration').value='00:10'
    $('recalculate').onclick()
    a.equal($('programDifference').hidden,!change)
    a.equal(/Threshold met/.test($('occurrences').innerHTML),!change)
  }
  a.deepEqual(state.calls,[])
  a.equal(state.writes,0)
})

const currentCycle={...rainyCycle,plan:{...rainyCycle.plan,first:'2027-01-01',at:'01:00'}}
const cycleSettings={state:'interval',days:3,delay:0,at:'01:00',minutes:10}
test('a detailed Cyclic read compares all four fields and keeps rain and pause advice on hold after a mismatch',async()=>{
  for(const [difference,label] of [[{days:4,delay:1},'Repeat every'],[{delay:1},'Start in'],[{at:'02:00'},'Start at'],[{minutes:9},'Duration']]){
    const ui=await forecastEditor(currentCycle),{$,state,panel}=ui
    const initial=panel.encode()
    state.answer=()=>({...cycleSettings,...difference})
    await checkDays(ui)
    a.ok(!$('cycleReadTable').hidden)
    a.match($('cycleReadTitle').textContent,new RegExp(label))
    a.match($('cycleReadTable').innerHTML,/Timer estimate.*Draft.*Repeat every.*Start in.*Start at.*Duration/)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met/)
    a.equal($('pauseRain').textContent,'')
    state.answer=()=>({state:'interval',days:3})
    await checkDays(ui)
    pasteCount($,3)
    a.equal($('programDifference').hidden,false)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met/)
    state.answer=()=>cycleSettings
    await checkDays(ui)
    a.equal($('cycleReadTitle').textContent,'All four settings match')
    a.ok($('programDifference').hidden)
    a.match($('occurrences').innerHTML,/Threshold met/)
    a.equal(panel.encode(),initial)
    a.equal(state.writes,0)
  }
})
test('unsupported or partial Cyclic fields cannot pass as an interval',async()=>{
  const ui=await open(),{$,state,panel}=ui
  panel.load(JSON.stringify(currentCycle))
  for(const answer of [{...cycleSettings,days:6},{...cycleSettings,delay:false},{...cycleSettings,at:'00:00'},
    {...cycleSettings,at:'01:01'},{...cycleSettings,minutes:'10'},{...cycleSettings,minutes:60},
    {...cycleSettings,private:'secret'},{state:'interval',days:3,at:'01:00'}]){
    state.answer=()=>answer
    await checkDays(ui)
    a.ok($('cycleReadResult').hidden)
    a.doesNotMatch($('cycleReadMessage').textContent,/secret/)
  }
})
test('timer comparisons expire on invalid or reverted edits and zone changes on the Weekly tab',async()=>{
  for(const change of ['cycleTime','cycleDuration','anchor','zone']){
    const ui=await forecastEditor(currentCycle),{$,state}=ui
    state.answer=()=>cycleSettings
    await checkDays(ui)
    a.ok($('programDifference').hidden)
    if(change==='zone')$('weeklyMode').onclick()
    const target=$(change==='zone'?'planZone':change),before=target.value
    target.value=change==='zone'?'Europe/Paris':''
    $('recalculate').onclick()
    target.value=before
    $('recalculate').onclick()
    if(change==='zone')$('cyclicMode').onclick()
    a.equal($('programDifference').hidden,false,change)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met/)
    a.ok($('cycleReadResult').hidden)
  }
})
test('a clock tick and a sleeping tab invalidate a Cyclic read across garden midnight',async()=>{
  for(const when of ['before','during','after']){
    const ui=await reviewedCyclePair(),{$,state,advance}=ui,gate=deferred()
    const good={...cycleSettings,minutes:15,days:4,delay:1,at:'07:00'}
    state.answer=()=>when==='during'?gate.promise:good
    if(when==='before')await advance(86400000,true)
    const pending=checkDays(ui)
    if(when==='during'){
      await settle()
      await advance(86400000,true)
      gate.resolve(good)
    }
    await pending
    if(when==='after'){
      a.equal($('cycleReadTitle').textContent,'All four settings match')
      await advance(86400000)
      a.equal($('programDifference').hidden,false)
    }
    a.equal(state.calls.length,when==='before'?0:1)
    a.ok($('cycleReadTable').hidden&&$('cycleReadResult').hidden,when)
    a.equal(state.writes,0)
  }
})
test('a previously matching draft loses advice immediately if a sleeping tab crosses midnight during a short read',async()=>{
  for(const when of ['before','during']){
    const ui=await open(),{$,state,advance,panel}=ui,gate=deferred()
    await advance(86400000-7000)
    panel.load(JSON.stringify({...currentCycle,plan:{...currentCycle.plan,first:'2027-01-02'}}))
    $('pauseCheck').open=true
    state.answer=()=>({...cycleSettings,delay:1})
    await checkDays(ui)
    a.equal($('cycleReadTitle').textContent,'All four settings match')
    if(when==='before')await advance(10000,true)
    state.answer=()=>gate.promise
    const pending=checkDays(ui)
    await settle()
    if(when==='during')await advance(10000,true)
    gate.resolve({...cycleSettings,delay:1})
    await pending
    a.equal(state.calls.length,when==='before'?1:2)
    a.equal($('startIn').value,'0')
    a.equal($('programDifference').hidden,false)
    a.ok($('cycleReadTable').hidden)
    a.equal($('pauseRain').textContent,'')
    $('confirmCycleDays').checked=true
    $('confirmCycleDays').oninput()
    await advance(60000)
    a.equal($('readCycleDays').disabled,false)
    state.answer=()=>cycleSettings
    await $('readCycleDays').onclick()
    a.ok($('programDifference').hidden)
    a.equal(state.writes,0)
  }
})
test('silent edits cannot leave previously matched rain totals visible after a rejected reread',async()=>{
  for(const when of ['before','during']){
    const ui=await forecastEditor(currentCycle),{$,state}=ui,gate=deferred()
    state.answer=()=>cycleSettings
    await checkDays(ui)
    a.match($('occurrences').innerHTML,/Threshold met/)
    state.answer=()=>gate.promise
    if(when==='before')$('cycleTime').value='03:00'
    const pending=checkDays(ui)
    await settle()
    if(when==='during')$('cycleTime').value='03:00'
    gate.resolve(cycleSettings)
    await pending
    a.equal($('programDifference').hidden,false)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
    a.equal($('pauseRain').textContent,'')
    a.ok($('cycleReadTable').hidden)
    a.equal(state.writes,0)
  }
})
test('a matched Cyclic day estimate flags a new day count without claiming a time or duration match',async()=>{
  const ui=await open(),{$,panel,state}=ui
  panel.load(JSON.stringify(rainyCycle))
  state.answer=()=>({state:'interval',days:3})
  await checkDays(ui)
  $('cycleTime').value='00:45'
  $('cycleDuration').value='00:11'
  $('recalculate').onclick()
  a.ok($('programDifference').hidden)
  $('interval').value='4'
  $('interval').oninput()
  a.match($('differenceText').textContent,/Timer estimate.*compare again/i)
  $('weeklyMode').onclick()
  a.ok($('programDifference').hidden)
  $('cyclicMode').onclick()
  a.ok(!$('programDifference').hidden)
  a.equal(state.calls.length,1)
  a.equal(state.writes,0)
})
function checkDifference($){
  a.equal($('programDifference').hidden,false)
  a.match($('differenceText').textContent,/4 days.*3 days/)
  a.doesNotMatch($('occurrences').innerHTML,/Threshold met/)
  a.match($('occurrences').innerHTML,/Review/)
  a.equal($('pauseRain').textContent,'')
  a.equal($('pauseTiming').textContent,'')
  a.equal($('pauseNext').textContent,'')
  a.match($('pauseNote').textContent,/Galcon BT/)
}

test('comparing one Cyclic occurrence leaves the editor draft and manual settings alone',async()=>{
  const ui=await open(),{$,panel,state}=ui
  const draft={...rainyCycle,plan:{first:'2027-01-01',at:'00:30',every:3,unit:'hours'}}
  panel.load(JSON.stringify(draft))
  const before=panel.encode()
  $('pauseCheck').open=true
  $('pauseHours').value='24'
  $('pauseCheck').ontoggle()
  a.equal($('pauseCompare').hidden,false)
  a.match($('pauseOffer').textContent,/00:41.*03:30/)
  $('pauseFirst').onclick()
  a.equal($('pauseUntil').value,'2027-01-01T00:41')
  a.equal($('pauseSummary').textContent,'1 start · 10 min')
  a.ok($('pauseNext').textContent.includes('03:30'))
  a.equal(panel.encode(),before)
  $('cycleDuration').value='00:12'
  $('recalculate').onclick()
  a.equal($('pauseUntil').value,'')
  a.equal($('pauseNext').textContent,'')
  $('pauseUntil').value='2027-01-01T00:55'
  $('pauseUntil').oninput()
  $('pauseHours').value='24'
  $('pauseHours').onchange()
  $('pauseFirst').onclick()
  a.equal($('pauseUntil').value,'2027-01-01T00:43')
  $('cycleDuration').value='00:1'
  $('recalculate').onclick()
  a.equal($('pauseCompare').hidden,true)
  a.equal($('pauseUntil').value,'2027-01-01T00:55')
  a.equal($('pauseNext').textContent,'')
  $('cycleDuration').value='00:14'
  $('recalculate').onclick()
  a.equal($('pauseUntil').value,'2027-01-01T00:55')
  a.equal($('pauseSummary').textContent,'1 start · 14 min')
  $('cycleDuration').value='00:1'
  $('planZone').value='Asia/Kathmandu'
  $('recalculate').onclick()
  a.equal($('pauseUntil').value,'')
  a.deepEqual(state.calls,[])
  a.equal(state.writes,0)
})
for(const draft of [friday,rainyCycle]){
  test('silently restored '+draft.mode+' thresholds withhold rain and pause advice until review',async()=>{
    const {$,panel,state,advance}=await forecastEditor(draft)
    const original=panel.encode()
    $('rainBreakdown').open=true
    // The file has 4 mm. Without a review, neither a dry result at 5 mm
    // nor a return to the original 2 mm threshold should give advice.
    for(const amount of ['5 mm','2 mm']){
      $('amount').value=amount
      await advance(60000)
      a.throws(panel.encode,/preview-changed/)
      a.match($('pauseNote').textContent,/Refresh/)
      a.equal($('pauseRain').textContent,'')
      a.match($('occurrences').innerHTML,/Review.*Refresh/)
      a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted|>Preview</)
      noHours($)
    }
    $('recalculate').onclick()
    a.equal(panel.encode(),original)
    a.match($('occurrences').innerHTML,/Threshold met.*4 mm counted/)
    a.match($('pauseRain').textContent,/1 at threshold/)
    a.equal($('rainBreakdown').hidden,false)
    a.deepEqual(state.calls,[])
    a.equal(state.writes,0)
  })
}
test('silently restored rain opt-out drops forecast data and holds the start verdict until Refresh',async()=>{
  for(const draft of [friday,rainyCycle]){
    const {$,panel,state,advance}=await forecastEditor(draft)
    $('rainOpt').checked=false
    for(let i=0;i<2;i++){
      await advance(60000)
      a.throws(panel.encode,/preview-changed/)
      a.equal($('rainSettings').hidden,true)
      a.match($('occurrences').innerHTML,/Review.*Refresh/)
      a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted|>Preview</)
      noHours($)
    }
    $('recalculate').onclick()
    a.equal(JSON.parse(panel.encode()).rain.enabled,false)
    a.match($('occurrences').innerHTML,/>Preview</)
    $('rainOpt').checked=true
    $('rainOpt').oninput()
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
    noHours($)
    a.deepEqual(state.calls,[])
    a.equal(state.writes,0)
  }
})

test('refreshing a restored draft cannot revive a forecast that expired during review',async()=>{
  const {$,advance}=await forecastEditor(friday)
  $('chance').value='80%'
  $('pauseCheck').ontoggle()
  a.match($('occurrences').innerHTML,/Review.*Refresh/)
  noHours($)
  await advance(Rain.maxAge+1)
  $('recalculate').onclick()
  a.match($('occurrences').innerHTML,/Forecast out of date/)
  a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
  noHours($)
})
test('silently restored Cyclic fields block a first-only click until the draft is refreshed',async()=>{
  for(const [id,changed] of [['startIn','1'],['interval','4']]){
    const {$,panel,state}=await open()
    const draft={...rainyCycle,plan:{first:'2027-01-01',at:'00:30',every:3,unit:'hours'}}
    panel.load(JSON.stringify(draft))
    $('pauseCheck').open=true
    $('pauseHours').value='24'
    $('pauseCheck').ontoggle()
    a.equal($('pauseCompare').hidden,false)
    $(id).value=changed
    $('pauseFirst').onclick()
    a.equal($('pauseHours').value,'24')
    a.equal($('pauseUntil').value,'')
    a.equal($('pauseCompare').hidden,true)
    a.match($('pauseNote').textContent,/Refresh/)
    a.throws(panel.encode,/preview-changed/)
    $('recalculate').onclick()
    a.equal($('pauseCompare').hidden,false)
    a.equal(state.calls.length,0)
    a.equal(state.writes,0)
  }
})
test('a settings hold disarms the earlier pause shortcut',async()=>{
  const ui=await open(),{$,panel,state}=ui
  const draft={...rainyCycle,plan:{...rainyCycle.plan,first:'2027-01-01',every:2}}
  panel.load(JSON.stringify(draft))
  $('pauseCheck').open=true
  $('pauseHours').value='72'
  $('pauseCheck').ontoggle()
  a.equal($('pauseCompare').hidden,false)
  const previous=$('pauseFirst').onclick
  panel.holdAdvice()
  a.equal($('pauseCompare').hidden,true)
  a.equal($('pauseOffer').textContent,'')
  previous()
  a.equal($('pauseHours').value,'72')
  a.equal($('pauseUntil').value,'')
  a.equal(state.calls.length,0)
  a.equal(state.writes,0)
})
test('a conflicting day count holds weather and pause advice in either order without changing the draft',async()=>{
  for(const first of ['weather','timer']){
    const ui=await open(),{$,panel,state,advance}=ui
    panel.load(JSON.stringify(rainyCycle))
    $('pauseCheck').open=true
    $('pauseHours').value='6'
    $('pauseCheck').ontoggle()
    state.answer=()=>({state:'interval',days:4})
    if(first==='weather'){
      await wetForecast($)
      a.match($('occurrences').innerHTML,/Threshold met/)
    }
    await checkDays(ui)
    if(first==='timer')await wetForecast($)
    checkDifference($)
    a.deepEqual(JSON.parse(panel.encode()),rainyCycle)
    $('amount').value='3 mm'
    $('amount').oninput()
    await advance(60000)
    checkDifference($)
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
    state.answer=()=>({state:'unavailable'})
    await checkDays(ui)
    checkDifference($)
    state.answer=()=>({state:'interval',days:3})
    await checkDays(ui)
    a.equal($('programDifference').hidden,true)
    a.match($('occurrences').innerHTML,/Threshold met/)
    a.equal(state.calls.length,3)
  }
})

test('a focused day count or detailed Cyclic estimate cannot clear a Rain off warning',async()=>{
  const ui=await forecastEditor(currentCycle),{$,state,field}=ui
  const check=async reply=>{
    state.answer=()=>reply
    await checkDays(ui)
  }
  const count={state:'interval',days:currentCycle.plan.every}
  await check(count)
  a.match($('occurrences').innerHTML,/Threshold met/)
  await check({state:'unavailable'})
  a.doesNotMatch($('occurrences').innerHTML,/Threshold met/)
  await check(count)
  a.match($('occurrences').innerHTML,/Threshold met/)
  await check({state:'check-rain'})
  await check({state:'unavailable'})
  await check(count)
  a.match($('differenceText').textContent,/Rain off/)
  a.doesNotMatch($('occurrences').innerHTML,/Threshold met/)
  await check(cycleSettings)
  a.match($('differenceText').textContent,/Rain off/)
  a.doesNotMatch($('occurrences').innerHTML,/Threshold met/)
  field('stored').open=true
  state.answer=()=>({...cycleSettings,state:'program',pattern:'cyclic'})
  await field('read-program').onclick()
  a.match($('occurrences').innerHTML,/Threshold met/)
  a.equal(state.writes,0)
})

test('a matching day count cannot support hourly rain advice, even with the same number',async()=>{
  for(const source of ['Timer','Pasted']){
    const ui=await open(),{$,panel,state}=ui
    panel.load(JSON.stringify(rainyCycle))
    $('pauseCheck').open=true
    $('pauseHours').value='6'
    $('pauseCheck').ontoggle()
    if(source==='Timer'){
      state.answer=()=>({state:'interval',days:3})
      await checkDays(ui)
    }else{
      $('cycleText').value='Garden Cyclic estimate | 3 days'
      $('compareEstimate').onclick()
    }
    await wetForecast($)
    a.ok($('programDifference').hidden)
    a.match($('occurrences').innerHTML,/Threshold met/)
    for(const unit of ['hours','days']){
      $('unit').value=unit
      $('unit').oninput()
      a.equal($('programDifference').hidden,false)
      a.ok($('differenceText').textContent.includes(source+' estimate matched an earlier draft'))
      a.match($('occurrences').innerHTML,/Review/)
      a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
      a.equal($('pauseRain').textContent,'')
    }
    a.equal(state.calls.length,Number(source==='Timer'))
    a.equal(state.writes,0)
  }
})

async function reviewedCyclePair(){
  const ui=await open(),{$,panel}=ui
  panel.load(JSON.stringify({...rainyCycle,minutes:15,rain:{...rainyCycle.rain,enabled:false},
    plan:{first:'2027-01-02',at:'07:00',every:3,unit:'days'}}))
  $('pinCycle').onclick()
  $('interval').value='4'
  $('interval').oninput()
  $('prepareCycle').onclick()
  a.equal($('cycleProposal').hidden,false)
  return ui
}

function pasteCount($,days){
  $('cycleText').value='Garden Cyclic estimate | '+days+' days'
  $('cycleText').oninput()
  $('compareEstimate').onclick()
}

test('a reviewed Cyclic change identifies just the reference, preview or neither interval for each source',async()=>{
  for(const source of ['Pasted','Timer']){
    const ui=await reviewedCyclePair(),{$,state,panel}=ui
    const before=panel.encode()
    for(const [days,label] of [[3,'the reference'],[4,'the preview'],[6,'neither']]){
      if(source==='Pasted')pasteCount($,days)
      else{
        state.answer=()=>({state:'interval',days})
        await checkDays(ui)
      }
      a.equal($('cycleMatch').hidden,false)
      a.equal($('cycleMatch').textContent,source+' estimate · '+(days===6?'Neither interval matches.':'The day count matches '+label+' interval.'))
      a.equal($('programDifference').hidden,days===4)
      a.equal(panel.encode(),before)
    }
    $('clearCycle').onclick()
    a.ok($('cycleMatch').hidden&&!$('cycleMatch').textContent)
    a.equal($('programDifference').hidden,false)
    a.equal(state.calls.length,source==='Pasted'?0:3)
    a.equal(state.writes,0)
  }
})

test('Cyclic interval verdict retires when a review expires, the source changes or the owner returns to Weekly',async()=>{
  for(const what of ['midnight','restore','edit','mode','paste','review']){
    const {$,advance,state}=await reviewedCyclePair()
    pasteCount($,3)
    a.equal($('cycleMatch').hidden,false)
    if(what==='midnight')await advance(86400000)
    if(what==='restore'){$('interval').value='6';await advance(60000)}
    if(what==='edit'){$('cycleTime').value='12:00';$('cycleTime').oninput()}
    if(what==='mode')$('weeklyMode').onclick()
    if(what==='paste'){$('cycleText').value='';await advance(60000)}
    if(what==='review')$('prepareCycle').onclick()
    a.ok($('cycleMatch').hidden&&!$('cycleMatch').textContent,what)
    if(what!=='mode')a.equal($('programDifference').hidden,false)
    a.deepEqual(state.calls,[])
    a.equal(state.writes,0)
  }
})

test('Cyclic comparison keeps the source warning separate from the interval verdict and access',async()=>{
  const ui=await reviewedCyclePair(),{$,state,field}=ui
  pasteCount($,6)
  state.answer=()=>({state:'interval',days:4})
  $('confirmCycleDays').checked=true
  $('confirmCycleDays').oninput()
  $('refreshCycleDaysOption').open=true
  await $('refreshCycleDays').onclick()
  a.match($('cycleMatch').textContent,/Timer estimate.*preview interval/)
  a.match($('differenceText').textContent,/Pasted estimate 6 days/)
  field('control').checked=true
  field('fields').oninput({type:'input',target:field('control')})
  a.ok($('cycleMatch').hidden&&!$('cycleMatch').textContent)
  a.match($('differenceText').textContent,/Pasted estimate 6 days/)
  a.equal(state.calls.length,1)
  a.equal(state.writes,0)
})

test('a delayed Cyclic reply cannot compare itself to a later review, even of the identical intervals',async()=>{
  const ui=await reviewedCyclePair(),{$,state}=ui,gate=deferred()
  state.answer=()=>gate.promise
  const pending=checkDays(ui)
  await settle()
  $('prepareCycle').onclick()
  gate.resolve({state:'interval',days:3})
  await pending
  a.ok($('cycleMatch').hidden&&!$('cycleMatch').textContent)
  a.equal($('programDifference').hidden,false)
  a.equal(state.calls.length,1)
  a.equal(state.writes,0)
})

test('day estimates can be compared locally without authorizing a reader or importing a program',async()=>{
  for(const practice of [true,false]){
    const {$,panel,state}=await open({practice})
    panel.load(JSON.stringify(rainyCycle))
    const compare=text=>{
      $('cycleText').value=text
      $('cycleText').oninput()
      $('compareEstimate').onclick()
    }
    const match='Garden Cyclic estimate | 3 days'
    for(const value of [line,match+' ',match+'\nprivate',match+'\n'+match,match.replace('3','5'),
        match.replace('days','hours'),match.replace('3','03'),'<private>']){
      compare(value)
      a.match($('cyclePasteMessage').textContent,/complete/)
      a.doesNotMatch($('cyclePasteMessage').textContent,/private|06:37/)
    }
    compare('Garden Cyclic estimate | 4 days\r\n')
    a.match($('differenceText').textContent,/Pasted estimate 4 days.*3 days/)
    a.equal($('programDifference').hidden,false)
    a.deepEqual(JSON.parse(panel.encode()),rainyCycle)
    $('discardCheck').onclick()
    a.equal($('programDifference').hidden,true)
    compare(match)
    a.match($('cyclePasteMessage').textContent,/3 days.*only/i)
    $('unit').value='hours'
    $('unit').oninput()
    compare(match)
    a.match($('cyclePasteMessage').textContent,/Days/)
    a.equal($('programDifference').hidden,false)
    a.match($('differenceText').textContent,/Pasted estimate.*compare again/i)
    a.deepEqual(state.calls,[])
    a.equal(state.writes,0)
  }
})

test('a matching pasted count cannot overrule a different direct timer estimate',async()=>{
  const ui=await open(),{$,panel,state,field}=ui
  panel.load(JSON.stringify(rainyCycle))
  state.answer=()=>({state:'interval',days:4})
  await checkDays(ui)
  $('cycleText').value='Garden Cyclic estimate | 3 days'
  $('cycleText').oninput()
  $('compareEstimate').onclick()
  a.match($('differenceText').textContent,/Timer estimate 4 days/)
  a.equal($('programDifference').hidden,false)
  field('control').checked=true
  field('fields').oninput({type:'input',target:field('control')})
  a.match($('differenceText').textContent,/Timer estimate 4 days/)
  $('discardCheck').onclick()
  a.equal($('programDifference').hidden,true)
  a.equal($('differenceText').textContent,'')
  a.equal(state.calls.length,1)
})

for(const mode of ['weekly','cyclic'])test(mode+' weather disagreement survives changes to reader availability',async()=>{
  for(const id of ['enabled','control']){
    const ui=await open(),{$,panel,state,field,read}=ui
    const draft=mode==='weekly'?{...rainyCycle,mode,plan:{days:[5],starts:['00:30',null,null,null]}}:rainyCycle
    panel.load(JSON.stringify(draft))
    $('pauseCheck').open=true
    $('pauseHours').value='6'
    await wetForecast($)
    a.match($('occurrences').innerHTML,/Threshold met/)
    if(mode==='weekly')await read()
    else{
      state.answer=()=>({state:'interval',days:4})
      await checkDays(ui)
    }
    const original=$('differenceText').textContent
    a.match(original,/Timer estimate/)
    const prior=field(id).checked
    for(const checked of [!prior,prior]){
      field(id).checked=checked
      field('fields').oninput({type:'input',target:field(id)})
      a.equal($('weeklyRead').hidden,checked!==prior)
      a.equal($('programDifference').hidden,false)
      a.equal($('differenceText').textContent,original)
      a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
      a.match($('pauseNote').textContent,/Galcon BT/)
      a.equal($('pauseRain').textContent,'')
      a.deepEqual(JSON.parse(panel.encode()),draft)
    }
    $('discardCheck').onclick()
    a.match($('occurrences').innerHTML,/Threshold met/)
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
  }
})

test('reviewing a different Weekly estimate flags the differing fields and preserves draft and forecast',async()=>{
  const {$,panel,read,state}=await open()
  const draft={...rainyCycle,mode:'weekly',plan:{days:[5],starts:['00:30',null,null,null]}}
  panel.load(JSON.stringify(draft))
  await wetForecast($)
  a.match($('occurrences').innerHTML,/Threshold met/)
  await read()
  a.equal($('programDifference').hidden,false)
  a.match($('differenceText').textContent,/weekdays.*start.*duration/)
  a.doesNotMatch($('occurrences').innerHTML,/Threshold met/)
  a.deepEqual(JSON.parse(panel.encode()),draft)
  $('chance').value='40%'
  $('chance').oninput()
  a.equal($('estimateReview').hidden,true)
  a.equal($('programDifference').hidden,false)
  $('discardCheck').onclick()
  a.match($('occurrences').innerHTML,/Threshold met/)
  a.equal(state.calls.length,1)
  a.equal(state.writes,0)
})

test('Weekly disagreement survives weekday reselection and unordered draft input',async()=>{
  for(const direct of [true,false]){
    const {$,panel,read,state}=await open()
    panel.load(JSON.stringify({...rainyCycle,mode:'weekly',
      plan:{days:direct?[5,1]:[1,5],starts:['00:30',null,null,null]}}))
    if(!direct){$('day1').onclick();$('day1').onclick()}
    const sample='Garden Weekly estimate | Mon Fri | Start 1 | 10:30 | 10 min'
    if(direct){state.answer=()=>({...estimate,line:sample});await read()}
    else{$('estimateText').value=sample;$('estimateText').oninput();$('reviewEstimate').onclick()}
    await wetForecast($)
    a.equal($('programDifference').hidden,false)
    a.match($('differenceText').textContent,/start rows or times/)
    a.doesNotMatch($('differenceText').textContent,/weekdays/)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met/)
  }
})

test('a silently replaced day estimate or draft retires a pasted match',async()=>{
  for(const field of ['interval','cycleText','startIn']){
    const {$,panel,advance}=await open({practice:true})
    panel.load(JSON.stringify(rainyCycle))
    $('cycleText').value='Garden Cyclic estimate | 3 days'
    $('cycleText').oninput()
    $('compareEstimate').onclick()
    a.match($('cyclePasteMessage').textContent,/Only the count matches/)
    $(field).value='4'
    await advance(60000)
    a.equal($('cyclePasteMessage').textContent,'')
  }
})

test('a passive change and reversal cannot erase a previous disagreement',async()=>{
  const ui=await open(),{$,panel,state,advance}=ui
  panel.load(JSON.stringify(rainyCycle))
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  await wetForecast($)
  state.answer=()=>({state:'interval',days:4})
  await checkDays(ui)
  for(const at of ['00:40','00:30']){
    $('cycleTime').value=at
    await advance(60000)
    a.equal($('programDifference').hidden,false)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met/)
    a.match($('pauseNote').textContent,/Galcon BT/)
    if(at==='00:40')a.match($('differenceText').textContent,/earlier draft/)
    else checkDifference($)
  }
  a.throws(panel.encode,/preview-changed/)
  a.equal(state.calls.length,1)
})

test('a passive time zone or input change withdraws the old Weekly review and confirmation',async()=>{
  for(const id of ['planZone','estimateText']){
    const {$,advance,state}=await open({practice:true})
    $('estimateText').value=line
    $('reviewEstimate').onclick()
    $('confirmEstimate').checked=true
    $('confirmEstimate').oninput()
    a.equal($('useEstimate').disabled,false)
    $(id).value=id==='planZone'?'America/New_York':pasted
    await advance(60000)
    a.ok($('useEstimate').disabled&&$('estimateReview').hidden&&!$('confirmEstimate').checked)
    a.equal(state.writes,0)
  }
})

test('a restored preview invalidates a day comparison and consent even without input events',async()=>{
  for(const [field,value,ms] of [['interval','4',60000],['interval','4',86400000],
    ['interval','',86400000],['startIn','2',60000],['cycleDuration','00:00',60000]]){
    for(const completed of [true,false]){
      const ui=await open(),{$,state,advance}=ui
      $('cyclicMode').onclick()
      state.answer=()=>({state:'interval',days:3})
      if(completed){
        await checkDays(ui)
        a.equal($('cycleReadResult').hidden,false)
      }else{
        $('confirmCycleDays').checked=true
        $('confirmCycleDays').oninput()
        a.equal($('readCycleDays').disabled,false)
      }
      $(field).value=value
      await advance(ms)
      a.ok($('cycleReadResult').hidden && !$('confirmCycleDays').checked && $('readCycleDays').disabled,field)
      await $('readCycleDays').onclick()
      a.equal(state.calls.length,Number(completed))
      a.equal(state.writes,0)
    }
  }
})

test('silently restoring the checkbox cannot authorize a second interval read',async()=>{
  const ui=await open(),{$,state}=ui,waiting=deferred()
  $('cyclicMode').onclick()
  state.answer=()=>waiting.promise
  const work=checkDays(ui)
  await settle()
  $('confirmCycleDays').checked=true
  waiting.resolve({state:'interval',days:3})
  await work
  a.ok($('readCycleDays').disabled && !$('confirmCycleDays').checked)
  $('confirmCycleDays').checked=true
  await $('readCycleDays').onclick()
  a.equal(state.calls.length,1)
  await checkDays(ui)
  a.equal(state.calls.length,2)
  a.equal(state.writes,0)
})

test('the interval reader refuses unexpected results without exposing peer data or changing a draft',async()=>{
  const ui=await open(),{$,panel,state}=ui
  $('cyclicMode').onclick()
  const draft=panel.encode()
  for(const result of [undefined,estimate,{state:'unsupported'},{state:'busy'},{state:'configuration'},
    {state:'interval',days:3,raw:'private'},...[0,5,7,'3',[],null,3.1].map(days=>({state:'interval',days}))]){
    state.answer=()=>result
    await checkDays(ui)
    a.equal(panel.encode(),draft)
    a.ok($('cycleReadResult').hidden)
    a.ok($('cycleReadMessage').textContent.length>0)
    a.doesNotMatch($('cycleReadMessage').textContent,/private|06:37|undefined/)
    a.equal($('cycleReadValue').textContent,'')
  }
  a.equal(state.writes,0)
})

test('a superseded interval or settings read cannot replace the next review',async()=>{
  for (const change of ['mode','draft','quiet','host','manual','clock','replaced','form','zone','website']){
    const ui=await open(),{$,field,state,host,advance,read}=ui
    $('cyclicMode').onclick()
    const waiting=deferred()
    state.answer=()=>waiting.promise
    const work=checkDays(ui)
    await settle()
    a.equal(state.calls.length,1)
    a.ok(field('apply').disabled && $('readCycleDays').disabled && $('readWeekly').disabled)
    await read()
    await $('readCycleDays').onclick()
    if(change==='mode')$('weeklyMode').onclick()
    if(change==='draft'){
      $('interval').value='4';$('interval').oninput()
      $('interval').value='3';$('interval').oninput()
    }
    if(change==='quiet')$('startAtEnabled').checked=false
    if(change==='host')state.blocks[0].enabled=false
    if(change==='manual'){field('control').checked=true;field('fields').oninput({type:'input',target:field('control')})}
    if(change==='clock')await advance(55100,true)
    if(change==='replaced')field('planner').gardenPlanner={}
    if(change==='form'){field('name').value='New garden';field('fields').oninput()}
    if(change==='zone')$('planZone').value='Europe/Paris'
    if(change==='website')host.getPluginConfig=async()=>[]
    waiting.resolve({state:'interval',days:3})
    await work
    a.ok($('cycleReadResult').hidden,change)
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
  }
})

test('Weekly and Cyclic focused refusals need a fresh stored read, with or without a prior match or refresh',async()=>{
  for(const cyclic of [true,false])for(const refresh of [true,false])for(const prior of [false,true]){
    const ui=await forecastEditor(cyclic?currentCycle:friday)
    const {$,state,panel,field}=ui,before=panel.encode()
    const run=()=>{
      const action=cyclic?'refreshCycleDays':'refreshWeekly'
      if(!refresh)return cyclic?checkDays(ui):ui.read()
      $(action+'Option').open=true
      if(cyclic){
        $('confirmCycleDays').checked=true
        $('confirmCycleDays').oninput()
      }
      return $(action).onclick()
    }
    const reply=cyclic?cycleSettings:{...estimate,line:fridayLine('00:30')}
    state.answer=()=>reply
    if(prior)await run()
    a.match($('occurrences').innerHTML,/Threshold met/)
    state.answer=()=>({state:'check-rain'})
    await run()
    a.match($(cyclic?'cycleReadMessage':'estimateMessage').textContent,/Rain off.*Next irrigation/)
    a.match($('differenceText').textContent,/Rain off/)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
    a.doesNotMatch($('pauseRain').textContent,/at threshold/)
    a.ok($(cyclic?'cycleReadResult':'estimateReview').hidden)
    a.equal(panel.encode(),before)
    state.answer=()=>reply
    await run()
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met/)
    a.match($('differenceText').textContent,/Rain off.*Read stored program/)
    a.ok($('discardCheck').hidden)
    a.equal($('rainBreakdown').hidden,false)
    a.doesNotMatch($('rainRule').textContent,/mm counted/)
    field('stored').open=true
    state.answer=()=>cyclic?{...cycleSettings,state:'program',pattern:'cyclic'}:
      {state:'program',pattern:'weekly',line:reply.line}
    await field('read-program').onclick()
    a.match($('occurrences').innerHTML,/Threshold met/)
    a.equal(state.calls.length,prior?4:3)
    a.equal(state.writes,0)
  }
})
