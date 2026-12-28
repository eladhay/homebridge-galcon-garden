'use strict'

// The enrolled companion owns the complete records and the attempt journal.
// The editor may only ask it to compare a single field, then accept that
// exact offer once on the same local stream. No fallback or reconnect.
const fs=require('node:fs')
const net=require('node:net')
const {dirname,join}=require('node:path')
// Every direct edit needs an enrolled reference and an exact live match.
// A follow-up edit preserves the other setting, even after the first change.
const minutes=Array.from({length:59},(_,i)=>i+1)
const weekdayMasks=Array.from({length:127},(_,i)=>i+1)
const dayIntervals=[3,4,6]
const choices={minute:[0,5],weekly_start_1:[0,5],weekdays:[7,25,42,126,127],day_mode:[0,1],interval:dayIntervals,
  duration:[1,14,15],one_minute_mode:[0,1],short_cycle:[0,1],short_next_cycle:[0,1],short_delay:[0,1],
  weekly_minutes:minutes,cycle_minutes:minutes,
  weekly_days:weekdayMasks,weekly_days_1:weekdayMasks,
  cycle_days:dayIntervals,cycle_days_1:dayIntervals}
// nextDay selects the delayed transition family, even when returning to
// today. Only the short_delay endpoints specify which Cyclic delay is set.
const delayedOnly=new Set(['interval','cycle_days','cycle_days_1','short_next_cycle','short_delay'])
const shortSwitch=field=>field==='short_cycle'||field==='short_next_cycle'||field==='short_delay'
const terms=['address','addressType','date','zone','hour','nextDay','field','current','proposed']
const change=['field','current','proposed']
const refusals=['review-link','review-busy','review-mismatch','review-idle']
// The Linux helper checks its 30-minute margin through both readbacks.
// Reserve the entire save deadline before offering or forwarding approval.
const SAVE_MS=145000
const MIN_APPROVAL_MS=2000
class ClosedWindow extends Error {}
const check=ok=>{if(!ok)throw Error('Blocked')}
const state=state=>({state})
const token=value=>typeof value==='string' && /^[0-9a-f]{48}$/.test(value)

function exact(value,keys){
  check(value && typeof value==='object' && Object.getPrototypeOf(value)===Object.prototype &&
    Reflect.ownKeys(value).length===keys.length && keys.every(key=>{
      const field=Object.getOwnPropertyDescriptor(value,key)
      return field?.enumerable && Object.hasOwn(field,'value')
    }))
}
function validateTime({date,zone,hour}){
  check(typeof date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    typeof zone==='string' && zone.length<=80 && (zone==='UTC'||/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){1,2}$/.test(zone)) &&
    Number.isInteger(hour) && hour>=1 && hour<=23)
}
// A pending edit must identify the whole starting plan, including the
// unchanged setting. These integers are local receipt values, never BLE
// bytes. Keep one encoding per transition so recovery has one answer.
function checkFollowUp(field,current,proposed){
  const weekly=field==='weekly_plan'
  check(weekly || field==='cycle_plan')
  const repeats=weekly?weekdayMasks:dayIntervals
  const decode=value=>{
    check(Number.isSafeInteger(value) && value>0)
    const repeat=Math.floor(value/100),duration=value%100
    check(repeats.includes(repeat) && minutes.includes(duration))
    return {repeat,duration}
  }
  const from=decode(current),to=decode(proposed)
  if(from.repeat===to.repeat){
    // Daily and three-day duration edits have their own legacy receipts.
    check(from.duration!==to.duration && from.repeat!==(weekly?127:3))
  }else{
    // Repeat-only edits at 1 or 15 minutes already have a receipt type.
    check(from.duration===to.duration && from.duration!==1 && from.duration!==15)
  }
}
function selection(choices,body,save,confirm='review-change'){
  // A cached editor cannot consent to a new outcome it cannot explain.
  const shortRecovery=!save&&confirm==='recover-program'&&
    shortSwitch(Object.getOwnPropertyDescriptor(body,'field')?.value)
  const keys=save?[...terms,'confirm','challenge']:[...terms,'confirm']
  if(shortRecovery)keys.push('firstWeekly')
  exact(body,keys)
  check(body.confirm===(save?'save-change':confirm) && (!save||token(body.challenge)))
  const {address,addressType,date,zone,hour,nextDay,field,current,proposed}=body
  validateTime({date,zone,hour})
  check(typeof nextDay==='boolean' && typeof field==='string')
  if(field==='weekly_plan'||field==='cycle_plan'){
    check(nextDay===(field==='cycle_plan'))
    checkFollowUp(field,current,proposed)
  }else{
    check(Object.hasOwn(choices,field) &&
      (field==='day_mode'||field==='cycle_minutes'||delayedOnly.has(field)===nextDay) &&
      current!==proposed && [current,proposed].every(n=>choices[field].includes(n) && !Object.is(n,-0)))
  }
  const request={address,addressType,date,zone,hour,nextDay,field,current,proposed}
  if(shortRecovery){
    check(typeof body.firstWeekly==='boolean')
    request.firstWeekly=body.firstWeekly
  }
  return request
}

// Derive today's date and local time together, without applying the server's
// default zone. Check the actual elapsed time to the target across DST too.
function validCalendar({date,zone,hour,field},recovery){
  const format=new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})
  const local=ms=>Object.fromEntries(format.formatToParts(ms).map(part=>[part.type,part.value]))
  const day=p=>p.year+'-'+p.month+'-'+p.day
  const offset=p=>(hour-p.hour)*3600000-p.minute*60000-p.second*1000
  const now=Date.now(),today=local(now)
  check(day(today)===date)
  if(recovery)return
  if(!(offset(today)>0))throw new ClosedWindow('Blocked')
  let target=now-now%1000+offset(today)
  target+=offset(local(target))
  const at=local(target)
  const cutoff=target-30*60000
  check(day(at)===date && offset(at)===0)
  if(!(now<=cutoff))throw new ClosedWindow('Blocked')
  // A matching wall clock can still be the first of two identical starts.
  // Stay clear of offset transitions, and test the adjacent days' offsets
  // for an alternative instant even when the clock shift exceeds three hours.
  const zoneOffset=ms=>{
    const p=local(ms)
    return Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second)-ms
  }
  const chosen=zoneOffset(target)
  if(field==='short_next_cycle'||field==='short_delay'){
    // Keep today's cutoff in both directions. A day of delay cannot be
    // projected as 24 elapsed hours across a garden clock change. The
    // companion separately checks the entire week before allowing edits.
    check(zoneOffset(now-now%1000)===chosen)
    const tomorrow=target+24*3600000
    for(const hours of [-3,0,3])check(zoneOffset(tomorrow+hours*3600000)===chosen)
  }
  for(const hours of [-3,3,-24,24]){
    const other=zoneOffset(target+hours*3600000)
    if(other===chosen)continue
    check(Math.abs(hours)>3)
    const alternate=local(target+chosen-other)
    check(day(alternate)!==date || offset(alternate)!==0)
  }
  return cutoff
}

function approvalCutoff(request){
  return validCalendar(request,false)-SAVE_MS
}

// Run the same local-day, UTC offset and approval checks at the end of a
// diagnostic. The result is informational and is never a grant to save.
function scheduleWindow(request){
  try{
    validateTime(request)
    validCalendar(request,true)
  }catch{return 'clock'}
  try{
    if(approvalCutoff(request)-Date.now()<MIN_APPROVAL_MS)return 'too-close'
  }catch(error){return error instanceof ClosedWindow?'too-close':'offset'}
}

// Only the on-host companion has a receipt directory here. Identify the
// files this UI installation actually shares with the reader and worker.
// These IDs travel on the private socket only, never in a browser response.
function installation(directory){
  const receipt=fs.lstatSync(join(directory,'receipt'),{bigint:true})
  check(receipt.isDirectory() && receipt.uid===BigInt(process.getuid()) && (receipt.mode&0o7777n)===0o700n)
  return ['transport.py','setup/weekly.py','homebridge-ui/program.js'].map(name=>{
    const s=fs.lstatSync(join(__dirname,'..',name),{bigint:true})
    check(s.isFile() && s.nlink===1n && !(s.mode&0o022n))
    return [s.dev,s.ino,s.ctimeNs,s.size].join('/')
  }).join('|')
}

function endpoint(file){
  const directory=join(dirname(file),'.galcon-program'),path=join(directory,'one.sock')
  // libuv must not truncate a long path to another endpoint.
  check(Buffer.byteLength(path)<(process.platform==='darwin'?104:108))
  const uid=BigInt(process.getuid())
  const parent=fs.lstatSync(directory,{bigint:true})
  check(parent.isDirectory() && parent.uid===uid && (parent.mode&0o7777n)===0o700n)
  const socket=fs.lstatSync(path,{bigint:true})
  check(socket.isSocket() && socket.uid===uid && (socket.mode&0o7777n)===0o600n && socket.nlink===1n)
  const files=installation(directory)
  return {path,files,id:[parent.dev,parent.ino,socket.dev,socket.ino,socket.ctimeNs,files].join('/')}
}

function deadline(ms){
  const wall=Date.now(),mono=performance.now()
  let lastWall=wall,lastMono=mono
  return ()=>{
    const now=Date.now(),tick=performance.now()
    const left=ms-Math.max(now-wall,tick-mono)
    check(now>=lastWall && tick>=lastMono && left>0 && left<=ms)
    lastWall=now
    lastMono=tick
    return left
  }
}
function encode(value){
  const bytes=Buffer.from(JSON.stringify(value)+'\n')
  check(bytes.length<=1024)
  return bytes
}

// Only the opt-in package supplies a launcher. Capture and recovery never
// open a writer. Neither is allowed to substitute for the standard review.
// The helper reports 'captured' only after two complete observations
// match this preset exactly. Project the same fields as a stored read.
// These positions are persistent enrollment IDs and mask bits. Append only.
function week(mask=127,duration=15,minute='00'){
  const days='Sun Mon Tue Wed Thu Fri Sat'.split(' ').filter((_,i)=>mask&(1<<i)).join(' ')
  return hour=>'Garden Weekly estimate | '+days+' | Start 4 | '+hour+':'+minute+' | '+duration+' min'
}
const cycle=(days,delay,duration=15)=>hour=>({days,delay,at:hour+':00',minutes:duration})
const presets={
  weekly:week(),'weekly-14':week(127,14),'weekly-05':week(127,15,'05'),
  'weekly-sun-mon-tue':week(7),'weekly-sun-wed-thu':week(25),'weekly-mon-wed-fri':week(42),
  'weekly-mon-sat':week(126),'today-3':cycle(3,0),'tomorrow-3':cycle(3,1),
  'tomorrow-4':cycle(4,1),'tomorrow-6':cycle(6,1),'weekly-1':week(127,1),
  'today-3-short':cycle(3,0,1),'tomorrow-3-short':cycle(3,1,1)
}
const captures=Object.keys(presets)
// Catalog inspection does not take a direction, a name or a challenge.
const isCatalog=action=>action==='catalog'||action==='view_catalog'
function catalogSelection(body,viewOnly){
  exact(body,['address','addressType','zone','hour','date','confirm'])
  const {address,addressType,zone,hour,date,confirm}=body
  check(confirm===(viewOnly?'view-catalog':'catalog-program'))
  validateTime({date,zone,hour})
  return {address,addressType,zone,hour,date}
}
// These pairs identify one pending receipt. They cannot stand in for
// either of the two enrollment IDs in a remembered-plan transition.
// The sealed companion selects the full reference first. These bits
// permit displaying a receipt only. They never authorize a second try.
const shortReference={weekly:'weekly-1','today-3':'today-3-short','tomorrow-3':'tomorrow-3-short'}
const directLabels={
  wm:['weekly',minutes],ct:['today-3',minutes],cn:['tomorrow-3',minutes],
  wd:['weekly',weekdayMasks],ws:['weekly',weekdayMasks],
  cd:['tomorrow-3',dayIntervals],cs:['tomorrow-3',dayIntervals]
}
function directLabel(value){
  // Each one-minute switch has its own receipt and always needs the
  // actual one-minute Weekly reference, including on the way back.
  if(value==='sc-0'||value==='sc-1')return {prefix:'sc',anchor:'weekly-1'}
  if(value==='sn-0'||value==='sn-1')return {prefix:'sn',anchor:'weekly-1'}
  if(value==='st-0'||value==='st-5')return {prefix:'st',anchor:'weekly-1'}
  if(value==='sd-0'||value==='sd-1')return {prefix:'sd',anchor:'weekly-1'}
  const match=/^([a-z]{2})-([1-9][0-9]{0,4})$/.exec(value)
  if(!match)return
  const [,prefix,amount]=match
  if(prefix==='wp'||prefix==='cp'){
    const weekly=prefix==='wp'
    return {prefix,anchor:weekly?'weekly':'tomorrow-3',
      field:weekly?'weekly_plan':'cycle_plan',value:Number(amount)}
  }
  check(Object.hasOwn(directLabels,prefix))
  const [anchor,choices]=directLabels[prefix]
  check(choices.includes(Number(amount)))
  return {prefix,anchor}
}
function catalogReply(value,viewOnly){
  if(viewOnly&&value==='pending')return state('pending')
  check(typeof value==='string'&&value.length<=55)
  const [kind,...fields]=value.split(':')
  const seeded=kind==='catalog2'
  check(seeded?fields.length===4:kind==='catalog'&&fields.length===3)
  // A legacy catalog starts with Weekly or is empty. A new catalog
  // explicitly names a different first capture, which must still exist.
  const index=seeded?fields.shift():'0',seed=Number(index)
  check(String(seed)===index && Number.isInteger(seed) && seed>=(seeded?1:0) && seed<captures.length)
  const [raw,before,after]=fields,mask=Number(raw)
  check(String(mask)===raw && Number.isInteger(mask) && mask>=0 &&
    mask<2**captures.length && ((!seeded&&mask===0) || (mask&(1<<seed))))
  if(before!=='-'||after!=='-'){
    check(!viewOnly)
    const left=directLabel(before),right=directLabel(after)
    if(left||right){
      check(left && right && left.prefix===right.prefix && before!==after)
      const present=name=>mask&(1<<captures.indexOf(name))
      check(present(left.anchor)||
        (Object.hasOwn(shortReference,left.anchor)&&present(shortReference[left.anchor])))
      if(left.field)checkFollowUp(left.field,left.value,right.value)
    }else{
      // A delayed one-minute cycle is a direct reference only.
      check(before!=='tomorrow-3-short'&&after!=='tomorrow-3-short')
      const ids=[before,after].map(name=>captures.indexOf(name))
      check(ids.every(i=>i>=0 && (mask&(1<<i))) && ids[0]!==ids[1])
      const [low,high]=ids.sort((a,b)=>a-b)
      // The short Cyclic record can only switch to or from short Weekly.
      // Both must be captured separately, just like the longer variants.
      check((low===0&&high<=8)||(low>=3&&high<=6)||(low>=8&&high<=10)||
        (high===11&&(low===0||low===1))||(low===11&&high===12))
    }
  }
  const reply={state:'catalog',mask,before,after}
  if(seeded)reply.seed=seed
  return reply
}
function namedSelection(body,confirmAction,offerDraft) {
  const keys=['address','addressType','zone','hour','date','name','confirm']
  if(offerDraft)keys.push('offerDraft')
  exact(body,keys)
  if(offerDraft)check(body.offerDraft===true)
  const {name,address,addressType,date,zone,hour,confirm}=body
  check(confirm===confirmAction && captures.includes(name))
  validateTime({date,zone,hour})
  return {address,addressType,date,zone,hour,name}
}
function changes(file,binding,parseFile,launch,revision){
  // The authenticated helper launched for this request is the only peer.
  // A stale socket on disk must never enable a disabled editor.
  if(typeof launch!=='function'){
    const closed=()=>state('unsupported')
    return {reviewChange:closed,saveChange:closed,cancelChange:closed,retire(){},
      catalogProgram:closed,viewCatalog:closed,checkFirstPlan:()=>state('blocked'),
      captureProgram:closed,recoverProgram:closed,busy:()=>false}
  }
  const calendar=(request,recovery=false)=>validCalendar(request,recovery)
  let live,operator,unresolved=false
  const seen=new Set(),attempted=new Set()
  function begin(action,request){
    check(!operator && !live)
    const peer=binding({address:request.address,addressType:request.addressType},action)
    calendar(request,action==='recover'||isCatalog(action))
    const began=action==='check_first'?performance.now():undefined
    const child=launch(file,{action,...request,...peer,revision})
    const op=operator={child,peer,began}
    op.done=child.done.catch(()=>action==='open'?'uncertain':'blocked')
    return op
  }
  function stop(op){
    if(!op || op.sent || op.cancelled)return
    op.cancelled=true
    op.child.cancel()
    op.done.then(()=>{if(operator===op)operator=undefined})
  }
  // Keep only the checked selection. Never retain the child, the calling
  // object or a live approval. Copy cannot open a helper or a save stream.
  function confirmCaptured(request){
    return (body,copyId)=>{
      exact(body,['address','addressType','confirm','copyId'])
      check(body.copyId===copyId && body.confirm==='copy-draft' &&
        body.address===request.address && body.addressType===request.addressType)
      binding({address:request.address,addressType:request.addressType},'capture')
      calendar(request)
    }
  }
  async function inspect(body,action,offer){
    if(live || operator || unresolved){
      retire()
      return state('blocked')
    }
    let op
    try{
      const catalog=isCatalog(action),viewOnly=action==='view_catalog'
      const remaining=deadline(catalog?12000:105000)
      const offerDraft=action==='capture'&&Object.hasOwn(body,'offerDraft')
      const request=catalog?catalogSelection(body,viewOnly):
        action==='capture'?namedSelection(body,'capture-program',offerDraft):
        action==='check_first'?namedSelection(body,'check-first-plan',false):
        selection(choices,body,false,'recover-program')
      op=begin(action,request)
      const result=await op.done
      const elapsed=action==='check_first'?performance.now()-op.began:undefined
      remaining()
      check(operator===op&&!op.cancelled)
      binding(op.peer,action)
      calendar(request,action==='recover'||catalog)
      if(catalog){
        remaining()
        return catalogReply(result,viewOnly)
      }
      if(action==='check_first'){
        // The helper checks the actual first seed under lock. No copy,
        // recovery or save is offered, even on an exact live match.
        remaining()
        if(result==='pending')return state(result)
        check(elapsed>=9500 && (result==='first-match'||result==='different'||
          (result==='weekly-short'&&request.name==='weekly')))
        return state(result)
      }
      if(offerDraft && result==='captured' && typeof offer==='function'){
        remaining()
        // A missed opportunity to copy does not undo a successful capture.
        try{
          const value=presets[request.name](String(request.hour).padStart(2,'0'))
          return offer(value,confirmCaptured(request))
        }catch{return state('captured')}
      }
      const accepted=action==='capture'?['captured','pending','capture-link','capture-relink','capture-busy']:['original','proposed','clear','pending','wait']
      if(action==='recover'&&shortSwitch(request.field)){
        accepted.push('cycle-pending')
        if(request.firstWeekly===true)accepted.push('restored')
        // Neither endpoint of a delay change is Weekly. Only here can
        // the short Weekly reference be a separate recovery outcome.
        if(request.field==='short_delay')accepted.push('weekly-short')
      }
      return state(accepted.includes(result)?result:'blocked')
    }catch{return state('blocked')}
    finally{if(operator===op)operator=undefined}
  }
  function finish(s,result){
    if(live!==s)return
    live=undefined
    clearTimeout(s.timer)
    s.socket.destroy()
    if(s.sent && result==='uncertain')unresolved=true
    if(!s.sent){
      stop(s.owner)
      s.resolve?.(state(result))
      return
    }
    // After dispatch require agreement from both the socket and the child.
    const op=s.owner
    op.done.then(status=>{
      try{
        check(result===status && operator===op && !op.cancelled)
        binding(s.peer,'open')
        s.remaining()
      }catch{result='uncertain'}
      if(result==='uncertain')unresolved=true
      if(operator===op)operator=undefined
      // A helper can reserve a receipt before it stops. Keep that outcome
      // distinct from approval never leaving this process. Only an agreed
      // terminal result can describe where a Save stopped.
      s.resolve?.(state(result==='unsent'?'save-stopped':result))
    })
  }
  function fail(s){
    finish(s,s.sent?'uncertain':'blocked')
  }
  function retire(){
    if(live && !live.sent)fail(live)
    else if(!live)stop(operator)
  }
  function cancelChange(body){
    // Once the approval has left the parent, closing a review cannot undo
    // the request. Let the original operation reconcile with the journal.
    if(live?.sent || operator?.sent || unresolved)return state('uncertain')
    if(live)fail(live)
    else stop(operator)
    try{exact(body,[]);return state('cancelled')}catch{return state('blocked')}
  }
  function arm(s,remaining){
    clearTimeout(s.timer)
    s.remaining=remaining
    s.timer=setTimeout(()=>fail(s),remaining())
  }
  function verify(s){
    check(live===s && !s.socket.destroyed && !s.socket.readableEnded && s.socket.writable)
    binding(s.peer,'open')
    const cutoff=approvalCutoff(s.terms)
    check(endpoint(file).id===s.endpoint.id)
    check(Date.now()<=Math.min(cutoff,s.cutoff))
    s.remaining()
  }
  function receive(s,chunk){
    check(live===s && (s.phase==='review'||s.phase==='save') && s.bytes.length+chunk.length<=1024)
    s.remaining()
    s.bytes=Buffer.concat([s.bytes,chunk])
    const newline=s.bytes.indexOf(10)
    if(newline<0)return
    check(newline===s.bytes.length-1)
    const reply=parseFile(s.bytes)
    check(encode(reply).equals(s.bytes))
    s.bytes=Buffer.alloc(0)
    if(s.sent || refusals.includes(reply?.state)){
      exact(reply,['state'])
      // A denial explains only a pre-offer failure. After dispatch it
      // cannot establish that the timer was untouched.
      check(s.sent?['stored','uncertain','interrupted','unsent','save-link'].includes(reply.state):s.phase==='review')
      // Require the one-shot companion to finish the stream before trusting
      // a final line. Extra data or a broken close leaves an uncertain result.
      s.phase='ending'
      s.result=reply.state
      return
    }
    const {challenge,seconds:offered,field,current,proposed}=reply
    exact(reply,['state','challenge','seconds',...change])
    check(reply.state==='matched' && token(challenge) && !seen.has(challenge) &&
      Number.isInteger(offered) && offered>=1 && offered<=65 && change.every(key=>reply[key]===s.terms[key]))
    // A local review can finish just before the helper's cutoff. Leave
    // the editor its one-second delivery allowance and time to confirm.
    const remaining=Math.floor((s.cutoff-Date.now())/1000)
    const seconds=Math.min(offered,remaining)
    if(seconds<2)return finish(s,'window')
    const expires=deadline(seconds*1000)
    verify(s)
    arm(s,expires)
    seen.add(challenge)
    s.challenge=challenge
    s.phase='matched'
    s.resolve({state:'matched',challenge,seconds,field,current,proposed})
    s.resolve=undefined
  }
  async function reviewChange(body){
    if(live||operator||unresolved){
      retire()
      return state('blocked')
    }
    let owner
    try{
      const remaining=deadline(50000)
      const request=selection(choices,body,false)
      const peer=binding({address:request.address,addressType:request.addressType},'open')
      let cutoff=approvalCutoff(request)
      if(cutoff-Date.now()<MIN_APPROVAL_MS)return state('window')
      owner=begin('open',request)
      if(!await owner.child.ready){
        const reason=await owner.done
        if(operator===owner)operator=undefined
        return state(!owner.cancelled&&reason==='pending'?'pending':'blocked')
      }
      check(!owner.cancelled && operator===owner)
      binding(peer,'open')
      cutoff=approvalCutoff(request)
      const target=endpoint(file)
      check(target.files)
      if(cutoff-Date.now()<MIN_APPROVAL_MS){
        stop(owner)
        return state('window')
      }
      const message=encode({action:'review',...request,...peer,installation:target.files})
      remaining()
      const socket=new net.Socket()
      return new Promise(resolve=>{
        const s=live={socket,owner,endpoint:target,cutoff,resolve,peer,terms:request,phase:'opening',bytes:Buffer.alloc(0)}
        socket.on('error',error=>{
          if(s.phase==='opening' && ['ENOENT','ECONNREFUSED'].includes(error.code))finish(s,'unavailable')
          else fail(s)
        })
        socket.on('close',()=>fail(s))
        socket.on('end',()=>{
          if(live!==s)return
          try{
            check(s.phase==='ending')
            binding(s.peer,'open')
            if(!s.sent)check(Date.now()<=Math.min(s.cutoff,approvalCutoff(s.terms)))
            s.remaining()
            finish(s,s.result)
          }catch{fail(s)}
        })
        socket.on('data',chunk=>{try{receive(s,chunk)}catch{fail(s)}})
        socket.once('connect',()=>{
          try{
            verify(s)
            s.phase='review'
            socket.write(message)
          }catch{fail(s)}
        })
        try{
          arm(s,remaining)
          socket.connect({path:target.path})
        }catch{fail(s)}
      })
    }catch{stop(owner);return state('blocked')}
  }
  function saveChange(body){
    const s=live
    if(s?.sent||operator?.sent||unresolved)return state('uncertain')
    try{
      // The companion can spend 132 seconds checking storage, then six
      // more closing its worker. Leave a bounded margin for delivery.
      const remaining=deadline(SAVE_MS)
      const request=selection(choices,body,true)
      if(attempted.has(body.challenge)){
        retire()
        return state('uncertain')
      }
      check(s?.phase==='matched' && s.challenge===body.challenge &&
        terms.every(key=>s.terms[key]===request[key]))
      const {field,current,proposed}=s.terms
      const message=encode({action:'save',challenge:s.challenge,field,current,proposed})
      verify(s)
      const approval=s.remaining
      return new Promise(resolve=>{
        s.resolve=resolve
        try{
          arm(s,remaining)
          approval()
          // Readiness only announced a listening socket. Recheck health
          // synchronously just before handing the single approval to it.
          check(s.owner===operator && s.owner.child.authorize()===true)
          // Approval checks may take time. Read the saved grant again
          // before committing the only outbound Save message.
          binding(s.peer,'open')
          // A pause in the launcher check must not spend the time reserved
          // for storage verification or resurrect an expired offer.
          approval()
          check(Date.now()<=s.cutoff)
          attempted.add(s.challenge)
          s.phase='save'
          // From here even an exception from write cannot prove non-delivery.
          s.owner.sent=true
          s.sent=true
          s.socket.write(message)
        }catch{finish(s,s.sent?'uncertain':'unsent')}
      })
    }catch{
      retire()
      return state('unsent')
    }
  }
  return {reviewChange,saveChange,cancelChange,retire,
    catalogProgram:body=>inspect(body,'catalog'),
    viewCatalog:body=>inspect(body,'view_catalog'),
    checkFirstPlan:body=>inspect(body,'check_first'),
    captureProgram:(body,offer)=>inspect(body,'capture',offer),recoverProgram:body=>inspect(body,'recover'),
    busy:()=>live?live.phase!=='matched':!!operator}
}

module.exports={changes,scheduleWindow}
