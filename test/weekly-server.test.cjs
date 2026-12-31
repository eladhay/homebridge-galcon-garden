'use strict'
const {test}=require('node:test')
const a=require('node:assert/strict')
const {createHash}=require('node:crypto')
const fs=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {EventEmitter}=require('node:events')
const {PassThrough}=require('node:stream')
const {reader,inspect,parseFile}=require('../homebridge-ui/weekly')
const peer={address:'C2:01:02:03:04:05',addressType:'random'}
const confirmed=Object.freeze({...peer,confirm:'idle-only'})
const countdownRequest=Object.freeze({...peer,confirm:'countdown-only'})
const viewCountdown=Object.freeze({...peer,confirm:'view-countdown'})
const rainStatus=Object.freeze({...peer,confirm:'rain-status'})
const viewRain=Object.freeze({...peer,confirm:'view-rain'})
const rainRoutes=[[false,'rainStatus',rainStatus],[true,'viewRain',viewRain]]
const rainLine=n=>'Garden rain indicator | '+n+'\n'
const weeklyRequest=Object.freeze({...peer,confirm:'weekly-status'})
const daysRequest=Object.freeze({...peer,confirm:'cycle-days-status'})
const programRequest=Object.freeze({...peer,confirm:'program-status'})
const viewRequest=Object.freeze({...peer,confirm:'view-program'})
const copyRequest=Object.freeze({...peer,confirm:'copy-draft'})
const manual=Object.freeze({kind:'manual',seconds:61})
const countdownLine=(kind='manual',seconds=61)=>'Garden countdown | '+kind+' | '+seconds+'\n'
const idleLine='Garden idle verified\n'
const block={...peer,name:'Garden',platform:'GalconGarden',enabled:true,enableControl:false}
const estimate='Garden Weekly estimate | Mon Wed Fri | Start 4 | 06:37 | 24 min'
const weeklyProgram={state:'program',pattern:'weekly',line:estimate}
const cycleDetails={days:4,delay:1,at:'06:00',minutes:15}
const cycleLine='Garden Cyclic estimate | 4 days | Delay 1 | 06:00 | 15 min\n'
function expectReview(result) {
  a.match(result.reviewId,/^[0-9a-f]{32}$/)
  a.deepEqual(result,{state:'estimate',line:estimate,reviewId:result.reviewId})
  return {reviewId:result.reviewId}
}
const interval=days=>'Garden Cyclic estimate | '+days+' days\n'
const hostCodes=['platform','inspect-unavailable','one-adapter-needed','radio-unavailable',
  'worker-unavailable','selection-needed','check-discovery','account']
const bindingsRequest=Object.freeze({confirm:'check-bluez-service'})

const samples={'time-idle':true,'cycle-days':3,weekly:estimate,countdown:manual,
  'weekly-status':estimate,'cycle-days-status':3,'program-status':estimate}
function setup(t,probe=async(_binding,_signal,kind)=>samples[kind],options={},initial={platforms:[block]}){
  const dir=fs.mkdtempSync(join(tmpdir(),'weekly-'))
  const file=join(dir,'config.json')
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}))
  const write=(...platforms)=>fs.writeFileSync(file,JSON.stringify({platforms}),{mode:0o600})
  fs.writeFileSync(file,JSON.stringify(initial),{mode:0o600})
  const history=[]
  const handler=reader(file,{allowed:()=>true,...options,probe(...args){
    history.push(args[0])
    return probe(...args)
  }})
  return {handler,write,file,history,read:(body=peer)=>handler.read(body),
    cycle:(body=peer)=>handler.cycleDays(body),time:()=>handler.timeIdle(confirmed),
    refreshWeek:()=>handler.weeklyStatus(weeklyRequest),refreshDays:()=>handler.cycleDaysStatus(daysRequest),
    program:()=>handler.programStatus(programRequest),copy:()=>handler.confirmProgram(copyRequest),
    countdown:()=>handler.countdown(countdownRequest)}
}

test('one settings-only confirmation belongs to a single Weekly read in this editor',async t=>{
  const {handler,history,read}=setup(t)
  const denied={state:'configuration'}
  const elsewhere=setup(t)
  const first=expectReview(await read())
  const last=expectReview(await read())
  a.notEqual(first.reviewId,last.reviewId)
  for(const malformed of [first,null,[],undefined,{},last.reviewId,Object.create(last),
    {...last,...peer},{...last,confirm:'weekly-status'},{...last,line:estimate},
    {reviewId:[last.reviewId]},{reviewId:last.reviewId+'\n'}]){
    a.deepEqual(handler.confirmWeekly(malformed),denied)
  }
  a.deepEqual(elsewhere.handler.confirmWeekly(last),denied)
  a.deepEqual(handler.confirmWeekly(last),{state:'current'})
  a.deepEqual(handler.confirmWeekly(last),denied)
  const earlier=expectReview(await read())
  a.deepEqual(await read({...peer,extra:true}),denied)
  a.deepEqual(handler.confirmWeekly(earlier),denied)
  const unused=expectReview(await read())
  handler.close()
  a.deepEqual(handler.confirmWeekly(unused),denied)
  a.deepEqual(history,[peer,peer,peer,peer])
  a.deepEqual(elsewhere.history,[])
})

test('a refreshed Weekly review is invalid after replacing or removing the saved file',async t=>{
  let now=0
  t.mock.method(performance,'now',()=>now)
  for(const next of [null,block,{...block,_bridge:{disabled:true}},{...block,enabled:false}]){
    const {handler,file,history,write,refreshWeek}=setup(t,()=>{now+=2700;return estimate})
    const ticket=expectReview(await refreshWeek())
    fs.renameSync(file,file+'.old')
    if(next)write(next)
    a.deepEqual(handler.confirmWeekly(ticket),{state:'configuration'})
    fs.renameSync(file+'.old',file)
    a.deepEqual(handler.confirmWeekly(ticket),{state:'configuration'})
    a.deepEqual(history,[peer])
  }
})

test('the offline UI helper matches the two reviewed npm files, including its licence',()=>{
  const sha=file=>createHash('sha256').update(fs.readFileSync(join(__dirname,'../homebridge-ui/vendor',file))).digest('hex')
  a.equal(sha('plugin-ui-utils.mjs'),'b133998b25c0b5245d28c07904f9effce942c2f236bf9bec92528d7e281e3e62')
  a.equal(sha('LICENSE'),'9da9a3349418457d42954dac5f7df93f3f8040bfd0497fc0ad76ce89915511e3')
})
test('a matching status-only binding is rechecked, including a qualified platform',async t=>{
  for(const config of [{platforms:[block]},
    {platforms:[{platform:'Another'},{...block,platform:'homebridge-galcon-garden.GalconGarden',address:peer.address.toLowerCase()}]},
    {platforms:[block],plugins:['homebridge-galcon-garden']}]){
    const {read,history,write}=setup(t,undefined,{},config)
    a.deepEqual(history,[])
    expectReview(await read())
    expectReview(await read())
    write(block,{platform:'Unrelated'})
    a.deepEqual(await read(),{state:'configuration'})
    a.deepEqual(history,[peer,peer])
  }
})
test('the browser cannot supply another peer, a command, path, malformed or extra field',async t=>{
  const {read,cycle,history}=setup(t)
  for(const bad of [null,[],{},false,{address:peer.address},{...peer,addressType:'public'},
    {...peer,address:'C2:01:02:03:04:00'},{...peer,action:'sample'},{...peer,path:'changed'},
    {...peer,mode:'weekly'},{...peer,flag:'--cycle-days'},{...peer,days:3}]){
    a.deepEqual(await read(bad),{state:'configuration'})
    a.deepEqual(await cycle(bad),{state:'configuration'})
  }
  a.deepEqual(history,[])
})
test('timing requires its own exact consent and cannot reuse another action or binding',async t=>{
  const {handler,read,cycle,history}=setup(t)
  const inherited=Object.assign(Object.create({confirm:'idle-only'}),peer)
  for(const body of [null,undefined,false,[],{},peer,inherited,
    ...[true,1,null,'idle','idle-only\n','IDLE-ONLY',['idle-only']].map(confirm=>({...peer,confirm})),
    {...confirmed,address:'C2:01:02:03:04:00'},{...confirmed,addressType:'public'},
    {...confirmed,flag:'--estimate'},{...confirmed,action:'start'},{...confirmed,path:'/'},
    {...confirmed,elapsedMs:1},{...confirmed,[Symbol()]:1},{...confirmed,state:'no-link'},{...confirmed,code:76},
    Object.defineProperty({...confirmed},'extra',{value:true})]){
    a.deepEqual(await handler.timeIdle(body),{state:'configuration'})
  }
  a.deepEqual(await read(confirmed),{state:'configuration'})
  a.deepEqual(await cycle(confirmed),{state:'configuration'})
  a.deepEqual(await handler.checkHost(confirmed),{state:'configuration'})
  a.deepEqual(history,[])
})
test('countdown consent is bound to one route and the exact saved timer',async t=>{
  const {handler,read,cycle,history}=setup(t)
  const inherited=Object.assign(Object.create({confirm:'countdown-only'}),peer)
  for(const body of [null,undefined,false,[],{},peer,inherited,confirmed,
    ...[true,1,null,'countdown','countdown-only\n','COUNTDOWN-ONLY',['countdown-only']].map(confirm=>({...peer,confirm})),
    {...countdownRequest,address:'C2:01:02:03:04:00'},{...countdownRequest,addressType:'public'},
    {...countdownRequest,flag:'--time-idle'},{...countdownRequest,action:'start'},{...countdownRequest,path:'/'},
    {...countdownRequest,seconds:61},{...countdownRequest,[Symbol()]:1},
    Object.defineProperty({...countdownRequest},'extra',{value:true})]){
    a.deepEqual(await handler.countdown(body),{state:'configuration'})
  }
  a.deepEqual(await read(countdownRequest),{state:'configuration'})
  a.deepEqual(await cycle(countdownRequest),{state:'configuration'})
  a.deepEqual(await handler.timeIdle(countdownRequest),{state:'configuration'})
  a.deepEqual(await handler.checkHost(countdownRequest),{state:'configuration'})
  a.deepEqual(history,[])
})
test('the server keeps manual countdown and rain views separate from status-only checks',async()=>{
  const src=fs.readFileSync(require.resolve('../homebridge-ui/server'),'utf8')
  const vendor="await import('./vendor/plugin-ui-utils.mjs')"
  const make=require('node:vm').compileFunction(src.replace(vendor,'vendor')+'\nreturn open',
    ['module','require','process','vendor'])
  let server
  const handlers=new Map(),calls=[]
  class UI{
    onRequest(path,fn){handlers.set(path,fn)}
    ready(){server=this}
    processRequest({path,body}){return handlers.get(path)(body)}
  }
  const load=name=>{
    if(name==='./program-child')return {enabled:()=>false,launch:()=>a.fail('unsupported host')}
    a.equal(name,'./weekly')
    return {reader:()=>({
      viewCountdown:body=>calls.push(['view',body]),countdown:body=>calls.push(['check',body]),
      viewRain:body=>calls.push(['rainView',body]),rainStatus:body=>calls.push(['rainCheck',body])
    })}
  }
  await make({},load,{connected:true,prependOnceListener(){}},{HomebridgePluginUiServer:UI})()
  a.deepEqual(calls,[])
  for(const key of ['/capture-program','/recover-program','/catalog-program','/view-catalog','/check-first-plan',
    '/review-change','/save-change','/cancel-change'])a.equal(handlers.has(key),false)
  await server.processRequest({requestId:'one',path:'/view-countdown',body:viewCountdown})
  await server.processRequest({requestId:'two',path:'/countdown',body:countdownRequest})
  await server.processRequest({requestId:'three',path:'/view-rain',body:viewRain})
  await server.processRequest({requestId:'four',path:'/rain-status',body:rainStatus})
  a.deepEqual(calls,[['view',viewCountdown],['check',countdownRequest],['rainView',viewRain],['rainCheck',rainStatus]])
})
test('both rain routes require their exact confirmation and a single unscoped active link',async t=>{
  const denied={state:'configuration'}
  for(const [enableControl,method,request] of rainRoutes){
    const link={...block,enableControl}
    for(const change of [{enableControl:!enableControl},{enableControl:undefined},{enabled:false},{disabled:true},
      {disabled:null},{_bridge:{disabled:true}},{_bridge:null},{_bridge:{disabled:0}},{plugin_map:null},
      {plugin_map:{}},{addressType:'public'},{platform:undefined},{name:''}]){
      const {handler,history}=setup(t,undefined,{},{platforms:[{...link,...change}]})
      a.deepEqual(await handler[method](request),denied)
      a.deepEqual(history,[])
    }
    const {handler,history}=setup(t,undefined,{},{platforms:[link]})
    let accessed=false
    for(const bad of [null,peer,countdownRequest,viewCountdown,programRequest,enableControl?rainStatus:viewRain,
      {...request,confirm:request.confirm+'\n'},{...request,action:'save'},{...request,days:0},
      {...request,address:'C2:01:02:03:04:06'},{...request,addressType:'public'},
      {...request,[Symbol()]:true},Object.create(request),
      ...Object.keys(request).flatMap(key=>[
        Object.defineProperty({...request},key,{get(){accessed=true;return request[key]}}),
        Object.defineProperty({...request},key,{enumerable:false})
      ])]){
      a.deepEqual(await handler[method](bad),denied)
    }
    a.equal(accessed,false)
    for(const other of [handler.viewProgram,handler.programStatus,handler.timeIdle,handler.viewCountdown,handler.countdown])
      a.deepEqual(await other(request),denied)
    a.deepEqual(history,[])
  }
})
test('rain reads return only one numeric indicator and never grant a copy or change settings',async t=>{
  let mono=0
  t.mock.method(performance,'now',()=>mono)
  for(const [enableControl,method,request] of rainRoutes){
    let indicator=0,code=0
    const kinds=[]
    const {handler,history,copy,file}=setup(t,async(_peer,_signal,kind)=>{
      kinds.push(kind)
      const {result}=await stub(code?[]:['Garden rain indicator | ',String(indicator),'\n'],{kind,code})
      mono+=1800
      return result
    },{},{platforms:[{...block,enableControl}]})
    const saved=fs.readFileSync(file)
    for(indicator=0;indicator<=255;indicator++){
      a.deepEqual(await handler[method](request),{state:'rain-indicator',indicator})
      a.deepEqual(copy(),{state:'configuration'})
    }
    code=75
    a.deepEqual(await handler[method](request),{state:'busy'})
    code=77
    a.deepEqual(await handler[method](request),{state:'unavailable'})
    a.deepEqual(kinds,Array(258).fill('rain-status'))
    a.deepEqual(history,Array(258).fill(peer))
    a.deepEqual(fs.readFileSync(file),saved)
  }
})
test('the rain pipe accepts one exact, quiet ASCII line and no other operation accepts that line',async()=>{
  const kind='rain-status'
  let launched=false
  a.equal(await inspect(peer,AbortSignal.abort(),()=>{launched=true},kind),null)
  a.equal(launched,false)
  for(const line of [idleLine,countdownLine(),cycleLine,estimate+'\n','',rainLine(1)+rainLine(1),
    rainLine(1)+'\n',rainLine(1).trimEnd(),rainLine(1).replace('\n','\r\n'),'x'.repeat(129),
    ...['+1','01','00','-1','-0','256','9999','0.1','1e2',' 2','2 ','1\0','\ufffd'].map(rainLine)]){
    a.equal((await stub([line],{kind})).result,null)
  }
  for(const options of [{code:1},{code:75},{code:76},{code:77},{signal:'SIGTERM'},{diagnostic:true},{disconnect:true}])
    a.equal((await stub([rainLine(1)],{kind,...options})).result,null)
  for(const other of Object.keys(samples))
    a.equal((await stub([rainLine(1)],{kind:other})).result,null)
})
test('invalid rain readings cannot become evidence or leak additional helper detail',async t=>{
  let value,mono=0,accessed=false
  t.mock.method(performance,'now',()=>mono)
  const {handler}=setup(t,()=>{mono+=1801;return value})
  for(value of [null,true,1,'1',estimate,manual,{},[1],Object.create({indicator:1}),
    {indicator:1,days:1},{indicator:0,seconds:0},{indicator:0,[Symbol()]:1},
    {get indicator(){accessed=true;return 1}},Object.defineProperty({},'indicator',{value:0}),
    ...[true,null,'1',-1,-0,0.1,Infinity,NaN,256].map(indicator=>({indicator}))]){
    a.deepEqual(await handler.rainStatus(rainStatus),{state:'unavailable'})
  }
  a.equal(accessed,false)
})
test('both rain routes withdraw under a changed link, revoked permission, time jump or competing request',async t=>{
  let mono=0,wall=0
  t.mock.method(performance,'now',()=>mono)
  t.mock.method(Date,'now',()=>wall)
  for(const [enableControl,method,request] of rainRoutes){
    const link={...block,enableControl}
    for(const [during,state='configuration'] of [
      [f=>f.write({...link,enableControl:!enableControl})],
      [f=>f.write({...link,addressType:'public'})],
      [f=>{fs.renameSync(f.file,f.file+'.old');f.write(link)}],
      [f=>{f.allowed=false}],[f=>f.handler.close(),'unavailable'],
      [()=>{mono-=1},'unavailable'],[()=>{mono+=48200},'expired'],[()=>{wall+=48200},'expired'],
      [f=>f.handler[method](request)],[f=>f.handler.timeIdle(confirmed)],
      [f=>f.handler.retireProgram()],[f=>f.handler.confirmLink({})],[f=>f.handler.confirmWeekly({})],
      [f=>f.handler.reviewChange({})],[f=>f.handler.cancelChange({})]
    ]){
      let finish
      const f=setup(t,()=>new Promise(done=>{finish=done}),{allowed:()=>f.allowed},{platforms:[link]})
      f.allowed=true
      const job=f.handler[method](request)
      mono+=1800
      wall+=1800
      await during(f)
      finish({indicator:1})
      a.deepEqual(await job,{state})
      a.deepEqual(f.history,[peer])
    }
  }
})
test('rain observations withdraw pending and previous Weekly and program copy tickets even on refusal',async t=>{
  let finish,mono=0
  t.mock.method(performance,'now',()=>mono)
  const {handler,read,program,copy}=setup(t,(_peer,_signal,kind)=>{
    if(kind==='rain-status'){mono+=1800;return {indicator:1}}
    return new Promise(done=>{finish=done})
  })
  const denied={state:'configuration'}
  for(const start of [read,program])for(const overlap of [false,true])for(const refused of [false,true]){
    const job=start()
    const attempt=()=>refused?handler.viewRain(viewRain):handler.rainStatus(rainStatus)
    if(overlap)a.deepEqual(await attempt(),refused?denied:{state:'busy'})
    mono+=2700
    finish(estimate)
    const result=await job
    if(!overlap)a.deepEqual(await attempt(),refused?denied:{state:'rain-indicator',indicator:1})
    if(start===program)a.deepEqual(copy(),denied)
    else a.deepEqual(handler.confirmWeekly({reviewId:result.reviewId}),denied)
  }
})
test('rain requests withdraw pending catalog checks without overlapping their helpers',async t=>{
  const date='2031-05-12'
  t.mock.method(Date,'now',()=>Date.parse(date+'T01:00:00Z'))
  for(const [enableControl,method,request] of rainRoutes){
    const actions=[]
    let finish,cancelled=0
    const launch=(_file,{action})=>{
      actions.push(action)
      return {done:new Promise(resolve=>{finish=resolve}),cancel(){cancelled++}}
    }
    const {handler,history}=setup(t,undefined,{launch},{platforms:[{...block,enableControl}]})
    const catalog=enableControl?handler.viewCatalog:handler.catalogProgram
    const job=catalog({...peer,date,zone:'UTC',hour:6,confirm:enableControl?'view-catalog':'catalog-program'})
    a.deepEqual(actions,[enableControl?'view_catalog':'catalog'])
    a.deepEqual(await handler[method](request),{state:'busy'})
    a.equal(cancelled,1)
    finish('catalog:1:-:-')
    a.deepEqual(await job,{state:'blocked'})
    a.deepEqual(history,[])
  }
})
test('a countdown view requires the exact saved manual link and its own explicit consent',async t=>{
  const denied={state:'configuration'},link={...block,enableControl:true}
  for(const change of [{enabled:false},{disabled:true},{_bridge:{disabled:true}},{enableControl:undefined},
    {enableControl:1},{enableControl:false},{enabled:1},{addressType:'public'}]){
    const {handler,history}=setup(t,undefined,{},{platforms:[{...link,...change}]})
    a.deepEqual(await handler.viewCountdown(viewCountdown),denied)
    a.deepEqual(history,[])
  }
  const {handler,history}=setup(t,undefined,{},{platforms:[link]})
  let accessed=false
  for(const body of [peer,null,viewRequest,confirmed,countdownRequest,{...viewCountdown,confirm:'view-countdown\n'},
    {...viewCountdown,address:'C2:01:02:03:04:06'},{...viewCountdown,addressType:'public'},
    {...viewCountdown,seconds:1},{...viewCountdown,action:'start'},{...viewCountdown,[Symbol()]:true},
    ...Object.keys(viewCountdown).map(key=>Object.defineProperty({...viewCountdown},key,
      {get(){accessed=true;return viewCountdown[key]}}))]){
    a.deepEqual(await handler.viewCountdown(body),denied)
  }
  a.equal(accessed,false)
  a.deepEqual(await handler.countdown(countdownRequest),denied)
  a.deepEqual(await handler.countdown(viewCountdown),denied)
  a.deepEqual(await handler.viewProgram(viewCountdown),denied)
  a.deepEqual(history,[])
})
test('manual countdown uses one existing status helper and never grants import permission',async t=>{
  let now=0,line,code
  t.mock.method(performance,'now',()=>now)
  const kinds=[]
  const {handler,history,copy,file}=setup(t,async(_peer,_signal,kind)=>{
    kinds.push(kind)
    const {result}=await stub([line],{kind,code})
    now+=1200
    return result
  },{},{platforms:[{...block,enableControl:true}]})
  const saved=fs.readFileSync(file)
  for(const [kind,seconds] of [['manual',1],['unclassified',10800]]){
    line=countdownLine(kind,seconds)
    a.deepEqual(await handler.viewCountdown(viewCountdown),{state:'countdown',kind,seconds})
    a.deepEqual(copy(),{state:'configuration'})
  }
  line=countdownLine('scheduled',90)
  a.deepEqual(await handler.viewCountdown(viewCountdown),{state:'unavailable'})
  line=''
  code=75
  a.deepEqual(await handler.viewCountdown(viewCountdown),{state:'busy'})
  a.deepEqual(kinds,Array(4).fill('countdown'))
  a.deepEqual(history,Array(4).fill(peer))
  a.deepEqual(fs.readFileSync(file),saved)
})
test('a manual countdown cannot survive a changed binding, a late reply or a competing request',async t=>{
  let mono=0,wall=0
  t.mock.method(performance,'now',()=>mono)
  t.mock.method(Date,'now',()=>wall)
  const link={...block,enableControl:true}
  for(const [during,state='configuration'] of [
    [({write})=>write(block)],[({write})=>write({...link,addressType:'public'})],
    [({file,write})=>{fs.renameSync(file,file+'.old');write(link)}],
    [f=>{f.allowed=false}],[({handler})=>handler.close(),'unavailable'],
    [()=>{mono-=1},'unavailable'],[()=>{mono+=48800},'expired'],[()=>{wall+=48800},'expired'],
    [({handler})=>handler.viewCountdown(viewCountdown)],[({handler})=>handler.viewProgram(viewRequest)],
    [({handler})=>handler.countdown(countdownRequest)],[({handler})=>handler.retireProgram()],
    [({handler})=>handler.confirmWeekly({reviewId:'old'})],[({handler})=>handler.confirmLink({})]
  ]){
    let finish
    const f=setup(t,()=>new Promise(done=>{finish=done}),{limit:60000,allowed:()=>f.allowed},{platforms:[link]})
    f.allowed=true
    const job=f.handler.viewCountdown(viewCountdown)
    mono+=1200
    wall+=1200
    await during(f)
    finish(manual)
    a.deepEqual(await job,{state})
    a.deepEqual(f.history,[peer])
  }
})

function holdProbeClocks(t){
  // A slow configuration read must not consume this test's short deadline
  // before the helper exists. Keep the real abort timer and pipe events.
  t.mock.method(Date,'now',()=>0)
  t.mock.method(performance,'now',()=>0)
}
test('an expired countdown view holds the reader until the helper actually closes',async t=>{
  holdProbeClocks(t)
  let finish,signal
  const {handler,history}=setup(t,(_peer,s)=>new Promise(done=>{signal=s;finish=done}),
    {limit:20},{platforms:[{...block,enableControl:true}]})
  a.deepEqual(await handler.viewCountdown(viewCountdown),{state:'expired'})
  a.equal(signal.aborted,true)
  a.deepEqual(await handler.viewCountdown(viewCountdown),{state:'busy'})
  a.deepEqual(await handler.viewProgram(viewRequest),{state:'busy'})
  finish(manual)
  await new Promise(done=>setImmediate(done))
  a.deepEqual(history,[peer])
})
test('even a refused countdown view withdraws completed and pending import tickets',async t=>{
  let finish,mono=0
  t.mock.method(performance,'now',()=>mono)
  const {handler,read,refreshWeek,program,copy}=setup(t,()=>new Promise(done=>{finish=done}))
  const denied={state:'configuration'}
  for(const start of [read,refreshWeek,program])for(const overlap of [false,true]){
    const job=start()
    if(overlap)a.deepEqual(await handler.viewCountdown(viewCountdown),denied)
    mono+=2700
    finish(estimate)
    const result=await job
    if(!overlap){
      if(start===program)a.deepEqual(result,weeklyProgram)
      else expectReview(result)
      a.deepEqual(await handler.viewCountdown(viewCountdown),denied)
    }
    if(start===program)a.deepEqual(copy(),denied)
    else a.deepEqual(handler.confirmWeekly({reviewId:result.reviewId}),denied)
  }
})
test('each optional program refresh requires a matching operation and exact saved binding',async t=>{
  const {handler,history,read,cycle}=setup(t)
  const routes=[[weeklyRequest,handler.weeklyStatus],[daysRequest,handler.cycleDaysStatus],
    [programRequest,handler.programStatus]]
  for(const [request,action] of routes){
    const others=routes.map(([payload])=>payload).filter(payload=>payload!==request)
    for(const bad of [null,undefined,{},peer,confirmed,countdownRequest,copyRequest,...others,{...request,addressType:'public'},
      {...request,address:'C2:01:02:03:04:06'},{...request,flag:'--read'},{...request,action:'start'},
      {...request,pattern:'weekly'},{...request,reviewId:'existing'},{...request,path:'/'},
      {...request,confirm:true},{...request,confirm:request.confirm+'\n'},
      Object.assign(Object.create({confirm:request.confirm}),peer),{...request,[Symbol()]:1}]){
      a.deepEqual(await action(bad),{state:'configuration'})
    }
    for(const attempt of [read,cycle,handler.timeIdle,handler.countdown,handler.checkHost])
      a.deepEqual(await attempt(request),{state:'configuration'})
  }
  a.deepEqual(history,[])
})
test('one stored program attempt invalidates any Weekly review and cannot create a new one',async t=>{
  let now=0,reply,allowed=true
  t.mock.method(performance,'now',()=>now)
  const modes=[]
  const {read,handler,program,history}=setup(t,(_binding,_signal,kind)=>{
    modes.push(kind)
    now+=2600
    return kind==='weekly'?estimate:reply
  },{allowed:()=>allowed})
  const denied={state:'configuration'}
  const beforeAccessChange=expectReview(await read())
  allowed=false
  a.deepEqual(await program(),{state:'unsupported'})
  allowed=true
  a.deepEqual(handler.confirmWeekly(beforeAccessChange),denied)
  const invalidated=expectReview(await read())
  a.deepEqual(await handler.programStatus(weeklyRequest),denied)
  a.deepEqual(handler.confirmWeekly(invalidated),denied)
  a.deepEqual(modes,['weekly','weekly'])
  for(const [value,expected] of [[estimate,weeklyProgram],
    [cycleDetails,{state:'program',pattern:'cyclic',...cycleDetails}],
    [null,{state:'unavailable'}]]){
    const ticket=expectReview(await read())
    reply=value
    const before=history.length
    const result=await program()
    a.deepEqual(result,expected)
    a.deepEqual(handler.confirmWeekly(ticket),denied)
    a.deepEqual(handler.confirmWeekly({reviewId:result.reviewId}),denied)
    a.deepEqual(history.slice(before),[peer])
    a.equal(modes.at(-1),'program-status')
  }
})
test('a manual link can only view through the explicit idle-first reader and earns no copy ticket',async t=>{
  let now=0,reply=estimate
  const calls=[]
  t.mock.method(performance,'now',()=>now)
  const link={...block,enableControl:true}
  const {handler,program,copy,write}=setup(t,(binding,signal,kind)=>{
    calls.push([binding,kind])
    now+=2700
    return reply
  },{},{platforms:[link]})
  const denied={state:'configuration'}
  a.deepEqual(await setup(t).handler.viewProgram(viewRequest),denied)
  for(const req of [null,peer,programRequest,{...viewRequest,addressType:'public'},{...viewRequest,control:true}]){
    a.deepEqual(await handler.viewProgram(req),denied)
  }
  a.deepEqual(await program(),denied)
  a.deepEqual(calls,[])
  a.deepEqual(await handler.viewProgram(viewRequest),weeklyProgram)
  a.deepEqual(copy(),denied)
  reply=cycleDetails
  a.deepEqual(await handler.viewProgram(viewRequest),{state:'program',pattern:'cyclic',...cycleDetails})
  a.deepEqual(copy(),denied)
  a.deepEqual(calls,[[peer,'program-status'],[peer,'program-status']])
  write(block)
  a.deepEqual(await handler.viewProgram(viewRequest),denied)
  a.equal(calls.length,2)
})
test('viewing rechecks the saved manual link after a read and rejects a replaced file',async t=>{
  let now=0
  t.mock.method(performance,'now',()=>now)
  const {handler,write,history}=setup(t,()=>{
    now+=2700
    write(block)
    return estimate
  },{},{platforms:[{...block,enableControl:true}]})
  a.deepEqual(await handler.viewProgram(viewRequest),{state:'configuration'})
  a.deepEqual(history,[peer])
})
test('stored program replies reject partial, malformed and untrusted probe results',async t=>{
  let now=0,reply
  t.mock.method(performance,'now',()=>now)
  const {program,copy}=setup(t,()=>{now+=2600;return reply})
  for(reply of [true,3,4,6,{days:3},manual,weeklyProgram,estimate+'\n',cycleLine.trim(),[cycleDetails],
    {...cycleDetails,raw:'private'},{...cycleDetails,days:5},{...cycleDetails,delay:0},
    {...cycleDetails,at:'00:00'},{...cycleDetails,minutes:0},Object.create(cycleDetails)]){
    a.deepEqual(await program(),{state:'unavailable'})
    a.deepEqual(copy(),{state:'configuration'})
  }
})
test('copying rechecks the last complete program once in the originating editor without a probe or write',async t=>{
  let now=0,reply=estimate
  t.mock.method(performance,'now',()=>now)
  const {program,copy,history,file,read,handler}=setup(t,()=>{now+=2600;return reply})
  const original=fs.readFileSync(file)
  const elsewhere=reader(file,{allowed:()=>true,probe:()=>a.fail('Unexpected probe')})
  const denied={state:'configuration'}
  a.deepEqual(copy(),denied)
  const ticket=expectReview(await read())
  a.deepEqual(copy(),denied)
  a.deepEqual(handler.confirmWeekly(ticket),{state:'current'})
  const week=await program()
  a.deepEqual(week,weeklyProgram)
  a.deepEqual(elsewhere.confirmProgram(copyRequest),denied)
  Reflect.set(week,'line','changed')
  a.deepEqual(copy(),weeklyProgram)
  a.deepEqual(copy(),denied)
  await program()
  reply={...cycleDetails}
  const cycle=await program()
  reply.days=6
  Reflect.set(cycle,'minutes',56)
  a.deepEqual(copy(),{state:'program',pattern:'cyclic',...cycleDetails})
  a.deepEqual(copy(),denied)
  a.deepEqual(history,[peer,peer,peer,peer])
  a.deepEqual(fs.readFileSync(file),original)
  elsewhere.close()
})
test('a copy attempt consumes the program even on wrong consent, extra data, invalid fields or a different peer',async t=>{
  let now=0
  t.mock.method(performance,'now',()=>now)
  const {program,copy,history,handler}=setup(t,()=>{now+=2600;return estimate})
  const bad=[null,undefined,false,[],{},peer,confirmed,countdownRequest,weeklyRequest,daysRequest,programRequest,
    {...copyRequest,addressType:'public'},{...copyRequest,address:'C2:01:02:03:04:06'},
    {...copyRequest,confirm:'copy-draft\n'},{...copyRequest,confirm:['copy-draft']},
    {...copyRequest,reviewId:'x'},{...copyRequest,line:estimate},{...copyRequest,...cycleDetails},
    {...copyRequest,[Symbol()]:1},Object.create(copyRequest),Object.assign(Object.create(null),copyRequest),
    Object.defineProperty({...copyRequest},'confirm',{get:()=>copyRequest.confirm})]
  for(const body of bad){
    a.deepEqual(await program(),weeklyProgram)
    a.deepEqual(handler.confirmProgram(body),{state:'configuration'})
    a.deepEqual(copy(),{state:'configuration'})
  }
  a.equal(history.length,bad.length)
})
test('confirming a program checks both clocks and the entire saved-file check within five minutes',async t=>{
  let wall=0,mono=0
  t.mock.method(Date,'now',()=>wall)
  t.mock.method(performance,'now',()=>mono)
  const {program,copy,file}=setup(t,()=>{wall+=2600;mono+=2600;return estimate})
  const denied={state:'configuration'}
  for(const [wallMs,monoMs,valid] of [[2600,2600,true],[299999,299999.9,true],
    [300000,2600],[2600,300000],[2599,2600],[2600,2599],[NaN,2600],[2600,NaN]]){
    wall=mono=0
    a.deepEqual(await program(),weeklyProgram)
    wall=wallMs
    mono=monoMs
    a.deepEqual(copy(),valid?weeklyProgram:denied)
    wall=mono=2700
    a.deepEqual(copy(),denied)
  }
  wall=mono=0
  await program()
  const stat=fs.lstatSync
  t.mock.method(fs,'lstatSync',(...args)=>{
    if(args[0]===file)wall=300000
    return stat(...args)
  })
  a.deepEqual(copy(),denied)
})
test('program copy rejects changed or replaced settings, lost access and a closed child',async t=>{
  let now=0,allowed=true
  t.mock.method(performance,'now',()=>now)
  for(const change of [
    ({write})=>write({...block,enableControl:true}),({write})=>write({...block,programDraft:'replacement'}),
    ({file})=>fs.renameSync(file,file+'.old'),({file,write})=>{fs.renameSync(file,file+'.old');write(block)},
    ()=>{allowed=false},({handler})=>handler.close()
  ]){
    const actions=setup(t,()=>{now+=2600;return estimate},{allowed:()=>allowed})
    a.deepEqual(await actions.program(),weeklyProgram)
    change(actions)
    a.deepEqual(actions.copy(),{state:'configuration'})
    allowed=true
    a.deepEqual(actions.copy(),{state:'configuration'})
    a.deepEqual(actions.history,[peer])
  }
})
test('any later read attempt retires copy permission, even if the attempt fails before a probe',async t=>{
  let now=0,allowed=true,reply=estimate
  t.mock.method(performance,'now',()=>now)
  const actions=setup(t,(_binding,_signal,kind)=>{now+=2600;return kind==='program-status'?reply:samples[kind]},
    {allowed:()=>allowed})
  const {program,copy,handler}=actions
  for(const attempt of [actions.read,actions.cycle,actions.refreshWeek,actions.refreshDays,actions.time,actions.countdown,
    ()=>handler.checkHost({}),()=>handler.programStatus(peer),()=>handler.read(null),
    ()=>{reply=null;return program()},()=>{allowed=false;return program()}]){
    reply=estimate
    a.deepEqual(await program(),weeklyProgram)
    await attempt()
    allowed=true
    a.deepEqual(copy(),{state:'configuration'})
  }
})
test('another request during a program read prevents the late response from clearing rain advice or authorizing a copy',async t=>{
  let now=0,finish
  t.mock.method(performance,'now',()=>now)
  const {program,copy,read,handler,history}=setup(t,()=>new Promise(resolve=>{finish=resolve}))
  const denied={state:'configuration'}
  for(const [attempt,reply] of [[program,{state:'busy'}],[read,{state:'busy'}],[()=>handler.read(null),denied],
    [copy,denied],[()=>handler.confirmWeekly({reviewId:'stale'}),denied]]){
    const pending=program()
    a.deepEqual(await attempt(),reply)
    now+=2600
    finish(estimate)
    a.deepEqual(await pending,{state:'unavailable'})
    a.deepEqual(copy(),denied)
  }
  a.equal(history.length,5)
})
test('only a current stored program can clear rain advice after another request or a loss of host access',async t=>{
  let now=0
  t.mock.method(performance,'now',()=>now)
  const denied={state:'configuration'}
  for(const value of [estimate,cycleDetails])for(const action of ['access','retire','link','rain']){
    let finish,allowed=true
    const {handler,program,copy,history}=setup(t,()=>new Promise(done=>{finish=done}),{allowed:()=>allowed})
    const job=program()
    if(action==='access')allowed=false
    if(action==='retire')handler.retireProgram()
    if(action==='link')a.deepEqual(handler.confirmLink({}),denied)
    if(action==='rain')a.deepEqual(await handler.rainStatus(rainStatus),{state:'busy'})
    now+=2700
    finish(value)
    a.deepEqual(await job,action==='access'?denied:{state:'unavailable'})
    allowed=true
    a.deepEqual(copy(),denied)
    // A new, fully verified read can still offer one copy.
    const fresh=program()
    now+=2700
    finish(value)
    const expected=value===estimate?weeklyProgram:{state:'program',pattern:'cyclic',...cycleDetails}
    a.deepEqual(await fresh,expected)
    a.deepEqual(copy(),expected)
    a.deepEqual(copy(),denied)
    a.deepEqual(history,[peer,peer])
  }
})
test('status and program checks require monotonic settling time and reject either clock at the deadline',async t=>{
  let wall=1000,mono=1000,advance
  t.mock.method(Date,'now',()=>wall)
  t.mock.method(performance,'now',()=>mono)
  const modes=[]
  const {time,countdown,refreshWeek,refreshDays,program,history}=setup(t,(_binding,_signal,kind)=>{
    modes.push(kind)
    wall+=advance[0]
    mono+=advance[1]
    return samples[kind]
  },{limit:60000},{platforms:[{...block,platform:'homebridge-galcon-garden.GalconGarden',address:peer.address.toLowerCase()}]})
  const cases=[[0,0],[1199,1199.9],[8750,1199.9],[1200,1200,1200],[10,1200.1,1201],
    [8800,2599.9,8800],[1,2600,2600],[8750,8749.9,8750],[40000,49999.1,50000],
    [0,50000],[50000,0],[50000,1200],[-1,100],[-1,1200]]
  for(const [wallMs,monoMs,elapsedMs] of cases){
    advance=[wallMs,monoMs]
    const failure={state:Math.max(monoMs,wallMs)>=50000||wallMs<0?'expired':'unavailable'}
    a.deepEqual(await time(),elapsedMs?{state:'idle',elapsedMs}:failure)
    a.deepEqual(await countdown(),elapsedMs?{state:'countdown',...manual}:failure)
    const paired=elapsedMs&&monoMs>=2600
    if(paired)expectReview(await refreshWeek())
    else a.deepEqual(await refreshWeek(),failure)
    a.deepEqual(await refreshDays(),paired?{state:'interval',days:3}:failure)
    a.deepEqual(await program(),paired?weeklyProgram:failure)
  }
  a.deepEqual(modes,cases.flatMap(()=>['time-idle','countdown','weekly-status','cycle-days-status','program-status']))
  a.deepEqual(history,modes.map(()=>peer))
})
test('countdown returns only the observed kind and seconds, without reclassifying or reusing a result',async t=>{
  let mono=0,reply
  t.mock.method(performance,'now',()=>mono)
  const {countdown,time,read,cycle,handler}=setup(t,()=>{mono+=1200;return reply})
  for(const kind of ['manual','unclassified'])for(const seconds of [1,61,10800]){
    reply={kind,seconds}
    a.deepEqual(await countdown(),{state:'countdown',kind,seconds})
    a.deepEqual(await time(),{state:'unavailable'})
    a.deepEqual(await read(),{state:'unavailable'})
    a.deepEqual(await cycle(),{state:'unavailable'})
    a.deepEqual(await handler.checkHost({}),{state:'unavailable'})
  }
  for(reply of [true,3,estimate,idleLine,'check-discovery',countdownLine(),null,{},[manual],
    {...manual,kind:'scheduled'},{...manual,kind:'idle'},{...manual,address:peer.address},Object.create(manual),
    ...[0,-1,61.5,10801,'61',true,null,NaN,Infinity].map(seconds=>({...manual,seconds}))]){
    a.deepEqual(await countdown(),{state:'unavailable'})
  }
})
test('only an idle verification can produce timing, and its result cannot serve another route',async t=>{
  let reply
  const {time,read,cycle,handler}=setup(t,()=>reply)
  for(reply of [null,false,1,3,'true',idleLine,estimate,'check-discovery',{state:'idle',elapsedMs:1}]){
    a.deepEqual(await time(),{state:'unavailable'})
  }
  reply=true
  a.deepEqual(await read(),{state:'unavailable'})
  a.deepEqual(await cycle(),{state:'unavailable'})
  a.deepEqual(await handler.checkHost({}),{state:'unavailable'})
})
test('the local host action accepts only {} before linking and receives no binding',async()=>{
  const calls=[]
  let code
  const handler=reader(undefined,{allowed:()=>true,probe:(binding,_signal,kind)=>{
    calls.push([binding,kind])
    return code
  }})
  for(const bad of [null,undefined,false,0,'',[],peer,{address:null},{flag:'--estimate'},{path:'/'},
    {action:'scan'},{[Symbol()]:1},Object.create(peer),Object.defineProperty({},'hidden',{value:true})]){
    a.deepEqual(await handler.checkHost(bad),{state:'configuration'})
  }
  a.deepEqual(await handler.read(peer),{state:'configuration'})
  a.deepEqual(await handler.cycleDays(peer),{state:'configuration'})
  a.deepEqual(await handler.timeIdle(confirmed),{state:'configuration'})
  a.deepEqual(await handler.countdown(countdownRequest),{state:'configuration'})
  a.deepEqual(await handler.programStatus(programRequest),{state:'configuration'})
  a.deepEqual(calls,[])
  const replies=[...hostCodes,'check-discovery\n','other',estimate,3,true,{result:'account'},null]
  for(code of replies){
    a.deepEqual(await handler.checkHost({}),hostCodes.includes(code)?
      {state:'host',result:code}:{state:'unavailable'})
  }
  a.deepEqual(calls,replies.map(()=>[undefined,'check-host']))
})
test('a host result can never serve as a timer reading',async t=>{
  const {read,cycle,handler,history}=setup(t,()=> 'check-discovery')
  a.deepEqual(await read(),{state:'unavailable'})
  a.deepEqual(await cycle(),{state:'unavailable'})
  a.deepEqual(await handler.checkHost({}),{state:'host',result:'check-discovery'})
  a.deepEqual(history,[peer,peer,undefined])
})
test('the local action caps its deadline at nine seconds even when the timer budget is longer',async t=>{
  let clock=0,elapsed=8999
  t.mock.method(Date,'now',()=>clock)
  const handler=reader(undefined,{allowed:()=>true,limit:50000,probe:()=>{
    clock+=elapsed
    return 'selection-needed'
  }})
  a.deepEqual(await handler.checkHost({}),{state:'host',result:'selection-needed'})
  elapsed=9000
  a.deepEqual(await handler.checkHost({}),{state:'unavailable'})
})
test('the optional service check needs one selection result in this child and exact consent',async()=>{
  const calls=[]
  let host,reply='bluez-registered',allowed=true
  const make=()=>reader(undefined,{allowed:()=>allowed,probe:(binding,_,kind)=>{
    calls.push([binding,kind])
    return kind==='check-host'?host:reply
  }})
  const handler=make(),check=()=>handler.checkBluez(bindingsRequest)
  const denied={state:'configuration'}
  a.deepEqual(await check(),denied)
  for(host of hostCodes){
    a.deepEqual(await handler.checkHost({}),{state:'host',result:host})
    if(host!=='selection-needed')a.deepEqual(await check(),denied)
  }
  a.deepEqual(calls,hostCodes.map(()=>[undefined,'check-host']))
  host='selection-needed'
  for(const body of [null,undefined,{},true,[],peer,{...bindingsRequest,...peer},{confirm:'check-host'},{confirm:'check-bluez'},
    Object.create(bindingsRequest),{...bindingsRequest,[Symbol()]:true},
    Object.defineProperty({},'confirm',{value:'check-bluez-service'})]){
    await handler.checkHost({})
    a.deepEqual(await handler.checkBluez(body),denied)
    a.deepEqual(await check(),denied)
  }
  let accessed=false
  await handler.checkHost({})
  a.deepEqual(await handler.checkBluez({get confirm(){accessed=true;return 'check-bluez-service'}}),denied)
  a.equal(accessed,false)
  a.ok(calls.every(([,kind])=>kind==='check-host'))
  const permitted=['bluez-registered','bluez-absent','bindings-unavailable']
  for(reply of [...permitted,'bindings-ready','check-discovery','selection-needed',null,'private']){
    calls.length=0
    await handler.checkHost({})
    a.deepEqual(await make().checkBluez(bindingsRequest),denied)
    a.deepEqual(await check(),permitted.includes(reply)?{state:'bluez',result:reply}:{state:'unavailable'})
    a.deepEqual(await check(),denied)
    a.deepEqual(calls,[[undefined,'check-host'],[undefined,'check-bluez']])
  }
  await handler.checkHost({})
  allowed=false
  a.deepEqual(await check(),{state:'unsupported'})
  allowed=true
  a.deepEqual(await check(),denied)
})
test('an older local check cannot grant or complete a bindings check after another action',async()=>{
  let release,slow='check-host'
  const handler=reader(undefined,{allowed:()=>true,probe:(_binding,_signal,kind)=>
    kind===slow?new Promise(done=>{release=done}):'selection-needed'})
  const check=()=>handler.checkBluez(bindingsRequest)
  const host=handler.checkHost({})
  a.deepEqual(await check(),{state:'configuration'})
  release('selection-needed')
  a.deepEqual(await host,{state:'unavailable'})
  a.deepEqual(await check(),{state:'configuration'})
  slow='check-bluez'
  for(const attempt of [()=>handler.confirmLink({}),()=>handler.confirmProgram({}),
    ()=>handler.confirmWeekly({}),()=>handler.read(null),()=>handler.retireProgram()]){
    await handler.checkHost({})
    await attempt()
    a.deepEqual(await check(),{state:'configuration'})
  }
  await handler.checkHost({})
  const current=check()
  a.deepEqual(await handler.checkHost({}),{state:'busy'})
  release('bluez-registered')
  a.deepEqual(await current,{state:'unavailable'})
  a.deepEqual(await check(),{state:'configuration'})
})
test('both clocks bound the selection and the separate nine-second import',async t=>{
  let wall=0,tick=0,delay=0,imports=0
  t.mock.method(Date,'now',()=>wall)
  t.mock.method(performance,'now',()=>tick)
  const handler=reader(undefined,{allowed:()=>true,probe:(_binding,_signal,kind)=>{
    if(kind==='check-host')return 'selection-needed'
    imports++
    tick+=delay
    return 'bluez-registered'
  }})
  for(const [ms,elapsed] of [[-1,0],[0,-1],[300000,0],[0,300000]]){
    await handler.checkHost({})
    wall+=ms
    tick+=elapsed
    a.deepEqual(await handler.checkBluez(bindingsRequest),{state:'configuration'})
  }
  a.equal(imports,0)
  for(const [gap,time,expected] of [[0,9000,false],[299999,1,false],[0,8999,true]]){
    await handler.checkHost({})
    tick+=gap
    delay=time
    a.deepEqual(await handler.checkBluez(bindingsRequest),expected?
      {state:'bluez',result:'bluez-registered'}:{state:'unavailable'})
  }
  a.equal(imports,3)
})
test('ambiguous, unbound, disabled, manual, untrusted or changed settings cannot yield a reading',async t=>{
  const {write,file}=setup(t)
  const history=[]
  async function refused(){
    // Pin this exact invalid file so a stale window cannot mask a missing
    // access or parser check. None of the timer actions may start the helper.
    const client=reader(file,{allowed:()=>true,probe:(...args)=>history.push(args)})
    for(const [operation,body] of [['read',peer],['cycleDays',peer],['timeIdle',confirmed],
      ['countdown',countdownRequest],['weeklyStatus',weeklyRequest],['cycleDaysStatus',daysRequest],
      ['programStatus',programRequest]]){
      a.deepEqual(await client[operation](body),{state:'configuration'},operation)
    }
    client.close()
  }
  for (const changed of [[],[block,block],[{platform:'Other'}],
    ...[{addressType:undefined},{enabled:false},{disabled:true},{enableControl:true},
      {enableControl:undefined},{enableControl:0},{_bridge:{disabled:true}},{duration:5},
      {name:undefined},{name:' '},{name:'a'.repeat(49)},{name:'a\nb'},
      {address:'FF:FF:FF:FF:FF:FF'}].map(o=>[{...block,...o}])]){
    write(...changed)
    await refused()
  }
  for(const bad of ['{',JSON.stringify({platforms:[block],disabledPlugins:['homebridge-galcon-garden']}),
    ...[[],['another'],'homebridge-galcon-garden',null].map(plugins=>JSON.stringify({platforms:[block],plugins})),
    '{"platforms":[],"platfo\\u0072ms":['+JSON.stringify(block)+']}']){
    fs.writeFileSync(file,bad)
    await refused()
  }
  write(block)
  fs.chmodSync(file,0o666)
  await refused()
  fs.chmodSync(file,0o600)
  fs.renameSync(file,file+'.saved')
  fs.symlinkSync(file+'.saved',file)
  await refused()
  a.deepEqual(history,[])
})
test('a saved draft that changes after the server opens blocks all timer actions but leaves host checks available',async t=>{
  const {handler,write,read,cycle,refreshWeek,refreshDays,program,time,countdown,history}=
    setup(t,async()=> 'check-discovery')
  write({...block,programDraft:'replacement'})
  for(const run of [read,cycle,refreshWeek,refreshDays,program,time,countdown])a.deepEqual(await run(),{state:'configuration'})
  a.deepEqual(history,[])
  a.deepEqual(await handler.checkHost({}),{state:'host',result:'check-discovery'})
  a.deepEqual(history,[undefined])
})
test('config parser ignores JSON punctuation inside quoted fields but detects duplicate keys',()=>{
  const data={devices:[{'x"\\ : {}':'{ } "a": 7',x:'},'},{x:2}]}
  a.deepEqual(parseFile(Buffer.from(JSON.stringify(data))),data)
  a.throws(()=>parseFile(Buffer.from('{"a":[{"x":0,"\\u0078":1}]}')))
  a.throws(()=>parseFile(Buffer.from([123,34,250,34,58,48,125])))
})
test('replacement during a read invalidates even an identical configuration',async t=>{
  for(const action of ['read','cycle','time','countdown']){
    const {file,write,history,[action]:run}=setup(t,async(_binding,_signal,kind)=>{
      fs.renameSync(file,file+'.old')
      write(block)
      return samples[kind]
    })
    a.deepEqual(await run(),{state:'configuration'})
    a.deepEqual(history,[peer])
  }
})
const refreshActions={time:'time-idle',countdown:'countdown',refreshWeek:'weekly-status',refreshDays:'cycle-days-status',
  program:'program-status'}
for(const action of Object.keys(refreshActions))test('a revoked status-only binding discards pending '+action+' and blocks reuse',async t=>{
  let mono=0,release
  t.mock.method(performance,'now',()=>mono)
  for(const change of [{enabled:false},{enableControl:true},{addressType:'public'}]){
    const {[action]:run,write,history}=setup(t,()=>new Promise(resolve=>{release=resolve}))
    const pending=run()
    write({...block,...change})
    mono+=2600
    release(samples[refreshActions[action]])
    a.deepEqual(await pending,{state:'configuration'})
    a.deepEqual(await run(),{state:'configuration'})
    a.deepEqual(history,[peer])
  }
})
test('all timer actions recheck the saved file after a failed, busy or late helper',async t=>{
  const busy=(await stub([],{code:75})).result
  let mono=0,finish
  t.mock.method(performance,'now',()=>mono)
  for(const action of ['read','cycle',...Object.keys(refreshActions)]){
    for(const [result,change,state='unavailable'] of [
      [()=>null,({write})=>write({...block,enableControl:true})],
      [()=>{throw Error('private')},({file})=>fs.writeFileSync(file,'{')],
      [()=>busy,({write})=>write({...block,enabled:false}),'busy'],
      [()=>{mono+=50000;return null},({write})=>write({...block,programDraft:'changed'}),'expired']
    ]){
      const actions=setup(t,()=>finish())
      finish=result
      a.deepEqual(await actions[action](),{state})
      finish=()=>{change(actions);return result()}
      a.deepEqual(await actions[action](),{state:'configuration'})
      a.deepEqual(actions.history,[peer,peer])
    }
  }
})
test('a blocked second timer lookup still detects a revoked binding without launching another helper',async t=>{
  let release
  const {read,cycle,write,history}=setup(t,()=>new Promise(resolve=>{release=resolve}))
  const first=read()
  a.deepEqual(await cycle(),{state:'busy'})
  write({...block,enabled:false})
  const second=await cycle()
  release(null)
  a.deepEqual(second,{state:'configuration'})
  a.deepEqual(await first,{state:'configuration'})
  a.deepEqual(history,[peer])
})
test('unsupported host, child failure and a closed modal never return a reading',async t=>{
  const offline=setup(t,null,{allowed:()=>false})
  a.deepEqual(await offline.read(),{state:'unsupported'})
  a.deepEqual(await offline.cycle(),{state:'unsupported'})
  a.deepEqual(await offline.time(),{state:'unsupported'})
  a.deepEqual(await offline.countdown(),{state:'unsupported'})
  a.deepEqual(await offline.program(),{state:'unsupported'})
  a.deepEqual(await offline.handler.checkHost({}),{state:'unsupported'})
  a.deepEqual(offline.history,[])
  const lost=setup(t,async()=>{throw Error('address omitted')})
  a.deepEqual(await lost.read(),{state:'unavailable'})
  a.deepEqual(await lost.cycle(),{state:'unavailable'})
  a.deepEqual(await lost.time(),{state:'unavailable'})
  a.deepEqual(await lost.countdown(),{state:'unavailable'})
  a.deepEqual(await lost.handler.checkHost({}),{state:'unavailable'})
  a.equal(lost.history.length,5)
  const {handler,read,history}=setup(t,(_,signal)=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>resolve(estimate))
  }))
  const pending=read()
  a.deepEqual(await read(),{state:'busy'})
  a.deepEqual(await handler.cycleDays(peer),{state:'busy'})
  a.deepEqual(await handler.checkHost({}),{state:'busy'})
  handler.close()
  a.deepEqual(await pending,{state:'unavailable'})
  a.deepEqual(await read(),{state:'unsupported'})
  a.deepEqual(await handler.cycleDays(peer),{state:'unsupported'})
  a.deepEqual(await handler.checkHost({}),{state:'unsupported'})
  a.equal(history.length,1)
})
for(const action of Object.keys(refreshActions))test('closing a '+action+' check vetoes its late response and retires all actions',async t=>{
  let mono=0,aborted=false
  t.mock.method(performance,'now',()=>mono)
  const actions=setup(t,(_binding,signal,kind)=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>{aborted=true;resolve(samples[kind])})
  }))
  const {handler,read,cycle,time,countdown,history}=actions
  const pending=actions[action]()
  mono+=1200
  handler.close()
  a.equal(aborted,true)
  a.deepEqual(await pending,{state:'unavailable'})
  for(const run of [time,countdown,actions.refreshWeek,actions.refreshDays,actions.program,cycle,read,()=>handler.checkHost({})])a.deepEqual(await run(),{state:'unsupported'})
  a.deepEqual(history,[peer])
})
test('a Cyclic request shares the Weekly lock and returns only an allowed integer',async t=>{
  let release
  const modes=[]
  const {read,cycle,history}=setup(t,(_binding,_signal,kind)=>{
    modes.push(kind)
    return new Promise(resolve=>{release=resolve})
  })
  const replies=[3,4,6,0,2,5,7,3.1,'3',true,{days:3},estimate,null]
  for(const days of replies){
    const pending=cycle()
    a.deepEqual(await read(),{state:'busy'})
    a.deepEqual(await cycle(),{state:'busy'})
    release(days)
    a.deepEqual(await pending,[3,4,6].includes(days)?{state:'interval',days}:{state:'unavailable'})
  }
  const weekly=read()
  a.deepEqual(await cycle(),{state:'busy'})
  release(estimate)
  expectReview(await weekly)
  a.deepEqual(modes,[...replies.map(()=>'cycle-days'),'weekly'])
  a.deepEqual(history,modes.map(()=>peer))
})
test('closing a modal cancels the Cyclic helper and retires both actions',async t=>{
  let aborted=false
  const {handler,read,cycle,history}=setup(t,(_binding,signal)=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>{aborted=true;resolve(3)})
  }))
  const pending=cycle()
  handler.close()
  a.equal(aborted,true)
  a.deepEqual(await pending,{state:'unavailable'})
  a.deepEqual(await read(),{state:'unsupported'})
  a.deepEqual(await cycle(),{state:'unsupported'})
  a.deepEqual(history,[peer])
})
test('disconnect aborts an outstanding host check and discards even a valid late code',async t=>{
  let aborted=false
  const {handler,read,cycle,history}=setup(t,(_binding,signal)=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>{aborted=true;resolve('check-discovery')})
  }))
  const pending=handler.checkHost({})
  handler.close()
  a.equal(aborted,true)
  a.deepEqual(await pending,{state:'unavailable'})
  a.deepEqual(await handler.checkHost({}),{state:'unsupported'})
  a.deepEqual(await read(),{state:'unsupported'})
  a.deepEqual(await cycle(),{state:'unsupported'})
  a.deepEqual(history,[undefined])
})
test('late success cannot survive an aborted request',async t=>{
  holdProbeClocks(t)
  const {read,history}=setup(t,(_,signal)=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>resolve(estimate))
  }),{limit:10})
  a.deepEqual(await read(),{state:'expired'})
  a.equal(history.length,1)
})

const lines={weekly:estimate+'\n','cycle-days':interval(3),'check-host':'check-discovery\n',
  'weekly-status':estimate+'\n','cycle-days-status':interval(3),'program-status':cycleLine,
  'time-idle':idleLine,countdown:countdownLine()}
for(const action of Object.keys(lines))test(action+' timeout keeps all actions busy until process close',async t=>{
  const kills=[]
  const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,
    stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
    kill(signal){kills.push(signal);return true}})
  holdProbeClocks(t)
  const {read,cycle,time,countdown,refreshWeek,refreshDays,program,handler,history}=setup(t,(binding,signal,kind)=>history.length===1?
    inspect(binding,signal,()=>child,kind):kind==='cycle-days'?3:estimate,{limit:20})
  // A clean-looking line is never sufficient while the helper still owns its pipes.
  let reply
  const start={weekly:read,'cycle-days':cycle,'weekly-status':refreshWeek,'cycle-days-status':refreshDays,
    'program-status':program,'check-host':()=>handler.checkHost({}),'time-idle':time,countdown}
  const pending=start[action]().then(value=>{reply=value})
  a.equal(history.length,1)
  child.stdout.write(lines[action])
  for(const run of Object.values(start))a.deepEqual(await run(),{state:'busy'})
  await new Promise(done=>setTimeout(done,50))
  a.deepEqual(kills,['SIGKILL'])
  a.deepEqual(reply,{state:action==='check-host'?'unavailable':'expired'})
  for(const run of Object.values(start))a.deepEqual(await run(),{state:'busy'})
  a.equal(history.length,1)
  child.emit('close',0,null)
  await pending
  await new Promise(done=>setImmediate(done))
  if(action==='weekly')a.deepEqual(await cycle(),{state:'interval',days:3})
  else expectReview(await read())
  a.equal(history.length,2)
})

test('a cancelled or expired import stays busy until the helper closes and never grants a retry',async()=>{
  for(const close of [false,true]){
    const kills=[]
    const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,
      stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
      kill(signal){kills.push(signal);return true}})
    let launches=0
    const handler=reader(undefined,{allowed:()=>true,limit:200,probe:(binding,signal,kind)=>
      kind==='check-host'?'selection-needed':inspect(binding,signal,()=>{launches++;return child},kind)})
    const host=()=>handler.checkHost({})
    a.deepEqual(await host(),{state:'host',result:'selection-needed'})
    const result=handler.checkBluez(bindingsRequest)
    child.stdout.write('bluez-registered\n')
    if(close)handler.close()
    a.deepEqual(await result,{state:'unavailable'})
    a.deepEqual(kills,['SIGKILL'])
    a.deepEqual(await host(),{state:close?'unsupported':'busy'})
    child.emit('close',0,null)
    await new Promise(done=>setImmediate(done))
    a.deepEqual(await handler.checkBluez(bindingsRequest),{state:close?'unsupported':'configuration'})
    a.equal(launches,1)
    if(!close)a.deepEqual(await host(),{state:'host',result:'selection-needed'})
    handler.close()
  }
})

test('the modal can close before a pending probe rejects without leaking its error',async t=>{
  let fail,reply
  const {handler,read,history}=setup(t,()=>new Promise((_,reject)=>{fail=reject}),{limit:1000})
  const pending=read().then(value=>{reply=value})
  handler.close()
  await new Promise(done=>setImmediate(done))
  a.deepEqual(reply,{state:'unavailable'})
  fail(Error('private'))
  await pending
  await new Promise(done=>setImmediate(done))
  a.deepEqual(await read(),{state:'unsupported'})
  a.equal(history.length,1)
})

function stub(reply,{code=0,signal=null,diagnostic=false,disconnect=false,kind='weekly'}={}){
  const controller=new AbortController()
  const bluez=kind==='check-bluez',host=kind==='check-host'||bluez
  const flags={weekly:'--estimate','check-host':'--editor-access','check-bluez':'--check-discovery-support','cycle-days':'--cycle-days',
    'weekly-status':'--weekly-status','cycle-days-status':'--cycle-days-status','program-status':'--program-status',
    'time-idle':'--time-idle',countdown:'--countdown','rain-status':'--rain-status'}
  let killed=0
  function start(file,argv,options){
    a.equal(file,'/usr/bin/python3')
    const script=bluez?'bluez_select.py':host?'check_host.py':'editor_weekly.py'
    a.deepEqual(argv,[bluez?'-IB':'-ISB',join(__dirname,'..','setup',script),flags[kind]])
    a.deepEqual(options,{cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},shell:false,stdio:['pipe','pipe','pipe']})
    const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,
      stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){killed++;return true}})
    let request=''
    child.stdin.on('data',b=>{request+=b})
    child.stdin.on('end',()=>{
      a.equal(request,host?'':JSON.stringify(peer)+'\n')
      for(const bit of reply)child.stdout.write(bit)
      if(diagnostic)child.stderr.write('lost')
      if(disconnect)controller.abort()
      child.emit('close',code,signal)
    })
    return child
  }
  return inspect(host?undefined:peer,controller.signal,start,kind).then(result=>({result,killed}))
}
test('the isolated bindings pipe receives no identifier and accepts only exact, quiet replies',async()=>{
  const kind='check-bluez'
  for(const code of ['bluez-registered','bluez-absent','bindings-unavailable']){
    a.deepEqual(await stub([code,'\n'],{kind}),{result:code,killed:0})
    a.equal((await stub([code+'\n'],{kind:'check-host'})).result,null)
    for(const options of [{code:1},{signal:'SIGTERM'},{diagnostic:true},{disconnect:true}]){
      a.equal((await stub([code+'\n'],{kind,...options})).result,null)
    }
  }
  for(const line of ['bluez-registered','bluez-registered\r\n','bluez-registered\nprivate\n','bindings-ready\n','bluez-absent\nextra\n','x'.repeat(129),
    ...hostCodes.map(code=>code+'\n'),...Object.values(lines)]){
    a.equal((await stub([line],{kind})).result,null)
  }
  a.equal((await stub([],{kind,code:75})).result,null)
  let spawned=false
  const abort=new AbortController(),start=()=>{spawned=true}
  a.equal(await inspect(peer,abort.signal,start,kind),null)
  abort.abort()
  a.equal(await inspect(undefined,abort.signal,start,kind),null)
  a.equal(spawned,false)
})
test('only the observed four Cyclic settings can pass from a clean helper to the host',async t=>{
  const details=cycleDetails,line=cycleLine
  for(const kind of ['cycle-days','cycle-days-status','program-status']){
    const good=await stub([line.slice(0,13),line.slice(13)],{kind})
    a.deepEqual(good.result,details)
    for(const bad of [line.trim(),line+line,line+'\n',line.replace('Delay 1','Delay 0'),
      line.replace('4 days','5 days'),line.replace('06:00','00:00'),line.replace('06:00','12:01'),
      line.replace('15 min','0 min'),line.replace('15 min','60 min'),line.replace('06:00','25:00')]){
      a.equal((await stub([bad],{kind})).result,null)
    }
  }
  const {cycle}=setup(t,()=>details)
  a.deepEqual(await cycle(),{state:'interval',...details})
  for(const extra of [{days:'4'},{delay:0},{delay:true},{at:'12:37'},{minutes:0},{raw:'private'}]){
    const other=setup(t,()=>({...details,...extra}))
    a.deepEqual(await other.cycle(),{state:'unavailable'})
  }
})
test('Cyclic counter notice uses only a clean stored read, retires a prior plan and grants no copy',async t=>{
  const kind='program-status',line='Garden Cyclic counter | 3\n'
  const {result}=await stub([line.slice(0,-2),'3\n'],{kind})
  a.equal(typeof result,'symbol')
  for(const bad of [line.trim(),line+line,line.replace('3','1'),line.replace('3','4'),line+'\0']){
    a.equal((await stub([bad],{kind})).result,null)
  }
  for(const opts of [{code:1},{signal:'SIGTERM'},{diagnostic:true},{disconnect:true}]){
    a.equal((await stub([line],{kind,...opts})).result,null)
  }
  for(const other of ['cycle-days','cycle-days-status','weekly','weekly-status','rain-status'])
    a.equal((await stub([line],{kind:other})).result,null)
  let now=0,wait=2700,value=estimate
  t.mock.method(performance,'now',()=>now)
  const observe=()=>{now+=wait;return value}
  const {program,copy,cycle}=setup(t,observe)
  a.deepEqual(await program(),weeklyProgram)
  value=result
  a.deepEqual(await program(),{state:'cycle-counter'})
  a.deepEqual(copy(),{state:'configuration'})
  a.deepEqual(await cycle(),{state:'unavailable'})
  const manual=setup(t,observe,{},{platforms:[{...block,enableControl:true}]})
  a.deepEqual(await manual.handler.viewProgram(viewRequest),{state:'cycle-counter'})
  a.deepEqual(manual.copy(),{state:'configuration'})
  wait=2599
  a.deepEqual(await program(),{state:'unavailable'})
})
test('the stored program pipe accepts exactly one complete estimate and no interval alone',async()=>{
  const kind='program-status'
  const week=estimate+'\n'
  for(const [line,result] of [[week,estimate],[cycleLine,cycleDetails]]){
    a.deepEqual(await stub([line.slice(0,-1),'\n'],{kind}),{result,killed:0})
    for(const opts of [{code:1},{signal:'SIGTERM'},{diagnostic:true},{disconnect:true}]){
      a.equal((await stub([line],{kind,...opts})).result,null)
    }
  }
  for(const bad of ['',...[3,4,6].map(interval),week+cycleLine,cycleLine+week,week+week,week+'\0',
    week.replace('Mon Wed Fri','Fri Mon'),week.replace('Start 4','Start 5'),week.replace('06:37','24:00'),
    estimate,week.replace('\n','\r\n'),idleLine,countdownLine(),'account\n']){
    a.equal((await stub([bad],{kind})).result,null)
  }
})

test('a temporary conflict is distinct only on a clean, empty timer pipe',async t=>{
  for(const kind of Object.keys(lines)){
    const conflict=await stub([],{code:75,kind})
    if(kind==='check-host')a.equal(conflict.result,null)
    else a.equal(typeof conflict.result,'symbol')
    if(kind==='countdown'){
      const {countdown}=setup(t,()=>conflict.result)
      a.deepEqual(await countdown(),{state:'busy'})
    }
    for(const opts of [{diagnostic:true},{disconnect:true},{signal:'SIGTERM'}]){
      a.equal((await stub([],{code:75,kind,...opts})).result,null)
    }
    for(const out of [' ', 'busy', ...Object.values(lines)]){
      a.equal((await stub([out],{code:75,kind})).result,null)
    }
  }
})
const planReads=[
  ['weekly',f=>f.read()],['cycle-days',f=>f.cycle()],
  ['weekly-status',f=>f.refreshWeek()],['cycle-days-status',f=>f.refreshDays()],
  ['program-status',f=>f.program()],['program-status',f=>f.handler.viewProgram(viewRequest),true]
]
test('only a clean empty program helper exit can suggest checking Rain off',async()=>{
  const code=77
  const {result,killed}=await stub([],{code})
  a.equal(killed,0)
  a.equal(typeof result,'symbol')
  a.equal(Symbol.keyFor(result),undefined)
  a.notEqual(result,(await stub([],{code:75})).result)
  for(const kind of new Set(planReads.map(([kind])=>kind))){
    a.deepEqual(await stub([],{kind,code}),{result,killed:0})
    for(const opts of [{diagnostic:true},{disconnect:true},{signal:'SIGTERM'},{code:'77'},{code:78}])
      a.equal((await stub([],{kind,code,...opts})).result,null)
    for(const out of [' ','\0','check-rain','{"state":"check-rain"}\n','x'.repeat(129),...Object.values(lines)])
      a.equal((await stub([out],{kind,code})).result,null)
  }
  for(const kind of ['time-idle','countdown','check-host','check-bluez'])
    a.equal((await stub([],{kind,code})).result,null)
})
test('a real child closing with 77 returns a refusal and retires both kinds of review',async t=>{
  const {spawn}=require('node:child_process')
  let now=0
  t.mock.method(performance,'now',()=>now)
  for(const [kind,run,view] of planReads){
    let reply=estimate,calls=0
    const f=setup(t,(binding,signal,route)=>{
      if(reply){now+=2600;return reply}
      return inspect(binding,signal,(_file,argv,options)=>{
        a.equal(argv[2],kind==='weekly'?'--estimate':'--'+kind)
        calls++
        // No helper script or socket. Exercise real pipe closure and exit status.
        const child=spawn(process.execPath,['-e',
          'process.stdin.resume(); process.stdin.once("end",()=>{process.exitCode=77})'],options)
        child.once('close',()=>{if(kind.endsWith('-status'))now+=1200})
        return child
      },route)
    },{},{platforms:[{...block,enableControl:!!view}]})
    const saved=fs.readFileSync(f.file)
    if(!view){
      const ticket=expectReview(await f.read())
      reply=null
      a.deepEqual(await run(f),{state:'check-rain'})
      a.deepEqual(f.handler.confirmWeekly(ticket),{state:'configuration'})
      reply=estimate
      a.deepEqual(await f.program(),weeklyProgram)
    }
    reply=null
    a.deepEqual(await run(f),{state:'check-rain'})
    a.equal(calls,view?1:2)
    a.deepEqual(f.copy(),{state:'configuration'})
    a.deepEqual(fs.readFileSync(f.file),saved)
  }
})
test('a Cyclic refusal retires the Weekly ticket before releasing the modal lock',async t=>{
  const refusal=(await stub([],{kind:'cycle-days',code:77})).result
  let finish
  const f=setup(t,(_peer,_signal,kind)=>kind==='weekly'?estimate:new Promise(done=>{finish=done}))
  const ticket=expectReview(await f.read())
  const pending=f.cycle()
  finish(refusal)
  // The probe can release the lock a microtask before the reply is delivered.
  await Promise.resolve()
  a.deepEqual(f.handler.confirmWeekly(ticket),{state:'configuration'})
  a.deepEqual(await pending,{state:'configuration'})
})
test('an admitted Cyclic check retires both delivered and still pending Weekly reviews',async t=>{
  const refusal=(await stub([],{kind:'cycle-days',code:77})).result
  for(const value of [null,refusal])for(const delivered of [false,true]){
    let finish
    const f=setup(t,(_peer,_signal,kind)=>kind==='weekly'?new Promise(done=>{finish=done}):value)
    const weekly=f.read()
    finish(estimate)
    // Let the probe release the lock without delivering the Weekly reply.
    await Promise.resolve()
    const ticket=delivered?expectReview(await weekly):null
    const result=await f.cycle()
    a.deepEqual(result,{state:value===refusal?'check-rain':'unavailable'})
    if(delivered)a.deepEqual(f.handler.confirmWeekly(ticket),{state:'configuration'})
    else a.deepEqual(await weekly,{state:'configuration'})
  }
})
test('a refusal needs only status settling and is bound to this editor, access and deadline',async t=>{
  const refusal=(await stub([],{code:77})).result
  let mono=0,wall=0
  t.mock.method(performance,'now',()=>mono)
  t.mock.method(Date,'now',()=>wall)
  for(const [kind,run,view] of planReads){
    const minimum=kind.endsWith('-status')?1200:0
    for(const [elapsed,delta,state,change] of [
      [minimum,0,'check-rain'],[minimum-1,2600,'unavailable'],
      [2600,2600,'check-rain'],[50000,1,'expired'],[1200,50000,'expired'],[1200,-1,'expired'],
      [1200,1200,'configuration',f=>f.write({...block,enableControl:!view})],
      [1200,1200,'configuration',f=>{f.allowed=false}],
      [1200,1200,'configuration',f=>f.handler.retireProgram()],
      [1200,1200,'configuration',async f=>a.deepEqual(await run(f),{state:'busy'})],
      [1200,1200,'unavailable',f=>f.handler.close()]
    ]){
      let finish
      const f=setup(t,()=>new Promise(done=>{finish=done}),{allowed:()=>f.allowed},
        {platforms:[{...block,enableControl:!!view}]})
      f.allowed=true
      const pending=run(f)
      mono+=elapsed
      wall+=delta
      if(change)await change(f)
      finish(refusal)
      a.deepEqual(await pending,{state})
      a.deepEqual(f.history,[peer])
      a.deepEqual(f.copy(),{state:'configuration'})
    }
  }
})
test('the refusal cannot be forged as a value or reused for timing, countdown or host checks',async t=>{
  let mono=0,reply=(await stub([],{code:77})).result
  t.mock.method(performance,'now',()=>mono)
  const probe=()=>{mono+=2600;return reply}
  const f=setup(t,probe),view=setup(t,probe,{},{platforms:[{...block,enableControl:true}]})
  const unavailable={state:'unavailable'}
  for(const run of [f.time,f.countdown,()=>view.handler.viewCountdown(viewCountdown),()=>f.handler.checkHost({})])
    a.deepEqual(await run(),unavailable)
  for(reply of [77,'check-rain',{state:'check-rain'},Symbol('check-rain'),Symbol.for('check-rain')])
    for(const [,run,manual] of planReads)a.deepEqual(await run(manual?view:f),unavailable)
})
test('only clean, empty timing, rain and stored-program pipes can report an opening failure',async()=>{
  const code=76,accepted=['time-idle','program-status','rain-status']
  for(const other of [...Object.keys(lines),'rain-status','check-bluez'])if(!accepted.includes(other))
    a.equal((await stub([],{kind:other,code})).result,null)
  for(const kind of accepted){
    const {result,killed}=await stub([],{kind,code})
    a.equal(killed,0)
    a.equal(typeof result,'symbol')
    a.equal(Symbol.keyFor(result),undefined)
    a.notEqual(result,(await stub([],{kind,code:75})).result)
    a.notEqual(result,(await stub([],{kind,code:77})).result)
    for(const opts of [{diagnostic:true},{disconnect:true},{signal:'SIGTERM'},{code:'76'}])
      a.equal((await stub([],{kind,code,...opts})).result,null)
    for(const out of [' ', '\0','no-link','{"state":"no-link"}\n','x'.repeat(129),...Object.values(lines)])
      a.equal((await stub([out],{kind,code})).result,null)
  }
})
test('missed openings on both stored routes require a current request, permission and deadline',async t=>{
  const lost=(await stub([],{kind:'program-status',code:76})).result
  let mono=0,wall=0
  t.mock.method(performance,'now',()=>mono)
  t.mock.method(Date,'now',()=>wall)
  for(const [,run,view] of planReads.filter(([kind])=>kind==='program-status')){
    for(const [elapsed,delta,state,change] of [
      [0,0,'no-link'],[13250,13250,'no-link'],[50000,1,'expired'],[1,50000,'expired'],[1,-1,'expired'],
      [10,10,'configuration',f=>f.write({...block,enableControl:!view})],
      [10,10,'configuration',f=>{f.allowed=false}],
      [10,10,'configuration',f=>f.handler.retireProgram()],
      [10,10,'configuration',async f=>a.deepEqual(await run(f),{state:'busy'})],
      [10,10,'unavailable',f=>f.handler.close()]
    ]){
      let finish
      const f=setup(t,()=>new Promise(done=>{finish=done}),{allowed:()=>f.allowed},
        {platforms:[{...block,enableControl:!!view}]})
      f.allowed=true
      const pending=run(f)
      mono+=elapsed
      wall+=delta
      if(change)await change(f)
      finish(lost)
      a.deepEqual(await pending,{state})
      a.deepEqual(f.history,[peer])
      a.deepEqual(f.copy(),{state:'configuration'})
    }
  }
})
test('the failed stored opening retires existing copy rights without providing another',async t=>{
  let mono=0,lost=false
  t.mock.method(performance,'now',()=>mono)
  const f=setup(t,async(_binding,_signal,kind)=>{
    if(lost)return (await stub([],{kind,code:76})).result
    mono+=2700
    return estimate
  })
  const ticket=expectReview(await f.read())
  lost=true
  a.deepEqual(await f.program(),{state:'no-link'})
  a.deepEqual(f.handler.confirmWeekly(ticket),{state:'configuration'})
  lost=false
  a.deepEqual(await f.program(),weeklyProgram)
  lost=true
  a.deepEqual(await f.program(),{state:'no-link'})
  a.deepEqual(f.copy(),{state:'configuration'})
  a.equal(f.history.length,4)
})
test('a failed opening grants no status, timing or review and still requires the current binding and deadline',async t=>{
  const lost=(await stub([],{kind:'time-idle',code:76})).result
  let mono=0,wall=0,reply=lost,advance=[0,0]
  t.mock.method(performance,'now',()=>mono)
  t.mock.method(Date,'now',()=>wall)
  const {handler,history,time,countdown,read,cycle,refreshWeek,refreshDays,program,write}=setup(t,()=>{
    mono+=advance[0]
    wall+=advance[1]
    return reply
  })
  const result=await time()
  a.deepEqual(result,{state:'no-link'})
  a.deepEqual(history,[peer])
  a.deepEqual(handler.confirmWeekly({reviewId:result.reviewId}),{state:'configuration'})
  advance=[2600,2600]
  a.deepEqual(await time(),result)
  a.deepEqual(await program(),result)
  for(const run of [read,cycle,countdown,refreshWeek,refreshDays,()=>handler.checkHost({})])
    a.deepEqual(await run(),{state:'unavailable'})
  for(reply of [76,'no-link',result,Symbol('no-link'),Symbol.for('no-link')])
    for(const run of [time,program])a.deepEqual(await run(),{state:'unavailable'})
  reply=lost
  for(advance of [[50000,0],[0,50000],[1500,-1]])a.deepEqual(await time(),{state:'expired'})
  advance=[100,100]
  const pending=time()
  write({...block,enableControl:true})
  a.deepEqual(await pending,{state:'configuration'})
})
test('the countdown pipe accepts exactly one canonical positive snapshot on a clean exit',async()=>{
  const kind='countdown',valid=lines.countdown
  for(const label of ['manual','unclassified'])for(const seconds of [1,61,10800]){
    const line=countdownLine(label,seconds)
    a.deepEqual(await stub([line.slice(0,-2),line.slice(-2)],{kind}),{result:{kind:label,seconds},killed:0})
  }
  for(const line of ['',valid.trim(),valid.replace('\n','\r\n'),valid+'\n',valid+valid,valid+'\0',
    ' '+valid,valid+'x'.repeat(128),Buffer.concat([Buffer.from(valid),Buffer.from([255])]),
    ...['idle','scheduled','unknown','Manual','manual ','manual | 1',''].map(label=>countdownLine(label)),
    ...[0,-1,10801,100000,'','061','+61','61.0','6e1',' 61','61 ','０１','1\n2'].map(n=>countdownLine('manual',n))]){
    a.equal((await stub([line],{kind})).result,null)
  }
  for(const opts of [{code:1},{signal:'SIGTERM'},{diagnostic:true},{disconnect:true}]){
    const r=await stub([valid],{kind,...opts})
    a.equal(r.result,null)
    if(opts.diagnostic||opts.disconnect)a.equal(r.killed,1)
  }
  for(const [other,line] of Object.entries(lines))if(other!==kind){
    a.equal((await stub([line],{kind})).result,null)
    a.equal((await stub([valid],{kind:other})).result,null)
  }
})
test('the timing pipe accepts only the exact idle marker after clean close',async()=>{
  const kind='time-idle'
  a.deepEqual(await stub([Buffer.from('Garden idle '),Buffer.from('verified\n')],{kind}),{result:true,killed:0})
  for(const line of ['',idleLine.trim(),idleLine.replace('\n','\r\n'),idleLine+idleLine,idleLine+'\0',
    idleLine+'x'.repeat(128),'Garden idle verified 1200\n',estimate+'\n',interval(3),'account\n',
    Buffer.concat([Buffer.from(idleLine),Buffer.from([255])])]){
    a.equal((await stub([line],{kind})).result,null)
  }
  for(const opts of [{code:1},{signal:'SIGTERM'},{diagnostic:true},{disconnect:true}]){
    const r=await stub([idleLine],{kind,...opts})
    a.equal(r.result,null)
    if(opts.diagnostic||opts.disconnect)a.equal(r.killed,1)
  }
  for(const other of ['weekly','cycle-days','check-host']){
    a.equal((await stub([idleLine],{kind:other})).result,null)
  }
})
test('only the exact schedule line survives the pipe, and only on a clean exit',async()=>{
  a.deepEqual(await stub([estimate,'\n']),{result:estimate,killed:0})
  for(const line of ['',estimate,estimate+'\r\n',estimate+'\n\n',estimate+'\nmore\n',estimate+'x'.repeat(100)+'\n',
    ...['Fri Mon','Mon Mon','foo',''].map(days=>estimate.replace('Mon Wed Fri',days)+'\n'),
    ...['60 min','1.5 min','00 min','2 min\n3 min'].map(m=>estimate.replace('24 min',m)+'\n')]){
    a.equal((await stub([line])).result,null)
  }
  for(const opts of [{code:1},{signal:'SIGTERM'},{diagnostic:true},{disconnect:true}]){
    const r=await stub([estimate+'\n'],opts)
    a.equal(r.result,null)
    if(opts.diagnostic||opts.disconnect)a.equal(r.killed,1)
  }
})
test('the isolated Cyclic pipe accepts only the exact 3, 4 or 6 day line on clean exit',async()=>{
  const kind='cycle-days'
  for(const n of [3,4,6]){
    const line=interval(n)
    a.deepEqual(await stub([line.slice(0,-7),line.slice(-7)],{kind}),{result:n,killed:0})
    a.deepEqual(await stub([line]),{result:null,killed:0})
  }
  for(const line of ['',estimate+'\n',interval(3).trim(),interval(3)+'\n',interval(3)+interval(4),
    interval(3).replace('\n','\r\n'),interval(3).replace('days','hours'),interval(3)+'\0',
    interval(3)+'x'.repeat(128),...[0,1,2,5,7,12,'03','3.0','+3','3 ','３'].map(interval)]){
    a.equal((await stub([line],{kind})).result,null)
  }
  for(const opts of [{code:1},{signal:'SIGTERM'},{diagnostic:true},{disconnect:true}]){
    const r=await stub([interval(3)],{kind,...opts})
    a.equal(r.result,null)
    if(opts.diagnostic||opts.disconnect)a.equal(r.killed,1)
  }
  let launches=0
  a.equal(await inspect(peer,new AbortController().signal,()=>{launches++},'--other'),null)
  a.equal(launches,0)
})
test('the isolated local check sends EOF and accepts only one bare code on a clean exit',async()=>{
  const kind='check-host'
  for(const code of hostCodes){
    a.deepEqual(await stub([code,'\n'],{kind}),{result:code,killed:0})
    for(const timer of ['weekly','cycle-days'])a.equal((await stub([code+'\n'],{kind:timer})).result,null)
  }
  for(const line of ['',estimate+'\n',interval(3),'account','account\r\n','account\n\n','account\nplatform\n',
    'other\n',' account\n','{"result":"account"}\n','account\n\0','x'.repeat(129)]){
    a.equal((await stub([line],{kind})).result,null)
  }
  for(const opts of [{code:1},{signal:'SIGTERM'},{diagnostic:true},{disconnect:true}]){
    const r=await stub(['selection-needed\n'],{kind,...opts})
    a.equal(r.result,null)
    if(opts.diagnostic||opts.disconnect)a.equal(r.killed,1)
  }
  let launches=0
  for(const [binding,mode] of [[peer,kind],[undefined,'weekly'],[undefined,'cycle-days'],[undefined,'time-idle'],
    [undefined,'countdown'],[undefined,'program-status']]){
    a.equal(await inspect(binding,new AbortController().signal,()=>{launches++},mode),null)
  }
  a.equal(launches,0)
})

test('Rain Off reports a failed opening only for an unchanged, current helper response',async t=>{
  const lost=(await stub([],{kind:'rain-status',code:76})).result
  let mono=0,wall=0
  t.mock.method(performance,'now',()=>mono)
  t.mock.method(Date,'now',()=>wall)
  for(const [manual,method,body] of rainRoutes){
    for(const failure of ['link','changed','expired','closed','forged','clash']){
      const f=setup(t,async()=>{
        mono+=13100
        wall+=failure==='expired'?55000:13100
        if(failure==='changed')f.write({...block,enableControl:!manual})
        if(failure==='closed')f.handler.close()
        if(failure==='clash')await f.handler[method](body)
        return failure==='forged'?{state:'no-link'}:lost
      },{},{platforms:[{...block,enableControl:manual}]})
      const answer=await f.handler[method](body)
      const expected={link:'no-link',changed:'configuration',expired:'expired',
        closed:'unavailable',forged:'unavailable',clash:'configuration'}[failure]
      a.deepEqual(answer,{state:expected},method+' '+failure)
    }
  }
})
