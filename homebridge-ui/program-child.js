'use strict'

// Only the installed Linux settings server uses this launcher. The UI
// child supplies its own config path. Neither a command nor a script name
// crosses the browser boundary.
const fs=require('node:fs')
const {basename,dirname,isAbsolute,join,resolve}=require('node:path')
const {spawn}=require('node:child_process')
const {pythonSpec}=require('../transport')
const plugin='homebridge-galcon-garden'
const root=dirname(__dirname)
const helper=join(root,'schedule','program_dashboard.py')
const worker=join(root,'transport.py')
const check=ok=>{if(!ok)throw Error('Blocked')}
const revision=s=>[s.dev,s.ino,s.ctimeNs,s.size].join('/')
const current=path=>revision(fs.lstatSync(path,{bigint:true}))
const results={
  catalog:['blocked'],
  view_catalog:['pending','blocked'],
  capture:['captured','pending','blocked','capture-link','capture-relink','capture-busy'],
  check_first:['first-match','different','pending','blocked'],
  recover:['original','proposed','clear','wait','pending','blocked'],
  open:['blocked','pending']
}
const isCatalog=action=>action==='catalog'||action==='view_catalog'
const final=['stored','uncertain','unsent','interrupted','blocked','save-link']

// These are the four Python search directories used by program_dashboard
// and weekly. Check before Python imports anything from this installation.
// -B stops writes but still loads existing bytecode. No extra importable
// modules, packages, native extensions or cache directories belong here.
const sources={
  '':['transport'],
  schedule:['program_dashboard','program_host','program_enrollment','program_socket',
    'program_change','program_editor','weekly_change','weekly_editor','weekly_journal'],
  setup:['check_host','bluez_select','weekly','editor_weekly','find_timer'],
  diagnostics:['calendar_reader','read_status','schedule_evidence']
}

// Deployment identity is independent of npm's private publishing lock.
// Check the same manifest before registering routes and on every launch.
// The Python helper repeats the check before accepting an operation.
function checkManifest(bytes){
  const pkg=require('./weekly').parseFile(bytes,'galconScheduleEditor')
  check(pkg && Object.getPrototypeOf(pkg)===Object.prototype &&
    Object.hasOwn(pkg,'name') && pkg.name===plugin &&
    Object.hasOwn(pkg,'galconScheduleEditor') && pkg.galconScheduleEditor===1 &&
    !Object.hasOwn(pkg,'galconProgramPilot') &&
    (!Object.hasOwn(pkg,'private') || pkg.private===true))
}

function manifestFile(){
  const path=join(root,'package.json')
  const stamp=fs.lstatSync(path)
  check(stamp.isFile() && stamp.nlink===1 && stamp.size>0 && stamp.size<=512*1024 &&
    (stamp.uid===process.getuid() || stamp.uid===0) && !(stamp.mode&0o022))
  const {O_RDONLY,O_NONBLOCK,O_NOFOLLOW}=fs.constants
  const fd=fs.openSync(path,O_RDONLY|O_NONBLOCK|O_NOFOLLOW)
  try{
    const same=s=>s.dev===stamp.dev && s.ino===stamp.ino && s.ctimeMs===stamp.ctimeMs && s.size===stamp.size
    check(same(fs.fstatSync(fd)))
    const bytes=Buffer.alloc(stamp.size+1)
    check(fs.readSync(fd,bytes,0,bytes.length,0)===stamp.size && same(fs.lstatSync(path)))
    checkManifest(bytes.subarray(0,stamp.size))
  }finally{fs.closeSync(fd)}
}

// UI X passes this context to its IPC child. These values distinguish
// supported launch contracts. They do not authenticate untrusted local code.
function hostContext(env,file){
  const base=env.HOMEBRIDGE_STORAGE_PATH, version=env.HOMEBRIDGE_UI_VERSION
  return typeof base==='string' && isAbsolute(base) && resolve(base)===base &&
    file===env.HOMEBRIDGE_CONFIG_PATH && file===join(base,'config.json') &&
    typeof version==='string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[a-z0-9.-]{1,64})?$/i.test(version)
}

function enabled(){
  try{
    if(process.platform!=='linux' || !process.getuid() || process.getuid()!==process.geteuid() ||
      !process.connected || !process.send || !hostContext(process.env,process.env.HOMEBRIDGE_CONFIG_PATH))return false
    manifestFile()
    return true
  }catch{return false}
}

function account(){
  const uid=process.getuid(),gid=process.getgid()
  check(uid>0 && process.geteuid()===uid && gid>0 && process.getegid()===gid &&
    !process.getgroups().includes(0))
  return uid
}

function checkImportDirectories(trusted,regular){
  for(const [subdir,modules] of Object.entries(sources)){
    const directory=join(root,subdir)
    check(trusted(directory).isDirectory())
    const expected=new Set(modules.map(name=>name+'.py'))
    for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
      if(expected.delete(entry.name))regular(join(directory,entry.name))
      else if(!subdir && entry.name==='LICENSE'){
        check(entry.isFile())
        regular(join(root,entry.name))
      }else if(!subdir && entry.name==='tools'){
        // The release includes a separate terminal client. Never import or
        // run it from Plugin Config. Accept only this flat distribution.
        const tools=join(root,entry.name)
        check(entry.isDirectory() && trusted(tools).isDirectory())
        const names=new Set(['check-saved-rain.cjs','saved-rain.cjs','rain-reader.cjs',
          'forecast-client.js','rain-files.json'])
        for(const item of fs.readdirSync(tools,{withFileTypes:true})){
          check(item.isFile() && names.delete(item.name))
          regular(join(tools,item.name))
        }
        check(!names.size)
      }else if(!subdir && ['docs','homebridge-ui','schedule','setup','diagnostics'].includes(entry.name))
        check(entry.isDirectory())
      else check(entry.isFile() && /\.(?:md|json|js|cjs)$/.test(entry.name))
    }
    check(!expected.size)
  }
}

function installation(file,expectedRevision){
  check(process.platform==='linux' && process.connected && !!process.send && hostContext(process.env,file))
  const uid=account()
  check(isAbsolute(file) && file===process.env.HOMEBRIDGE_CONFIG_PATH &&
    resolve(file)===file && basename(file)==='config.json')
  check(isAbsolute(root) && resolve(root)===root && basename(root)===plugin &&
    basename(dirname(root))==='node_modules' && basename(__dirname)==='homebridge-ui')

  function trusted(path,owner=false){
    const s=fs.lstatSync(path)
    check((s.uid===uid || (!owner && s.uid===0)) && !(s.mode&0o022))
    return s
  }
  function regular(path,limit=512*1024,owner=false){
    const s=trusted(path,owner)
    check(s.isFile() && s.nlink===1 && s.size>0 && s.size<=limit)
    return s
  }
  for(const start of [dirname(file),__dirname]){
    for(let path=start;;path=dirname(path)){
      check(trusted(path,path===dirname(file)).isDirectory())
      if(path==='/')break
    }
  }
  regular(file,4*1024*1024,true)
  for(const name of ['transport.js','valve.js'])regular(join(root,name))
  for(const name of ['server.js','weekly.js','program.js','program-child.js'])regular(join(__dirname,name))
  manifestFile()
  checkImportDirectories(trusted,regular)
  // Use the same size and SHA-256 check as the normal adapter. Match the
  // verified descriptor to the path Python will import after it closes.
  const pinned=require('../transport').withVerifiedWorkerFile((_cmd,_args,options)=>
    revision(fs.fstatSync(options.stdio[3],{bigint:true})))
  check(pinned===current(worker) && expectedRevision===current(file))
  return pinned
}

// The caller and Python validate the permitted program choices. Serialize
// only the expected primitive fields, once, without invoking getters/toJSON.
function request(payload){
  check(payload && Object.getPrototypeOf(payload)===Object.prototype)
  const action=Object.getOwnPropertyDescriptor(payload,'action')?.value
  check(typeof action==='string' && Object.hasOwn(results,action))
  const keys=['action','zone','hour','address','addressType','date','revision',
    ...(isCatalog(action)?[]:action==='capture'||action==='check_first'?['name']:['field','current','proposed','nextDay'])]
  const selection=Object.getOwnPropertyDescriptor(payload,'field')?.value
  const delayed=selection==='short_next_cycle'||selection==='short_delay'
  const shortSwitch=selection==='short_cycle'||delayed
  const shortRecovery=action==='recover'&&shortSwitch
  if(shortRecovery)keys.push('firstWeekly')
  check(Reflect.ownKeys(payload).length===keys.length)
  const message=Object.create(null)
  for(const key of keys){
    const field=Object.getOwnPropertyDescriptor(payload,key)
    check(field?.enumerable && Object.hasOwn(field,'value'))
    const v=field.value
    if(key==='nextDay'||key==='firstWeekly')check(typeof v==='boolean')
    else if(['hour','current','proposed'].includes(key))check(Number.isSafeInteger(v) && !Object.is(v,-0))
    else check(typeof v==='string' && v.length>0 && v.length<=1024 && !/[^ -~]/.test(v))
    message[key]=v
  }
  const line=JSON.stringify(message)+'\n'
  check(message.action===action && /^\d{1,20}(?:\/\d{1,20}){3}$/.test(message.revision) && line.length<=1024)
  if(shortSwitch)check(message.field===selection && message.nextDay===delayed &&
    [0,1].includes(message.current)&&message.proposed===1-message.current)
  const checkWeekly=action==='check_first'&&message.name==='weekly'
  const delayRecovery=shortRecovery&&selection==='short_delay'
  return {action,line,revision:message.revision,shortRecovery,firstWeekly:message.firstWeekly,checkWeekly,delayRecovery}
}

function initialReplies(message){
  const allowed=[...results[message.action]]
  if(message.shortRecovery){
    allowed.push('cycle-pending')
    if(message.firstWeekly)allowed.push('restored')
  }
  if(message.checkWeekly||message.delayRecovery)allowed.push('weekly-short')
  return allowed
}

// This diagnostic has its own protocol. No timer identity, action, approval
// or secondary input can reach the helper through this branch.
function scheduleRequest(payload){
  const keys=['zone','hour','date','manual','revision']
  check(payload && Object.getPrototypeOf(payload)===Object.prototype &&
    Reflect.ownKeys(payload).length===keys.length)
  const message=Object.create(null)
  for(const key of keys){
    const field=Object.getOwnPropertyDescriptor(payload,key)
    check(field?.enumerable && Object.hasOwn(field,'value'))
    message[key]=field.value
  }
  const {zone,hour,date,manual,revision}=message
  check(typeof zone==='string' && zone.length<=80 && (zone==='UTC'||/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){1,2}$/.test(zone)) &&
    Number.isInteger(hour) && hour>=1 && hour<=23 &&
    typeof date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !date.startsWith('0000') &&
    new Date(date).toISOString().slice(0,10)===date && typeof manual==='boolean' &&
    typeof revision==='string' && /^(?:0|[1-9]\d{0,19})(?:\/(?:0|[1-9]\d{0,19})){3}$/.test(revision))
  return {manual,revision,line:JSON.stringify(message)+'\n'}
}

async function checkSchedule(file,payload,signal){
  let reason='unavailable'
  try{
    check(signal instanceof AbortSignal && !signal.aborted)
    reason='configuration'
    const {line,manual,revision}=scheduleRequest(payload)
    reason='system'
    check(process.platform==='linux' && process.connected && typeof process.send==='function' &&
      hostContext(process.env,file))
    reason='account'
    account()
    if(Buffer.byteLength(join(dirname(file),'.galcon-program','one.sock'))>=108)return 'path'
    reason='configuration'
    check(current(file)===revision)
    reason='layout'
    const pinned=installation(file,revision),script=current(helper)
    reason='unavailable'
    check(!signal.aborted)
    const allowed=['system','account','python','timezone','layout','configuration','folder','busy',
      'clock','too-close','offset',manual?'manual':'status']
    const result=await new Promise(resolve=>{
      const child=spawn(...pythonSpec(['-ISB',helper,'--check-schedule',file]),{
        cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},shell:false,stdio:['pipe','pipe','pipe']
      })
      let failed=false,output=''
      function cancel(){
        if(failed)return
        failed=true
        if(child.pid && child.exitCode===null && child.signalCode===null){
          try{child.kill('SIGKILL')}catch{}
        }
      }
      // Retain the reader slot until close, including after abort or a bad reply.
      child.once('close',(code,killed)=>{
        signal.removeEventListener('abort',cancel)
        const status=allowed.find(value=>output===value+'\n')
        resolve(!failed && !signal.aborted && code===0 && killed===null && status?status:'unavailable')
      })
      child.on('error',cancel)
      for(const pipe of [child.stdin,child.stdout,child.stderr])pipe?.on('error',cancel)
      child.stderr?.on('data',cancel)
      child.stdout?.on('data',bytes=>{
        if(failed)return
        if(output.length+bytes.length>14)return cancel()
        output+=bytes.toString('latin1')
        if(!allowed.some(value=>(value+'\n').startsWith(output)))cancel()
      })
      signal.addEventListener('abort',cancel,{once:true})
      if(signal.aborted || !child.stdin || !child.stdout || !child.stderr)return cancel()
      try{child.stdin.end(line)}catch{cancel()}
    })
    if(signal.aborted || result==='unavailable')return 'unavailable'
    reason='configuration'
    check(current(file)===revision)
    reason='layout'
    check(installation(file,revision)===pinned && current(helper)===script)
    return signal.aborted?'unavailable':result
  }catch{return reason}
}

function launch(file,payload){
  const started=performance.now()
  let child,message,initial,pinned
  try{
    message=request(payload)
    initial=message.action==='open'||isCatalog(message.action)?10000:100000
    pinned=installation(file,message.revision)
    check(performance.now()-started<initial)
    child=spawn(...pythonSpec(['-ISB',helper,file]),{
      cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},shell:false,stdio:['pipe','pipe','pipe']
    })
  }catch{
    return {ready:Promise.resolve(false),done:Promise.resolve('blocked'),authorize:()=>false,cancel(){}}
  }
  const {action,line}=message
  const checking=action==='check_first',launched=checking?performance.now():undefined
  let acknowledge,complete
  const ready=new Promise(resolve=>{acknowledge=resolve})
  const done=new Promise(resolve=>{complete=resolve})
  const opening=action==='open', limit=opening?295000:100000
  const allowed=initialReplies(message)
  const first=opening?[...results.open,'ready']:allowed
  const pipes=[child.stdin,child.stdout,child.stderr].filter(Boolean)
  let announced=false,approved=false,exited=false,pipeClosed=false
  let failed=false,finished=false,stopping=false,output=''
  let grace,deadline=setTimeout(expire,initial-(performance.now()-started))

  function healthy(){
    return !failed && !finished && !exited && !pipeClosed && !!child.pid &&
      child.exitCode===null && child.signalCode===null && !child.killed && !child.stdin.errored &&
      [child.stdout,child.stderr].every(pipe=>!pipe.errored && !pipe.destroyed &&
        !pipe.readableEnded && !pipe.readableLength)
  }
  function authorize(){
    if(!announced || approved || finished)return false
    try{
      // The parent verifies the exact approval deadline. Independently
      // leave enough time here for the entire 145-second transfer.
      check(healthy() && process.connected && hostContext(process.env,file) &&
        current(file)===message.revision && current(worker)===pinned)
      manifestFile()
      const elapsed=performance.now()-started
      check(elapsed>=0 && elapsed<limit-145000)
      approved=true
      return true
    }catch{invalid();return false}
  }
  function close(code,signal){
    if(finished)return
    finished=true
    clearTimeout(deadline)
    clearTimeout(grace)
    if(!announced)acknowledge(false)
    const choices=approved?final:allowed
    // The display-only helper can announce a pending save but never its
    // direction. The parent also checks the mask and permitted plans.
    const line=/^catalog(?:2:([1-9]|1[0-3]))?:(0|[1-9]\d{0,4}):([a-z0-9-]{1,20}):([a-z0-9-]{1,20})\n$/.exec(output)
    const mask=line&&Number(line[2])
    const catalogLine=isCatalog(action)&&line&&
      (action!=='view_catalog'||(line[3]==='-'&&line[4]==='-'))&&
      mask<=16383&&((!line[1]&&mask===0)||(mask&(1<<Number(line[1]||0))))
    const status=catalogLine
      ?output.slice(0,-1):choices.find(value=>output===value+'\n')
    if(checking && !failed && code===0 && signal===null && status && status!=='blocked'){
      try{
        // Pending can be reported before inspecting the timer. A comparison
        // takes two independent observations and a gap between connections.
        check(status==='pending'||performance.now()-launched>=9500)
        check(installation(file,message.revision)===pinned)
      }catch{failed=true}
    }
    const elapsed=performance.now()-started
    if(!failed && code===0 && signal===null && status && announced===approved &&
        elapsed>=0 && elapsed<(approved?limit:initial))complete(status)
    else complete(approved?'uncertain':'blocked')
  }
  function kill(signal){
    if(!exited && child.exitCode===null && child.signalCode===null && child.pid){
      try{child.kill(signal)}catch{}
    }
  }
  function expire(){
    // Settle by the operation deadline even when cleanup needs its grace
    // period. Any late line or close can no longer authorize a result.
    terminate(true)
    if(!announced)acknowledge(false)
    complete(approved?'uncertain':'blocked')
  }
  // A capture or recovery can be persisting evidence. A normal cancel
  // asks it to stop cooperatively and leaves the original deadline intact.
  // Only an unapproved review or hard timeout starts the cleanup grace.
  function terminate(timeout=false){
    if(finished)return
    failed=true
    if(!grace && (opening || timeout))grace=setTimeout(()=>{
      kill('SIGKILL')
      for(const pipe of pipes)pipe.destroy()
      child.unref()
      close()
    },1500)
    if(stopping)return
    stopping=true
    kill('SIGTERM')
  }
  function cancel(){if(!approved)terminate()}
  function invalid(){
    failed=true
    // Approval is the point of possible dispatch. Drain any later
    // failures through normal exit or the full operation deadline.
    cancel()
  }
  function disconnected(){
    pipeClosed=true
    if(announced && !approved)invalid()
  }
  child.on('error',invalid)
  child.once('exit',(code,signal)=>{
    exited=true
    if(code!==0 || signal!==null || (announced && !approved))invalid()
  })
  child.once('close',close)
  for(const pipe of pipes)pipe.on('error',invalid)
  for(const pipe of [child.stdout,child.stderr]){
    pipe?.once('end',disconnected)
    pipe?.once('close',disconnected)
  }
  child.stderr?.on('data',invalid)
  child.stdout?.on('data',bytes=>{
    if(failed || finished)return
    if((announced && !approved) || bytes.length+output.length>(isCatalog(action)?56:16))return invalid()
    output+=bytes.toString('latin1')
    if(isCatalog(action)){
      if(!/^[a-z0-9:-]*\n?$/.test(output))invalid()
      return
    }
    if(!(approved?final:first).some(value=>(value+'\n').startsWith(output)))return invalid()
    if(opening && !announced && output==='ready\n'){
      const elapsed=performance.now()-started
      if(!(elapsed>=0 && elapsed<initial) || !healthy())return invalid()
      announced=true
      output=''
      clearTimeout(deadline)
      deadline=setTimeout(expire,limit-elapsed)
      acknowledge(true)
    }
  })
  try{
    check(pipes.length===3 && performance.now()-started<initial)
    child.stdin.end(line)
  }catch{invalid()}
  return {ready,done,authorize,cancel}
}

module.exports={launch,enabled,checkManifest,hostContext,checkSchedule}
