'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {checkManifest,hostContext}=require('../homebridge-ui/program-child')
const {reader}=require('../homebridge-ui/weekly')
const original=require('../package.json')
const check=text=>checkManifest(Buffer.from(text))

test('the scheduling marker has the same meaning with and without the npm publishing lock',()=>{
  assert.equal(original.private,true)
  assert.equal(original.galconScheduleEditor,1)
  const {private:lock,...staged}=original
  for(const meta of [original,staged]){
    assert.doesNotThrow(()=>check(JSON.stringify(meta,null,2)))
    const {galconScheduleEditor,...missing}=meta
    const reject=x=>assert.throws(()=>check(JSON.stringify(x)))
    for(const bad of [undefined,false,true,[],{},'1',0,2,null,1.2])reject({...meta,galconScheduleEditor:bad})
    for(const bad of [false,1,0,null,'true',[]])reject({...meta,private:bad})
    for(const other of [false,1,0,null,''])reject({...meta,galconProgramPilot:other})
    reject({...meta,name:'other'})
    reject({...missing,other:{galconScheduleEditor}})
    const prefix=JSON.stringify(missing).slice(0,-1)
    for(const tail of ['1.0','1e0','1.00000000000000001','0,"galconSchedule\\u0045ditor":1',
      '1,"private":false,"private":true','1.0,"nested":{"galconScheduleEditor":1}']){
      assert.throws(()=>check(prefix+',"galconScheduleEditor":'+tail+'}'))
    }
  }
})
test('a host version and matching UI X storage and config paths are required',()=>{
  const file='/sample/config.json'
  const base={HOMEBRIDGE_STORAGE_PATH:'/sample',HOMEBRIDGE_UI_VERSION:'5.31.0',HOMEBRIDGE_CONFIG_PATH:file}
  assert.equal(hostContext(base,file),true)
  for(const key of Object.keys(base)){
    const missing={...base};delete missing[key]
    assert.equal(hostContext(missing,file),false)
  }
  for(const version of [true,'','5','5.31.0\n','/some/path']){
    assert.equal(hostContext({...base,HOMEBRIDGE_UI_VERSION:version},file),false)
  }
  for(const root of ['/other','./sample','/sample/../sample'])
    assert.equal(hostContext({...base,HOMEBRIDGE_STORAGE_PATH:root},file),false)
  assert.equal(hostContext(base,'/other/config.json'),false)
})
test('no launch capability means no schedule command or journal access',async()=>{
  const modal=reader(undefined,{allowed:()=>true,start(){assert.fail()}})
  try{
    assert.deepEqual(await modal.checkFirstPlan({}),{state:'blocked'})
    for(const key of ['captureProgram','recoverProgram','catalogProgram','viewCatalog',
      'reviewChange','saveChange','cancelChange']){
      assert.deepEqual(await modal[key]({}),{state:'unsupported'})
    }
  }finally{modal.close()}
})

// Exercise the actual launcher with an in-memory installation, pipes and
// process. Nothing is spawned and no configuration or timer is needed.
const {EventEmitter}=require('node:events')
const makeChild=require('node:vm').compileFunction(
  require('node:fs').readFileSync(require.resolve('../homebridge-ui/program-child'),'utf8')+
    '\nreturn {run:module.exports.checkSchedule,sources,launch:module.exports.launch}',
  ['module','require','process','__dirname'])
const sample=Object.freeze({revision:'7/23/8/9',manual:false,hour:6,date:'2032-02-29',zone:'Etc/UTC'})
const root='/sample/node_modules/homebridge-galcon-garden'
const script=root+'/schedule/program_dashboard.py'
function fixture(base='/sample/state'){
  const file=base+'/config.json'
  const host={platform:'linux',send(){},connected:true,getuid:()=>101,geteuid:()=>101,
    getgid:()=>102,getegid:()=>102,getgroups:()=>[102],
    env:{HOMEBRIDGE_CONFIG_PATH:file,HOMEBRIDGE_STORAGE_PATH:base,HOMEBRIDGE_UI_VERSION:'5.31.0'}}
  const child=Object.assign(new EventEmitter(),{pid:42,exitCode:null,signalCode:null,
    stdin:new EventEmitter(),stdout:new EventEmitter(),stderr:new EventEmitter()})
  const f={host,file,child,controller:new AbortController(),calls:[],lines:[],kills:[],changed:{},pins:0}
  child.stdin.end=line=>f.lines.push(line)
  child.kill=signal=>f.kills.push(signal)
  const manifest=Buffer.from(JSON.stringify(original))
  const stat=path=>({uid:101,nlink:1,mode:0o644,dev:7,ino:23,ctimeMs:1,ctimeNs:8n,
    size:path===root+'/package.json'?manifest.length:9,
    isFile:()=>path.includes('.')||path===root+'/LICENSE',isDirectory:()=>!path.includes('.')&&path!==root+'/LICENSE',...f.changed[path]})
  // Model the shipped package rather than deriving successes from the
  // launcher's own list of expected Python modules.
  const files=[...original.files,'package.json']
  f.entries=Object.create(null)
  for(const name of files){
    const parts=name.split('/')
    let directory=root
    for(const [i,part] of parts.entries()){
      const entries=f.entries[directory]??=[]
      if(!entries.some(e=>e.name===part))entries.push({
        name:part,isDirectory:()=>i<parts.length-1,isFile:()=>i===parts.length-1
      })
      directory+='/'+part
    }
  }
  const fs={
    constants:require('node:fs').constants,lstatSync:stat,openSync:path=>path,
    fstatSync:stat,readSync:(_,bytes)=>manifest.copy(bytes),closeSync(){},
    readdirSync:path=>f.entries[path]
  }
  const transport={
    pythonSpec:args=>['fixed-python',args],
    withVerifiedWorkerFile:use=>{
      f.pins++
      return use(null,null,{stdio:[null,null,null,root+'/transport.py']})
    }
  }
  const load=name=>({'node:fs':fs,'node:path':require('node:path'),'../transport':transport,
    './weekly':require('../homebridge-ui/weekly'),
    'node:child_process':{spawn(...args){f.calls.push(args);return child}}})[name]
  const {run,launch}=makeChild({},load,host,root+'/homebridge-ui')
  f.run=(input=sample)=>run(file,input,f.controller.signal)
  f.launch=input=>launch(file,input)
  f.finish=(output,code=0,signal=null)=>{
    if(output)child.stdout.emit('data',Buffer.from(output))
    child.emit('close',code,signal)
  }
  return f
}

test('the installed schedule check accepts the package with both the license and terminal tools',async()=>{
  const f=fixture()
  assert.ok(f.entries[root].some(e=>e.name==='LICENSE'&&e.isFile()))
  assert.ok(f.entries[root].some(e=>e.name==='tools'&&e.isDirectory()))
  const result=f.run()
  f.finish('status\n')
  assert.equal(await result,'status')
  assert.equal(f.calls.length,1)
})

test('only the known top-level license and tools directory qualify',async()=>{
  for(const change of [
    f=>f.entries[root].push({name:'other',isDirectory:()=>true,isFile:()=>false}),
    f=>f.entries[root].push({name:'module.py',isDirectory:()=>false,isFile:()=>true}),
    f=>f.entries[root+'/setup'].push({name:'LICENSE',isDirectory:()=>false,isFile:()=>true}),
    f=>f.entries[root+'/tools'].push({name:'extra.py',isDirectory:()=>false,isFile:()=>true}),
    f=>f.entries[root+'/tools'].pop(),
    f=>{f.changed[root+'/tools']={mode:0o777}},
    f=>{f.changed[root+'/LICENSE']={nlink:2}},
    f=>{f.changed[root+'/tools/saved-rain.cjs']={mode:0o666}},
    f=>{f.entries[root].find(e=>e.name==='LICENSE').isFile=()=>false},
    f=>{f.entries[root].find(e=>e.name==='tools').isDirectory=()=>false}
  ]){
    const f=fixture()
    change(f)
    assert.equal(await f.run(),'layout')
    assert.equal(f.calls.length,0)
  }
})

test('a Save link loss requires an approved, clean, single terminal reply',async()=>{
  const {manual,...clock}=sample
  const open={...clock,address:'C2:01:02:03:04:05',addressType:'random',
    action:'open',field:'short_cycle',current:0,proposed:1,nextDay:false}
  for(const [phase,output,code,expected] of [
    ['early','save-link\n',0,'blocked'],
    ['approved','save-link\n',0,'save-link'],
    ['approved','capture-link\n',0,'uncertain'],
    ['approved','capture-relink\n',0,'uncertain'],
    ['approved','capture-busy\n',0,'uncertain'],
    ['approved','save-link\n',1,'uncertain'],
    ['approved','save-link\nunsent\n',0,'uncertain'],
    ['approved','save-stopped\n',0,'uncertain']
  ]){
    const f=fixture(),worker=f.launch(open)
    if(phase==='approved'){
      f.child.stdout.emit('data',Buffer.from('ready\n'))
      assert.equal(await worker.ready,true)
      assert.equal(worker.authorize(),true)
      assert.equal(worker.authorize(),false)
    }
    f.finish(output,code)
    assert.equal(await worker.done,expected)
    assert.equal(f.calls.length,1)
  }
})
test('the first-plan child uses a single named request and never announces readiness or approval',async t=>{
  let tick=0
  t.mock.method(performance,'now',()=>tick)
  const {manual,...clock}=sample
  const payload={...clock,address:'C2:01:02:03:04:05',addressType:'random',action:'check_first',name:'weekly'}
  for(const extra of [{confirm:'check-first-plan'},{name:null},{firstWeekly:true},{offerDraft:true},
    {proposed:1},{[Symbol()]:true},{get name(){throw Error('getter')}}]){
    const f=fixture()
    const input=Object.defineProperties({...payload},Object.getOwnPropertyDescriptors(extra))
    assert.equal(await f.launch(input).done,'blocked')
    assert.equal(f.calls.length,0)
  }
  for(const [name,result,elapsed] of [['weekly','weekly-short',9500],['weekly-1','first-match',9500],
    ['tomorrow-3-short','different',99999],['weekly','pending',0]]){
    const f=fixture(),worker=f.launch({...payload,name})
    assert.deepEqual(f.calls,[['fixed-python',['-ISB',script,f.file],
      {cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},shell:false,stdio:['pipe','pipe','pipe']}]])
    assert.deepEqual(f.lines,[JSON.stringify({action:'check_first',zone:clock.zone,hour:clock.hour,
      address:payload.address,addressType:payload.addressType,date:clock.date,revision:clock.revision,name})+'\n'])
    tick+=elapsed
    f.child.stdout.emit('data',Buffer.from(result))
    assert.equal(worker.authorize(),false)
    f.finish('\n')
    assert.equal(await worker.done,result)
    assert.equal(await worker.ready,false)
    assert.equal(f.pins,2)
    assert.deepEqual(f.kills,[])
  }
  for(const [line,alter] of [
    ['weekly-short\n'],['captured\n'],['stored\n'],['pending\n\n'],['ready\n'],
    ['first-match\nextra'],['first-match'],['first-match\n','too-fast'],['first-match\n','expired'],
    ['different\n','stderr'],['different\n','exit'],['first-match\n','signal'],['first-match\n','cancel'],
    ['pending\n','config'],['first-match\n','layout'],['first-match\n','disconnect']]){
    const f=fixture(),worker=f.launch({...payload,name:'weekly-1'})
    tick+=alter==='too-fast'?9499:alter==='expired'?100000:9500
    if(alter==='cancel')worker.cancel()
    if(alter==='stderr')f.child.stderr.emit('data',Buffer.from('diagnostic'))
    if(alter==='config')f.changed[f.file]={ino:24}
    if(alter==='layout')f.changed[script]={mode:0o666}
    if(alter==='disconnect')f.host.connected=false
    f.finish(line,alter==='exit'?1:0,alter==='signal'?'SIGTERM':null)
    assert.equal(await worker.done,'blocked',alter||line)
    assert.equal(await worker.ready,false)
    assert.equal(worker.authorize(),false)
    if(alter==='cancel')assert.deepEqual(f.kills,['SIGTERM'])
  }
})

for(const [field,nextDay] of [['short_cycle',false],['short_next_cycle',true],['short_delay',true]])
test(field+' recovery-only lines require the exact switch and successful child exit',async()=>{
  for(const line of ['restored','cycle-pending','weekly-short'])for(const current of [0,1]){
    const {manual,...clock}=sample
    const valid={...clock,address:'C2:01:02:03:04:05',addressType:'random',
      action:'recover',field,current,proposed:1-current,nextDay,firstWeekly:true}
    const {firstWeekly,...old}=valid
    for(const bad of [old,{...valid,firstWeekly:1},{...valid,field:'one_minute_mode'},{...valid,action:'open'},
      {...valid,nextDay:!nextDay},{...valid,current:2},{...valid,proposed:current},
      {...old,action:'open',nextDay:!nextDay},{...old,action:'open',proposed:current}]){
      const f=fixture(),worker=f.launch(bad)
      if(f.calls.length)f.finish('blocked\n',1) // close a stray mock even on regression
      assert.equal(f.calls.length,0)
      assert.equal(await worker.done,'blocked')
    }
    const open={...old,action:'open'}
    const start=fixture(),session=start.launch(open)
    start.finish(line+'\n')
    assert.deepEqual(JSON.parse(start.lines[0]),open)
    assert.equal(await session.done,'blocked')
    assert.equal(session.authorize(),false)
    for(const [change,code,extra,accepted] of [
      [{},0,'',line!=='weekly-short'||field==='short_delay'],[{},0,'\n',false],[{},1,'',false],
      [{firstWeekly:false},0,'',line==='cycle-pending'||(line==='weekly-short'&&field==='short_delay')]]){
      const f=fixture(),worker=f.launch({...valid,...change})
      assert.equal(f.calls.length,1)
      assert.deepEqual(JSON.parse(f.lines[0]),{...valid,...change})
      f.finish(line+'\n'+(extra||''),code)
      assert.equal(await worker.ready,false)
      assert.equal(await worker.done,accepted?line:'blocked')
      assert.equal(worker.authorize(),false)
    }
  }
})
test('the local schedule check has one fixed invocation, canonical stdin and a closed reply vocabulary',async()=>{
  for(const status of ['system','account','python','timezone','layout','configuration','folder',
    'busy','clock','too-close','offset','manual','status']){
    const f=fixture(),manual=status==='manual'
    const result=f.run({...sample,manual})
    assert.deepEqual(f.calls,[['fixed-python',['-ISB',script,'--check-schedule',f.file],
      {cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},shell:false,stdio:['pipe','pipe','pipe']}]])
    assert.deepEqual(f.lines,['{"zone":"Etc/UTC","hour":6,"date":"2032-02-29","manual":'+manual+',"revision":"7/23/8/9"}\n'])
    f.child.stdout.emit('data',Buffer.from(status))
    f.finish('\n')
    assert.equal(await result,status)
    assert.equal(f.pins,2)
    assert.deepEqual(f.kills,[])
  }
})
test('the local schedule check rejects ambiguous inputs and unsupported hosts before spawn',async()=>{
  let touched=false
  for(const invalid of [null,Object.create(sample),{...sample,get date(){touched=true}},
    ...[{hour:-0},{hour:24},{hour:'6'},{hour:1.2},{date:'2031-02-29'},{date:'2032-2-29'},
      {zone:'../etc'},{zone:'GMT'},{zone:'UTC\n'},{zone:'Test/'+'a'.repeat(76)},
      {manual:0},{manual:undefined},{revision:'7/23/8'},{revision:'7/23/8/09'},
      {revision:'7/23/8/10'},{action:'open'},{address:'sample'},{[Symbol()]:1},
      {toJSON(){touched=true}}].map(change=>({...sample,...change}))]){
    const f=fixture()
    assert.equal(await f.run(invalid),'configuration')
    assert.equal(f.calls.length,0)
  }
  assert.equal(touched,false)
  for(const [change,result] of [
    [f=>{f.host.connected=false},'system'],[f=>{f.host.platform='darwin'},'system'],
    [f=>{f.host.env.HOMEBRIDGE_CONFIG_PATH='/other/config.json'},'system'],
    [f=>{f.host.getgroups=()=>[0]},'account'],[f=>{f.host.geteuid=()=>0},'account'],
    [f=>{f.changed[script]={mode:0o666}},'layout'],[f=>f.controller.abort(),'unavailable']]){
    const f=fixture()
    change(f)
    assert.equal(await f.run(),result)
    assert.equal(f.calls.length,0)
  }
})
test('the prospective socket limit is measured in bytes, including every directory component',async()=>{
  const prefix='/sample/é'
  const base=prefix+'a'.repeat(107-Buffer.byteLength(prefix+'/.galcon-program/one.sock'))
  const short=fixture(base),long=fixture(base+'b')
  const result=short.run()
  short.finish('status\n')
  assert.equal(await result,'status')
  assert.equal(await long.run(),'path')
  assert.equal(long.calls.length,0)
})
test('a schedule diagnosis never accepts crossed modes, protocol noise or a changed installation',async()=>{
  for(const [output,manual=false] of [['manual\n'],['status\n',true],['ready\n'],['path\n'],
    ['stored\n'],['status'],['status\r\n'],['status\nstatus\n'],['status\n\0'],['a'.repeat(1000)]]){
    const f=fixture(),result=f.run({...sample,manual})
    f.finish(output)
    assert.equal(await result,'unavailable')
  }
  for(const [change,status] of [
    [f=>{f.changed[f.file]={ctimeNs:9n}},'configuration'],
    [f=>{f.changed[script]={ctimeNs:9n}},'layout'],
    [f=>{f.changed[root+'/transport.py']={ino:9}},'layout'],
    [f=>{f.host.connected=false},'layout'],
    [f=>f.child.stderr.emit('data',Buffer.from('x')),'unavailable'],
    [f=>f.child.stdin.emit('error',Error()),'unavailable'],
    [f=>f.child.emit('error',Error()),'unavailable']]){
    const f=fixture(),result=f.run()
    change(f)
    f.finish('status\n')
    assert.equal(await result,status)
  }
  for(const [code,killed] of [[1,null],[0,'SIGKILL']]){
    const f=fixture(),result=f.run()
    f.finish('status\n',code,killed)
    assert.equal(await result,'unavailable')
  }
})
test('abort keeps the schedule check pending until the child pipes close',async()=>{
  const f=fixture(),result=f.run()
  let done=false
  result.then(()=>{done=true})
  f.child.stdout.emit('data',Buffer.from('status\n'))
  f.controller.abort()
  f.child.emit('exit',0,null)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(done,false)
  assert.deepEqual(f.kills,['SIGKILL'])
  f.finish('')
  assert.equal(await result,'unavailable')
})

test('the helper must finish a capture cleanly before a connection hint can be shown',async()=>{
  const {manual,...clock}=sample
  const capture={...clock,address:'C2:01:02:03:04:05',addressType:'random',action:'capture',name:'weekly'}
  for(const hint of ['capture-link','capture-relink','capture-busy']){
    for(const [action,reply,code,result] of [['capture',hint,0,hint],['capture',hint,1,'blocked'],
      ['capture',hint+'\ncaptured',0,'blocked'],['capture','save-link',0,'blocked'],['check_first',hint,0,'blocked']]){
      const f=fixture(),worker=f.launch({...capture,action})
      f.finish(reply+'\n',code)
      assert.equal(await worker.ready,false)
      assert.equal(await worker.done,result)
      assert.equal(worker.authorize(),false)
      assert.equal(f.calls.length,1)
    }
  }
})
