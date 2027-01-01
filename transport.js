'use strict'
const { durationSettings, MAX_MANUAL_SECONDS, HOME_REPLY_MS } = require('./valve')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const { join } = require('node:path')
const PROFILE_MS=31000, SAMPLE_MS=5300, ACK_MS=4300
const REOPEN_GRACE_MS=300, READER_RESERVE_MS=2000
class ConnectLost extends Error {}
class PendingConnectLost extends ConnectLost {}

function normalize(config) {
  if (typeof config.address !== 'string' || !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(config.address) ||
      !['public','random'].includes(config.addressType) || /^(00:){5}00$|^(ff:){5}ff$/i.test(config.address)) {
    throw new Error('Invalid binding')
  }
  const address = config.address.toUpperCase()
  if (config.addressType === 'random' && ((parseInt(address.slice(0,2),16)&192)!==192 ||
      /^C0(:00){5}$/.test(address))) throw new Error('Invalid random binding')
  return {address, addressType:config.addressType, control:config.enableControl === true}
}

// Open a fresh descriptor for each worker. Reopening by pathname in Python
// could select a different release during an update. Recheck the bytes in
// the unprivileged child before running them, including on ordinary accounts.
const workerPath=join(__dirname,'transport.py')
const workerSize=21042
const workerHash='345473e33e86cedb2c5c39e7aa8251c202657c6ae4459232bc65a96438555170'
const loader=`import os, hashlib
if os.geteuid()==0: raise SystemExit(1)
with open(3,'rb') as worker:
    source=worker.read(${workerSize+1})
    if hashlib.sha256(source).hexdigest()!='${workerHash}': raise SystemExit(1)
    exec(compile(source,'transport.py','exec'),{'__name__':'__main__','_worker':worker})
`
// A Linux service can pass capabilities to its children even under a
// regular account. Only skip setpriv when every relevant mask is clear.
// Check the calling thread at launch. CapBnd alone grants no privileges.
function masksAreClear() {
  let status
  try { status=fs.readFileSync('/proc/thread-self/status','latin1') }
  catch { return false }
  const seen=new Set()
  for(const row of status.split('\n')) {
    const key=row.slice(0,row.indexOf(':'))
    if(!['CapInh','CapPrm','CapEff','CapAmb'].includes(key))continue
    if(seen.has(key)||!/^0+$/.test(row.slice(key.length+1).trim()))return false
    seen.add(key)
  }
  return seen.size===4
}
function pythonSpec(args) {
  if(process.platform!=='linux'||masksAreClear())return ['/usr/bin/python3',args]
  // Keep this user's groups and file descriptors. Never retry a failed
  // reduction by running Python directly. The child still checks itself.
  return ['/usr/bin/setpriv',['--no-new-privs','--inh-caps=-all','--ambient-caps=-all',
    '--','/usr/bin/python3',...args]]
}
function workerSpec(root) {
  if(!root) return pythonSpec(['-ISBu','-c',loader])
  return ['/usr/bin/setpriv',['--reuid=nobody','--regid=nogroup','--clear-groups',
    '--no-new-privs','--inh-caps=-all','--ambient-caps=-all','--bounding-set=-all',
    '--','/usr/bin/python3','-ISBu','-c',loader]]
}
function withVerifiedWorkerFile(use) {
  const root=process.platform==='linux' && process.getuid()===0
  const [program,args]=workerSpec(root)
  const options={cwd:'/',env:{ PATH:'/usr/bin:/bin', LC_ALL:'C' },stdio:['pipe','pipe','pipe'],shell:false}
  const flags=fs.constants
  const fd=fs.openSync(workerPath,flags.O_RDONLY|flags.O_NOFOLLOW|flags.O_NONBLOCK)
  try {
    const file=fs.fstatSync(fd)
    if(!file.isFile() || file.size!==workerSize ||
       (root && (file.uid!==0 || file.mode&0o022))) throw Error('Unsafe worker')
    // A positional read leaves the inherited descriptor at the start of the file.
    const bytes=Buffer.alloc(workerSize)
    if(fs.readSync(fd,bytes,0,workerSize,0)!==workerSize ||
       createHash('sha256').update(bytes).digest('hex')!==workerHash) throw Error('Unverified worker')
    options.stdio.push(fd)
    return use(program,args,options)
  } finally { fs.closeSync(fd) }
}
function launchWorker(start) {
  let child
  try {
    withVerifiedWorkerFile((program,args,options)=>{child=start(program,args,options)})
    // On resource exhaustion Node can report launch failure on the next
    // turn, returning a ChildProcess with no pipes in the meantime.
    if (!child?.stdin || !child.stdout || !child.stderr) throw Error('Bluetooth worker stopped')
    return child
  } catch (error) {
    // Closing the parent's descriptor can also fail after a successful
    // spawn. No caller owns the process or its error events until return.
    if (child) {
      for (const stream of [child,child.stdin,child.stdout,child.stderr])
        stream?.on('error',()=>{})
      child.stdin?.end()
      if (child.pid && child.exitCode==null && child.signalCode==null && !child.killed) child.kill('SIGTERM')
    }
    throw error
  }
}
// Python waits for its first options line before taking a lock or opening
// Bluetooth. During the reconnect pause only the interpreter may start.
// Reopen and verify the original file at handoff, including its identity.
function prepareImports(start) {
  let stamp,discarded=false
  const identity=options=>{
    const s=fs.fstatSync(options.stdio[3],{bigint:true})
    return [s.dev,s.ino,s.ctimeNs].join(':')
  }
  const c=launchWorker((cmd,args,options)=>{
    stamp=identity(options)
    return start(cmd,args,options)
  })
  const discard=()=>{
    if (discarded) return
    discarded=true
    c.stdin.end()
    if (c.exitCode==null && c.signalCode==null && !c.killed) c.kill('SIGTERM')
  }
  const guards=[[c,'error'],[c,'close'],[c.stdin,'error'],[c.stdout,'error'],
    [c.stderr,'error'],[c.stdout,'data'],[c.stderr,'data']]
  for (const [emitter,event] of guards) emitter.on(event,discard)
  return {discard,take(allowed){
    // Include closing the verification descriptor in the admission budget.
    // Until then the original pause still owns cleanup on every exception.
    const current=withVerifiedWorkerFile((_cmd,_args,options)=>identity(options))
    if (discarded || stamp!==current || c.killed ||
        c.exitCode!=null || c.signalCode!=null || !allowed()) throw Error('Link unavailable')
    for (const [emitter,event] of guards) emitter.removeListener(event,discard)
    discarded=true
    return c
  }}
}
class Adapter {
  #manualProfile
  #paused
  #openingRead
  #openingIssues=new WeakMap()
  constructor(config, start = spawn) {
    this.binding = normalize(config)
    this.maximumDuration = durationSettings(config).maximumDuration
    this.start = start
    this.identity = createHash('sha256').update(this.binding.addressType + '-' + this.binding.address).digest('hex')
    this.localCountdown = this.binding.control
    this.followManual = this.binding.control
    this.sequence = 0
    // Valve gives each operation its own AbortSignal. Only one command
    // may consume that operation's sample, on the original connection.
    this.operations = new WeakMap()
    this.limit = 8500
    // Both tested Homebridge stacks end a GET batch at 9 seconds.
    // Keep a small return margin. Never extend a command or its preflight.
    this.coldDisplayLimit = HOME_REPLY_MS
    this.homeSession = process.env.GALCON_GARDEN_HOME === '1'
    this.closed = false
  }
  live(child,signal) {
    return !!child && child===this.child && this.ready===true && !this.closed &&
      !signal?.aborted && child.exitCode==null && child.signalCode==null && !child.killed
  }
  get sampledWorker() {
    return this.live(this.lastSample?.child)
  }
  pinWorker(signal) {
    const prior=this.operations.get(signal)
    if (prior) return this.live(prior.child,signal)
    if (!this.live(this.child,signal)) return false
    this.operations.set(signal,{child:this.child,sent:false})
    return true
  }
  ownsSample(signal) {
    return this.lastSample?.signal===signal && this.live(this.lastSample?.child,signal)
  }
  confirmsManualLimit(signal,limit) {
    const profile=this.#manualProfile
    return this.binding.control && this.ownsSample(signal) && this.lastSample.startCheck &&
      profile?.child===this.child && Number.isSafeInteger(limit) &&
      profile.limit===this.maximumDuration && profile.limit===limit
  }
  retireCommand(signal) {
    const op=this.operations.get(signal)
    if (op?.sent && this.lastSample?.mode==='countdown' && this.ownsSample(signal))
      this.detach(new Error('Not confirmed'),op.child)
  }
  // Classify the exact opening reply only. A later sample can report
  // the same error. Neither arbitrary text nor the last worker's issue
  // should travel to a different read, even when two callers overlap.
  openingIssue(error) {
    return this.#openingIssues.get(error)
  }
  #rejectReply(error,child,line) {
    if (!this.ready && child===this.child && this.homeSession) {
      let issue
      if (error instanceof ConnectLost) issue='connect'
      else switch (line) {
        case '{"error":"connect-timeout"}\n': issue='deadline'; break
        case '{"error":"att-denied"}\n': issue='denied'; break
        case '{"error":"service-mismatch"}\n':
        case '{"error":"characteristic-mismatch"}\n':
        case '{"error":"layout"}\n': issue='profile'; break
        case '{"error":"account"}\n':
        case '{"error":"capabilities"}\n': issue='account'; break
      }
      if (issue) this.#openingIssues.set(error,issue)
    }
    this.detach(error,child)
  }
  detach(error = new Error('Link unavailable'), child = this.child) {
    if (!child || child !== this.child) return
    this.child = undefined
    this.#manualProfile = undefined
    this.ready = false
    this.lastSample = undefined
    clearTimeout(this.idle)
    const wait = this.wait
    this.wait = undefined
    wait?.fail(error)
    child.stdin.end()
    if (child.exitCode == null && child.signalCode == null) child.kill('SIGTERM')
  }
  checkDeadline(child,until) {
    // A busy event loop can deliver stdout and clear the timer before its
    // overdue callback runs. Check again in the consumer, after the await.
    if (!(performance.now()<until)) {
      const error=new Error('Bluetooth timeout')
      this.detach(error,child)
      throw error
    }
  }
  exchange(signal, obj, timeout) {
    const child = this.child
    if (this.closed || !child || this.wait || signal.aborted) return Promise.reject(new Error('Link unavailable'))
    clearTimeout(this.idle)
    return new Promise((resolve, reject) => {
      const cancel = () => this.detach(new Error('Bluetooth timeout'),child)
      const timer = setTimeout(cancel,timeout)
      const clean = () => { clearTimeout(timer); signal.removeEventListener('abort',cancel) }
      this.wait = {
        warmSample: obj.action==='sample' && this.homeSession && this.ready && this.idleSample,
        done: result => { clean(); resolve(result) },
        fail: error => { clean(); reject(error) }
      }
      signal.addEventListener('abort',cancel,{once:true})
      // Node can report exit before the stdio close event. In that gap
      // never write to a dead pipe. Only an empty clean close may qualify
      // for the existing single display retry on a previously idle link.
      if (child.exitCode!=null || child.signalCode!=null || child.killed) {
        if (child.exitCode===0 && child.signalCode===null && !child.killed && this.wait.warmSample) {
          this.wait.closing=true
        } else this.detach(new Error('Bluetooth worker stopped'),child)
        return
      }
      child.stdin.write(JSON.stringify(obj)+'\n', e => { if (e) cancel() })
    })
  }
  async prepare(signal) {
    if (this.closed || signal.aborted) throw new Error('Closed')
    if (this.ready && this.child) return {child:this.child}
    if (this.child) throw new Error('Busy')
    this.ready = false
    this.idleSample = false
    const launched=performance.now()
    const paused=this.#paused
    this.#paused=undefined
    // An independent opening (especially Stop) never waits for this pause
    // or inherits a speculative process.
    if (!paused?.admit) paused?.discard()
    const c = this.child = paused?.admit ? paused.take(paused.admit) : launchWorker(this.start)
    const fail = () => this.detach(new Error('Bluetooth worker stopped'),c)
    let manualLimit, pending = ''
    c.once('error',fail)
    c.once('close',(code,signal)=>{
      // A lost idle link can win select() against a simultaneous sample.
      // Only an empty, clean exit on a previously idle link can take the
      // existing bounded display retry. Never retry a command here.
      if (code===0 && signal===null && !pending && c===this.child && this.wait?.warmSample) {
        this.detach(new Error('link-transient'),c)
      } else fail()
    })
    c.stdin.on('error',fail)
    c.stdout.on('error',fail)
    c.stderr.on('error',fail)
    c.stderr.on('data',fail)
    c.stdout.setEncoding('utf8')
    c.stdout.on('data',buf => {
      if (c !== this.child) return
      if (this.wait?.closing) return fail()
      pending += buf
      if (pending.length > 500) return fail()
      if (!pending.includes('\n')) return
      if (pending.indexOf('\n') !== pending.length-1 || !this.wait) return fail()
      // Only the pinned worker's exact pre-profile error may reopen.
      // JSON.parse alone would discard duplicate keys.
      if (!this.ready && pending==='{"error":"connect-lost"}\n') {
        return this.#rejectReply(new ConnectLost('connect-lost'),c,pending)
      }
      if (!this.ready && pending==='{"error":"pending-connect-lost"}\n') {
        return this.#rejectReply(new PendingConnectLost('pending-connect-lost'),c,pending)
      }
      let result
      try { result=JSON.parse(pending) } catch {return fail()}
      // Only the pinned worker's compact, unambiguous ready reply can
      // authorize Start. A duplicate JSON key must never select a limit.
      if (!this.ready && result?.ready===true && Object.hasOwn(result,'manualLimit') &&
          JSON.stringify(result)+'\n'===pending) manualLimit=result.manualLimit
      const line=pending
      pending=''
      // A repeated mode key can disguise a conflicting activity report.
      if (result && Object.hasOwn(result,'mode') && JSON.stringify(result)+'\n'!==line) return fail()
      if (result?.mode==='rain' && (Object.keys(result).length!==3 ||
          !Object.hasOwn(result,'sampleMs') || !Object.hasOwn(result,'seconds'))) return fail()
      if (!result || result.error) {
        const reason=['connect-timeout','link-transient','att-denied','service-mismatch',
          'characteristic-mismatch','unknown-state','account','capabilities','stale',
          'status-format','check-rain','busy','ack','start-unconfirmed','stop-unconfirmed'].includes(result?.error)
          ? result.error : 'transport'
        return this.#rejectReply(new Error(reason),c,line)
      }
      const p = this.wait
      this.wait=undefined
      this.idle=setTimeout(()=>this.release(c),18000)
      this.idle.unref()
      p.done(result)
    })
    const until=performance.now()+PROFILE_MS
    const profile=await this.exchange(signal,{...this.binding,maximumDuration:this.maximumDuration},PROFILE_MS)
    this.checkDeadline(c,until)
    if (profile.ready!==true) { fail(); throw Error('Wrong profile') }
    if (this.closed || this.child!==c) throw Error('Bluetooth worker stopped')
    // A missing or mismatched ceiling must never block status or early Stop.
    // Only this worker can confirm its own effective manual limit.
    this.#manualProfile = {child:c,limit:manualLimit}
    this.ready = true
    if (this.homeSession) this.holdUntil=performance.now()+120000
    // Optional, anonymous durations travel with this opening, never with a
    // later worker. Other includes launch, scheduling and the pipe handoff.
    const elapsed=Math.floor(performance.now()-launched)
    const {linkMs,profileMs}=profile
    const valid=Number.isSafeInteger(linkMs) && linkMs>=0 && linkMs<=14000 &&
      Number.isSafeInteger(profileMs) && profileMs>=0 && profileMs<=17000 &&
      linkMs+profileMs<=elapsed && elapsed<=PROFILE_MS
    return {child:c,times:valid?Object.freeze({linkMs,profileMs,otherMs:elapsed-linkMs-profileMs}):undefined}
  }
  release(c) {
    if (c!==this.child || this.wait) return
    clearTimeout(this.idle)
    this.ready=false
    this.child=undefined
    this.#manualProfile=undefined
    this.lastSample=undefined
    c.stdin.end('{"action":"close"}\n')
  }
  warm() {
    if (!this.opening) {
      // Finish discovery even if the caller times out. The callback can only
      // refresh status. Nothing in this promise can enqueue a watering request.
      this.opening=this.prepare(new AbortController().signal).then(({child:c,times})=>{
        // The worker may disconnect or be replaced before this callback runs.
        setImmediate(()=>{
          if (!this.closed && this.ready && this.child===c) this.onReady?.()
        })
        return times
      }).finally(()=>{this.opening=undefined})
    }
    return this.opening
  }
  async withReadyWorker(read,mayReopen,canNotify,stillWaiting,originalReader) {
    const fresh=this.homeSession && !this.child && !this.opening && !this.ready
    const began=performance.now()
    const opening=this.warm()
    const worker=this.child
    let times
    try { times=await opening }
    catch (error) {
      // No profile request was sent. Never repeat a joined opening, a
      // sample, or a discovery that already reached the device.
      if (!fresh || !(error instanceof ConnectLost)) throw error
      const pending=error instanceof PendingConnectLost
      // The normal pending window reserves a full sample. Allow a loss
      // in the next second only while Home can also receive an event.
      // A delayed wake alone must never qualify for the longer window.
      const lostAt=performance.now()-began
      const later=pending && lostAt>3000
      // A separate subscribed GET may arrive after the original deadline
      // but before this first connection fails. Check both clocks. Never
      // extend a replacement or let later requests restart the pause.
      const repeat=pending && lostAt>=HOME_REPLY_MS
      // A pre-discovery loss can still leave time for one replacement.
      // Past the usual cutoff, require the original activity subscriber
      // and reserve two seconds for a reply. Only pending failures can
      // qualify after the deadline. The platform must verify a second
      // request or both original subscriptions waiting for events.
      const ownReader=pending ? later && !repeat && lostAt>4000 : lostAt>1200
      const cutoff=repeat ? HOME_REPLY_MS+4000 :
        ownReader ? HOME_REPLY_MS-READER_RESERVE_MS-REOPEN_GRACE_MS :
        later ? 4000 : pending ? 3000 : 1200
      const allowed=grace=>{
        const elapsed=performance.now()-began
        if (this.closed || this.opening || this.child || this.ready ||
            !(elapsed>=0 && elapsed<=cutoff+grace)) return false
        if (repeat) return elapsed>=lostAt && elapsed-lostAt<=REOPEN_GRACE_MS &&
          stillWaiting?.(worker,3000+grace)===true
        if (ownReader) return elapsed>=lostAt && elapsed-lostAt<=REOPEN_GRACE_MS &&
          mayReopen?.()===true && originalReader?.(worker,READER_RESERVE_MS)===true
        return mayReopen?.()===true && (!later || canNotify?.(HOME_REPLY_MS-(cutoff+REOPEN_GRACE_MS))===true)
      }
      if (!allowed(0)) throw error
      const delay=new Promise(resolve=>setTimeout(resolve,180))
      // Both qualifying losses happen before the first profile request.
      // Let Python load while the existing pause runs. It receives no
      // options until this same request passes the second time check.
      const paused=this.#paused=prepareImports(this.start)
      try {
        await delay
        if (paused!==this.#paused || !allowed(REOPEN_GRACE_MS)) throw error
        paused.admit=()=>allowed(REOPEN_GRACE_MS)
        return this.withReadyWorker(read)
      } finally {
        if (paused===this.#paused) this.#paused=undefined
        paused.discard()
      }
    }
    if (this.closed || !this.ready || !worker || this.child!==worker) throw Error('Link unavailable')
    return read(fresh?times:undefined)
  }
  // An explicit Stop can take over a replacement display read only
  // before this worker has received the request for that reading.
  awaitingFirstSample(signal) {
    const read=this.#openingRead
    return !!read && read.signal===signal && !signal.aborted &&
      read.child===this.child && read.opening===this.opening &&
      !this.ready && !this.closed && this.binding.control===true
  }
  async sample(signal,remaining=this.limit,mayTransfer,startCheck=false) {
    if (this.closed || signal.aborted) throw Error('Closed')
    const pinned=this.operations.get(signal)
    if (pinned && !this.live(pinned.child,signal)) throw Error('Not confirmed')
    let child=this.child
    if (!this.ready || !this.child) {
      const began=performance.now()
      const opening=this.warm()
      child=this.child
      const read=this.homeSession && mayTransfer && child && {signal,child,opening}
      if (read) this.#openingRead=read
      try { await opening }
      finally {
        if (read && this.#openingRead===read) this.#openingRead=undefined
      }
      // Only a display replacing a lost link passes its remaining budget.
      // If the full exchange might overrun that operation, hand this same
      // worker back for a status-only read before sending the request.
      // Controls keep their original deadline and cannot take this handoff.
      const reserve=mayTransfer?.() ? SAMPLE_MS : 2200
      const latest=Math.min(remaining,this.limit)-reserve
      if (this.homeSession && performance.now()-began>latest) throw Error('Late profile')
    }
    if (!child || child!==this.child || this.closed || !this.ready || signal.aborted) throw Error('Expired')
    this.lastSample=undefined
    const sent=performance.now()
    const until=sent+SAMPLE_MS
    const query=startCheck===true ? {action:'sample',purpose:'start'} : {action:'sample'}
    const x=await this.exchange(signal,query,SAMPLE_MS)
    this.checkDeadline(child,until)
    // The worker can close or be replaced after emitting a complete line
    // but before this continuation. Never let that line clear a veto.
    if (!this.live(child,signal) || !this.pinWorker(signal)) throw Error('Bluetooth worker stopped')
    // Workers and Node need no common clock origin. Subtract only the
    // measured work up to ATT receipt. Other time (including outbound
    // scheduling) counts against freshness. Assume no credit if omitted.
    const at=performance.now()
    const work=x.sampleMs===undefined ? 0 : x.sampleMs
    const deliveryAgeMs=Number.isSafeInteger(work) && work>=0 ? at-sent-work : NaN
    const rain=x.mode==='rain'
    const inactive=x.mode==='idle' || rain
    if (!(at<until && deliveryAgeMs>=0 && deliveryAgeMs<3000) ||
       (rain && (work<1800 || startCheck || this.operations.get(signal)?.sent)) ||
       !['manual','idle','countdown','rain'].includes(x.mode) || !Number.isInteger(x.seconds) ||
       inactive !== (x.seconds===0) || x.seconds<0 || x.seconds>MAX_MANUAL_SECONDS ||
       (!inactive && deliveryAgeMs>=1000*x.seconds) ||
       (x.mode==='countdown' && (x.sampleMs===undefined || work<1200))) {
      this.detach(undefined,child)
      throw new Error('Unverified')
    }
    this.idleSample=x.mode==='idle'
    this.lastSample={child,signal,mode:x.mode,startCheck:startCheck===true}
    return {verified:true,at,deliveryAgeMs,active:!inactive,seconds:x.seconds,mode:x.mode,sequence:++this.sequence}
  }
  async request(op,signal,valveLimit) {
    const child=this.child
    if (!this.binding.control || !this.live(child,signal)) throw Error('Unavailable')
    if (op.action==='start') {
      if (!Number.isInteger(op.seconds) || op.seconds<60 || op.seconds%60 || op.seconds>this.maximumDuration) throw Error('Invalid')
      if (this.confirmsManualLimit(signal,valveLimit)!==true) throw Error('Unavailable')
    } else if (op.action!=='stop') throw Error('Invalid')
    const operation=this.operations.get(signal)
    if (!operation || operation.sent || operation.child!==child || !this.ownsSample(signal) ||
        this.lastSample.mode!==(op.action==='start'?'idle':'manual')) {
      throw Error('Unavailable')
    }
    operation.sent=true
    this.idleSample=false
    const until=performance.now()+ACK_MS
    const rep=await this.exchange(signal,op,ACK_MS)
    this.checkDeadline(child,until)
    if (!this.live(child,signal) || rep.ack!==true) {
      this.detach(undefined,child)
      throw Error('Not confirmed')
    }
  }
  close() {
    this.closed=true
    this.#paused?.discard()
    this.#paused=undefined
    this.onReady=undefined
    if (this.child && this.ready && !this.wait) this.release(this.child)
    else this.detach()
  }
}
module.exports={Adapter,normalize,workerSpec,withVerifiedWorkerFile,pythonSpec}
