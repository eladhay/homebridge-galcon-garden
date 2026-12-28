'use strict'

// Fork the installed UI X server with a synthetic transport.
const assert=require('node:assert/strict')
const {once}=require('node:events')
const {finished}=require('node:stream/promises')
const {fork,spawn}=require('node:child_process')
const {dirname,join}=require('node:path')
const fs=require('node:fs')
const alias='GalconGarden'
const peer={address:'C2:01:02:03:04:05',addressType:'random'}
const confirmed={...peer,confirm:'idle-only'}
const snapshot={...peer,confirm:'countdown-only'}
const rainStatus={...peer,confirm:'rain-status'}
const viewRain={...peer,confirm:'view-rain'}
const weeklyStatus={...peer,confirm:'weekly-status'}
const cycleStatus={...peer,confirm:'cycle-days-status'}
const programStatus={...peer,confirm:'program-status'}
const copyProgram={...peer,confirm:'copy-draft'}
const packageName='homebridge-galcon-garden'

if (process.send && process.argv[1]?.endsWith('/homebridge-ui/server.js')) {
  const root=fs.realpathSync(dirname(dirname(process.argv[1])))
  assert.equal(root,join(process.cwd(),'node_modules',packageName))
  const readerModule=require(join(root,'homebridge-ui/weekly.js'))
  const reader=readerModule.reader
  // Keep all third-party calls inside the installed modules. Redirect only
  // the process launch to the isolated test harness and the radio to a fake.
  const harness=[
    'import sys, socket, contextlib, pathlib, types',
    'root=pathlib.Path(sys.argv[1])',
    'sys.path.insert(0,str(root/"setup"))',
    'class NoSocket(socket.socket):',
    '    def __new__(cls,*a,**kw):raise AssertionError("real socket")',
    'socket.socket=NoSocket',
    'import weekly, editor_weekly, read_status',
    'import calendar_reader, schedule_evidence, find_timer, check_host, transport',
    'modules=(weekly,editor_weekly,read_status,calendar_reader,schedule_evidence,find_timer,check_host,transport)',
    'assert all(root in pathlib.Path(m.__file__).resolve().parents for m in modules)',
    'if sys.argv[3]=="--check-discovery-support":',
    '    assert not sys.stdin.buffer.read()',
    '    import bluez_select',
    '    assert pathlib.Path(bluez_select.__file__).resolve()==root/"setup"/"bluez_select.py"',
    '    flags=types.SimpleNamespace(isolated=1,no_site=0,dont_write_bytecode=1,optimize=0)',
    '    bluez_select.sys=types.SimpleNamespace(platform="linux",flags=flags,argv=["bluez_select.py",sys.argv[3]])',
    '    check_host._editor_identity=lambda:(1000,1000)',
    '    sys.modules["gi"]=types.ModuleType("gi")',
    '    sys.modules["gi.repository"]=None',
    '    if sys.argv[4]!="missing":',
    '        gio,glib=object(),object()',
    '        sys.modules["gi.repository"]=types.SimpleNamespace(Gio=gio,GLib=glib)',
    '    def registration(identity,g,l):',
    '        assert identity==(1000,1000) and g is gio and l is glib and sys.argv[4] in ("ready","absent")',
    '        return sys.argv[4]=="ready"',
    '    bluez_select._bluez_registered=registration',
    '    bluez_select.main()',
    '    raise SystemExit(0)',
    'if sys.argv[3]=="--editor-access":',
    '    assert not sys.stdin.buffer.read()',
    '    check_host.sys=types.SimpleNamespace(platform="linux",flags=sys.flags,version_info=sys.version_info,argv=["check_host.py",sys.argv[3]])',
    '    check_host._editor_identity=lambda:(1000,1000)',
    '    check_host.channel=lambda:contextlib.nullcontext(None)',
    '    single=sys.argv[4]=="selection"',
    '    check_host.inspect=lambda sock:dict(singleAdapter=single,discoveryListed=False,le=single,powered=single)',
    '    check_host.socket=types.SimpleNamespace(AF_BLUETOOTH=31,SOCK_SEQPACKET=5,socket=lambda *a:contextlib.nullcontext(None))',
    '    check_host.main()',
    '    raise SystemExit(0)',
    'paths=sys.path.copy()',
    'sys.path.append(sys.argv[2])',
    'try: from test_program import WeeklyDevice, READS, fixture',
    'finally: sys.path[:]=paths',
    'flag=sys.argv[3]',
    'lost=sys.argv[4]=="lost"',
    'assert not lost or flag in ("--time-idle","--program-status")',
    'rain=flag=="--rain-status"',
    'status_only=rain or flag in ("--time-idle","--countdown")',
    'program_status=flag in ("--weekly-status","--cycle-days-status","--program-status")',
    'if status_only or lost:',
    '    raw=fixture()',
    'elif flag in ("--estimate","--weekly-status") or (flag=="--program-status" and sys.argv[4]=="weekly"):',
    '    raw=bytearray(fixture(offset=9))',
    '    raw[2]=42',
    'else:',
    '    assert flag in ("--cycle-days","--cycle-days-status") or (flag=="--program-status" and sys.argv[4]=="cyclic")',
    '    raw=bytearray(fixture(offset=9,hour=8,minute=0,duration=23))',
    '    raw[2]=0',
    '    raw[11:15]=bytes((1,3,0,8))',
    'frame=bytes(raw)',
    'refresh=bytes([18,33,0,1,2])',
    'import time',
    'rain_replies=[]',
    'class Requested(WeeklyDevice):',
    '    def send(self,packet):',
    '        if rain and packet==READS[0]:',
    '            gap=1.2 if len(rain_replies)==1 else 0.6',
    '            assert time.monotonic()>=rain_replies[-1]+gap',
    '        if packet!=refresh:return super().send(packet)',
    '        assert not self.values',
    '        self.sent.append(packet)',
    '        return len(packet)',
    '    def recv(self,size):',
    '        if rain and self.sent[-1] in (refresh,READS[0]):rain_replies.append(time.monotonic())',
    '        return bytes([19]) if self.sent[-1]==refresh else super().recv(size)',
    'device=(Requested if status_only or program_status else WeeklyDevice)(frame,frame)',
    'if flag=="--countdown":device.status=bytes([89,0,0,5,47,64,0])',
    'if rain:device.status=bytes([88,0,0,0,0,71,int(sys.argv[4])])',
    'opened=[]',
    'links=[]',
    '@contextlib.contextmanager',
    'def simulated_socket(*args):',
    '    assert args==(31,5,0)',
    '    assert not opened or (lost and flag=="--program-status" and opened==[True,False])',
    '    current=Requested(frame,frame) if opened else device',
    '    links.append(current)',
    '    opened.append(True)',
    '    try: yield current',
    '    finally:',
    '        opened.append(False)',
    '        current.fileno=lambda:-1',
    '    if lost:',
    '        assert not current.sent',
    '    elif status_only:',
    '        samples=2 if rain else 1',
    '        assert [p[0] for p in device.sent]==[16]*5+[8]*11+[18]+[10]*samples',
    '        assert device.values==[refresh]+[READS[0]]*samples and len(device.queue)==2',
    '        if rain:assert len(rain_replies)==3',
    '    else:',
    '        assert device.values==([refresh] if program_status else [])+READS and not device.queue',
    'def connect(link,peer,*,guard):',
    '    assert link is links[-1] and peer==bytes([5,4,3,2,1,194,2])',
    '    guard()',
    '    if lost: raise weekly.transport.PendingConnectLost(38,"connect")',
    'weekly.socket=types.SimpleNamespace(AF_BLUETOOTH=31,SOCK_SEQPACKET=5,socket=simulated_socket)',
    'weekly.connect_once=connect',
    'editor_weekly.ordinary_account=lambda:True',
    'editor_weekly.sys=types.SimpleNamespace(platform="linux",version_info=sys.version_info,flags=sys.flags,stdin=sys.stdin,stdout=sys.stdout)',
    'code=editor_weekly.main([flag])',
    'if code==75:',
    '    assert not opened and not device.sent',
    '    raise SystemExit(code)',
    'if lost:',
    '    assert code==76 and opened==[True,False]*(2 if flag=="--program-status" else 1)',
    '    assert all(not link.sent for link in links)',
    '    raise SystemExit(code)',
    'assert code==0 and opened==[True,False]',
    // The terminal fallback has its own confirmation and one status write.
    // Exercise it separately against a second simulated channel, keeping
    // the Cyclic settings request above strictly read-only.
    'if flag=="--cycle-days":',
    '    import json',
    '    timer=Requested(frame,frame)',
    '    binding=dict(platform="GalconGarden",name="Garden",enabled=True,enableControl=False,',
    '                 duration=60,maximumDuration=300,address="C2:01:02:03:04:05",addressType="random")',
    '    answers=iter([json.dumps(binding),"REFRESH CYCLIC DAYS 04:05"])',
    '    waits=[]',
    '    weekly.time.sleep=waits.append',
    '    line=weekly.estimate(lambda _:next(answers),lambda _:contextlib.nullcontext(timer),',
    '                         request_status=True,cycle_days=True)',
    '    assert line=="Garden Cyclic estimate | 3 days" and waits==[1.2,1.4]',
    '    assert timer.values==[refresh]+READS and not timer.queue',
  ].join('\n')
  // Fail the first unblocked timing check. A later explicit request can succeed.
  let loseOpening=true
  // Only the simulated timer selects a pattern. A busy reader never sees it.
  const storedPrograms=['lost','weekly','cyclic','weekly']
  let launches=0,hostChecks=0
  const imports=['missing','absent','ready']
  const start=(cmd,args,options)=>{
    launches++
    assert.equal(cmd,'/usr/bin/python3')
    const flag=args[2]
    if(flag==='--editor-access'){
      assert.deepEqual(args,['-ISB',join(root,'setup/check_host.py'),flag])
      const reply=hostChecks++?'selection':'multiple'
      return spawn(process.env.PYTHON,['-ISB','-c',harness,root,join(__dirname,'..','diagnostics'),flag,reply],options)
    }
    if(flag==='--check-discovery-support'){
      // Verify the installed launch contract but never load the machine's
      // optional modules. The harness runs without site and supplies its own.
      assert.deepEqual(args,['-IB',join(root,'setup/bluez_select.py'),flag])
      assert.deepEqual(options,{cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},shell:false,stdio:['pipe','pipe','pipe']})
      assert.ok(imports.length)
      return spawn(process.env.PYTHON,['-ISB','-c',harness,root,'',flag,imports.shift()],options)
    }
    assert.ok(['--estimate','--cycle-days','--weekly-status','--cycle-days-status','--program-status','--time-idle','--countdown','--rain-status'].includes(flag))
    assert.deepEqual(args,['-ISB',join(root,'setup/editor_weekly.py'),flag])
    const lost=flag==='--time-idle' && loseOpening
    // Exercise both boundary values. Never pass a path or permission to the helper.
    const rainValue=process.env.HOMEBRIDGE_CONFIG_PATH.endsWith('/manual.json')?'255':'0'
    const fixture=flag==='--rain-status'?rainValue:flag==='--program-status'?storedPrograms[0]:lost?'lost':'normal'
    const child=spawn(process.env.PYTHON,['-ISB','-c',harness,root,join(__dirname,'..','diagnostics'),flag,fixture],options)
    if(lost)child.once('close',code=>{if(code===76)loseOpening=false})
    if(flag==='--program-status')child.once('close',code=>{if(code===(fixture==='lost'?76:0))storedPrograms.shift()})
    return child
  }
  let handlers=0
  readerModule.reader=path=>{
    assert.equal(++handlers,1,'One shared reader for all actions')
    const programs=reader(path,{allowed:()=>true,start})
    for(const operation of ['confirmProgram','checkBluez','rainStatus','viewRain']){
      const run=programs[operation]
      programs[operation]=async body=>{
        const before=launches
        const result=await run(body)
        const rain=operation==='rainStatus'||operation==='viewRain'
        const checks=rain?Number(result.state!=='configuration'):operation==='checkBluez'&&result.state==='bluez'?1:0
        assert.equal(launches-before,checks,operation+' launched an unexpected helper')
        return result
      }
    }
    return programs
  }
}

module.exports=async function checkWeekly(tmp,dest){
  const dir=fs.mkdtempSync(join(tmp,'galcon-ui-'))
  const settings=join(dir,'weekly-fixture.json')
  try{
    await visit(tmp,dest,settings,true)
    await visit(tmp,dest,join(dir,'manual.json'),false,true)
    return await visit(tmp,dest,settings,false)
  }finally{fs.rmSync(dir,{force:true,recursive:true})}
}

async function visit(tmp,dest,settings,missing,manual=false){
  tmp=fs.realpathSync(tmp)
  dest=fs.realpathSync(dest)
  const platform={...peer,name:'Garden',platform:alias,enabled:true,enableControl:manual}
  const save=()=>fs.writeFileSync(settings,JSON.stringify({platforms:[platform]}),{mode:0o600})
  if(manual)save()
  const exec=process.env.PYTHON||'python3'
  const python=require('node:child_process').execFileSync(exec,['-ISB','-c','import sys;print(sys.executable)'],{encoding:'utf8'}).trim()
  const child=fork(join(dest,'homebridge-ui/server.js'),[],{
    cwd:tmp,silent:true,execArgv:['--require',__filename],env:{
      PATH:process.env.PATH, HOME:tmp, TMPDIR:tmp, PYTHON:python, HOMEBRIDGE_CONFIG_PATH:settings
    }})
  const exit=once(child,'exit')
  const streams=Promise.all([finished(child.stdout),finished(child.stderr)])
  // An unref'ed deadline alone cannot keep Node alive after an unexpected
  // child exit. Observe close as a competing outcome of every receive.
  async function next(){
    const cancel=new AbortController()
    const timer=setTimeout(()=>cancel.abort(),9000)
    try{
      return await Promise.race([
        once(child,'message',{signal:cancel.signal}).then(([message])=>message),
        exit.then(([code,signal])=>{throw Error('UI helper closed before reply ('+(signal||code)+')')})
      ])
    }finally{clearTimeout(timer);cancel.abort()}
  }
  const request=async(id,path,body)=>{
    const pending=next()
    const requestId=id+'-fixture'
    child.send({action:'request',requestId,path,body})
    const result=await pending
    assert.equal(result.action,'response')
    assert.equal(result.payload.requestId,requestId)
    return result.payload
  }
  const rainLog='Incoming Request: /rain-status\n',viewRainLog='Incoming Request: /view-rain\n'
  let failed=false,logs=''
  child.stdout.on('data',b=>{logs+=b})
  child.stderr.on('data',b=>{logs+=b})
  try{
    assert.deepEqual(await next(),{action:'ready',payload:{server:true}})
    if(manual){
      const before=fs.readFileSync(settings)
      const view={...peer,confirm:'view-program'}
      assert.deepEqual((await request(1,'/program-status',programStatus)).data,{state:'configuration'})
      assert.deepEqual((await request(2,'/view-program',programStatus)).data,{state:'configuration'})
      const missed=await request(87,'/view-program',view)
      assert.equal(missed.success,true)
      assert.deepEqual(missed.data,{state:'no-link'})
      assert.deepEqual((await request(88,'/confirm-program',copyProgram)).data,{state:'configuration'})
      const result=await request(3,'/view-program',view)
      assert.ok(result.success)
      assert.equal(result.data.pattern,'weekly')
      assert.deepEqual((await request(4,'/confirm-program',copyProgram)).data,{state:'configuration'})
      assert.deepEqual((await request(5,'/view-program',view)).data,
        {state:'program',pattern:'cyclic',days:3,delay:1,at:'08:00',minutes:23})
      assert.deepEqual((await request(6,'/confirm-program',copyProgram)).data,{state:'configuration'})
      const timerView={...peer,confirm:'view-countdown'}
      assert.deepEqual((await request(7,'/countdown',snapshot)).data,{state:'configuration'})
      assert.deepEqual((await request(8,'/view-countdown',snapshot)).data,{state:'configuration'})
      const reading=await request(9,'/view-countdown',timerView)
      assert.equal(reading.success,true)
      assert.deepEqual(reading.data,{state:'countdown',kind:'unclassified',seconds:347})
      assert.deepEqual((await request(10,'/confirm-program',copyProgram)).data,{state:'configuration'})
      assert.deepEqual((await request(11,'/rain-status',rainStatus)).data,{state:'configuration'})
      assert.deepEqual((await request(12,'/view-rain',rainStatus)).data,{state:'configuration'})
      const rain=await request(13,'/view-rain',viewRain)
      assert.equal(rain.success,true)
      assert.deepEqual(rain.data,{state:'rain-indicator',indicator:255})
      assert.deepEqual((await request(14,'/confirm-program',copyProgram)).data,{state:'configuration'})
      assert.deepEqual(fs.readFileSync(settings),before)
      return
    }
    if(missing){
      assert.equal((await request(1,'/unrelated',{})).success,false)
      for(const body of [null,undefined,peer]){
        assert.deepEqual((await request(8,'/check-host',body)).data,{state:'configuration'})
      }
      const local=await request(9,'/check-host',{})
      assert.equal(local.success,true)
      assert.deepEqual(local.data,{state:'host',result:'one-adapter-needed'})
      const bindings={confirm:'check-bluez-service'}
      const denied=async(id,body)=>{
        assert.deepEqual((await request(id,'/check-bluez',body)).data,{state:'configuration'})
      }
      const optional=async id=>{
        assert.deepEqual((await request(id,'/check-host',{})).data,{state:'host',result:'selection-needed'})
      }
      await denied(63,bindings)
      await optional(64)
      await denied(65,{...bindings,...peer})
      await denied(66,bindings)
      for(const [id,result] of [[67,'bindings-unavailable'],[70,'bluez-absent'],[73,'bluez-registered']]){
        await optional(id)
        const reply=await request(id+1,'/check-bluez',bindings)
        assert.equal(reply.success,true)
        assert.deepEqual(reply.data,{state:'bluez',result})
        await denied(id+2,bindings)
        assert.ok(!fs.existsSync(settings))
      }
      const selection={name:'GL7001A--'+'A'.repeat(7),confirm:'link-timer'}
      assert.deepEqual((await request(61,'/link-timer',selection)).data,{state:'configuration'})
      assert.deepEqual((await request(62,'/confirm-link',{linkId:'e0'.repeat(16)})).data,{state:'configuration'})
      assert.deepEqual((await request(12,'/time-idle',confirmed)).data,{state:'configuration'})
      assert.deepEqual((await request(17,'/countdown',snapshot)).data,{state:'configuration'})
      assert.deepEqual((await request(36,'/program-status',programStatus)).data,{state:'configuration'})
      assert.deepEqual((await request(44,'/confirm-program',copyProgram)).data,{state:'configuration'})
      assert.deepEqual((await request(76,'/rain-status',rainStatus)).data,{state:'configuration'})
      assert.deepEqual((await request(77,'/view-rain',viewRain)).data,{state:'configuration'})
      assert.ok(!fs.existsSync(settings))
      save()
      // A config created in another window needs a fresh editor child.
      assert.deepEqual((await request(34,'/weekly',peer)).data,{state:'configuration'})
      return
    }
    assert.deepEqual((await request(2,'/weekly',{...peer,action:'start'})).data,{state:'configuration'})
    assert.deepEqual((await request(3,'/cycle-days',{...peer,flag:'--estimate'})).data,{state:'configuration'})
    assert.deepEqual((await request(13,'/time-idle',peer)).data,{state:'configuration'})
    assert.deepEqual((await request(18,'/countdown',confirmed)).data,{state:'configuration'})
    assert.deepEqual((await request(22,'/weekly-status',cycleStatus)).data,{state:'configuration'})
    assert.deepEqual((await request(23,'/cycle-days-status',peer)).data,{state:'configuration'})
    assert.deepEqual((await request(37,'/program-status',weeklyStatus)).data,{state:'configuration'})
    assert.deepEqual((await request(78,'/rain-status',viewRain)).data,{state:'configuration'})
    assert.deepEqual((await request(79,'/view-rain',viewRain)).data,{state:'configuration'})
    const original=fs.readFileSync(settings)
    // A different process holds the installed worker marker or the terminal
    // reader reservation. No timer action may construct a simulated socket.
    for(const role of ['worker','reader']){
      const holder=spawn(python,['-ISB','-c',[
        'import sys, pathlib',
        'sys.path.insert(0,str(pathlib.Path(sys.argv[1])/"setup"))',
        'import weekly, transport',
        'worker=sys.argv[2]=="worker"',
        'with open(transport.__file__ if worker else weekly.__file__,"rb") as ref:',
        '    if worker: assert transport.mark_worker(ref)',
        '    else: weekly.reserve(ref)',
        '    print("held",flush=True)',
        '    sys.stdin.read()'
      ].join('\n'),dest,role],{cwd:tmp,stdio:['pipe','pipe','pipe']})
      const done=once(holder,'close')
      let error=''
      holder.stderr.on('data',data=>{error+=data})
      try{
        const [ready]=await Promise.race([once(holder.stdout,'data'),done])
        assert.equal(String(ready),'held\n')
        assert.deepEqual((await request(10,'/weekly',peer)).data,{state:'busy'})
        assert.deepEqual((await request(11,'/cycle-days',peer)).data,{state:'busy'})
        assert.deepEqual((await request(14,'/time-idle',confirmed)).data,{state:'busy'})
        assert.deepEqual((await request(19,'/countdown',snapshot)).data,{state:'busy'})
        assert.deepEqual((await request(24,'/weekly-status',weeklyStatus)).data,{state:'busy'})
        assert.deepEqual((await request(25,'/cycle-days-status',cycleStatus)).data,{state:'busy'})
        assert.deepEqual((await request(38,'/program-status',programStatus)).data,{state:'busy'})
        assert.deepEqual((await request(80,'/rain-status',rainStatus)).data,{state:'busy'})
      }finally{
        holder.stdin.end()
        assert.deepEqual(await done,[0,null],error)
        assert.equal(error,'')
      }
    }
    const lost=await request(35,'/time-idle',confirmed)
    assert.equal(lost.success,true)
    assert.deepEqual(lost.data,{state:'no-link'})
    const missed=await request(56,'/program-status',programStatus)
    assert.equal(missed.success,true)
    assert.deepEqual(missed.data,{state:'no-link'})
    assert.deepEqual((await request(57,'/confirm-program',copyProgram)).data,{state:'configuration'})
    const result=await request(4,'/weekly',peer)
    assert.equal(result.success,true)
    const {reviewId}=result.data
    assert.match(reviewId,/^[0-9a-f]{32}$/)
    assert.deepEqual(result.data,{state:'estimate',reviewId,line:'Garden Weekly estimate | Mon Wed Fri | Start 4 | 06:37 | 24 min'})
    const interval=await request(5,'/cycle-days',peer)
    assert.equal(interval.success,true)
    assert.deepEqual(interval.data,{state:'interval',days:3,delay:1,at:'08:00',minutes:23})
    const timed=await request(15,'/time-idle',confirmed)
    assert.equal(timed.success,true)
    const {elapsedMs}=timed.data
    assert.deepEqual(timed.data,{state:'idle',elapsedMs})
    // The real helper waits 1.2 seconds after the simulated acknowledgment.
    assert.ok(Number.isSafeInteger(elapsedMs) && elapsedMs>=1200 && elapsedMs<=50000)
    const reading=await request(20,'/countdown',snapshot)
    assert.equal(reading.success,true)
    assert.deepEqual(reading.data,{state:'countdown',kind:'unclassified',seconds:347})
    const week=await request(26,'/weekly-status',weeklyStatus)
    const days=await request(27,'/cycle-days-status',cycleStatus)
    assert.ok(week.success&&days.success)
    assert.notEqual(week.data.reviewId,reviewId)
    assert.match(week.data.reviewId,/^[0-9a-f]{32}$/)
    assert.deepEqual(week.data,{...result.data,reviewId:week.data.reviewId})
    assert.deepEqual(days.data,interval.data)
    assert.deepEqual(fs.readFileSync(settings),original)
    assert.deepEqual((await request(30,'/confirm-weekly',{reviewId})).data,{state:'configuration'})
    // The Cyclic check supersedes both Weekly estimates. Only a fresh
    // review can be copied, and only once.
    assert.deepEqual((await request(31,'/confirm-weekly',{reviewId:week.data.reviewId})).data,{state:'configuration'})
    const fresh=await request(53,'/weekly',peer)
    assert.match(fresh.data.reviewId,/^[0-9a-f]{32}$/)
    assert.deepEqual(fresh.data,{...result.data,reviewId:fresh.data.reviewId})
    const ticket={reviewId:fresh.data.reviewId}
    assert.deepEqual((await request(54,'/confirm-weekly',ticket)).data,{state:'current'})
    assert.deepEqual((await request(55,'/confirm-weekly',ticket)).data,{state:'configuration'})
    const again=await request(32,'/weekly',peer)
    assert.match(again.data.reviewId,/^[0-9a-f]{32}$/)
    const storedWeek=await request(39,'/program-status',programStatus)
    assert.equal(storedWeek.success,true)
    assert.deepEqual(storedWeek.data,{state:'program',pattern:'weekly',line:result.data.line})
    assert.deepEqual((await request(40,'/confirm-weekly',{reviewId:again.data.reviewId})).data,{state:'configuration'})
    const copiedWeek=await request(45,'/confirm-program',copyProgram)
    assert.equal(copiedWeek.success,true)
    assert.deepEqual(copiedWeek.data,storedWeek.data)
    assert.deepEqual((await request(46,'/confirm-program',copyProgram)).data,{state:'configuration'})
    const storedCycle=await request(41,'/program-status',programStatus)
    assert.equal(storedCycle.success,true)
    assert.deepEqual(storedCycle.data,{state:'program',pattern:'cyclic',days:3,delay:1,at:'08:00',minutes:23})
    const copiedCycle=await request(47,'/confirm-program',copyProgram)
    assert.equal(copiedCycle.success,true)
    assert.deepEqual(copiedCycle.data,storedCycle.data)
    assert.deepEqual((await request(48,'/confirm-program',copyProgram)).data,{state:'configuration'})
    // A malformed host check is rejected by the server before the vendor
    // can substitute {}. That attempt still retires the previous read.
    assert.deepEqual((await request(49,'/program-status',programStatus)).data,storedWeek.data)
    assert.deepEqual((await request(50,'/check-host',null)).data,{state:'configuration'})
    assert.deepEqual((await request(51,'/confirm-program',copyProgram)).data,{state:'configuration'})
    assert.deepEqual(fs.readFileSync(settings),original)
    // No schedule editor, enrollment or writer is reachable from this host.
    for (const path of ['/review-change','/save-change','/cancel-change','/capture-program','/recover-program']){
      const denied=await request(52,path,{})
      assert.equal(denied.success,false)
      assert.deepEqual(denied.data,{state:'unsupported'})
    }
    assert.deepEqual(fs.readFileSync(settings),original)
    // A rain observation supersedes an earlier estimate and cannot issue a copy ticket.
    const prior=await request(81,'/weekly',peer)
    assert.match(prior.data.reviewId,/^[0-9a-f]{32}$/)
    const rain=await request(82,'/rain-status',rainStatus)
    assert.equal(rain.success,true)
    assert.deepEqual(rain.data,{state:'rain-indicator',indicator:0})
    assert.deepEqual((await request(83,'/confirm-weekly',{reviewId:prior.data.reviewId})).data,{state:'configuration'})
    assert.deepEqual((await request(84,'/confirm-program',copyProgram)).data,{state:'configuration'})
    assert.deepEqual(fs.readFileSync(settings),original)
    const outstanding=await request(42,'/weekly',peer)
    assert.match(outstanding.data.reviewId,/^[0-9a-f]{32}$/)
    platform.enableControl=true
    save()
    assert.deepEqual((await request(33,'/confirm-weekly',{reviewId:outstanding.data.reviewId})).data,{state:'configuration'})
    assert.deepEqual((await request(6,'/weekly',peer)).data,{state:'configuration'})
    assert.deepEqual((await request(7,'/cycle-days',peer)).data,{state:'configuration'})
    assert.deepEqual((await request(16,'/time-idle',confirmed)).data,{state:'configuration'})
    assert.deepEqual((await request(21,'/countdown',snapshot)).data,{state:'configuration'})
    assert.deepEqual((await request(28,'/weekly-status',weeklyStatus)).data,{state:'configuration'})
    assert.deepEqual((await request(29,'/cycle-days-status',cycleStatus)).data,{state:'configuration'})
    assert.deepEqual((await request(43,'/program-status',programStatus)).data,{state:'configuration'})
    assert.deepEqual((await request(85,'/rain-status',rainStatus)).data,{state:'configuration'})
    assert.deepEqual((await request(86,'/view-rain',viewRain)).data,{state:'configuration'})
  }catch(error){
    failed=true
    throw error
  }finally{
    if(child.connected)child.disconnect()
    // The Homebridge helper ends its UI child with SIGTERM on IPC close.
    assert.deepEqual(await exit,[null,'SIGTERM'])
    await streams
    // A partial log must not replace the request assertion that failed.
    if(!failed && manual)assert.equal(logs,'Incoming Request: /program-status\nIncoming Request: /view-program\n'+
      'Incoming Request: /view-program\nIncoming Request: /confirm-program\n'.repeat(3)+
      'Incoming Request: /countdown\n'+'Incoming Request: /view-countdown\n'.repeat(2)+
      'Incoming Request: /confirm-program\n'+rainLog+viewRainLog.repeat(2)+'Incoming Request: /confirm-program\n')
    if(!failed && missing)assert.equal(logs,'Incoming Request: /check-host\n'.repeat(2)+
      'Incoming Request: /check-bluez\n'+
      ('Incoming Request: /check-host\n'+'Incoming Request: /check-bluez\n'.repeat(2)).repeat(4)+
      'Incoming Request: /link-timer\nIncoming Request: /confirm-link\n'+
      'Incoming Request: /time-idle\nIncoming Request: /countdown\nIncoming Request: /program-status\n'+
      'Incoming Request: /confirm-program\n'+rainLog+viewRainLog+'Incoming Request: /weekly\n')
  }
  const snapshots='Incoming Request: /time-idle\nIncoming Request: /countdown\n'
  const statusRequests=snapshots+'Incoming Request: /weekly-status\nIncoming Request: /cycle-days-status\n'
  const routine='Incoming Request: /weekly\nIncoming Request: /cycle-days\n'+statusRequests
  const confirm='Incoming Request: /confirm-weekly\n'
  const program='Incoming Request: /program-status\n'
  const copy='Incoming Request: /confirm-program\n'
  assert.equal(logs,routine+program+rainLog+viewRainLog+(routine+program+rainLog).repeat(2)+'Incoming Request: /time-idle\n'+program+copy+routine+confirm.repeat(2)+
    'Incoming Request: /weekly\n'+confirm.repeat(2)+
    'Incoming Request: /weekly\n'+program+confirm+copy.repeat(2)+program+copy.repeat(2)+program+copy+
    'Incoming Request: /weekly\n'+rainLog+confirm+copy+
    'Incoming Request: /weekly\n'+confirm+routine+program+rainLog+viewRainLog)
  return {host:true,weekly:true,cycleDays:true,programStatus:true,confirmProgram:true,
    rainStatus:true,viewRain:true,programChange:false,peer:'synthetic',unchanged:true}
}
