'use strict'

// Private synthetic configs, in-memory pipes and a simulated status adapter.
// Nothing starts Python, scans the host or sends a device command.
const {test}=require('node:test')
const a=require('node:assert/strict')
const {EventEmitter}=require('node:events')
const fs=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {reader}=require('../homebridge-ui/weekly')
const {attempt}=require('../setup/status.cjs')
const {Adapter}=require('../transport')
const name='GL7001A--ABC1DEF'
const request={name,confirm:'link-timer'}
const peer={address:'C2:01:02:03:04:05',addressType:'random'}
const idle={verified:true,mode:'idle',active:false,seconds:0}
const config={platform:'GalconGarden',name:'Garden',enabled:true,enableControl:false,
  ...peer,duration:60,maximumDuration:300}
const draft={platform:'GalconGarden',name:'My draft',enabled:false,enableControl:false}
const turn=()=>new Promise(resolve=>setImmediate(resolve))

function clock(t){
  const time={wall:1800000000000,mono:0,advance(ms){this.mono+=ms;this.wall+=ms}}
  t.mock.method(Date,'now',()=>time.wall)
  t.mock.method(performance,'now',()=>time.mono)
  return time
}
function fixture(t,options={}){
  const folder=fs.mkdtempSync(join(tmpdir(),'garden-link-'))
  const file=join(folder,'config.json')
  const replace=(document={platforms:[]})=>{
    fs.writeFileSync(file+'.new',typeof document==='string'?document:JSON.stringify(document),{mode:0o600})
    fs.renameSync(file+'.new',file)
  }
  if(!options.missing)replace(options.document)
  const f={calls:[],checks:[],input:[],signals:[],kills:[],closed:0,scans:0,replace,file}
  function start(command,args,settings){
    const local=args.at(-1)==='--editor-access'
    if(!local)f.scans++
    f.calls.push({command,args,settings})
    if(!local && options.spawnError)throw Error(name)
    const stdio=settings.stdio.map(()=>new EventEmitter())
    const [stdin,stdout,stderr,selected]=stdio
    const child=Object.assign(new EventEmitter(),{stdin,stdout,stderr,stdio,exitCode:null,signalCode:null,
      kill:sig=>f.kills.push(sig)})
    const send=(pipe,data)=>pipe.emit('data',Buffer.from(data))
    const finish=(code=0,sig=null)=>{
      child.exitCode=code
      child.signalCode=sig
      child.emit('exit',code,sig)
      child.emit('close',code,sig)
    }
    stdin.end=data=>{
      f.input.push(data)
      if(local){
        f.host=()=>{
          options.onHost?.(f)
          send(stdout,(options.host??'check-discovery')+'\n')
          finish()
        }
        if(!options.holdHost)queueMicrotask(f.host)
      }else{
        const found={name,...peer,seenAt:Math.floor(Date.now()/1000),...options.found}
        f.scan=()=>{
          options.onScan?.(f)
          const text=options.output??JSON.stringify(found)
          if(options.noise)send(options.noise==='stdout'?stdout:stderr,name)
          if(options.broken!==undefined)(options.broken==='child'?child:stdio[options.broken]).emit('error',Error(name))
          if(text.length){
            send(selected,text.slice(0,9))
            send(selected,text.slice(9))
          }
          finish(options.code,options.signal)
        }
        if(!options.holdScan)queueMicrotask(f.scan)
      }
    }
    return child
  }
  function makeLinkAdapter(binding){
    f.checks.push(binding)
    options.onCreate?.(f)
    return {binding:{address:binding.address,addressType:binding.addressType,control:binding.enableControl},
      sample(signal){
        f.signals.push(signal)
        f.homeSession=this.homeSession
        options.onStatus?.(f)
        if(options.stall)return new Promise(()=>{})
        if(options.statusError)throw Error(peer.address)
        return Promise.resolve(options.sample??idle)
      },
      close(){f.closed++;options.onClose?.(f)}
    }
  }
  f.reader=reader(file,{allowed:()=>options.allowed!==false,start,makeLinkAdapter})
  f.run=async(body=request)=>{
    const result=await f.reader.linkTimer(body)
    if(result.state==='verified')f.linkId=result.linkId
    return result
  }
  f.confirm=(body={linkId:f.linkId})=>f.reader.confirmLink(body)
  t.after(()=>{f.reader.close();fs.rmSync(folder,{recursive:true,force:true})})
  return f
}

test('Linux service host check and both discovery routes run without inherited capabilities',
  {skip:process.platform!=='linux'},async t=>{
  const read=fs.readFileSync
  t.mock.method(fs,'readFileSync',function(file,...args){
    if(file==='/proc/thread-self/status')return 'CapInh:\t0400\nCapPrm:\t0400\nCapEff:\t0400\nCapAmb:\t0400\n'
    return read.call(this,file,...args)
  })
  clock(t)
  for(const direct of [true,false]){
    const f=fixture(t,{host:direct?'check-discovery':'selection-needed'})
    a.equal((await f.run()).state,'verified')
    a.equal(f.calls.length,2)
    for(const [i,call] of f.calls.entries()){
      a.equal(call.command,'/usr/bin/setpriv')
      a.deepEqual(call.args.slice(0,6),['--no-new-privs','--inh-caps=-all','--ambient-caps=-all','--',
        '/usr/bin/python3',i===1&&!direct?'-IB':'-ISB'])
      a.equal(call.args.at(-1),i===0?'--editor-access':'--match-status')
      a.equal(call.settings.stdio.length,i===0?3:4)
    }
  }
})

test('first link uses only the selected host route, canonical pipes and one confirmed idle check',async t=>{
  const time=clock(t)
  for(const direct of [true,false]){
    const host=direct?'check-discovery':'selection-needed'
    const addressType=direct?'random':'public'
    const start=time.wall
    const f=fixture(t,{host,found:{addressType},onHost:()=>time.advance(1100),
      onScan:()=>time.advance(12000),onStatus:()=>time.advance(9400)})
    const expected={...config,addressType}
    const original=fs.readFileSync(f.file)
    a.deepEqual(f.calls,[])
    const verified=await f.run()
    a.match(f.linkId,/^[0-9a-f]{32}$/)
    a.deepEqual(verified,{state:'verified',config:expected,elapsedMs:9400,linkId:f.linkId})
    const env={PATH:'/usr/bin:/bin',LC_ALL:'C'},stdio=['pipe','pipe','pipe']
    const setup=join(__dirname,'..','setup')
    a.deepEqual(f.calls,[
      {command:'/usr/bin/python3',args:['-ISB',join(setup,'check_host.py'),'--editor-access'],
        settings:{cwd:'/',shell:false,env,stdio}},
      {command:'/usr/bin/python3',args:[direct?'-ISB':'-IB',join(setup,direct?'find_timer.py':'bluez_select.py'),
        '--match-status'],settings:{cwd:'/',shell:false,env:{...env,GARDEN_SETUP_END_MS:String(start+90000)},
          stdio:[...stdio,'pipe']}}])
    a.deepEqual(f.input,[undefined,name+'\n'])
    a.deepEqual(f.checks,[expected])
    a.equal(f.homeSession,false)
    a.equal(f.signals.length,1)
    a.equal(f.closed,1)
    verified.config={...config,enableControl:true}
    a.deepEqual(f.confirm(),{state:'current',config:expected})
    a.deepEqual(f.confirm(),{state:'configuration'})
    a.equal(f.calls.length,2)
    a.deepEqual(fs.readFileSync(f.file),original)
  }
})

test('exact, explicit link confirmation only, including refusal of getters, invisible data and paths',async t=>{
  const f=fixture(t)
  let called=false
  for(const bad of [null,true,{},[],Object.create(request),Object.assign(Object.create(null),request),
    {name},{...request,confirm:'link'},{...request,confirm:'link-timer\n'},
    {...request,[Symbol()]:true},{...request,address:peer.address},{...request,command:'scan'},
    {...request,path:'other'},{...request,get name(){called=true;return name}},
    Object.defineProperty({...request},'x',{value:1}),
    ...['','ABC1DEF',name.toLowerCase(),name+'1',name+'\n',name.slice(0,-1),'GL7001A--ABC1DEG',
      'GL7001A--1234 56',name+' ',[name],true].map(name=>({...request,name}))]){
    a.deepEqual(await f.run(bad),{state:'configuration'})
  }
  a.equal(called,false)
  a.deepEqual(f.calls,[])
})

test('accept only a first setup or one unbound, disabled Garden draft and an allowed plugin',async t=>{
  clock(t)
  for(const document of [{},{platforms:[]},{platforms:[{platform:'Other'},draft]},
    {plugins:['homebridge-galcon-garden'],platforms:[{...draft,platform:'homebridge-galcon-garden.GalconGarden',
      duration:120,maximumDuration:600,programDraft:'saved'}]}]){
    const f=fixture(t,{document})
    a.equal((await f.run()).state,'verified')
  }
  for(const document of ['{"platforms":[],"platforms":[]}',{platforms:null},[],{plugins:[]},
    {disabledPlugins:['homebridge-galcon-garden']},{platforms:[draft,draft]},{platforms:[config]},
    ...[{name:''},{disabled:true},{_bridge:{disabled:true}},{accessory:null},{enabled:true},
      {enabled:null},{addressType:'public'},{address:null},{...peer},{enableControl:true},{enableControl:'false'},
      {duration:0},{maximumDuration:1},{programDraft:3}].map(v=>({platforms:[{...draft,...v}]}))]){
    const f=fixture(t,{document})
    a.deepEqual(await f.run(),{state:'configuration'})
    a.deepEqual(f.calls,[])
  }
})

test('the saved revision must be present and unchanged through host check, selection and status shutdown',async t=>{
  clock(t)
  for(const phase of ['missing','mode','replace','onHost','onScan','onStatus','onClose']){
    const f=fixture(t,{missing:phase==='missing',[phase]:v=>v.replace()})
    if(phase==='missing'||phase==='replace')f.replace()
    if(phase==='mode')fs.chmodSync(f.file,0o666)
    a.deepEqual(await f.run(),{state:'configuration'},phase)
    a.equal(f.scans,['onScan','onStatus','onClose'].includes(phase)?1:0)
    a.equal(f.signals.length,['onStatus','onClose'].includes(phase)?1:0)
    a.deepEqual(f.confirm(),{state:'configuration'})
  }
})

test('a blocked host cannot choose a path, scan or contact any timer',async t=>{
  for(const host of ['platform','account','radio-unavailable','one-adapter-needed','worker-unavailable',
    'inspect-unavailable','bad','check-discovery\n']){
    const f=fixture(t,{host})
    a.deepEqual(await f.run(),{state:['platform','account'].includes(host)?'unsupported':'unavailable'})
    a.equal(f.calls.length,1)
    a.equal(f.checks.length,0)
  }
  const f=fixture(t,{allowed:false})
  a.deepEqual(await f.run(),{state:'unsupported'})
  a.equal(f.calls.length,0)
})

test('no retry or identifying output for an ambiguous, stale, damaged or wrong selection',async t=>{
  const time=clock(t)
  const exact=JSON.stringify({name,...peer,seenAt:time.wall/1000})
  for(const options of [{code:3,output:''},{code:3},{code:1},{signal:'SIGTERM'},{spawnError:true},
    {found:{name:'GL7001A--0000000'}},{found:{seenAt:time.wall/1000-1}},{found:{seenAt:time.wall/1000+1}},
    {found:{address:peer.address.toLowerCase()}},{found:{addressType:'other'}},{found:{control:true}},
    ...['',exact+'\n',exact+exact,' '+exact,'{"name":"bad",'+exact.slice(1),'x'.repeat(241),Buffer.alloc(240,255)]
      .map(output=>({output})),{noise:'stderr'},{noise:'stdout'},...[0,1,2,3,'child'].map(broken=>({broken}))]){
    const f=fixture(t,options)
    a.deepEqual(await f.run(),{state:options.code===3 && options.output===''?'not-found':'unavailable'})
    a.equal(f.scans,1)
    a.equal(f.checks.length,0)
    a.deepEqual(f.confirm(),{state:'configuration'})
  }
})

test('only a verified idle sample can authorize staging, never watering, timeout or transport failure',async t=>{
  for(const detail of [{mode:'program'},{mode:'manual'},{active:true},{seconds:1},{verified:false},null]){
    const f=fixture(t,detail?{sample:{...idle,...detail}}:{statusError:true})
    a.deepEqual(await f.run(),{state:'unverified'})
    a.equal(f.signals.length,1)
    a.equal(f.closed,1)
    a.deepEqual(f.confirm(),{state:'configuration'})
  }
})

test('clock changes, late scans and late samples cannot grant a fresh setup window',async t=>{
  const time=clock(t)
  for(const phase of ['onHost','onScan','onStatus','onClose']){
    for(const shift of [()=>time.advance(90000),()=>{time.mono+=2000},()=>{time.wall--}]){
      const f=fixture(t,{[phase]:shift})
      a.deepEqual(await f.run(),{state:'expired'})
      a.equal(f.checks.length,phase==='onStatus'||phase==='onClose'?1:0)
      a.deepEqual(f.confirm(),{state:'configuration'})
    }
  }
})

test('no second modal action, no late selection after abort and no overlap with a host check',async t=>{
  for(const stage of ['holdHost','holdScan']){
    const f=fixture(t,{[stage]:true})
    const link=f.run()
    await turn()
    a.deepEqual(await f.run(),{state:'busy'})
    a.deepEqual(await f.reader.checkHost({}),{state:'busy'})
    f.reader.close()
    a.deepEqual(await link,{state:'unavailable'})
    a.deepEqual(f.kills,[stage==='holdHost'?'SIGKILL':'SIGTERM'])
    if(stage==='holdHost')f.host()
    else f.scan()
    await turn()
    a.equal(f.checks.length,0)
    a.deepEqual(await f.run(),{state:'unsupported'})
  }
  const f=fixture(t,{holdHost:true})
  const host=f.reader.checkHost({})
  a.deepEqual(await f.run(),{state:'busy'})
  f.host()
  await host
  a.equal(f.scans,0)
})

test('modal close before adapter creation, before sampling and during a stalled status check',async t=>{
  const stop=new AbortController()
  stop.abort()
  let created=false
  await a.rejects(attempt('{}','',0,()=>{created=true},undefined,Infinity,stop.signal))
  a.equal(created,false)
  for(const phase of ['onScan','onCreate','stall']){
    const f=fixture(t,{[phase]:phase==='stall'?true:v=>v.reader.close()})
    const answer=f.run()
    await turn()
    if(phase==='stall')f.reader.close()
    a.deepEqual(await answer,{state:'unavailable'})
    await turn()
    a.equal(f.signals.length,phase==='stall'?1:0)
    if(phase==='stall')a.equal(f.signals[0].aborted,true)
    a.equal(f.closed,phase==='onScan'?0:1)
  }
  const clash=fixture(t,{onStatus:v=>v.reader.close(),statusError:true})
  a.deepEqual(await clash.run(),{state:'unavailable'})
  await turn()
  a.equal(clash.closed,1)
})

test('abort while the real adapter opens a simulated worker never sends a status action',async()=>{
  const stop=new AbortController()
  const writes=[],kills=[],ended=[]
  const [stdin,stdout,stderr]=Array.from({length:3},()=>new EventEmitter())
  stdin.write=raw=>writes.push(JSON.parse(raw))
  stdin.end=raw=>ended.push(raw)
  stdout.setEncoding=()=>{}
  const fake=Object.assign(new EventEmitter(),{stdin,stdout,stderr,exitCode:null,signalCode:null,
    kill:signal=>kills.push(signal)})
  const raw=JSON.stringify({name,...peer,seenAt:1000})
  const result=attempt(raw,'STATUS '+name,1000,config=>new Adapter(config,()=>fake),
    undefined,Infinity,stop.signal)
  a.deepEqual(writes,[{...peer,control:false,maximumDuration:300}])
  stop.abort()
  stdout.emit('data','{"ready":true}\n')
  await a.rejects(result)
  await turn()
  a.equal(writes.length,1)
  a.deepEqual(ended,['{"action":"close"}\n'])
  a.deepEqual(kills,[])
})

test('the outer 90-second timer aborts a stalled scan but holds the lock through child close',async t=>{
  const f=fixture(t,{holdScan:true})
  let expire
  const timer=t.mock.method(globalThis,'setTimeout',(fn,ms)=>{a.equal(ms,90000);expire=fn})
  const result=f.run()
  timer.mock.restore()
  await turn()
  expire()
  a.deepEqual(await result,{state:'expired'})
  a.deepEqual(f.kills,['SIGTERM'])
  a.deepEqual(await f.reader.checkHost({}),{state:'busy'})
  f.scan()
  await turn()
  a.deepEqual(await f.reader.checkHost({}),{state:'host',result:'check-discovery'})
  a.deepEqual(f.checks,[])
})

test('Apply is single use, local to one reader, and denied after any other action or settings change',async t=>{
  const time=clock(t)
  const other=fixture(t)
  for(const action of [f=>f.replace(),f=>f.reader.close(),f=>f.confirm({name}),
    f=>f.reader.checkHost({}),f=>f.reader.read({}),f=>f.reader.confirmWeekly({}),f=>f.reader.confirmProgram({}),
    f=>f.reader.retireProgram(),
    f=>f.run({}),()=>time.advance(300000),()=>{time.wall--},()=>{time.mono--}]){
    const f=fixture(t)
    a.equal((await f.run()).state,'verified')
    a.deepEqual(other.confirm(),{state:'configuration'})
    await action(f)
    a.deepEqual(f.confirm(),{state:'configuration'})
    a.equal(f.signals.length,1)
  }
  const f=fixture(t)
  a.equal((await f.run()).state,'verified')
  time.advance(299999)
  a.deepEqual(f.confirm(),{state:'current',config})
  a.deepEqual(f.confirm(),{state:'configuration'})
})

test('a stale, wrong, malformed or delayed proof never confirms a newer link',async t=>{
  clock(t)
  const options={}
  const f=fixture(t,options)
  const first=await f.run()
  options.found={addressType:'public'}
  const second=await f.run()
  a.notEqual(first.linkId,second.linkId)
  a.notDeepEqual(first.config,second.config)
  const denied={state:'configuration'}
  a.deepEqual(f.confirm({linkId:first.linkId}),denied)
  a.deepEqual(f.confirm({linkId:second.linkId}),denied)
  let calls=0
  for(const invalid of [()=>null,()=>({}),id=>({linkId:id+'x'}),id=>({linkId:id,address:name}),
    id=>({linkId:id,[Symbol()]:true}),id=>({get linkId(){calls++;return id}}),
    id=>Object.defineProperty({},'linkId',{value:id}),id=>Object.create({linkId:id})]){
    const {linkId}=await f.run()
    a.deepEqual(f.confirm(invalid(linkId)),denied)
    a.deepEqual(f.confirm({linkId}),denied)
  }
  a.equal(calls,0)
  const {linkId}=await f.run()
  const count=f.signals.length
  options.holdScan=true
  const pending=f.run()
  await turn()
  a.deepEqual(f.confirm({linkId}),denied)
  f.scan()
  a.deepEqual(await pending,denied)
  a.equal(f.signals.length,count)
})
