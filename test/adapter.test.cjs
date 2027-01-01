'use strict'
const test=require('node:test')
const {strict:assert}=require('node:assert')
const {EventEmitter}=require('node:events')
const {PassThrough}=require('node:stream')
const fs=require('node:fs')
const {join,dirname}=require('node:path')
const {createRequire}=require('node:module')
const {compileFunction}=require('node:vm')
const {normalize}=require('../transport')
const {Valve}=require('../valve')
const cfg={address:Array(6).fill('C2').join(':'),addressType:'public',enableControl:true}
const defer=async()=>new Promise(r=>setImmediate(r))

// A worker treats any stderr as a failed opening. Resolve the macOS
// launcher before giving Python the worker's clean environment and open fd.
function fixturePython(other=process.env.PYTHON||'python3'){
  if(process.platform!=='darwin')return other
  const {execFileSync}=require('node:child_process')
  return execFileSync(process.env.PYTHON||'python3',
    ['-ISB','-c','import sys;print(sys.executable)'],{encoding:'utf8',timeout:6000}).trim()
}

// Exercise both Linux identities without changing the test runner's privileges
// or requiring a root-owned checkout. Never launch a real radio process.
const file=require.resolve('../transport')
const local=createRequire(file)
const clean='CapInh:\t0000\nCapPrm:\t0000\nCapEff:\t0000\nCapBnd:\tffff\nCapAmb:\t0000\n'
function linuxTransport(uid,files=fs,time=performance,directory=dirname(file),status=()=>clean){
  const mod={exports:{}}
  const load=compileFunction(fs.readFileSync(file,'utf8'),['module','require','__dirname','process','performance'],{filename:file})
  const sys=new Proxy(files,{get(target,key){
    if(key!=='readFileSync')return target[key]
    return (name,encoding)=>{
      assert.equal(name,'/proc/thread-self/status')
      assert.equal(encoding,'latin1')
      return status()
    }
  }})
  load(mod,key=>key==='node:fs'?sys:local(key),directory,{platform:'linux',getuid:()=>uid,env:{}},time)
  return mod.exports
}
const linuxAdapter=(...args)=>linuxTransport(...args).Adapter

test('a service worker drops inherited capabilities before executing the same verified Python loader',()=>{
  const files=workerFile()
  let current=clean
  const bridge=linuxTransport(1000,files,performance,dirname(file),()=>{
    if(!current)throw Error('proc unavailable')
    return current
  })
  const plain=bridge.workerSpec(false)
  assert.equal(plain[0],'/usr/bin/python3')
  for(const status of ['CapInh','CapPrm','CapEff','CapAmb'].map(k=>clean.replace(k+':\t0000',k+':\t0000000000002400')).concat([
    null,clean.replace('CapPrm:','Other:'),clean+'CapInh:\t0000\n',clean.replace('0000','garbled')
  ])){
    current=status
    bridge.withVerifiedWorkerFile((exe,args,opts)=>{
      assert.equal(exe,'/usr/bin/setpriv')
      assert.deepEqual(args,['--no-new-privs','--inh-caps=-all','--ambient-caps=-all','--',plain[0],...plain[1]])
      assert.deepEqual(opts.stdio,['pipe','pipe','pipe',49])
      assert.equal(opts.shell,false)
    })
    current='Name:\t\xffworker\n'+clean
    assert.deepEqual(bridge.workerSpec(false),plain)
  }
  assert.equal(files.closed,8)
  const root=linuxTransport(0,files,performance,dirname(file),()=>assert.fail('root already drops capabilities'))
  assert.deepEqual(root.workerSpec(true),workerSpec(true))
})

test('a failed permission drop stops the only launch before any command or fallback',async()=>{
  const files=workerFile()
  const {Adapter}=linuxTransport(1000,files,performance,dirname(file),()=>clean.replace('0000','0040'))
  const calls=[]
  const io=new Adapter(cfg,(exe,args)=>{calls.push(exe);throw Error('no setpriv')})
  try{
    await assert.rejects(io.warm(),/no setpriv/)
    assert.deepEqual(calls,['/usr/bin/setpriv'])
    assert.equal(files.closed,1)
    assert.equal(io.child,undefined)
  }finally{io.close()}
})
const {Adapter:OrdinaryAdapter,workerSpec}=linuxTransport(1000)
test('cold display preparation only hands off to the original live worker',async()=>{
  for(const why of ['live','lost','closed']){
    const {io,v,release,calls}=mock({cold:true})
    try{
      let reads=0
      assert.equal(io.limit,8500)
      assert.equal(io.coldDisplayLimit,8750)
      const result=io.withReadyWorker(()=>{reads++;return 'ok'})
      release()
      if(why==='lost')io.child.emit('close',0)
      if(why==='closed')v.close()
      if(why==='live')assert.equal(await result,'ok')
      else await assert.rejects(result)
      assert.equal(reads,why==='live'?1:0)
      assert.deepEqual(calls,[])
    }finally{if(!io.closed)v.close()}
  }
})
test('only a new, successful display opening can report its own bounded timings',async()=>{
  for(const detail of [{linkMs:3800,profileMs:2100},{linkMs:0,profileMs:0},
    {},{linkMs:3800},{linkMs:-1,profileMs:400},{linkMs:'private',profileMs:0},
    {linkMs:10.25,profileMs:10},{linkMs:6000,profileMs:501},{linkMs:1,profileMs:1e30}]){
    let now=100
    const {io,v,calls}=mock({cold:true,time:{now:()=>now}})
    io.homeSession=true
    try{
      const read=times=>times
      const first=io.withReadyWorker(read)
      const joined=io.withReadyWorker(read)
      now+=6500
      io.child.reply({ready:true,...detail,unrelated:'private'})
      const valid=detail.profileMs===2100 || detail.linkMs===0
      const expected=valid?{...detail,otherMs:6500-detail.linkMs-detail.profileMs}:undefined
      assert.deepEqual(await first,expected)
      assert.equal(await joined,undefined)
      assert.equal(await io.withReadyWorker(read),undefined)
      assert.deepEqual(calls,[])
      io.release(io.child)
      const next=io.withReadyWorker(read)
      io.child.reply({ready:true})
      assert.equal(await next,undefined)
      assert.deepEqual(calls,[{action:'close'}])
    }finally{v.close()}
  }
})
function mock({cold=false,unknown=false,stall=false,files,active=false,time,maximum=300,profile=()=>({manualLimit:maximum})}={}){
  const calls=[]
  function launch(cmd,args,opts){
    assert.deepEqual([cmd,args],workerSpec(!!files))
    assert.deepEqual(opts,{cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},shell:false,
      stdio:['pipe','pipe','pipe',files?49:opts.stdio[3]]})
    if(files)assert.equal(files.closed,0)
    else assert.equal(fs.fstatSync(opts.stdio[3]).ino,fs.statSync(require.resolve('../transport.py')).ino)
    const child=new EventEmitter()
    child.stdin=new PassThrough()
    child.stdout=new PassThrough()
    child.stderr=new PassThrough()
    child.kill=()=>{child.emit('close',null,'SIGTERM')}
    child.reply=obj=>child.stdout.write(JSON.stringify(obj)+'\n')
    child.stdin.on('data',str=>{
      const op=JSON.parse(str)
      if(!op.action){
        assert.equal(op.maximumDuration,maximum)
        if(!cold)setImmediate(()=>child.reply({ready:true,...profile()}))
        return
      }
      calls.push(op)
      if(op.action==='close'){child.emit('close',0);return}
      if(op.action==='sample')return setImmediate(()=>child.reply(unknown?{error:'unknown-state'}:{
        mode:active?'manual':'idle',seconds:active?60:0
      }))
      active=op.action==='start'
      if(!stall)setImmediate(()=>child.reply({ack:true}))
    })
    return child
  }
  const Adapter=files?linuxAdapter(0,files):time?linuxAdapter(1000,undefined,time):OrdinaryAdapter
  const io=new Adapter({...cfg,maximumDuration:maximum},launch)
  const v=new Valve(io,60,()=>{},time?.now,io.limit,maximum)
  return {io,v,calls,release:()=>io.child.reply({ready:true,...profile()})}
}
test('duration cap applies below the Home controls as well',async()=>{
  for(const cap of [60,120,180,240,300,360,3540,3600,3660,7200,10740,10800]){
    const {io,v,calls}=mock({maximum:cap})
    try {
      v.setDuration(cap)
      assert.throws(()=>v.setDuration(cap+60))
      const start=new AbortController(), stop=new AbortController()
      await io.warm()
      await io.sample(start.signal,io.limit,undefined,true)
      await assert.rejects(io.request({action:'start',seconds:cap+60},start.signal,cap),/Invalid/)
      assert.deepEqual(calls,[{action:'sample',purpose:'start'}])
      await io.request({action:'start',seconds:cap},start.signal,cap)
      await io.sample(stop.signal)
      await io.request({action:'stop'},stop.signal)
      assert.deepEqual(calls.slice(1),[{action:'start',seconds:cap},{action:'sample'},{action:'stop'}])
    }finally{v.close()}
  }
})

test('the Python worker and JS adapter agree on the manual limit over a real pipe',async()=>{
  const {spawn}=require('node:child_process')
  const python=fixturePython()
  for(const mode of ['matched','drift']){
    let closed
    const Adapter=linuxAdapter(1000)
    const io=new Adapter({...cfg,maximumDuration:60},(_cmd,_args,options)=>{
      assert.equal(closed,undefined)
      // Keep the verified descriptor. Replace the worker entry point with
      // the isolated fixture, which refuses socket creation before any I/O.
      const child=spawn(python,['-ISBu','-c',
        "import runpy,sys; runpy.run_path(sys.argv[1])['pipe_worker'](sys.argv[2])",
        join(__dirname,'test_transport.py'),mode],{
          ...options,env:{...options.env,PATH:process.env.PATH}
        })
      closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve([code,signal])))
      return child
    })
    const v=new Valve(io,60,()=>{},undefined,io.limit,60)
    try {
      await io.warm()
      if(mode==='matched'){
        assert.equal((await v.setActive(1)).mode,'manual')
        assert.equal((await v.setActive(0)).mode,'idle')
      }else{
        await assert.rejects(v.setActive(1),e=>e.unsent && e.limitMismatch)
        assert.equal(v.snapshot().mode,'idle')
      }
    }finally{
      v.close()
      assert.deepEqual(await closed,[0,null])
    }
  }
})

test('a missing or mismatched manual limit refuses Start before dispatch and preserves an idle read',async()=>{
  for(const manualLimit of [undefined,null,false,true,0,59,61,300,10800,'60',[60],{seconds:60}]){
    const {io,v,calls}=mock({maximum:60,profile:()=>({manualLimit})})
    try {
      await io.warm()
      const before=v.read()
      const tap=v.setActive(1)
      await assert.rejects(tap,e=>e.unsent===true && e.limitMismatch===true)
      assert.equal((await before).mode,'idle')
      assert.equal(v.snapshot().mode,'idle')
      assert.equal(v.localVeto,undefined)
      assert.deepEqual(calls.map(c=>c.action),['sample','sample'])
      const {signal}=new AbortController()
      await io.sample(signal,io.limit,undefined,true)
      await assert.rejects(io.request({action:'start',seconds:60},signal,v.maximumDuration))
      assert.equal(calls.some(c=>c.action==='start'),false)
    }finally{v.close()}
  }
})
test('conflicting manual limit fields never authorize a tap',async()=>{
  const {io,v,calls}=mock({cold:true,maximum:60})
  try {
    const opening=io.warm()
    io.child.stdout.write('{"ready":true,"manualLimit":300,"manualLimit":60}\n')
    await opening
    await assert.rejects(v.setActive(1),e=>e.unsent && e.limitMismatch)
    assert.equal((await v.read()).mode,'idle')
    assert.deepEqual(calls,[{action:'sample',purpose:'start'}])
  }finally{v.close()}
})
test('a valve refuses an older adapter or a non-boolean manual limit confirmation',async()=>{
  for(const confirms of [undefined,0,()=>1,()=>undefined]){
    const {io,v,calls}=mock()
    try {
      io.confirmsManualLimit=confirms
      await io.warm()
      await assert.rejects(v.setActive(1),e=>e.unsent && e.limitMismatch)
      assert.deepEqual(calls.map(c=>c.action),['sample'])
    }finally{v.close()}
  }
})
test('the manual limit belongs to the active worker and must match the valve and adapter',async()=>{
  let manualLimit=60
  const {io,v,calls}=mock({maximum:60,profile:()=>({manualLimit})})
  try {
    await io.warm()
    const child=io.child
    io.release(child)
    manualLimit=300
    await io.warm()
    assert.notEqual(io.child,child)
    await assert.rejects(v.setActive(1),e=>e.unsent && e.limitMismatch)
    io.release(io.child)
    manualLimit=60
    await io.warm()
    v.maximumDuration=300
    await assert.rejects(v.setActive(1),e=>e.unsent && e.limitMismatch)
    v.maximumDuration=60
    assert.equal((await v.setActive(1)).mode,'manual')
    assert.equal((await v.setActive(0)).mode,'idle')
    assert.deepEqual(calls.filter(c=>c.action!=='sample' && c.action!=='close'),
      [{action:'start',seconds:60},{action:'stop'}])
  }finally{v.close()}
})
test('a lower worker limit or a missing manual limit cannot prevent early Stop',async()=>{
  for(const profile of [{},{manualLimit:60},{manualLimit:0}]){
    const {io,v,calls}=mock({active:true,maximum:300,profile:()=>profile})
    try {
      await io.warm()
      assert.equal((await v.read()).mode,'manual')
      assert.equal((await v.setActive(0)).mode,'idle')
      await assert.rejects(v.setActive(1),e=>e.unsent && e.limitMismatch)
      assert.deepEqual(calls.filter(c=>c.action!=='sample'),[{action:'stop'}])
    }finally{v.close()}
  }
})
test('only the fresh preflight of an explicit Start checks for a retained command',async()=>{
  const {io,v,calls}=mock()
  try {
    await io.warm()
    await v.read()
    await v.setActive(1)
    await v.setActive(0)
    const status={action:'sample'}
    assert.deepEqual(calls,[
      status,{action:'sample',purpose:'start'},{action:'start',seconds:60},status,
      status,{action:'stop'},status
    ])
  } finally {v.close()}
})
test('a same-turn Start joins a plain status read before checking the retained command once',async()=>{
  let now=1000
  const {io,v,calls}=mock({time:{now:()=>now}})
  try {
    await io.warm()
    const send=io.child.reply
    io.child.reply=row=>{
      const spent=row.mode ? (calls.at(-1).purpose==='start'?2820:1400) : 400
      now+=spent
      send(row.mode ? {...row,sampleMs:spent} : row)
    }
    const [read,start]=await Promise.all([v.read(),v.setActive(1)])
    assert.equal(start.mode,'manual')
    assert.equal(read.mode,'manual')
    assert.deepEqual(calls,[
      {action:'sample'},{action:'sample',purpose:'start'},{action:'start',seconds:60},{action:'sample'}
    ])
  } finally {v.close()}
})
test('a Stop during Start preflight keeps the worker and checks the newly active run',async()=>{
  const {io,v,calls}=mock({active:true})
  try {
    await io.warm()
    const first=io.child
    const start=assert.rejects(v.setActive(1))
    // Let the queued operation send its sample before the mock's setImmediate reply.
    await defer()
    assert.deepEqual(calls,[{action:'sample',purpose:'start'}])
    const stop=v.setActive(0)
    await start
    assert.equal((await stop).mode,'idle')
    assert.equal(io.child,first)
    assert.deepEqual(calls,[
      {action:'sample',purpose:'start'},{action:'sample'},{action:'stop'},{action:'sample'}
    ])
  } finally {v.close()}
})
// Reproduce the narrow interval between receiving a complete JSON line
// and accepting it on the next promise continuation. No actual child exits.
function intervene(worker,on,when) {
  const send=worker.reply
  worker.reply=obj=>{
    send(obj)
    if(on(obj)) {
      worker.reply=send
      when()
    }
  }
}
function retire(worker) {
  worker.exitCode=0
  worker.signalCode=null
  worker.emit('close',0,null)
}
for(const deferred of [false,true])test('an expired worker reply cannot win against a delayed timeout callback, deferred = '+deferred,async()=>{
  for(const phase of ['profile','preflight','ack','readback','within','delayed']){
    let now=100
    const {io,v,calls,release}=mock({cold:phase==='profile',time:{now:()=>now}})
    // Also exercise a stall one microtask after the line is delivered,
    // before the consumer gets its turn.
    if(deferred){
      const exchange=io.exchange.bind(io)
      io.exchange=(...args)=>exchange(...args).then(reply=>reply)
    }
    const advance=ms=>{
      if(deferred)queueMicrotask(()=>{now+=ms})
      else now+=ms
    }
    try{
      if(phase==='profile'){
        const opening=io.warm()
        release()
        advance(31000)
        await assert.rejects(opening,/timeout/)
      }else{
        await io.warm()
        // Resolve the line, then advance time before its continuation runs.
        // Real timer callbacks have not fired in this event loop turn.
        if(phase==='within'){
          const reply=io.child.reply
          io.child.reply=x=>reply({...x,sampleMs:5299})
        }
        intervene(io.child,x=>phase==='ack'?x.ack:phase==='readback'?x.mode==='manual':x.mode==='idle',
          ()=>advance(phase==='ack'?4300:['within','delayed'].includes(phase)?5299:5300))
        const start=phase==='ack'||phase==='readback'
        const replies=await Promise.allSettled([v.setActive(Number(start)),v.read()])
        if(phase==='within'){
          assert.ok(replies.every(r=>r.value?.mode==='idle'))
          continue
        }
        assert.ok(replies.every(r=>r.status==='rejected'),phase)
      }
      assert.equal(v.snapshot(),null)
      assert.equal(io.child,undefined)
      assert.deepEqual(calls.map(x=>x.action),['sample','start','sample'].slice(0,
        {profile:0,preflight:1,ack:2,readback:3,delayed:1}[phase]))
    }finally{v.close()}
  }
})
test('a delayed worker reply spends the display lease without shortening duplicate protection',async()=>{
  for(const active of [false,true]){
    let now=1000
    const {io,v,calls}=mock({active,time:{now:()=>now}})
    io.homeSession=true
    try{
      await io.warm()
      const send=io.child.reply
      io.child.reply=x=>{now+=2500;send({...x,sampleMs:1450})}
      const view=await v.read()
      assert.equal(view.seconds,active?59:0)
      if(active)assert.equal(v.manualVeto,now+61000)
      now+=1949
      assert.equal(v.snapshot()?.seconds,active?58:0)
      now++
      assert.equal(v.snapshot(),null)
      if(!active){
        now+=11999
        assert.equal(v.displayIdle()?.seconds,0)
        now++
        assert.equal(v.displayIdle(),null)
      }
      assert.deepEqual(calls,[{action:'sample'}])
    }finally{v.close()}
  }
})
test('a delayed, expired or mistimed reply cannot verify setup or enable control',async()=>{
  for(const [elapsed,duration,seconds] of [[4750,1450,0],[4450,1450,0],[2450,1450,1],
    [3000,undefined,0],[1450,null,0],[1450,-1,0],[1450,1451,0],[1450,1200.5,0],
    [1450,'1450',0],[1450,{toString:null},0]]){
    for(const direct of [false,true]){
      let now=1000
      const {io,v,calls}=mock({active:!!seconds,time:{now:()=>now}})
      try{
        await io.warm()
        const send=io.child.reply
        io.child.reply=x=>{now+=elapsed;send({...x,seconds,sampleMs:duration})}
        const request=direct?io.sample(new AbortController().signal):v.setActive(seconds?0:1)
        await assert.rejects(request)
        assert.equal(io.child,undefined)
        assert.equal(v.snapshot(),null)
        assert.deepEqual(calls,[direct||seconds ? {action:'sample'} : {action:'sample',purpose:'start'}])
      }finally{v.close()}
    }
  }
})
test('a cold Stop joining a Home read keeps one opening and one stop request',async()=>{
  const {io,v,calls,release}=mock({cold:true,active:true})
  try{
    const read=v.readForHome()
    await defer()
    const first=io.child
    const stop=v.setActive(0)
    assert.equal(v.setActive(0),stop)
    assert.deepEqual(calls,[])
    release()
    const [initial,end]=await Promise.all([read,stop])
    assert.equal(initial.mode,'manual')
    assert.equal(end.mode,'idle')
    assert.equal(first,io.child)
    assert.deepEqual(calls.map(x=>x.action),['sample','sample','stop','sample'])
  }finally{v.close()}
})
test('a warm Stop waiting for status stays on that worker, including joined reads',async()=>{
  for(const cause of ['unknown-state','att-denied','lost','replaced','live']){
    const {io,v,calls}=mock({active:true})
    try{
      await io.warm()
      const first=io.child,send=first.reply
      let opening
      first.reply=x=>{
        first.reply=send
        if(cause==='lost'||cause==='replaced'){
          retire(first)
          if(cause==='replaced')opening=io.warm()
        }else send(cause==='live'?x:{error:cause})
      }
      const read=v.read(), stop=v.setActive(0)
      assert.equal(v.setActive(0),stop)
      const replies=await Promise.allSettled([read,stop,v.readForHome()])
      await opening
      if(cause==='live'){
        assert.deepEqual(replies.map(r=>r.value.mode),['manual','idle','idle'])
        assert.deepEqual(calls.map(x=>x.action),['sample','sample','stop','sample'])
      }else{
        assert.ok(replies.every(r=>r.status==='rejected'),cause)
        assert.equal(v.snapshot(),null)
        assert.deepEqual(calls,[{action:'sample'}])
        if(cause!=='replaced')assert.equal(io.child,undefined)
        // A new, explicit Stop can still verify and end the manual run.
        assert.equal((await v.setActive(0)).mode,'idle')
        assert.deepEqual(calls.map(x=>x.action),['sample','sample','stop','sample'])
      }
    }finally{v.close()}
  }
})
// Park the host timer and advance only the operation clock. A failed
// exchange must not let a queued Stop outlive an expired predecessor.
for(const path of ['Start acknowledgement','replacement profile']){
  test('queued Stop rechecks the original deadline after a late '+path,async()=>{
    for(const [at,abort=false] of [[8499],[8500,true],[8500],[10000]]){
      let now=0
      const retry=path==='replacement profile'
      const {io,v,calls,release}=mock({cold:retry,active:retry,time:{now:()=>now}})
      io.homeSession=true
      try{
        const warm=io.warm()
        if(retry)release()
        await warm
        const first=io.child,send=first.reply
        let stop
        const queue=()=>{
          now=retry?500:100
          const prior=v.pending
          const tap=v.setActive(0)
          assert.equal(v.setActive(0),tap)
          stop=Promise.allSettled([tap,v.readForHome()])
          now=at
          if(abort)prior.controller.abort()
        }
        if(retry){
          first.reply=()=>send({error:'link-transient'})
          const read=assert.rejects(v.readForHome(()=>assert.fail('No display handoff')))
          const end=performance.now()+2000
          while(!io.opening && performance.now()<end)await new Promise(r=>setTimeout(r,5))
          assert.ok(io.opening)
          queue()
          release()
          await read
        }else{
          first.reply=x=>{
            if(!x.ack)return send(x)
            queue()
            if(!abort)send(x)
          }
          await assert.rejects(v.setActive(1))
        }
        const replied=await stop
        const initial=retry?['sample']:['sample','start']
        if(at<io.limit){
          assert.deepEqual(replied.map(r=>r.value?.mode),['idle','idle'])
          assert.deepEqual(calls.map(c=>c.action),[...initial,'sample','stop','sample'])
        }else{
          assert.deepEqual(calls.map(c=>c.action),initial,path+' at '+at)
          assert.ok(replied.every(r=>r.reason?.beforeDispatch==='stop'))
          assert.equal(v.snapshot(),null)
          assert.equal(v.stopWaiting,null)
          assert.equal(v.pending,null)
        }
      }finally{v.close()}
    }
  })
}
test('a separate Stop behind an already sent Start can verify after a lost acknowledgement',async t=>{
  const {io,v,calls}=mock()
  t.after(()=>v.close())
  await io.warm()
  const first=io.child,send=first.reply
  let stop
  first.reply=x=>{
    if(!x.ack)return send(x)
    stop=v.setActive(0)
    retire(first)
  }
  await assert.rejects(v.setActive(1))
  assert.equal((await stop).mode,'idle')
  assert.notEqual(first,io.child)
  assert.deepEqual(calls.map(x=>x.action),['sample','start','sample','stop','sample'])
})
for(const reason of ['closed','exiting','replaced','aborted','shutdown']) {
  test('a full sample cannot outlive its worker or operation: '+reason,async t=>{
    const {io,v,calls}=mock()
    t.after(()=>v.close())
    await io.warm()
    const first=io.child,controller=new AbortController()
    let opening
    intervene(first,x=>x.mode==='idle',()=>{
      if(reason==='aborted')return controller.abort()
      if(reason==='shutdown')return io.close()
      if(reason==='exiting'){first.exitCode=1;return}
      retire(first)
      if(reason==='replaced')opening=io.warm()
    })
    await assert.rejects(io.sample(controller.signal))
    assert.equal(io.sequence,0)
    assert.equal(io.sampledWorker,false)
    assert.deepEqual(calls.map(x=>x.action),reason==='shutdown'?['sample','close']:['sample'])
    if(reason==='replaced'){
      await opening
      assert.notEqual(first,io.child)
      assert.equal(io.ready,true)
      assert.equal((await v.read()).mode,'idle')
      assert.equal(io.sampledWorker,true)
      assert.equal(io.sequence,1)
    }
  })
}
test('a stale invalid line cannot tear down the replacement worker',async t=>{
  const {io,v}=mock()
  t.after(()=>v.close())
  await io.warm()
  const old=io.child
  const reply=old.reply
  let replacement
  old.reply=()=>{
    reply({mode:'idle',seconds:120})
    retire(old)
    replacement=io.warm()
    replacement.catch(()=>{})
  }
  await assert.rejects(v.read())
  await replacement
  assert.equal(io.ready,true)
  assert.notEqual(io.child,old)
  assert.equal((await v.read()).mode,'idle')
})
test('lost post-expiry idle cannot clear a program veto or grant another Start',async t=>{
  const {io,v,calls}=mock()
  t.after(()=>v.close())
  await io.warm()
  const first=io.child
  const program={until:0}
  v.programVeto=program
  intervene(first,x=>x.mode==='idle',()=>retire(first))
  await assert.rejects(v.read())
  assert.equal(v.programVeto,program)
  assert.equal(v.snapshot(),null)
  await assert.rejects(v.setActive(1),/busy/)
  await assert.rejects(v.setActive(0),/busy/)
  assert.deepEqual(calls,[{action:'sample'}])
  assert.equal((await v.read()).mode,'idle')
  assert.equal(v.programVeto,undefined)
})
for (const action of ['start','stop']) {
  for (const phase of ['preflight','ack','before-readback','readback']) {
    test(action+' is never transferred across workers during '+phase,async t=>{
      const {io,v,calls}=mock()
      t.after(()=>v.close())
      if (action==='stop') await v.setActive(1)
      else await io.warm()
      calls.length=0
      const first=io.child
      if(phase==='before-readback') {
        const request=io.request.bind(io)
        io.request=async (...args)=>{
          await request(...args)
          retire(first)
        }
      } else {
        let samples=0
        intervene(first,x=>phase==='ack' ? x.ack : x.mode && ++samples===(phase==='preflight'?1:2),()=>retire(first))
      }
      await assert.rejects(v.setActive(Number(action==='start')))
      assert.equal(v.snapshot(),null)
      assert.equal(io.child,undefined)
      assert.deepEqual(calls.map(x=>x.action),
        ['sample',action,'sample'].slice(0,phase==='preflight'?1:phase==='readback'?3:2))
      // A new read may verify the real outcome, but cannot repeat the command.
      assert.equal((await v.read()).active,(action==='start')!==(phase==='preflight'))
      assert.equal(calls.filter(x=>x.action===action).length,Number(phase!=='preflight'))
    })
  }
}
test('the adapter consumes a preflight once and only on its own live operation',async t=>{
  const {io,v,calls}=mock()
  t.after(()=>v.close())
  const first=new AbortController(), other=new AbortController()
  const start={action:'start',seconds:60}
  await io.warm()
  await assert.rejects(io.request(start,first.signal,v.maximumDuration))
  await io.sample(first.signal)
  await assert.rejects(io.request(start,first.signal,v.maximumDuration))
  await io.sample(first.signal,io.limit,undefined,true)
  await assert.rejects(io.request(start,other.signal,v.maximumDuration))
  await assert.rejects(io.request(start,first.signal))
  await assert.rejects(io.request(start,first.signal,60))
  await io.request(start,first.signal,v.maximumDuration)
  await assert.rejects(io.request(start,first.signal,v.maximumDuration))
  assert.equal((await io.sample(first.signal)).mode,'manual')
  await assert.rejects(io.request({action:'stop'},first.signal))
  retire(io.child)
  await io.warm()
  assert.equal(io.sampledWorker,false)
  await assert.rejects(io.sample(first.signal))
  assert.deepEqual(calls.map(x=>x.action),['sample','sample','start','sample'])
})
test('a new worker cannot reuse a preflight from an earlier connection',async t=>{
  const {io,v,calls}=mock()
  t.after(()=>v.close())
  const controller=new AbortController()
  const signal=controller.signal
  assert.equal((await io.sample(signal,io.limit,undefined,true)).mode,'idle')
  assert.equal(io.confirmsManualLimit(signal,v.maximumDuration),true)
  retire(io.child)
  await io.warm()
  await assert.rejects(io.request({action:'start',seconds:60},signal,v.maximumDuration))
  await assert.rejects(io.sample(signal))
  const next=new AbortController().signal
  await io.sample(next,io.limit,undefined,true)
  assert.equal(io.confirmsManualLimit(next,v.maximumDuration),true)
  assert.equal(io.confirmsManualLimit(signal,v.maximumDuration),false)
  await assert.rejects(io.request({action:'start',seconds:60},signal,v.maximumDuration))
  assert.deepEqual(calls.map(x=>x.action),['sample','sample'])
})
for(const joined of [false,true]) {
  test((joined?'joined':'direct')+' warm Start cannot move to a new connection before its first read',async t=>{
    const {io,v,calls}=mock()
    t.after(()=>v.close())
    io.homeSession=true
    await io.warm()
    const read=joined && v.read()
    const tap=v.setActive(1)
    retire(io.child)
    const results=await Promise.allSettled(joined?[read,tap]:[tap])
    assert.ok(results.every(x=>x.status==='rejected'))
    assert.equal(io.child,undefined)
    assert.equal(v.snapshot(),null)
    assert.deepEqual(calls,[])
  })
}
test('a rejected idle update cannot release duplicate Start protection',async t=>{
  const {io,v,calls}=mock()
  t.after(()=>v.close())
  io.homeSession=true
  await io.warm()
  await v.setActive(1)
  v.latest.at-=3100
  const guard=v.localVeto
  assert.ok(guard>v.clock())
  const old=io.child
  const reply=old.reply
  old.reply=()=>{
    reply({mode:'idle',seconds:0})
    queueMicrotask(()=>queueMicrotask(()=>retire(old)))
  }
  await assert.rejects(v.read())
  assert.equal(v.snapshot(),null)
  assert.equal(v.localVeto,guard)
  await io.warm()
  const fresh=io.child, send=fresh.reply
  fresh.reply=()=>send({mode:'idle',seconds:0})
  await assert.rejects(v.setActive(1),error=>error.unsent===true)
  assert.equal(calls.filter(x=>x.action==='start').length,1)
  assert.equal(v.snapshot().mode,'idle')
})
for (const step of ['idle','start','stop']) {
  test('the valve rejects a connection retired between adapter and handler on '+step,async t=>{
    const {io,v,calls}=mock()
    t.after(()=>v.close())
    if (step==='stop') await v.setActive(1)
    else await io.warm()
    calls.length=0
    const first=io.child
    let samples=0
    intervene(first,x=>x.mode && ++samples===(step==='idle'?1:2),()=>{
      queueMicrotask(()=>retire(first))
    })
    if (step==='idle') v.programVeto={until:0}
    await assert.rejects(step==='idle' ? v.read() : v.setActive(Number(step==='start')))
    assert.equal(v.snapshot(),null)
    if (step==='idle') assert.ok(v.programVeto)
    assert.deepEqual(calls.map(x=>x.action),step==='idle'?['sample']:['sample',step,'sample'])
  })
}

test('explicit control and a complete, stable binding are required',()=>{
  for(const address of ['','*','unknown',Array(6).fill('00').join(':'),Array(6).fill('ff').join(':')])
    assert.throws(()=>normalize({...cfg,address}))
  assert.throws(()=>normalize({...cfg,addressType:'random',address:cfg.address.replace('C2','12')}))
  assert.equal(normalize({...cfg,enableControl:'true'}).control,false)
})
test('adapter and valve use one profile for start, readback and separate stop',async()=>{
  const {io,v,calls}=mock()
  await v.setActive(1)
  await v.setActive(0)
  assert.deepEqual(calls.map(x=>x.action),['sample','start','sample','sample','stop','sample'])
  assert.equal(calls[1].seconds,60)
  assert.equal(v.snapshot().active,false)
  v.close()
  assert.equal(io.child,undefined)
})
test('a late connection can refresh status, never dispatch an expired start',async()=>{
  const {io,v,release,calls}=mock({cold:true})
  io.onReady=()=>v.read().catch(()=>{})
  const failed=assert.rejects(v.setActive(1),/unknown/)
  await defer()
  assert.ok(io.opening)
  v.pending.controller.abort()
  await failed
  release()
  for(let i=0;i<5;i++)await defer()
  assert.deepEqual(calls,[{action:'sample'}])
  assert.equal(v.snapshot().active,false)
  v.close()
})
test('a worker closing immediately after its ready reply cannot finish preparing',async()=>{
  const {io,v,release,calls}=mock({cold:true})
  let notifications=0
  io.onReady=()=>notifications++
  try {
    const opening=io.warm()
    release()
    io.child.emit('close',0)
    await assert.rejects(opening,/Bluetooth worker stopped/)
    await defer()
    assert.equal(io.child,undefined)
    assert.equal(io.ready,false)
    assert.equal(notifications,0)
    assert.deepEqual(calls,[])
  } finally {v.close()}
})
test('a queued ready callback cannot reopen a disconnected worker',async()=>{
  const {io,v,release,calls}=mock({cold:true})
  let notifications=0
  io.onReady=()=>{notifications++;v.read().catch(()=>{})}
  try {
    const opening=io.warm()
    release()
    await opening
    io.child.emit('close',0)
    await defer()
    assert.equal(notifications,0)
    assert.equal(io.opening,undefined)
    assert.equal(io.child,undefined)
    assert.deepEqual(calls,[])
  } finally {v.close()}
})
test('a replacement worker receives only its own queued ready callback',async()=>{
  const {io,v,release,calls}=mock({cold:true})
  const seen=[]
  io.onReady=()=>seen.push(io.child)
  try {
    const opening=io.warm()
    release()
    await opening
    const old=io.child
    old.emit('close',0)
    const replacement=io.warm()
    release()
    await replacement
    await defer()
    assert.notEqual(io.child,old)
    assert.equal(seen.length,1)
    assert.equal(seen[0],io.child)
    assert.deepEqual(calls,[])
  } finally {v.close()}
})
test('worker error leaves the control off the wire',async()=>{
  const {v,calls}=mock({unknown:true})
  await assert.rejects(v.setActive(1))
  assert.deepEqual(calls,[{action:'sample',purpose:'start'}])
  v.close()
})
test('missing device acknowledgement does not replay a request',async()=>{
  const {v,calls}=mock({stall:true})
  const failed=assert.rejects(v.setActive(1))
  for(let i=0;i<8 && calls.length<2;i++)await defer()
  assert.equal(calls.length,2)
  v.pending.controller.abort()
  await failed
  assert.deepEqual(calls.map(x=>x.action),['sample','start'])
  assert.equal(v.snapshot(),null)
  v.close()
})
test('a root bridge must drop privileges before running any Bluetooth worker code',()=>{
  const [prog,args]=workerSpec(true)
  assert.equal(prog,'/usr/bin/setpriv')
  assert.deepEqual(args.slice(0,10),['--reuid=nobody','--regid=nogroup','--clear-groups',
    '--no-new-privs','--inh-caps=-all','--ambient-caps=-all','--bounding-set=-all',
    '--','/usr/bin/python3','-ISBu'])
  assert.equal(args[10],'-c')
  assert.equal(args.length,12)
  assert.match(args[11],/open\(3,'rb'\)/)
  assert.ok(!args[11].includes(dirname(file)))
  assert.deepEqual(workerSpec(false),['/usr/bin/python3',['-ISBu','-c',args[11]]])
})
test('the isolated loader marks the verified descriptor without a path and releases it on exit',()=>{
  const loader=workerSpec(true)[1].at(-1)
  const script=`
import sys, os, fcntl
from unittest.mock import patch
def simulated(code, scope):
    assert '__file__' not in scope and scope['__name__']=='__main__'
    scope['__name__']='simulation'
    exec(code,scope)
    assert scope['_worker'].fileno()==3
    with scope['worker_source']() as marker:
        assert marker is scope['_worker']
        assert scope['mark_worker'](marker)
    with open(sys.argv[1],'rb') as other:
        try:fcntl.flock(other,fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:pass
        else:raise AssertionError('not marked')
    print('marked')
with patch('os.geteuid',return_value=1000):
    exec(sys.stdin.read(),{'exec':simulated})
try:os.fstat(3)
except OSError:pass
else:raise AssertionError('descriptor leak')
`
  const file=require.resolve('../transport.py')
  const fd=fs.openSync(file,'r')
  try{
    const result=require('node:child_process').spawnSync(fixturePython(),
      ['-ISB','-c',script,file],{stdio:['pipe','pipe','pipe',fd],input:loader,encoding:'utf8',timeout:5000})
    assert.ifError(result.error)
    assert.equal(result.signal,null)
    assert.equal(result.status,0,result.stderr)
    assert.equal(result.stderr,'')
    assert.equal(result.stdout,'marked\n')
  }finally{fs.closeSync(fd)}
})
function workerFile(patch={}){
  const bytes=fs.readFileSync(require.resolve('../transport.py'))
  return {
    constants:fs.constants,closed:0,
    openSync(path,flags){
      assert.equal(path,join(dirname(file),'transport.py'))
      assert.equal(flags,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
      if(patch.link)throw Error('symlink')
      return 49
    },
    fstatSync(fd){
      assert.equal(fd,49)
      return {uid:0,mode:0o600,size:bytes.length,isFile:()=>true,...patch}
    },
    readSync(fd,buffer,offset,size,position){
      assert.deepEqual([fd,offset,size,position],[49,0,bytes.length,0])
      bytes.copy(buffer)
      if(patch.changed)buffer[0]^=1
      return patch.short?size-1:size
    },
    closeSync(fd){assert.equal(fd,49);this.closed++}
  }
}
test('a private worker is passed as descriptor 3 and the parent closes its copy',async()=>{
  const files=workerFile()
  const {io,v,calls}=mock({files})
  await io.warm()
  assert.equal(files.closed,1)
  assert.equal(io.ready,true)
  assert.deepEqual(calls,[])
  v.close()
})
test('unsafe worker files fail before spawn and every opened descriptor is closed',async()=>{
  for(const patch of [{link:true},{uid:1000},{mode:0o620},{mode:0o602},{isFile:()=>false},
      {size:0},{changed:true},{short:true}]){
    const files=workerFile(patch),Adapter=linuxAdapter(0,files)
    let spawned=false
    const io=new Adapter(cfg,()=>{spawned=true;throw Error('unexpected spawn')})
    await assert.rejects(io.warm(),/symlink|Unsafe worker|Unverified worker/)
    assert.equal(spawned,false)
    assert.equal(files.closed,patch.link?0:1)
  }
})
test('a failed launch without pipes rejects once and handles a later process error',async()=>{
  for(const retry of [false,true]){
    let attempts=0
    const failed=new EventEmitter()
    const io=new OrdinaryAdapter(cfg,()=>{
      if(++attempts===(retry?2:1))return failed
      const first=Object.assign(new EventEmitter(),{
        stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
        kill(){this.killed=true}
      })
      first.stdin.on('data',()=>setImmediate(()=>{
        first.stdout.write('{"error":"pending-connect-lost"}\n')
      }))
      return first
    })
    io.homeSession=true
    try{
      const [result]=await Promise.allSettled([io.withReadyWorker(()=>assert.fail(),()=>true)])
      assert.equal(result.status,'rejected')
      assert.doesNotThrow(()=>failed.emit('error',Object.assign(Error('no pipes'),{code:'EMFILE'})))
      assert.equal(io.child,undefined)
      assert.equal(io.opening,undefined)
      assert.equal(io.ready,false)
      assert.equal(attempts,retry?2:1)
      assert.equal(result.reason.message,'Bluetooth worker stopped')
    }finally{io.close()}
  }
})
test('a synchronous spawn error releases the private worker file',async()=>{
  const files=workerFile(),Adapter=linuxAdapter(0,files)
  const io=new Adapter(cfg,()=>{throw Error('spawn failed')})
  await assert.rejects(io.warm(),/spawn failed/)
  assert.equal(files.closed,1)
  assert.equal(io.child,undefined)
})
test('a failed descriptor close after spawn ends the worker without sending settings',async()=>{
  const files=workerFile()
  files.closeSync=()=>{throw Error('fixture close')}
  const Adapter=linuxAdapter(1000,files)
  const c=Object.assign(new EventEmitter(),{
    pid:27,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
    kill(signal){this.signal=signal}
  })
  const io=new Adapter(cfg,()=>c)
  await assert.rejects(io.warm(),/fixture close/)
  assert.equal(io.child,undefined)
  assert.equal(c.stdin.writableEnded,true)
  assert.equal(c.stdin.readableLength,0)
  assert.equal(c.signal,'SIGTERM')
  for(const emitter of [c,c.stdin,c.stdout,c.stderr])emitter.emit('error',Error('late error'))
})
test('an ordinary account refuses a replacement worker before cold Stop or first link',async()=>{
  const {verify}=require('../setup/status.cjs')
  const name='GL7001A--'+'1'.repeat(7)
  const sighting=JSON.stringify({name,address:cfg.address,addressType:cfg.addressType,seenAt:1000})
  for(const operation of ['cold Stop','first link']){
    const patch={uid:1000}
    const files=workerFile(patch)
    const Adapter=linuxAdapter(1000,files)
    let launches=0
    function start(){launches++;throw Error('replacement reached spawn')}
    const io=new Adapter(cfg,start)
    const valve=new Valve(io,60,()=>{},undefined,io.limit)
    try{
      patch.changed=true // Package replaced after loading the adapter.
      if(operation==='cold Stop')await assert.rejects(valve.setActive(0))
      else await assert.rejects(verify(sighting,'STATUS '+name,1000,c=>new Adapter(c,start)),/Unverified worker/)
      assert.equal(launches,0,operation)
      assert.equal(files.closed,1)
      assert.equal(valve.snapshot(),null)
    }finally{valve.close()}
  }
})
test('a worker replaced after open cannot redirect an ordinary launch or a later retry',async t=>{
  const root=fs.mkdtempSync(join(require('node:os').tmpdir(),'garden-adapter-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const path=join(root,'transport.py'),source=fs.readFileSync(require.resolve('../transport.py'))
  fs.writeFileSync(path,source,{mode:0o600})
  const Adapter=linuxAdapter(1000,fs,performance,root)
  let count=0,received
  const stop=Error('fixture complete')
  const io=new Adapter(cfg,(program,args,options)=>{
    count++
    assert.equal(program,'/usr/bin/python3')
    assert.deepEqual(args,['-ISBu','-c',workerSpec(true)[1].at(-1)])
    assert.equal(options.stdio.length,4)
    received=options.stdio[3]
    const replacement=Buffer.from(source)
    replacement[0]^=1
    fs.writeFileSync(path+'.next',replacement,{mode:0o600})
    fs.renameSync(path+'.next',path)
    assert.deepEqual(fs.readFileSync(received),source)
    throw stop
  })
  try{
    await assert.rejects(io.warm(),e=>e===stop)
    assert.throws(()=>fs.fstatSync(received),{code:'EBADF'})
    await assert.rejects(io.warm(),/Unverified worker/)
    assert.equal(count,1)
    fs.writeFileSync(path,source)
    await assert.rejects(io.warm(),e=>e===stop)
    assert.throws(()=>fs.fstatSync(received),{code:'EBADF'})
    assert.equal(count,2)
  }finally{io.close()}
})
test('the unprivileged interpreter rejects a change on the open worker before executing it',async t=>{
  const {spawnSync}=require('node:child_process')
  const python=fixturePython('/usr/bin/python3')
  const root=fs.mkdtempSync(join(require('node:os').tmpdir(),'garden-python-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const path=join(root,'transport.py'),bytes=fs.readFileSync(require.resolve('../transport.py'))
  const Adapter=linuxAdapter(1000,fs,performance,root)
  const stop=Error('fixture complete')
  const guard=`import os, sys
def guard(event, args):
    if event in ('socket.__new__', 'subprocess.Popen'):os._exit(88)
sys.addaudithook(guard)
`
  for(const changed of [false,true]){
    fs.writeFileSync(path,bytes,{mode:0o600})
    const io=new Adapter(cfg,(program,args,opts)=>{
      assert.equal(program,'/usr/bin/python3')
      assert.deepEqual(args.slice(0,2),['-ISBu','-c'])
      // Overwrite the same inode after the JS digest check.
      if(changed)fs.writeFileSync(path,Buffer.alloc(bytes.length,32))
      const child=spawnSync(python,[...args.slice(0,-1),guard+args.at(-1)],
        {...opts,input:'{}\n',timeout:6000,encoding:'utf8'})
      assert.ifError(child.error)
      assert.equal(child.signal,null)
      assert.equal(child.stderr,'')
      assert.equal(child.status,1)
      if(changed)assert.equal(child.stdout,'')
      else assert.match(child.stdout,/^\{"error":"(account|capabilities|transport)"\}\n$/)
      throw stop
    })
    try{await assert.rejects(io.warm(),e=>e===stop)}finally{io.close()}
  }
})
test('the standalone Home window extends the link only, leaving status freshness unchanged',async()=>{
  for (const home of [true,false]) {
    const {io,v,calls}=mock()
    try {
      io.homeSession=home
      await v.read()
      assert.equal(io.idle._idleTimeout,18000)
      const until=io.holdUntil
      if(home)assert.ok(until>performance.now()+115000 && until<=performance.now()+120000)
      else assert.equal(until,undefined)
      v.latest.at-=3100
      assert.equal(v.snapshot(),null)
      await v.read()
      assert.equal(io.holdUntil,until)
      assert.deepEqual(calls,[{action:'sample'},{action:'sample'}])
      io.child.emit('close',0)
      assert.equal(io.ready,false)
      assert.equal(io.child,undefined)
    } finally {v.close()}
  }
})

// Drive the actual display handlers and JS adapter. No process or link opens.
async function visitWorker(run,virtualTime=false,displayLimit,schedule=setTimeout,cancel=clearTimeout) {
  const {pathToFileURL}=require('node:url')
  const base=process.env.HOMEBRIDGE_ROOT||'/usr/local/lib/node_modules/homebridge'
  const file=['dist/api.js','lib/api.js'].map(p=>join(base,p)).find(fs.existsSync)
  const {HomebridgeAPI}=await import(pathToFileURL(file))
  const api=new HomebridgeAPI()
  const trace=[],warnings=[],debug=[]
  let fault,mode='idle',end=0,Type,accessory
  let clock=0
  const time={now:()=>clock}
  const Adapter=virtualTime?linuxAdapter(1000,undefined,time):OrdinaryAdapter
  const io=new Adapter(cfg,()=>{
    const c=Object.assign(new EventEmitter(),{
      stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
      kill(){c.emit('close',null,'SIGTERM')}
    })
    c.stdin.on('data',str=>{
      const action=JSON.parse(str).action || 'prepare'
      if(action==='close')return
      trace.push(action)
      setImmediate(()=>{
        if(fault && action===fault.at && --fault.skip<0){
          const why=fault.kind
          if(why!=='twice')fault=null
          if(why==='stall')return
          if(why==='partial')c.stdout.write('{"mode":')
          if(why==='stderr')c.stderr.write('unexpected')
          if(why==='error')c.emit('error',Error('stream'))
          if(why==='unconnected')c.stdout.write('{"error":"connect-lost"}\n')
          if(why==='generic')c.stdout.write('{"error":"link-transient"}\n')
          if(why==='ambiguous')c.stdout.write('{"error":"connect-lost","ready":true}\n')
          if(why==='duplicate')c.stdout.write('{"error":"att-denied","error":"connect-lost"}\n')
          if(why==='refused')c.stdout.write('{"error":"att-denied"}\n')
          if(why==='bad')c.stdout.write('invalid\n')
          if(why==='slow')clock+=1300
          c.exitCode=why==='signal'?null:why==='crash'?1:0
          c.signalCode=why==='signal'?'SIGTERM':null
          c.emit('close',c.exitCode,c.signalCode)
          return
        }
        if(action==='start'){mode='manual';end=clock+60000}
        if(action==='stop'){mode='idle';end=0}
        const reply=action==='prepare'?{ready:true,manualLimit:300}:action==='sample'?{mode,seconds:mode==='idle'?0:Math.ceil((end-clock)/1000)}:{ack:true}
        c.stdout.write(JSON.stringify(reply)+'\n')
      })
    })
    return c
  })
  io.homeSession=true
  if(displayLimit!==undefined)io.coldDisplayLimit=displayLimit
  api.on('registerPlatform',(_,T)=>{Type=T})
  api.on('registerPlatformAccessories',list=>{accessory=list[0]})
  if(virtualTime){
    // Drive adapter, valve and HAP reply deadlines with one clock.
    const path=require.resolve('../platform'),mod={exports:{}}
    compileFunction(fs.readFileSync(path,'utf8'),['module','require','performance','setTimeout','clearTimeout'],{filename:path})(
      mod,createRequire(path),time,schedule,cancel)
    mod.exports.register(api,()=>io,time.now)
  }else{
    // A test offset can age the previous reading without a 15 second wait.
    const original=io.sample.bind(io)
    io.sample=async (...args)=>{ const result=await original(...args);result.at+=clock;return result }
    require('../platform').register(api,()=>io,()=>performance.now()+clock)
  }
  const p=new Type({debug(m){debug.push(m)},warn(m){warnings.push(m)},error(){throw Error('setup')}},{name:'Garden'})
  api.emit('didFinishLaunching')
  const ch=k=>accessory.getService(api.hap.Service.Valve).getCharacteristic(api.hap.Characteristic[k])
  try {
    for(let n=0;n<16&&!p.valve.snapshot();n++)await defer()
    assert.equal(p.valve.snapshot()?.mode,'idle')
    assert.deepEqual(trace,['prepare','sample'])
    trace.length=0
    clock+=16000
    assert.equal(p.valve.displayIdle(),null)
    const {SERVICE_COMMUNICATION_FAILURE:failure}=api.hap.HAPStatus
    await run({
      hap:accessory._associatedHAPAccessory,Connection:api.hap.HAPConnection,
      trace,warnings,debug,io,v:p.valve,failure,busy:api.hap.HAPStatus.RESOURCE_BUSY,ch,set:v=>ch('Active').handleSetRequest(v),
      get:k=>ch(k).handleGetRequest().catch(e=>e),
      arm(kind,at='sample',skip=0){fault={kind,at,skip}},
      manual(){mode='manual';end=clock+30000},advance(ms){clock+=ms}
    })
  } finally { api.emit('shutdown') }
}

// Use the actual opening path and a synthetic worker. The same payload
// after ready, a malformed line or a different error cannot name a stage.
test('a cold display reports only a confirmed opening failure in the shared debug line',async()=>{
  const cases=[
    ['connect-lost','Connection failed before discovery.'],
    ['pending-connect-lost','Connection failed before discovery.'],
    ['connect-timeout','Connection deadline reached.'],
    ['service-mismatch','Bluetooth profile mismatch.'],
    ['characteristic-mismatch','Bluetooth profile mismatch.'],
    ['layout','Bluetooth profile mismatch.'],
    ['att-denied','Profile read refused.'],
    ['account','Worker account check failed.'],
    ['capabilities','Worker account check failed.'],
    ['transport',''],['link-transient',''],['private message',''],
    ['{"error":"private message","error":"att-denied"}',''],
    ['{"error":"service-mismatch","detail":"private message"}',''],
    ['{"error": "account"}',''],
  ]
  for(const [input,label] of cases)await visitWorker(async({io,get,trace,debug,arm,advance,failure})=>{
    io.release(io.child)
    arm('stall','prepare')
    const values=Promise.all(['Active','InUse','StatusFault'].map(get))
    await defer();await defer()
    advance(5000)
    io.child.stdout.write((input.startsWith('{')?input:JSON.stringify({error:input}))+'\n')
    assert.deepEqual(await values,[failure,failure,1],input)
    await defer()
    assert.deepEqual(trace,['prepare'])
    assert.deepEqual(debug,['Garden display. Worker unavailable. Result unavailable at 5000 ms.'+
      (label?' '+label:'')],input)
  },true)
})

test('opening failure detail belongs to the last attempt and respects the existing log limit',async()=>{
  await visitWorker(async({io,get,trace,debug,arm,advance,failure})=>{
    io.release(io.child)
    arm('unconnected','prepare')
    const opening=get('Active')
    await defer();await defer()
    arm('refused','prepare')
    assert.equal(await opening,failure)
    await defer()
    assert.deepEqual(trace,['prepare','prepare'])
    const first='Garden display. Worker unavailable. Result unavailable at 0 ms. Profile read refused.'
    assert.deepEqual(debug,[first])
    advance(59999)
    arm('refused','prepare')
    assert.equal(await get('Active'),failure)
    await defer()
    assert.deepEqual(debug,[first])
    advance(1)
    arm('generic','prepare')
    assert.equal(await get('Active'),failure)
    await defer()
    assert.deepEqual(debug,[first,'Garden display. Worker unavailable. Result unavailable at 0 ms.'])
    assert.deepEqual(trace,['prepare','prepare','prepare','prepare'])
  },true)
})

test('a refused sample after ready cannot be labeled as a discovery failure',async()=>{
  await visitWorker(async({io,get,trace,debug,arm,failure})=>{
    io.release(io.child)
    arm('refused','sample')
    assert.equal(await get('Active'),failure)
    await defer()
    assert.deepEqual(trace,['prepare','sample'])
    assert.deepEqual(debug,['Garden display. Worker ready at 0 ms. Result unavailable at 0 ms.'])
  },true)
})

// A Python process can load the verified worker without knowing which
// timer to contact. Its first stdin line is the authority to open a link.
for(const [reason,lost,latest] of [['pending-connect-lost',3600,4300],['connect-lost',1200,1500]])
test(reason+' reconnect overlaps startup with the pause without granting early access',async()=>{
  const wake=lost+180
  for(const outcome of ['ready','left','shutdown','early','exit','diagnostic','error','blocked',
    'replacement','past-deadline','late-close','spawn-close','handoff-close','other-request']){
    let now=0,waiting=true,attempts=0,reads=0
    const spawns=[],sent=[]
    const files=Object.create(fs)
    let closes=0
    files.closeSync=fd=>{
      fs.closeSync(fd)
      closes++
      if(closes===3 && outcome==='late-close')now=latest+1
      if((closes===2 && outcome==='spawn-close') || (closes===3 && outcome==='handoff-close'))
        throw Error('fixture close')
    }
    files.fstatSync=(fd,...args)=>{
      const stat=fs.fstatSync(fd,...args)
      if(outcome==='replacement' && now>=wake)
        stat.ino+=typeof stat.ino==='bigint'?1n:1
      if(outcome==='past-deadline' && now>=wake)now=latest+1
      return stat
    }
    const Adapter=linuxAdapter(1000,files,{now:()=>now})
    const io=new Adapter(cfg,()=>{
      attempts++
      if(outcome==='blocked' && attempts===2)throw Error('fixture')
      const c=Object.assign(new EventEmitter(),{
        pid:20+attempts,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
        kill(){this.killed=true;this.emit('close',null,'SIGTERM')}
      })
      spawns.push(c)
      c.stdin.on('data',buf=>{
        const packet=JSON.parse(buf)
        if(packet.action==='close')return
        sent.push([spawns.indexOf(c),now,packet])
        if(c!==spawns[0])setImmediate(()=>c.stdout.write('{"ready":true}\n'))
      })
      return c
    })
    io.homeSession=true
    const opened=io.withReadyWorker(()=>++reads,()=>reason!=='connect-lost'||waiting,()=>waiting)
    const settled=Promise.allSettled([opened])
    try{
      now=lost
      spawns[0].stdout.write(JSON.stringify({error:reason})+'\n')
      await defer()
      assert.equal(io.child,undefined)
      assert.equal(io.ready,false)
      assert.equal(attempts,2,outcome)
      assert.deepEqual(sent,[[0,0,{...io.binding,maximumDuration:io.maximumDuration}]])
      const next=spawns[1]
      if(outcome==='left')waiting=false
      if(outcome==='shutdown')io.close()
      if(outcome==='early')next.stdout.write('{"ready":true}\n')
      if(outcome==='diagnostic')next.stderr.write('unexpected')
      if(outcome==='error')next.emit('error',new Error('fixture'))
      if(outcome==='exit'){next.exitCode=1;next.emit('close',1,null)}
      if(outcome==='other-request'){
        await io.warm()
        assert.equal(next.killed,true)
        assert.equal(next.stdin.writableEnded,true)
        assert.equal(io.child,spawns[2])
        // Late data from the discarded helper cannot fail the new link.
        next.stderr.write('late diagnostic')
        next.emit('error',new Error('late error'))
        assert.equal((await settled)[0].status,'rejected')
        assert.equal(io.child,spawns[2])
        assert.equal(io.ready,true)
        assert.equal(reads,0)
        assert.deepEqual(sent.map(([i])=>i),[0,2])
        continue
      }
      now=wake
      const [r]=await settled
      if(outcome==='ready'){
        assert.equal(r.status,'fulfilled')
        assert.equal(io.child,next)
        assert.deepEqual(sent[1],[1,wake,{...io.binding,maximumDuration:io.maximumDuration}])
        assert.equal(sent.length,2)
        assert.equal(reads,1)
      }else{
        assert.equal(r.status,'rejected',outcome)
        assert.equal(sent.length,1,outcome)
        assert.equal(io.child,undefined)
        assert.equal(reads,0)
        if(next)assert.ok(next.killed || next.exitCode===1)
        if(outcome.endsWith('-close')){
          assert.equal(closes,outcome==='spawn-close'?2:3)
          assert.equal(next.stdin.writableEnded,true)
          for(const emitter of [next,next.stdin,next.stdout,next.stderr])emitter.emit('error',Error('late error'))
        }
      }
      assert.equal(attempts,2)
    }finally{io.close();await settled}
  }
})

test('the cold reconnect checks both time limits and never repeats a shared opening',async()=>{
  for(const [lost,wake,again,reason='connect-lost'] of [
    [1200,1500,true],[1201,1381,false],[1200,1501,false],[-1,179,false],
    [3000,3300,true,'pending-connect-lost'],[3001,3181,false,'pending-connect-lost'],
    [3000,3301,false,'pending-connect-lost'],[-1,179,false,'pending-connect-lost']
  ]){
    let now=0,reads=0
    const {io,v,calls}=mock({cold:true,time:{now:()=>now}})
    io.homeSession=true
    try{
      const first=io.withReadyWorker(()=>++reads,()=>true)
      const joined=assert.rejects(io.withReadyWorker(()=>++reads,()=>true),/connect-lost/)
      const check=again?first:assert.rejects(first,/connect-lost/)
      now=lost
      io.child.reply({error:reason})
      await joined
      await defer()
      assert.equal(io.child,undefined)
      now=wake
      if(again){
        const end=performance.now()+2000
        while(!io.child && performance.now()<end)await new Promise(resolve=>setTimeout(resolve,10))
        assert.ok(io.child)
        io.child.reply({ready:true})
      }
      await check
      assert.equal(reads,Number(again))
      assert.deepEqual(calls,[])
    } finally {v.close()}
  }
  let spawns=0
  const io=new OrdinaryAdapter(cfg,()=>{spawns++;throw Error('connect-lost')})
  io.homeSession=true
  await assert.rejects(io.withReadyWorker(()=>assert.fail(),()=>true),/connect-lost/)
  assert.equal(spawns,1)
  io.close()
})
test('a cold fault-only visit starts after its batch without waiting behind another turn',async()=>{
  for(const total of [8700,8749,8750])await visitWorker(async({io,arm,get,trace,advance,v})=>{
    io.release(io.child)
    advance(180000)
    arm('stall','prepare')
    const began=v.clock()
    // A queued callback takes 50 ms. The worker can be connecting
    // during that delay if it started at the end of the current batch.
    let atTurn
    setImmediate(()=>{atTurn=trace.slice();advance(50)})
    const fault=get('StatusFault')
    assert.deepEqual(trace,[])
    await defer();await defer()
    assert.deepEqual(trace,['prepare'])
    const child=io.child
    arm('stall')
    const launch=atTurn.length?0:50
    advance(launch+total-1463-(v.clock()-began))
    child.stdout.write('{"ready":true}\n')
    await defer();await defer()
    advance(1463)
    child.stdout.write('{"mode":"idle","seconds":0,"sampleMs":1463}\n')
    assert.equal(await fault,total<8750?0:1)
    await defer()
    assert.deepEqual(atTurn,['prepare'])
    assert.deepEqual(trace,['prepare','sample'])
    assert.equal(v.snapshot()?.mode,'idle')
  },true)
})
test('a cold fault-first batch counts its full wait before repeating verified idle',async()=>{
  for(const wait of [2999,3000])for(const gap of [null,0,1,2]){
    await visitWorker(async({io,arm,get,ch,trace,advance})=>{
      io.release(io.child)
      const events=[]
      for(const key of ['InUse','Active'])ch(key).on('change',change=>{
        if(change.reason==='event')events.push([key,change.oldValue,change.newValue])
      })
      arm('stall','prepare')
      const fault=get('StatusFault')
      advance(1)
      // Home can send the activity field in this batch, between the
      // two fault microtasks, or after the opening has begun.
      for(let i=0;i<(gap??0);i++)await Promise.resolve()
      const activity=gap!==null && get('Active')
      await defer();await defer()
      arm('stall')
      const child=io.child
      advance(wait-1463-1)
      child.stdout.write('{"ready":true}\n')
      await defer();await defer()
      assert.deepEqual(events,[])
      advance(1463)
      child.stdout.write('{"mode":"idle","seconds":0,"sampleMs":1463}\n')
      assert.equal(await fault,0)
      if(activity)assert.equal(await activity,0)
      await defer()
      assert.deepEqual(events,wait<3000?[]:[['InUse',0,0],['Active',0,0]])
      assert.deepEqual(trace,['prepare','sample'])
    },true)
  }
})
test('a cold fault query leaves a same-turn tap in charge of its own opening',async()=>{
  for(const later of [false,true])for(const value of [0,1]){
    await visitWorker(async({io,manual,get,set,trace})=>{
      io.release(io.child)
      if(!value)manual()
      const fault=get('StatusFault')
      if(later)await Promise.resolve()
      assert.deepEqual(trace,[])
      const tap=set(value)
      if(value)await assert.rejects(tap)
      else await tap
      assert.equal(await fault,0)
      await defer()
      assert.deepEqual(trace,value?['prepare','sample']:['prepare','sample','stop','sample'])
    },true)
  }
})
test('a fault reader sees the verified idle correction after a refused cold Start',async()=>{
  for(const gap of [0,1])for(const total of [2999,3000,9400]) {
    await visitWorker(async({io,arm,get,set,ch,trace,advance,v})=>{
      io.release(io.child)
      const events=[]
      for(const key of ['InUse','Active'])ch(key).on('change',change=>{
        if(change.reason==='event')events.push([key,change.newValue])
      })
      arm('stall','prepare')
      const fault=get('StatusFault')
      if(gap)await Promise.resolve()
      await assert.rejects(set(1))
      await defer();await defer()
      assert.deepEqual(trace,['prepare'])
      const child=io.child
      arm('stall')
      advance(total-1463)
      child.stdout.write('{"ready":true}\n')
      await defer();await defer();await defer()
      assert.deepEqual(events,[])
      assert.deepEqual(trace,['prepare','sample'])
      advance(1463)
      child.stdout.write('{"mode":"idle","seconds":0,"sampleMs":1463}\n')
      assert.equal(await fault,total<8750?0:1)
      await defer();await defer()
      assert.equal(v.snapshot()?.mode,'idle')
      assert.equal(ch('StatusFault').value,0)
      assert.deepEqual(events,total<3000?[]:[['InUse',0],['Active',0]])
      assert.deepEqual(trace,['prepare','sample'])
    },true)
  }
})
test('a failed refresh shared with a refused Start cannot manufacture idle or repeat discovery',async()=>{
  for(const at of ['prepare','sample'])await visitWorker(async({io,arm,get,set,ch,trace,v})=>{
    io.release(io.child)
    const events=[]
    for(const key of ['InUse','Active'])ch(key).on('change',change=>events.push(change.reason))
    arm(at==='prepare'?'unconnected':'bad',at)
    const fault=get('StatusFault')
    await assert.rejects(set(1))
    assert.equal(await fault,1)
    await defer();await defer()
    assert.equal(v.snapshot(),null)
    assert.deepEqual(events,[])
    assert.deepEqual(trace,at==='prepare'?['prepare']:['prepare','sample'])
  },true)
})
test('an eligible cold fault-only batch rechecks shutdown, budget and failed-opening holdoff',async()=>{
  for(const why of ['shutdown','expired','failed'])await visitWorker(async({io,arm,get,trace,advance,v})=>{
    io.release(io.child)
    if(why==='failed')arm('unconnected','prepare')
    const fault=get('StatusFault')
    if(why==='shutdown')v.close()
    if(why==='expired')advance(8750)
    assert.equal(await fault,1)
    if(why==='failed'){
      advance(14999)
      assert.equal(await get('StatusFault'),1)
    }
    await defer()
    assert.deepEqual(trace,why==='failed'?['prepare']:[])
  },true)
})
test('a cold overview can recover one early connect loss before any timer request',async()=>{
  for(const scenario of ['idle','manual','again','generic','ambiguous','duplicate','refused','sample','fault','tap','close']){
    await visitWorker(async({io,get,set,v,arm,manual,trace,failure})=>{
      io.release(io.child)
      if(scenario==='manual')manual()
      const code=['generic','ambiguous','duplicate','refused'].includes(scenario)?scenario:'unconnected'
      arm(code,scenario==='sample'?'sample':'prepare')
      const fields=scenario==='fault'?['StatusFault']:['Active','InUse','RemainingDuration','StatusFault']
      const reading=Promise.all(fields.map(get))
      await defer()
      if(scenario==='again')arm(code,'prepare')
      if(scenario==='close')v.close()
      if(scenario==='tap')await assert.rejects(set(1))
      const ok=['idle','manual'].includes(scenario)
      const result=await reading
      assert.deepEqual(result,ok?scenario==='idle'?[0,0,0,0]:[1,1,30,0]:
        scenario==='fault'?[1]:[failure,failure,failure,1],scenario)
      await defer()
      assert.deepEqual(trace,ok?['prepare','prepare','sample']:scenario==='again'?['prepare','prepare']:
        scenario==='sample'?['prepare','sample']:['prepare'],scenario)
    })
  }
})
test('a generic lost link on a cold opening faults Home and never replays a tap on recovery',async()=>{
  for(const action of ['overview','start','stop']){
    await visitWorker(async({io,get,set,arm,advance,manual,trace,failure,busy,v,ch})=>{
      io.release(io.child)
      arm('stall','prepare')
      const fields=['Active','InUse','RemainingDuration']
      const updates=[]
      for(const name of fields)ch(name).on('change',()=>updates.push(name))
      const overview=()=>Promise.all([...fields,'StatusFault'].map(get))
      const tap=action==='overview'?undefined:assert.rejects(set(action==='start'?1:0),
        error=>error===(action==='start'?busy:failure))
      const reading=overview()
      await defer()
      await defer()
      assert.deepEqual(trace,['prepare'])
      advance(2000)
      // A generic link failure is ambiguous about earlier timer requests.
      io.child.stdout.write('{"error":"link-transient"}\n')
      await tap
      assert.deepEqual(await reading,[failure,failure,failure,1],action)
      await defer()
      assert.equal(v.snapshot(),null)
      assert.deepEqual(updates,[])
      assert.deepEqual(trace,['prepare'])

      // A later GET can observe a running timer after a failed Stop or
      // idle after a refused Start. Neither tap follows the new connection.
      if(action==='stop')manual()
      assert.deepEqual(await overview(),action==='stop'?[1,1,30,0]:[0,0,0,0])
      await defer()
      assert.deepEqual(trace,['prepare','prepare','sample'])
    },true)
  }
})
test('one failed pending connect can recover a cold GET inside its own deadline',async()=>{
  for(const [total,running,loss=2000] of [
    [8749,false],[8749,true],[8750,false],[10009,false],
    [8749,true,3600],[8750,false,3600],[9400,true,3600]
  ]) {
    await visitWorker(async({io,get,arm,trace,advance,failure,manual,v,ch})=>{
      if(loss>3000)ch('Active').emit('subscribe')
      io.release(io.child)
      arm('stall','prepare')
      const fields=['Active','InUse','RemainingDuration']
      const first=Promise.all(fields.map(get))
      await defer()
      advance(1500)
      const second=Promise.all(fields.map(get))
      await defer()
      advance(loss-1500)
      const lost=io.child
      lost.stdout.write('{"error":"pending-connect-lost"}\n')
      await defer()
      assert.equal(io.child,undefined)
      advance(180)
      arm('stall','prepare')
      const end=performance.now()+1800
      while(!io.child && performance.now()<end) await new Promise(resolve=>setTimeout(resolve,10))
      assert.deepEqual(trace,['prepare','prepare'])
      assert.notEqual(io.child,lost)
      await defer()
      assert.equal(io.ready,false)
      // A late line from the dead worker cannot qualify the replacement.
      lost.stdout.write('{"ready":true}\n')
      assert.equal(v.snapshot(),null)
      advance(total-loss-180-1500)
      arm('stall','sample')
      io.child.stdout.write('{"ready":true}\n')
      await defer();await defer()
      assert.deepEqual(trace,['prepare','prepare','sample'])
      advance(1500)
      if(running) manual()
      io.child.stdout.write(JSON.stringify({mode:running?'manual':'idle',seconds:running?30:0,sampleMs:1500})+'\n')
      const verified=running?[1,1,30]:[0,0,0]
      assert.deepEqual(await first,total<8750?verified:fields.map(()=>failure))
      assert.deepEqual(await second,verified)
      assert.deepEqual(trace,['prepare','prepare','sample'])
    },true)
  }
})
test('only a waiting activity read with an activity listener can recover a later pending loss',async()=>{
  for(const [scenario,loss=3600,wake=loss+180] of [
    ['active',3001],['in-use',4000,4300],['too-late',4001],['late-wake',4000,4301],
    ['none'],['countdown'],['fault'],['leave'],['tap'],['ordinary'],['expired',3600,8750],
    ['early-stall',3000,3301],['short-budget']
  ]) {
    await visitWorker(async({io,get,set,ch,trace,arm,advance,v,failure})=>{
      const subscriber=scenario==='in-use'?'InUse':scenario==='countdown'?'RemainingDuration':'Active'
      if(scenario!=='none')ch(subscriber).emit('subscribe')
      io.release(io.child)
      arm('stall','prepare')
      const first=get(scenario==='fault'?'StatusFault':'Active')
      await defer()
      advance(loss)
      io.child.stdout.write(scenario==='ordinary'?'{"error":"connect-lost"}\n':'{"error":"pending-connect-lost"}\n')
      await defer()
      assert.equal(io.child,undefined)
      if(scenario==='leave')ch(subscriber).emit('unsubscribe')
      if(scenario==='tap')await assert.rejects(set(1))
      advance(wake-loss)
      const recovered=scenario==='active'||scenario==='in-use'
      assert.equal(await first,recovered?0:scenario==='fault'?1:failure,scenario)
      assert.deepEqual(trace,recovered?['prepare','prepare','sample']:['prepare'],scenario)
      if(!recovered)assert.equal(v.snapshot(),null,scenario)
    },true,scenario==='short-budget'?8100:undefined)
  }
})
test('a late pending connection loss leaves status unknown until another Home read checks the timer',async()=>{
  await visitWorker(async({io,get,arm,trace,advance,failure,manual,v})=>{
    io.release(io.child)
    arm('stall','prepare')
    const fields=['Active','InUse','RemainingDuration']
    const overview=()=>Promise.all(fields.map(get))
    const first=overview()
    await defer()
    const opening=io.child
    advance(2000)
    const joined=overview()
    await defer()
    // The first reader's deadline has passed. A later reader still has
    // time left, but the shared opening is far outside its retry window.
    advance(8000)
    opening.stdout.write('{"error":"pending-connect-lost"}\n')
    assert.deepEqual(await first,fields.map(()=>failure))
    assert.deepEqual(await joined,fields.map(()=>failure))
    // The adapter schedules its 180 ms reconnect with a real timer.
    // Leave that interval free of requests to expose a detached retry.
    advance(250)
    await new Promise(resolve=>setTimeout(resolve,250))
    await defer()
    assert.equal(io.child,undefined)
    assert.equal(v.snapshot(),null)
    assert.equal(v.displayIdle(),null)
    assert.deepEqual(trace,['prepare'])
    // The old idle display expired. A new request must see the current run.
    manual()
    assert.deepEqual(await overview(),[1,1,30])
    assert.notEqual(io.child,opening)
    assert.deepEqual(trace,['prepare','prepare','sample'])
  },true)
})
// Fire the original display deadline while the actual adapter is still
// opening. A controller can ask again before Linux reports the failure.
async function pendingVisit(run){
  const deadlines=[]
  let early=false
  function schedule(callback,ms){
    if(ms!==8750 && !(early && ms===1))return setTimeout(callback,ms)
    deadlines.push(callback)
    return callback
  }
  function cancel(timer){
    // The setup Start now has its own reply alarm. Retire it on success
    // before counting the outstanding readers of the next visit.
    if(typeof timer!=='function')return clearTimeout(timer)
    const index=deadlines.indexOf(timer)
    if(index!==-1)deadlines.splice(index,1)
  }
  await visitWorker(async x=>{
    x.hap.aid=2
    const keys=['Active','InUse','RemainingDuration','StatusFault']
    keys.forEach((k,i)=>{x.ch(k).iid=i+3;x.ch(k).emit('subscribe')})
    let auth=true, listening=true, start
    const client=()=>Object.assign(Object.create(x.Connection.prototype),{
      isAuthenticated:()=>auth,
      hasEventNotifications:(aid,iid)=>listening && aid===2 && (iid===3||iid===4)
    })
    const reader=client()
    const fetch=(field='Active',conn=reader)=>x.ch(field).handleGetRequest(conn).catch(e=>e)
    const open=async(field='Active',instead)=>{
      const monitorRun=instead==='watch'||instead==='hidden run'
      if(monitorRun){
        await x.set(1)
        assert.equal(deadlines.length,0)
        assert.ok(x.v.watcher && x.v.latest.active)
        clearTimeout(x.v.watcher)
        x.trace.length=0
        if(instead==='hidden run'){
          // A refused opening clears the published values but the valve
          // can still remember a run when the next opening begins.
          x.advance(50900)
          assert.equal((await x.v.read()).seconds,10)
          clearTimeout(x.v.watcher)
          x.io.release(x.io.child)
          x.advance(11100)
          x.arm('refused','prepare')
          assert.equal(await fetch(),x.failure)
          assert.ok(x.v.latest.active && x.v.localVeto>x.v.clock())
          x.trace.length=deadlines.length=0
          x.advance(100)
        }else x.advance(6900)
      }
      if(instead!=='hidden run')x.io.release(x.io.child)
      x.arm('stall','prepare')
      if(instead==='startup')start=x.io.warm().catch(()=>{})
      const first=fetch(field)
      await defer();await defer()
      assert.deepEqual(x.trace,['prepare'])
      assert.ok(x.io.opening && !x.io.ready)
      assert.equal(deadlines.length,field==='StatusFault'?2:1)
      if(monitorRun){
        // The manual monitor can time out while this first connection
        // is still pending. Losing that reading cannot authorize a retry.
        x.advance(100)
        const monitor=assert.rejects(x.v.read())
        await defer()
        x.advance(8500)
        x.v.pending.controller.abort()
        await monitor
        assert.ok(!x.v.latest && x.io.opening)
        x.advance(150)
      }else if(instead==='early'){
        // A timer tick can precede the monotonic deadline. Keep the
        // original budget, including the fraction still available.
        early=true
        x.advance(8749.75)
        let settled=false
        first.then(()=>{settled=true})
        for(const fire of deadlines.splice(0))fire()
        await defer()
        assert.equal(settled,false)
        assert.equal(deadlines.length,1)
        early=false
        x.advance(.25)
      }else x.advance(8750)
      for(const fire of deadlines.splice(0))fire()
      assert.equal(await first,field==='StatusFault'?1:x.failure)
      assert.equal(x.v.snapshot(),null)
    }
    const lose=async(reason='pending-connect-lost')=>{
      x.io.child.stdout.write(JSON.stringify({error:reason})+'\n')
      await defer()
      await start
      assert.equal(x.io.child,undefined)
    }
    const replacement=async()=>{
      const end=performance.now()+2000
      while(!x.io.child && performance.now()<end)await new Promise(resolve=>setTimeout(resolve,10))
      await defer()
      assert.ok(x.io.opening && x.io.child && !x.io.ready)
    }
    await run({...x,open,fetch,client,reader,lose,replacement,
      expireFirst(){assert.ok(deadlines.length);deadlines.shift()()},
      revoke(){auth=false},leave(){listening=false},listen(){listening=true}})
  },true,undefined,schedule,cancel)
}

test('two expired openings keep a fault until the current worker supplies a fresh reading',async()=>{
  for(const path of ['fault','details'])for(const manual of [false,true]){
    await pendingVisit(async x=>{
      const failed=()=>{
        assert.equal(x.ch('StatusFault').value,1)
        assert.equal(x.v.snapshot(),null)
        assert.equal(x.v.displayIdle(),null)
      }
      await x.open()
      const first=x.io.child
      x.advance(2250)
      await x.lose()
      await defer()
      failed()

      // Model a separate visit with a second slow Bluetooth opening.
      x.advance(49000)
      x.arm('stall','prepare')
      const next=x.fetch()
      await defer()
      await defer()
      const second=x.io.child
      assert.ok(second && second!==first)
      x.advance(8750)
      x.expireFirst()
      assert.equal(await next,x.failure)
      x.advance(3250)
      // A timeout consumes the complete error line. This worker has
      // no partial message that could mask a late, valid reply.
      await x.lose('connect-timeout')
      await defer()
      failed()
      assert.deepEqual(x.trace,['prepare','prepare'])

      // A fault-only request waits for the recheck window. Opening
      // the details can ask for a fresh sample sooner.
      x.advance(path==='fault'?14999:1)
      assert.equal(await x.fetch('StatusFault'),1)
      assert.deepEqual(x.trace,['prepare','prepare'])
      x.advance(1)
      x.arm('stall','prepare')
      const fresh=x.fetch(path==='fault'?'StatusFault':'Active')
      await defer()
      await defer()
      const current=x.io.child
      assert.ok(current && current!==first && current!==second)

      // Delayed data from either failed worker must leave the fault
      // in place even if it describes the opposite valve state.
      for(const old of [first,second]){
        old.stdout.write('{"ready":true}\n')
        old.stdout.write(manual?'{"mode":"idle","seconds":0}\n':'{"mode":"manual","seconds":40}\n')
      }
      await defer()
      failed()
      assert.equal(x.io.child,current)
      assert.equal(x.io.ready,false)
      assert.deepEqual(x.trace,['prepare','prepare','prepare'])

      x.advance(7000)
      if(manual)x.manual()
      current.stdout.write('{"ready":true,"manualLimit":300}\n')
      assert.equal(await fresh,path==='fault'?0:Number(manual))
      const view=await Promise.all(['Active','InUse','RemainingDuration','StatusFault'].map(k=>x.fetch(k)))
      assert.deepEqual(view,manual?[1,1,30,0]:[0,0,0,0])
      assert.deepEqual(x.trace,['prepare','prepare','prepare','sample'])
    })
  }
})

test('a late opening error leaves the original Home deadline and valve state alone',async()=>{
  await pendingVisit(async x=>{
    await x.open()
    assert.deepEqual(x.debug,[])
    x.advance(750)
    await x.lose('connect-timeout')
    await defer()
    assert.equal(x.v.snapshot(),null)
    assert.equal(x.v.displayIdle(),null)
    assert.deepEqual(x.trace,['prepare'])
    assert.deepEqual(x.debug,['Garden display. Worker unavailable. Result unavailable at 9500 ms.'+
      ' No earlier cold setting read recorded on this connection.'+
      ' Connection deadline reached. First display budget elapsed.'])
  })
})

test('unexpected diagnostic results stay private and cannot change a failed Home read',async()=>{
  for(const override of [()=>{throw Error('private')},()=> 'private',undefined]){
    await visitWorker(async({io,get,trace,debug,arm,failure})=>{
      io.openingIssue=override
      io.release(io.child)
      arm('refused','prepare')
      assert.equal(await get('Active'),failure)
      await defer()
      assert.deepEqual(trace,['prepare'])
      assert.deepEqual(debug,['Garden display. Worker unavailable. Result unavailable at 0 ms.'])
    },true)
  }
})

test('an early alarm keeps the first deadline and the next reader can still recover',async()=>{
  await pendingVisit(async x=>{
    await x.open('InUse','early')
    x.advance(80)
    const next=x.fetch('InUse')
    x.advance(100)
    await x.lose()
    x.advance(180)
    assert.equal(await next,0)
    assert.deepEqual(x.trace,['prepare','prepare','sample'])
  })
})

test('a subscribed second request after timeout can replace a failed first connection once',async()=>{
  for(const state of ['idle','manual','again'])await pendingVisit(async x=>{
    await x.open()
    x.advance(80)
    const fields=['RemainingDuration','InUse','Active']
    const next=Promise.all(fields.map(k=>x.fetch(k)))
    x.advance(339)
    await x.lose()
    assert.ok(!x.io.opening && !x.v.pending)
    if(state==='manual')x.manual()
    if(state==='again')x.arm('stall','prepare')
    x.advance(180)
    if(state==='again'){
      await x.replacement()
      await x.lose()
    }
    const expected=state==='manual'?[30,1,1]:fields.map(()=>state==='idle'?0:x.failure)
    assert.deepEqual(await next,expected,state)
    assert.deepEqual(x.trace,state==='again'?['prepare','prepare']:['prepare','prepare','sample'])
    assert.equal(x.ch('StatusFault').value,state==='again'?1:0)
  })
})

test('overlapping Home reads keep separate deadlines on a pending connection loss',async()=>{
  // Two separate requests to the real HAP dispatcher, on one simulated
  // subscribed socket. The second arrives before the first reply.
  for(const [field,at,active] of [['Active',8600,true],['InUse',6169,false],['InUse',8750,true]]){
    await pendingVisit(async x=>{
      const read=()=>new Promise((resolve,reject)=>x.hap.handleGetCharacteristics(
        x.reader,{ids:[{aid:2,iid:x.ch(field).iid}]},
        (error,result)=>error?reject(error):resolve(result.characteristics[0])))
      x.io.release(x.io.child)
      x.arm('stall','prepare')
      let replies=0
      const first=read().then(row=>{replies++;return row})
      await defer();await defer()
      x.advance(at)
      const next=read().then(row=>{replies++;return row})
      await defer()
      assert.equal(replies,0)
      x.advance(8750-at)
      x.expireFirst()
      assert.equal((await first).status,x.failure)
      assert.equal(replies,1)
      assert.equal(x.v.snapshot(),null)
      assert.deepEqual(x.trace,['prepare'])
      x.advance(419)
      await x.lose()
      if(active)x.manual()
      x.advance(180)
      assert.equal((await next).value,Number(active))
      assert.deepEqual(x.trace,['prepare','prepare','sample'])
    })
  }
})

test('an overlap needs the same waiting subscriber and a real timeout before loss',async()=>{
  for(const why of ['socket','field','initial','leave','lost listener','third','superseded','alarm',
      'stale','veto','tap','ordinary','profile','revoke','pause','again','stop']){
    await pendingVisit(async x=>{
      x.io.release(x.io.child)
      x.arm('stall','prepare')
      if(why==='initial')x.leave()
      const first=x.fetch()
      await defer();await defer()
      const at=why==='stale'?6168:8600
      x.advance(at)
      if(why==='initial')x.listen()
      const next=x.fetch(why==='field'?'InUse':'Active',why==='socket'?x.client():undefined)
      if(why==='leave')x.leave()
      if(why==='lost listener'){
        x.ch('Active').emit('unsubscribe')
        x.ch('Active').emit('subscribe')
      }
      let third
      if(why==='third')third=x.fetch()
      x.advance(8750-at)
      if(why!=='alarm'){
        x.expireFirst()
        assert.equal(await first,x.failure,why)
      }
      if(why==='superseded')third=x.fetch()
      if(why==='veto')x.v.programVeto={until:x.v.clock()+5000}
      if(why==='tap')await assert.rejects(x.set(1))
      x.advance(419)
      await x.lose(why==='ordinary'?'connect-lost':why==='profile'?'att-denied':undefined)
      if(why==='revoke')x.revoke()
      if(why==='pause')third=x.fetch()
      if(why==='again')x.arm('stall','prepare')
      if(why==='stop')x.manual()
      const stop=why==='stop'?x.set(0):undefined
      x.advance(180)
      if(why==='again'){
        await x.replacement()
        await x.lose()
      }
      assert.equal(await first,x.failure,why)
      assert.equal(await next,x.failure,why)
      if(third)assert.equal(await third,x.failure,why)
      if(stop){
        await stop
        assert.deepEqual(x.trace,['prepare','prepare','sample','stop','sample'])
        assert.equal(x.v.snapshot()?.mode,'idle')
      }else{
        assert.deepEqual(x.trace,why==='again'?['prepare','prepare']:['prepare'],why)
        assert.equal(x.v.snapshot(),null,why)
      }
    })
  }
})

test('an old overlap cannot block a later eligible read of the other activity field',async()=>{
  await pendingVisit(async x=>{
    x.io.release(x.io.child)
    x.arm('stall','prepare')
    const original=Promise.all([x.fetch(),x.fetch('InUse')])
    await defer();await defer()
    x.advance(100)
    const early=x.fetch()
    x.advance(8650)
    x.expireFirst();x.expireFirst()
    assert.deepEqual(await original,[x.failure,x.failure])
    x.advance(80)
    const next=x.fetch('InUse')
    x.advance(339)
    await x.lose()
    x.advance(180)
    assert.equal(await next,0)
    assert.equal(await early,x.failure)
    assert.deepEqual(x.trace,['prepare','prepare','sample'])
  })
})

test('a later timeout cannot replace the pair or promote a third read',async()=>{
  for(const same of [false,true])await pendingVisit(async x=>{
    x.io.release(x.io.child)
    x.arm('stall','prepare')
    const first=x.fetch()
    await defer();await defer()
    x.advance(100)
    const other=x.fetch('Active',same?x.reader:x.client())
    x.advance(8500)
    const second=same?undefined:x.fetch()
    x.advance(150)
    x.expireFirst()
    assert.equal(await first,x.failure)
    x.advance(100)
    x.expireFirst()
    assert.equal(await other,x.failure)
    x.advance(50)
    const waiting=second??x.fetch()
    x.advance(269)
    await x.lose()
    x.advance(180)
    assert.equal(await waiting,same?x.failure:0)
    assert.deepEqual(x.trace,same?['prepare']:['prepare','prepare','sample'])
  })
})

test('an early overlap on one socket leaves the other socket its own timeout',async()=>{
  await pendingVisit(async x=>{
    x.io.release(x.io.child)
    x.arm('stall','prepare')
    const peer=x.client()
    const first=x.fetch()
    await defer();await defer()
    x.advance(100)
    const other=x.fetch('Active',peer)
    x.advance(4900)
    const early=x.fetch()
    x.advance(3750)
    x.expireFirst()
    assert.equal(await first,x.failure)
    x.advance(100)
    x.expireFirst()
    assert.equal(await other,x.failure)
    x.advance(150)
    const later=x.fetch('Active',peer)
    x.advance(169)
    await x.lose()
    x.manual()
    x.advance(180)
    assert.deepEqual(await Promise.all([early,later]),[1,1])
    assert.deepEqual(x.trace,['prepare','prepare','sample'])
  })
})

test('a timed-out visit cannot borrow another reader, a stale ticket or an expired budget',async()=>{
  for(const why of ['only','owner','countdown','first countdown','fault','first fault','startup','different',
      'unauthenticated','leave','wake','superseded','stale','late','tap','closed','ordinary','profile',
      'unsubscribe','veto','tap during pause','watch','hidden run']){
    await pendingVisit(async x=>{
      if(why==='owner')x.leave()
      await x.open(why==='first countdown'?'RemainingDuration':why==='first fault'?'StatusFault':'Active',why)
      x.advance(80)
      if(why==='owner')x.listen()
      if(why==='unauthenticated')x.revoke()
      const next=why==='only'?undefined:x.fetch(why==='countdown'?'RemainingDuration':why==='fault'?'StatusFault':'Active',
        why==='different'?x.client():undefined)
      if(why==='leave')x.leave()
      const other=why==='superseded'?x.fetch():undefined
      if(why==='tap')await assert.rejects(x.set(1))
      x.advance(why==='stale'?3001:why==='late'?3000:339)
      await x.lose(why==='ordinary'?'connect-lost':why==='profile'?'att-denied':undefined)
      if(why==='wake')x.revoke()
      if(why==='unsubscribe'){
        x.ch('Active').emit('unsubscribe')
        x.ch('Active').emit('subscribe')
      }
      if(why==='veto')x.v.programVeto={until:x.v.clock()+5000}
      if(why==='tap during pause')await assert.rejects(x.set(1))
      if(why==='closed')x.v.close()
      x.advance(why==='late'?301:180)
      if(next)assert.equal(await next,why==='fault'?1:x.failure,why)
      else await new Promise(resolve=>setTimeout(resolve,250))
      if(other)assert.equal(await other,x.failure)
      assert.deepEqual(x.trace,['prepare'],why)
      assert.equal(x.v.snapshot(),null)
    })
  }
})

test('Stop takes priority during the second request connection pause',async()=>{
  await pendingVisit(async x=>{
    x.manual()
    await x.open('InUse')
    x.advance(80)
    const read=x.fetch('InUse')
    x.advance(339)
    await x.lose()
    const stop=x.set(0)
    await defer()
    assert.equal(x.trace[1],'prepare')
    await stop
    x.advance(180)
    assert.equal(await read,x.failure)
    assert.deepEqual(x.trace,['prepare','prepare','sample','stop','sample'])
    assert.equal(x.v.snapshot()?.mode,'idle')
  })
})

test('a second read checks both request ages and the elapsed pause before replacing the worker',async()=>{
  for(const [gap,loss,wake,ok] of [
    [1000,3000,300,true],[1001,3000,300,false],[999,3001,299,false],[80,340,301,false]
  ])await pendingVisit(async x=>{
    await x.open()
    x.advance(gap)
    const read=x.fetch()
    x.advance(loss)
    await x.lose()
    x.advance(wake)
    assert.equal(await read,ok?0:x.failure)
    assert.deepEqual(x.trace,ok?['prepare','prepare','sample']:['prepare'])
  })
})

test('the second GET keeps its own deadline through a replacement and fresh sample',async()=>{
  for(const at of [8749,8750])await pendingVisit(async x=>{
    await x.open()
    x.advance(80)
    const read=x.fetch()
    x.advance(339)
    await x.lose()
    x.arm('stall','prepare')
    x.advance(180)
    await x.replacement()
    x.arm('stall')
    x.advance(at-339-180-1450)
    x.io.child.stdout.write('{"ready":true}\n')
    await defer();await defer()
    assert.equal(x.v.snapshot(),null)
    x.advance(1450)
    x.io.child.stdout.write('{"mode":"manual","seconds":58,"sampleMs":1400}\n')
    assert.equal(await read,at===8750?x.failure:1)
    assert.equal(x.v.snapshot()?.seconds,58)
    assert.deepEqual(x.trace,['prepare','prepare','sample'])
  })
})

test('Stop during the second connection uses one fresh preflight and one command',async()=>{
  await pendingVisit(async x=>{
    x.manual()
    await x.open()
    x.advance(80)
    const read=x.fetch()
    x.advance(339)
    await x.lose()
    x.arm('stall','prepare')
    x.advance(180)
    await x.replacement()
    const stop=x.set(0)
    await defer()
    assert.equal(x.v.pending?.kind,'stop')
    await assert.rejects(x.set(1))
    x.advance(250)
    x.io.child.stdout.write('{"ready":true}\n')
    await stop
    assert.equal(await read,0)
    assert.equal(x.v.snapshot()?.mode,'idle')
    assert.deepEqual(x.trace,['prepare','prepare','sample','stop','sample'])
  })
})

test('Stop behind a replacement sample still requires its own read on that worker',async()=>{
  for(const lost of [false,true])await pendingVisit(async x=>{
    await x.open()
    x.advance(80)
    const read=x.fetch()
    x.advance(339)
    await x.lose()
    x.arm('stall','sample')
    x.advance(180)
    const end=performance.now()+2000
    while(x.trace.length<3 && performance.now()<end)await new Promise(resolve=>setTimeout(resolve,10))
    assert.deepEqual(x.trace,['prepare','prepare','sample'])
    const worker=x.io.child
    x.manual()
    const stop=Promise.allSettled([x.set(0),x.set(0)])
    await defer()
    assert.ok(x.v.stopWaiting)
    assert.equal(x.io.child,worker)
    await assert.rejects(x.set(1))
    assert.deepEqual(x.trace,['prepare','prepare','sample'])
    x.advance(4700)
    if(lost)worker.emit('close',0)
    else worker.stdout.write('{"mode":"manual","seconds":26,"sampleMs":4670}\n')
    assert.equal(await read,lost?x.failure:1)
    for(const result of await stop)assert.equal(result.status,lost?'rejected':'fulfilled')
    const actions=lost?[]:['sample','stop','sample']
    assert.deepEqual(x.trace,['prepare','prepare','sample',...actions])
    assert.equal(x.v.snapshot()?.mode,lost?undefined:'idle')
    if(!lost)assert.equal(x.ch('Active').value,0)
  })
})

test('a failed pending connect never authorizes another tap or bypasses a refusal',async()=>{
  for(const why of ['startup','fault','ambiguous','duplicate','sample','again','tap','close','start-first','stop-first','stop-during','late-stop','late-again']){
    await visitWorker(async({io,get,set,v,trace,failure,arm,advance,manual,ch})=>{
      const stopDuring=why==='stop-during'||why==='late-stop'
      const again=why==='again'||why==='late-again'
      if(why.startsWith('late-'))ch('InUse').emit('subscribe')
      io.release(io.child)
      arm('stall',why==='sample'?'sample':'prepare')
      const warm=why==='startup'?assert.rejects(io.warm()):undefined
      const tap=why==='start-first'?assert.rejects(set(1)):why==='stop-first'?assert.rejects(set(0)):undefined
      const reading=get(why==='fault'?'StatusFault':'Active')
      await defer();await defer();await defer()
      assert.deepEqual(trace,why==='sample'?['prepare','sample']:['prepare'])
      advance(why.startsWith('late-')?3600:2000)
      const report='{"error":"pending-connect-lost"}\n'
      io.child.stdout.write(why==='ambiguous'?'{"error":"pending-connect-lost","ready":false}\n':
        why==='duplicate'?'{"error":"att-denied","error":"pending-connect-lost"}\n':report)
      await defer()
      assert.equal(io.child,undefined)
      if(why==='tap')await assert.rejects(set(1))
      if(why==='close')v.close()
      if(again){
        arm('stall','prepare')
        const end=performance.now()+1800
        while(!io.child && performance.now()<end)await new Promise(resolve=>setTimeout(resolve,10))
        assert.ok(io.child)
        io.child.stdout.write(report)
      }
      if(stopDuring){
        manual()
        await set(0)
        assert.equal(v.snapshot()?.mode,'idle')
      }
      await Promise.all([tap,warm])
      assert.equal(await reading,why==='fault'?1:failure,why)
      await defer()
      assert.deepEqual(trace,stopDuring?['prepare','prepare','sample','stop','sample']:
        again?['prepare','prepare']:why==='sample'?['prepare','sample']:['prepare'],why)
    },true)
  }
})
test('an activity reader joining a fault query before connection loss gets one shared attempt',async()=>{
  for(const scenario of ['Active','InUse','RemainingDuration','alone','start','again','refusal','startup']){
    await visitWorker(async({io,trace,get,arm,set,failure,manual})=>{
      io.release(io.child)
      arm('stall','prepare')
      if(scenario==='RemainingDuration')manual()
      const opening=scenario==='startup'?io.warm().catch(()=>{}):undefined
      const fault=get('StatusFault')
      await defer()
      await defer()
      assert.deepEqual(trace,['prepare'])
      const field=scenario==='RemainingDuration'||scenario==='InUse'?scenario:'Active'
      const activity=scenario==='alone'?undefined:get(field)
      if(scenario==='start')await assert.rejects(set(1))
      if(scenario==='again')arm('unconnected','prepare')
      io.child.stdout.write(JSON.stringify({error:scenario==='refusal'?'att-denied':'connect-lost'})+'\n')
      await opening
      const result=await Promise.all([fault,activity])
      const ok=scenario===field
      assert.deepEqual(result,ok?[0,field==='RemainingDuration'?30:0]:
        [1,scenario==='alone'?undefined:failure],scenario)
      await defer()
      assert.deepEqual(trace,ok?['prepare','prepare','sample']:
        scenario==='again'?['prepare','prepare']:['prepare'],scenario)
    })
  }
})
test('Stop during a cold reconnect delay keeps its own confirmed result and preflight',async()=>{
  for(const running of [false,true]){
    await visitWorker(async({io,get,set,v,arm,manual,trace,failure,ch})=>{
      io.release(io.child)
      if(running)manual()
      arm('unconnected','prepare')
      const reading=Promise.all([get('InUse'),get('StatusFault')])
      await defer()
      assert.equal(io.child,undefined)
      const stop=set(0)
      // The old opening is waiting to retry. This batch belongs only to
      // Stop. Both orders must see the result of its independent worker.
      const during=Promise.all((running?['StatusFault','Active']:['Active','StatusFault']).map(get))
      await stop
      assert.equal(v.snapshot()?.mode,'idle')
      const next=Promise.all([get('Active'),get('StatusFault')])
      assert.deepEqual(await reading,[failure,1])
      assert.deepEqual(await during,[0,0])
      assert.deepEqual(await next,[0,0])
      await defer()
      assert.equal(ch('StatusFault').value,0)
      assert.equal(ch('InUse').statusCode,0)
      assert.deepEqual(trace,running?['prepare','prepare','sample','stop','sample']:['prepare','prepare','sample'])
    })
  }
})
test('a fast reconnect updates Home without waiting for the next GET or sending a command',async()=>{
  await visitWorker(async({io,v,get,trace,manual})=>{
    assert.equal((await v.read()).mode,'idle')
    assert.equal(io.sampledWorker,true)
    io.release(io.child)
    assert.equal(io.sampledWorker,false)
    manual()
    // Home sees the recent display value while the new worker starts.
    assert.equal(await get('Active'),0)
    for(let i=0;i<16 && !v.snapshot()?.active;i++)await defer()
    assert.equal(v.snapshot()?.mode,'manual')
    assert.equal(io.sampledWorker,true)
    assert.equal(await get('Active'),1)
    assert.deepEqual(trace,['sample','prepare','sample'])
  })
})
test('an exited idle worker can recover on close without writing to its dead pipe',async()=>{
  for(const ending of ['clean','stderr','partial','complete','error','signal','crash']){
    await visitWorker(async({io,trace,get,failure})=>{
      const child=io.child
      child.exitCode=ending==='signal'?null:ending==='crash'?1:0
      child.signalCode=ending==='signal'?'SIGTERM':null
      const result=get('Active')
      await defer()
      assert.deepEqual(trace,[],ending)
      if(ending==='stderr')child.stderr.write('unexpected')
      if(ending==='partial')child.stdout.write('{"mode"')
      if(ending==='complete')child.stdout.write('{"mode":"idle","seconds":0}\n')
      if(ending==='error')child.emit('error',Error('stream'))
      child.emit('close',child.exitCode,child.signalCode)
      const clean=ending==='clean'
      assert.equal(await result,clean?0:failure,ending)
      assert.deepEqual(trace,clean?['prepare','sample']:[],ending)
    })
  }
})
test('a closing worker cannot hand over a Start or Stop',async()=>{
  for(const value of [1,0]) {
    await visitWorker(async({io,trace,set})=>{
      const child=io.child
      child.exitCode=0
      child.signalCode=null
      await assert.rejects(set(value))
      child.emit('close',0,null)
      await defer()
      assert.deepEqual(trace,[])
    })
  }
})
test('a clean close racing a warm status GET recovers on the first visit in both orders',async()=>{
  for(const order of [['Active','StatusFault'],['StatusFault','Active']]){
    await visitWorker(async({trace,arm,get})=>{
      arm('clean')
      const a=get(order[0])
      await defer()
      const b=get(order[1])
      assert.deepEqual(await Promise.all([a,b]),[0,0],order.join('/'))
      assert.deepEqual(await Promise.all(['Active','InUse','RemainingDuration','StatusFault'].map(get)),[0,0,0,0])
      assert.deepEqual(trace,['sample','prepare','sample'])
    })
  }
})
test('a replacement that is ready one millisecond earlier cannot lose the same valid reading',async()=>{
  // 1,200 ms for the lost read and 180 ms backoff. A worker ready at
  // 6,300 or 6,301 ms can return the same status at 8,600 ms. Do not
  // abort it at 8,500 ms while Home still has 150 ms to receive it.
  for(const [discovery,sample] of [[4920,2300],[4921,2299],[5700,1500],[1820,5299],[1821,5299]]){
    let now=1000,handoffs=0
    const {io,v,calls,release}=mock({cold:true,time:{now:()=>now}})
    io.homeSession=true
    try{
      const startup=io.warm()
      release()
      await startup
      assert.equal((await v.read()).mode,'idle')
      const worker=io.child,refresh=v.watcher._onTimeout
      clearTimeout(v.watcher)
      now+=9500
      const began=now
      worker.reply=()=>{
        now+=1200
        worker.stdout.write('{"error":"link-transient"}\n')
      }
      refresh()
      const request=v.readForHome(()=>{
        handoffs++
        return io.withReadyWorker(()=>v.read())
      })
      const limit=performance.now()+2000
      while(io.ready&&performance.now()<limit)await defer()
      assert.equal(io.ready,false)
      now+=180
      while(!io.opening&&performance.now()<limit)await new Promise(r=>setTimeout(r,5))
      assert.ok(io.opening)
      now+=discovery
      const replacement=io.child
      const send=replacement.reply
      replacement.reply=x=>x.mode==='idle'?send({...x,sampleMs:sample}):send(x)
      intervene(replacement,reply=>reply.mode==='idle',()=>{now+=sample})
      release()
      assert.equal((await request).mode,'idle')
      assert.equal(io.child,replacement)
      assert.equal(now-began,1200+180+discovery+sample)
      assert.equal(handoffs,Number(discovery>1820))
      assert.deepEqual(calls.map(op=>op.action),['sample','sample','sample'])
    }finally{v.close()}
  }
})
test('Stop before the replacement status request gets a fresh idle preflight without a second sample',async()=>{
  let now=500
  const {io,v,calls,release}=mock({cold:true,time:{now:()=>now}})
  io.homeSession=true
  try{
    const start=io.warm()
    release()
    await start
    io.child.reply=()=>io.child.stdout.write('{"error":"link-transient"}\n')
    const read=v.readForHome(()=>assert.fail('Cannot transfer a queued Stop'))
    const limit=performance.now()+2000
    while(!io.opening&&performance.now()<limit)await new Promise(r=>setTimeout(r,5))
    assert.ok(io.opening)
    now+=500
    const stop=v.setActive(0)
    assert.equal(v.setActive(0),stop)
    now+=4500
    release()
    assert.deepEqual((await Promise.all([read,stop])).map(x=>x.mode),['idle','idle'])
    assert.deepEqual(calls.map(x=>x.action),['sample','sample'])
  }finally{v.close()}
})
test('Stop during replacement discovery uses the first post-tap manual sample and verifies idle',async()=>{
  let now=1000
  const {io,v,calls,release}=mock({cold:true,active:true,time:{now:()=>now}})
  io.homeSession=true
  try{
    const start=io.warm()
    release()
    await start
    io.child.reply=()=>io.child.stdout.write('{"error":"link-transient"}\n')
    const read=v.readForHome(()=>assert.fail('Cannot transfer a queued Stop'))
    const end=performance.now()+2000
    while(!io.opening&&performance.now()<end)await new Promise(r=>setTimeout(r,5))
    assert.ok(io.opening)
    const worker=io.child,deliver=worker.reply
    const signal=v.pending.controller.signal
    now+=300
    const tapped=now
    assert.deepEqual(calls.map(x=>x.action),['sample'])
    const stop=v.setActive(0)
    assert.equal(v.setActive(0),stop)
    const display=v.readForHome()
    await assert.rejects(v.setActive(1),/busy/)
    let n=0
    worker.reply=msg=>{
      if(msg.mode){
        const cost=++n===1?4700:2250
        now+=cost
        deliver({...msg,sampleMs:cost-5})
      }else{
        if(msg.ack)now+=600
        deliver(msg)
      }
    }
    now+=200
    release()
    const results=await Promise.all([read,stop,display])
    assert.equal(now-tapped,7750)
    assert.deepEqual(results.map(x=>x.mode),['idle','idle','idle'])
    assert.deepEqual(calls.map(x=>x.action),['sample','sample','stop','sample'])
    assert.ok(io.ownsSample(signal))
    assert.equal(io.child,worker)
    assert.equal(v.snapshot()?.mode,'idle')
  }finally{v.close()}
})
async function stopAtReplacement(x){
  x.arm('generic')
  const display=x.get('Active')
  for(let n=0;n<12&&x.io.ready;n++)await defer()
  assert.deepEqual(x.trace,['sample'])
  assert.equal(x.io.ready,false)
  x.arm('stall','prepare')
  const limit=performance.now()+2000
  while(!x.io.opening&&performance.now()<limit)await new Promise(r=>setTimeout(r,5))
  assert.deepEqual(x.trace,['sample','prepare'])
  const worker=x.io.child,signal=x.v.pending.controller.signal
  assert.equal(x.io.awaitingFirstSample(signal),true)
  assert.equal(x.io.awaitingFirstSample(new AbortController().signal),false)
  const stops=Promise.allSettled([x.set(0),x.set(0)])
  await defer()
  assert.equal(x.v.pending.kind,'stop')
  assert.equal(x.v.pending.controller.signal,signal)
  assert.equal(x.v.pending.canJoin,false)
  await assert.rejects(x.set(1))
  return {worker,display,stops,signal}
}
test('a Stop on the opening worker never moves to another link or repeats a failed check',async()=>{
  for(const phase of ['profile','shutdown','expired','late','late-loss','refused','scheduled','lost','ack','readback','unconfirmed','ok']){
    await visitWorker(async x=>{
      const {worker,display,stops,signal}=await stopAtReplacement(x)
      const ready=()=>worker.stdout.write('{"ready":true}\n')
      x.manual()
      if (phase==='profile') retire(worker)
      else if (phase==='shutdown') x.v.close()
      else if (phase==='expired') {
        x.v.pending.controller.abort()
        retire(worker)
      } else {
        if (phase.startsWith('late')) x.advance(6301)
        if (phase==='late-loss') {
          const change=x.v.onChange
          x.v.onChange=value=>{
            if (!value && x.io.child===worker) retire(worker)
            change(value)
          }
        }
        if (phase==='ack'||phase==='readback') x.v.localVeto=x.v.clock()+61000
        if (phase==='refused') x.arm('refused')
        if (phase==='lost') x.arm('clean')
        if (phase==='ack') x.arm('error','stop')
        if (phase==='readback') x.arm('clean','sample',1)
        if (phase==='scheduled') x.arm('stall')
        if (phase==='unconfirmed') x.arm('stall','sample',1)
        ready()
        if (phase==='scheduled' || phase==='unconfirmed'){
          for(let i=0;i<8;i++)await defer()
          assert.equal(x.io.awaitingFirstSample(signal),false)
          worker.stdout.write(phase==='scheduled'?
            '{"mode":"program","seconds":50}\n':'{"mode":"manual","seconds":29}\n')
        }
      }
      const results=await stops
      const ok=phase==='ok'||phase==='late'
      assert.deepEqual(results.map(r=>r.status),Array(2).fill(ok?'fulfilled':'rejected'),phase)
      assert.equal(await display,phase==='ok'?0:x.failure,phase)
      assert.equal(x.io.awaitingFirstSample(signal),false)
      assert.equal(x.v.snapshot()?.mode,ok?'idle':undefined,phase)
      if (phase==='ack'||phase==='readback') {
        assert.ok(x.v.manualVeto>x.v.clock())
        assert.ok(x.v.localVeto>x.v.clock())
      }
      const after=['profile','shutdown','expired','late-loss'].includes(phase)?[]:
        ['refused','scheduled','lost'].includes(phase)?['sample']:
        phase==='ack'?['sample','stop']:['sample','stop','sample']
      assert.deepEqual(x.trace,['sample','prepare',...after],phase)
    },true)
  }
})
test('a late replacement profile cannot renew the Stop budget or dispatch after it expires',async()=>{
  for(const [delay,success,stall] of [[500,true],[500,false,true],[501,false],[1550,false]]){
    let now=0
    const {io,v,calls,release}=mock({cold:true,active:true,time:{now:()=>now}})
    io.homeSession=true
    try{
      const warm=io.warm()
      release()
      await warm
      io.child.reply=()=>io.child.stdout.write('{"error":"link-transient"}\n')
      const display=assert.rejects(v.readForHome(()=>assert.fail('No handoff')))
      const end=performance.now()+2000
      while(!io.opening&&performance.now()<end)await new Promise(r=>setTimeout(r,5))
      assert.ok(io.opening)
      now=500
      const stop=v.setActive(0)
      const result=Promise.allSettled([stop])
      now=8499
      if(stall){
        const snapshot=v.snapshot.bind(v)
        let checks=0
        v.snapshot=()=>{
          const sample=snapshot()
          if(sample?.mode==='manual'&&++checks===2) now+=1
          return sample
        }
      }
      const worker=io.child,send=worker.reply
      worker.reply=reply=>{
        if(reply.mode==='manual'){
          now+=delay
          assert.equal(v.setActive(0),stop)
          return send({...reply,sampleMs:delay})
        }
        send(reply)
      }
      release()
      await display
      const [outcome]=await result
      assert.deepEqual(calls.map(c=>c.action),['sample','sample',...(success?['stop','sample']:[])])
      if(success) assert.equal(outcome.value.mode,'idle')
      else assert.equal(outcome.reason.beforeDispatch,'stop')
    }finally{v.close()}
  }
})
test('a stalled replacement Stop aborts on the original preflight clock or the first tap clock',async()=>{
  // Only the valve sees these timers. Leave the transport and runner alone.
  for(const phase of ['preflight','ack','readback']){
    let now=0
    const timers=new Set()
    const schedule=(fn,ms)=>{
      const timer={fn,due:now+ms}
      timers.add(timer)
      return timer
    }
    const next=()=>{
      assert.equal(timers.size,1,phase)
      const timer=[...timers][0]
      timers.delete(timer)
      now=timer.due
      timer.fn()
    }
    const path=require.resolve('../valve'),mod={exports:{}}
    compileFunction(fs.readFileSync(path,'utf8'),['module','setTimeout','clearTimeout'],{filename:path})(
      mod,schedule,t=>timers.delete(t))
    const time={now:()=>now}
    const {io,calls,release}=mock({cold:true,active:true,time})
    io.homeSession=true
    const v=new mod.exports.Valve(io,60,()=>{},time.now,io.limit)
    try{
      const warm=io.warm()
      release()
      await warm
      io.child.reply=()=>io.child.stdout.write('{"error":"link-transient"}\n')
      const read=v.readForHome(()=>assert.fail('No display handoff'))
      for(let i=0;i<8&&timers.size!==2;i++)await defer()
      assert.deepEqual([...timers].map(t=>t.due),[8500,180])
      const backoff=[...timers].find(t=>t.due===180)
      timers.delete(backoff)
      now=180
      backoff.fn()
      await defer()
      assert.ok(io.opening)
      now=2100
      const stop=v.setActive(0)
      const signal=v.pending.controller.signal
      const result=Promise.allSettled([read,stop])
      const send=io.child.reply
      io.child.reply=reply=>{
        if (reply.mode==='manual' && phase!=='preflight') {
          now+=3000
          send({...reply,sampleMs:3000})
        } else if (reply.ready || (reply.ack && phase==='readback')) send(reply)
      }
      release()
      for(let n=0;n<10;n++)await defer()
      assert.deepEqual(calls.map(c=>c.action),['sample','sample',
        ...(phase==='preflight'?[]:['stop']),...(phase==='readback'?['sample']:[])])
      assert.equal(signal.aborted,false)
      now+=1000
      assert.equal(v.setActive(0),stop)
      next()
      assert.equal(now,phase==='preflight'?8500:10600)
      assert.equal(signal.aborted,true)
      assert.deepEqual((await result).map(r=>r.status),['rejected','rejected'])
      assert.equal(timers.size,0)
      assert.equal(v.snapshot(),null)
    }finally{v.close()}
  }
})
test('the first Stop tap bounds confirmation while its preflight keeps the original read deadline',async()=>{
  for(const [preflight,ack,verification,expected] of [
    [1550,740,1450,'idle'],    // Previous read would expire before the acknowledgement.
    [1550,600,1450,'idle'],    // Previous read would expire during verification.
    [1550,600,4549,'idle'],    // 8,499 ms from the tap.
    [1550,600,4550,'expired'], // A duplicate tap must not renew this deadline.
    [2220,0,0,'unsent']        // 8,500 ms from the original read.
  ]){
    let now=0
    const {io,v,calls,release}=mock({cold:true,active:true,time:{now:()=>now}})
    io.homeSession=true
    try{
      const start=io.warm()
      release()
      await start
      io.child.reply=()=>{
        now+=1200
        io.child.stdout.write('{"error":"link-transient"}\n')
      }
      const read=v.readForHome(()=>assert.fail('Never transfer a Stop'))
      const limit=performance.now()+2000
      while(!io.opening&&performance.now()<limit)await new Promise(r=>setTimeout(r,5))
      assert.ok(io.opening)
      now+=180+3100
      const stop=v.setActive(0)
      const worker=io.child,deliver=worker.reply
      let duplicate
      worker.reply=reply=>{
        const ms=reply.mode==='manual'?preflight:reply.mode==='idle'?verification:reply.ack?ack:0
        now+=ms
        if(reply.ack)duplicate=v.setActive(0)
        deliver(reply.mode?{...reply,sampleMs:ms}:reply)
      }
      now+=1800
      release()
      const replies=await Promise.allSettled([read,stop])
      assert.deepEqual(calls.map(x=>x.action),expected==='unsent'?
        ['sample','sample']:['sample','sample','stop','sample'])
      if(expected!=='unsent')assert.equal(stop,duplicate)
      assert.deepEqual(replies.map(r=>r.status),Array(2).fill(expected==='idle'?'fulfilled':'rejected'))
      assert.equal(v.snapshot()?.mode,expected==='idle'?'idle':undefined)
    }finally{v.close()}
  }
})
test('an opening that ended immediately before Stop cannot move the pending tap to a third worker',async()=>{
  const {io,v,calls,release}=mock({cold:true,active:true})
  io.homeSession=true
  try{
    const start=io.warm()
    release()
    await start
    io.child.reply=()=>io.child.stdout.write('{"error":"link-transient"}\n')
    const read=v.readForHome(()=>assert.fail('No display handoff'))
    const end=performance.now()+2000
    while(!io.opening&&performance.now()<end)await new Promise(r=>setTimeout(r,5))
    assert.ok(io.opening)
    retire(io.child)
    const result=Promise.allSettled([read,v.setActive(0)])
    await defer()
    if(io.child)release()
    assert.deepEqual((await result).map(r=>r.status),['rejected','rejected'])
    assert.equal(io.child,undefined)
    assert.deepEqual(calls.map(x=>x.action),['sample'])
  }finally{v.close()}
})
test('only a replacement display read reserves the full sample budget',async()=>{
  for(const [home,remaining,elapsed,ok,queued=false] of [
    [true,8000,2700,true],[true,8000,2701,false],
    [true,8000,5800,true,true],[true,8000,5801,false,true],
    [true,undefined,6300,true],[true,undefined,6301,false],
    [false,undefined,6301,true]
  ]){
    let now=500
    const {io,v,calls,release}=mock({cold:true,time:{now:()=>now}})
    io.homeSession=home
    try{
      let canTransfer=true
      const reading=io.sample(new AbortController().signal,remaining,remaining && (()=>canTransfer))
      now+=elapsed
      if(queued)canTransfer=false
      release()
      if(ok)assert.equal((await reading).mode,'idle')
      else await assert.rejects(reading,/Late profile/)
      assert.equal(io.ready,true)
      assert.deepEqual(calls.map(op=>op.action),ok?['sample']:[])
    }finally{v.close()}
  }
})
test('a cold display can use first status after an unsent late Stop, without rescuing the tap',async()=>{
  const fields=['Active','InUse','RemainingDuration','StatusFault']
  for(const at of [6300,6301,7286,7287]){
    for(const first of [true,false])for(const running of (at===6300?[false]:[false,true])){
      await visitWorker(async({io,arm,get,set,trace,v,advance,failure})=>{
        io.release(io.child)
        arm('stall','prepare')
        const order=first?[...fields].reverse():fields
        const reads=Promise.all(order.map(get))
        const stop=set(0).then(()=>0,e=>e)
        await defer()
        assert.equal(v.pending.kind,'stop')
        arm('stall')
        advance(at)
        const child=io.child
        child.stdout.write('{"ready":true}\n')
        await defer()
        await defer()
        if(at>6300)assert.equal(await stop,failure)
        assert.deepEqual(trace,['prepare','sample'])
        assert.equal(io.child,child)
        await assert.rejects(set(1))
        advance(1463)
        child.stdout.write(JSON.stringify({mode:running?'manual':'idle',seconds:running?42:0,sampleMs:1463})+'\n')
        assert.equal(await stop,at>6300?failure:0)
        const want=at>=7287?[failure,failure,failure,1]:running?[1,1,42,0]:[0,0,0,0]
        assert.deepEqual(await reads,first?want.reverse():want,JSON.stringify({at,first,running}))
        await defer()
        assert.deepEqual(trace,['prepare','sample'])
        assert.equal(v.snapshot()?.mode,running?'manual':'idle')
      },true)
    }
  }
})
test('a cold Stop before the GET keeps its failure while Home joins the original first reading',async()=>{
  const fields=['Active','InUse','RemainingDuration','StatusFault']
  for(const first of [true,false])for(const delay of [0,250])for(const running of [false,true]){
    await visitWorker(async({io,arm,get,set,trace,warnings,v,advance,failure})=>{
      io.release(io.child)
      arm('stall','prepare')
      const stop=assert.rejects(set(0),e=>e===failure)
      if(delay){await defer();advance(delay)}
      const order=first?[...fields].reverse():fields
      const reads=Promise.all(order.map(get))
      await defer();await defer()
      const child=io.child
      arm('stall')
      advance(6301-delay)
      child.stdout.write('{"ready":true}\n')
      await stop
      await defer();await defer()
      assert.equal(io.child,child)
      assert.deepEqual(trace,['prepare','sample'])
      assert.equal(v.pending.canJoin,false)
      advance(1463)
      child.stdout.write(JSON.stringify({mode:running?'manual':'idle',seconds:running?42:0,sampleMs:1463})+'\n')
      const wanted=running?[1,1,42,0]:[0,0,0,0]
      assert.deepEqual(await reads,first?wanted.reverse():wanted)
      await defer()
      assert.deepEqual(trace,['prepare','sample'])
      assert.equal(warnings.length,1)
      assert.match(warnings[0],/before Stop/)
    },true)
  }
})
test('a late unsent Stop confirms slow verified idle once per activity field from the earliest GET',async()=>{
  const all=['Active','InUse','RemainingDuration','StatusFault']
  for(const wait of [2999,3000,7764])for(const fields of [['StatusFault'],all]){
    for(const stopFirst of wait===7764?[false,true]:[true]){
      await visitWorker(async({io,ch,arm,get,set,trace,advance,failure})=>{
        io.release(io.child)
        const events=[]
        for(const key of ['InUse','Active'])ch(key).on('change',change=>{
          if(change.reason==='event')events.push([key,change.oldValue,change.newValue])
        })
        arm('stall','prepare')
        const read=()=>Promise.all(fields.map(get))
        let reads=stopFirst?null:read()
        const stop=assert.rejects(set(0),e=>e===failure)
        const delay=7764-wait
        if(delay){await defer();advance(delay)}
        if(stopFirst)reads=read()
        await defer();await defer()
        advance(250)
        const later=delay && get('StatusFault')
        const child=io.child
        arm('stall')
        advance(6301-delay-250)
        child.stdout.write('{"ready":true}\n')
        await stop
        await defer();await defer()
        assert.deepEqual(events,[])
        advance(1463)
        child.stdout.write('{"mode":"idle","seconds":0,"sampleMs":1463}\n')
        assert.deepEqual(await reads,fields.map(()=>0))
        if(later)assert.equal(await later,0)
        await defer()
        assert.deepEqual(events,wait<3000?[]:[['InUse',0,0],['Active',0,0]],
          JSON.stringify({wait,fields,stopFirst}))
        assert.deepEqual(trace,['prepare','sample'])
      },true)
    }
  }
})
test('aborting Stop before discovery ends its waiting GETs even if the worker later reports idle',async()=>{
  await visitWorker(async({io,v,arm,get,set,trace,warnings,advance,failure})=>{
    io.release(io.child)
    arm('stall','prepare')
    const stop=assert.rejects(set(0),e=>e===failure)
    const {controller}=v.pending
    await defer();await defer()
    const child=io.child
    advance(2000)
    const reads=Promise.all(['Active','InUse','RemainingDuration','StatusFault'].map(get))
    await defer()
    assert.equal(v.limit,8500)
    advance(6500)
    controller.abort() // Fire the operation timer on the virtual clock.
    await stop
    assert.deepEqual(await reads,[failure,failure,failure,1])
    assert.equal(v.snapshot(),null)
    assert.deepEqual(trace,['prepare'])
    // The independent ready callback can still refresh status, even
    // within the GET budget. It cannot rescue the aborted operation.
    advance(100)
    arm('stall')
    child.stdout.write('{"ready":true}\n')
    await defer();await defer();await defer()
    assert.equal(v.snapshot(),null)
    assert.equal(io.child,child)
    advance(1463)
    child.stdout.write('{"mode":"idle","seconds":0,"sampleMs":1463}\n')
    await defer()
    assert.equal(v.snapshot()?.mode,'idle')
    assert.deepEqual(trace,['prepare','sample'])
    assert.equal(warnings.length,1)
    assert.match(warnings[0],/before Stop/)
  },true)
})
test('a cold Stop before the GET leaves each display deadline independent',async()=>{
  for(const at of [7286,7287])await visitWorker(async({io,arm,get,set,trace,warnings,advance,failure})=>{
    io.release(io.child)
    arm('stall','prepare')
    const stop=assert.rejects(set(0),e=>e===failure)
    const early=Promise.all([get('StatusFault'),get('RemainingDuration')])
    await defer();await defer()
    advance(250)
    const later=Promise.all([get('Active'),get('StatusFault')])
    await defer()
    advance(at-250)
    arm('stall')
    const child=io.child
    child.stdout.write('{"ready":true}\n')
    await stop
    await defer();await defer()
    const refused=assert.rejects(set(1))
    advance(1463)
    child.stdout.write('{"mode":"manual","seconds":42,"sampleMs":1463}\n')
    await refused
    assert.deepEqual(await early,at===7286?[0,42]:[1,failure])
    assert.deepEqual(await later,[1,0])
    await defer()
    assert.deepEqual(trace,['prepare','sample'])
    assert.equal(warnings.length,1)
    assert.match(warnings[0],/before Stop/)
  },true)
})
test('a cold display cannot inherit a replacement worker or retry a failed Stop exchange',async()=>{
  for(const stopFirst of [false,true])for(const why of ['replaced','shutdown','stale','bad','ack','refused','lost']){
    await visitWorker(async({io,arm,get,set,trace,v,advance,failure,manual})=>{
      io.release(io.child)
      arm('stall','prepare')
      const read=()=>Promise.all(['Active','InUse','RemainingDuration','StatusFault'].map(get))
      let reads=stopFirst?null:read()
      const stopped=assert.rejects(set(0),e=>e===failure)
      if(stopFirst)reads=read()
      await defer();await defer()
      const child=io.child
      if(why==='ack'){
        manual()
        arm('refused','stop')
      }else if(why==='refused')arm('refused')
      else if(why!=='lost'){
        if(why==='shutdown'||why==='replaced'){
          const changed=v.onChange
          v.onChange=value=>{
            changed(value)
            if(v.pending?.kind!=='stop'||value)return
            if(why==='shutdown')return v.close()
            io.release(child)
            arm('stall','prepare')
            io.warm().catch(()=>{})
          }
        }else arm(why==='bad'?'bad':'stall')
        advance(6301)
      }
      child.stdout.write(why==='lost'?'{"error":"connect-lost"}\n':'{"ready":true}\n')
      await stopped
      if(why==='stale'){
        await defer()
        advance(3000)
        child.stdout.write('{"mode":"idle","seconds":0,"sampleMs":0}\n')
      }
      assert.deepEqual(await reads,[failure,failure,failure,1],why)
      await defer()
      const expected={replaced:['prepare','prepare'],shutdown:['prepare'],lost:['prepare'],ack:['prepare','sample','stop']}
      assert.deepEqual(trace,expected[why]||['prepare','sample'],why)
      assert.equal(v.snapshot(),null)
    },true)
  }
})
test('a newer read or Stop cannot become the failed Stop display handoff',async()=>{
  for(const control of [false,true])await visitWorker(async({io,arm,get,set,trace,v,advance,failure,manual})=>{
    io.release(io.child)
    arm('stall','prepare')
    const stopped=assert.rejects(set(0),e=>e===failure)
    // Supersede the failed preflight before its waiting GETs can resume.
    const newer=v.pending.result.catch(()=>control?set(0):v.read())
    const reads=Promise.all([get('Active'),get('StatusFault')])
    await defer();await defer()
    advance(6301)
    manual()
    io.child.stdout.write('{"ready":true}\n')
    await stopped
    assert.deepEqual(await reads,[failure,1])
    await newer
    await defer()
    assert.deepEqual(trace,control?['prepare','sample','stop','sample']:['prepare','sample'])
    assert.equal(v.snapshot()?.mode,control?'idle':'manual')
  },true)
})
test('a second Stop during the display handoff still needs its own preflight and readback',async()=>{
  await visitWorker(async({io,arm,get,set,trace,v,advance,failure,manual,warnings})=>{
    io.release(io.child)
    arm('stall','prepare')
    const stopped=assert.rejects(set(0),e=>e===failure)
    const reads=Promise.all([get('Active'),get('StatusFault')])
    await defer();await defer()
    advance(6301)
    arm('stall')
    const child=io.child
    child.stdout.write('{"ready":true}\n')
    await stopped
    await defer();await defer()
    assert.deepEqual(trace,['prepare','sample'])
    manual()
    const next=Promise.all([set(0),set(0)])
    advance(1463)
    child.stdout.write('{"mode":"manual","seconds":29,"sampleMs":1463}\n')
    assert.deepEqual(await reads,[1,0])
    await next
    await defer()
    assert.deepEqual(trace,['prepare','sample','sample','stop','sample'])
    assert.equal(v.snapshot()?.mode,'idle')
    assert.equal(warnings.length,1)
  },true)
})
test('a first status read after late Stop refuses Start even before its first microtask',async()=>{
  await visitWorker(async({io,arm,get,set,trace,v,advance,failure})=>{
    io.release(io.child)
    arm('stall','prepare')
    const original=v.run.bind(v)
    let admitted,tap
    v.run=(...args)=>{
      const result=original(...args)
      if(args[0]==='read'){
        admitted=v.pending.canJoin
        tap=v.setActive(1).then(()=>'sent',e=>e.message)
      }
      return result
    }
    const reading=get('InUse')
    const stop=assert.rejects(set(0),e=>e===failure)
    await defer()
    advance(6301)
    io.child.stdout.write('{"ready":true}\n')
    await stop
    assert.equal(await reading,0)
    assert.equal(admitted,false)
    assert.equal(await tap,'busy')
    assert.deepEqual(trace,['prepare','sample'])
  },true)
})
test('expiry during replacement discovery follows just that worker without allowing Start',async()=>{
  for(const reply of ['ready','failed','shutdown']){
    await visitWorker(async({trace,arm,get,set,v,io,failure})=>{
      arm('clean')
      const read=Promise.all(['Active','StatusFault'].map(get))
      for(let i=0;i<8&&io.ready;i++)await defer()
      assert.equal(io.ready,false)
      arm('stall','prepare')
      const until=performance.now()+2000
      while(!io.opening&&performance.now()<until)await new Promise(r=>setTimeout(r,10))
      await defer()
      assert.deepEqual(trace,['sample','prepare'])
      assert.ok(io.opening)
      const child=io.child
      assert.equal(v.pending.kind,'read')
      v.pending.controller.abort()
      await defer()
      assert.equal(v.pending,null)
      await assert.rejects(set(1))
      if(reply==='shutdown')v.close()
      else child.stdout.write(JSON.stringify(reply==='ready'?{ready:true}:{error:'link-transient'})+'\n')
      assert.deepEqual(await read,reply==='ready'?[0,0]:[failure,1])
      await defer()
      assert.deepEqual(trace,reply==='ready'?['sample','prepare','sample']:['sample','prepare'])
      assert.equal(v.snapshot()?.mode,reply==='ready'?'idle':undefined)
    })
  }
})

test('a replacement connection can report a new manual run instead of reusing idle',async()=>{
  await visitWorker(async({arm,manual,get,trace})=>{
    manual()
    arm('clean')
    const reading=await Promise.all(['Active','InUse','RemainingDuration','StatusFault'].map(get))
    assert.deepEqual(reading,[1,1,30,0])
    assert.deepEqual(trace,['sample','prepare','sample'])
  })
})
test('a stalled status reply cannot report Off after its own exchange expires',async()=>{
  await visitWorker(async({trace,io,arm,get,v,manual,failure})=>{
    const previous=io.child
    const exchange=io.exchange.bind(io)
    const requests=[]
    io.exchange=(signal,op,timeout)=>{
      requests.push([signal,op.action,timeout])
      return exchange(signal,op,timeout)
    }
    arm('stall')
    const pending=Promise.all(['Active','InUse','RemainingDuration','StatusFault'].map(get))
    await defer()
    assert.deepEqual(trace,['sample'])
    const signal=v.pending.controller.signal
    assert.deepEqual(requests,[[signal,'sample',5300]])
    assert.deepEqual(await pending,[failure,failure,failure,1])
    assert.equal(signal.aborted,false)
    assert.equal(io.ready,false)
    assert.equal(io.child,undefined)
    previous.stdout.write('{"mode":"idle","seconds":0}\n')
    await defer()
    assert.equal(v.snapshot(),null)
    assert.equal(await get('StatusFault'),1)
    assert.deepEqual(trace,['sample'])
    manual()
    assert.equal(await get('Active'),1)
    assert.deepEqual(trace,['sample','prepare','sample'])
  })
})
test('an incomplete first response, failed worker or invalid result stays unknown',async()=>{
  for(const kind of ['partial','stderr','signal','crash','refused','bad','error','slow','twice','cold','setup']){
    await visitWorker(async({io,trace,arm,get,failure})=>{
      const cold=['cold','setup'].includes(kind)
      if(cold)io.release(io.child)
      arm(kind,kind==='setup'?'prepare':'sample')
      assert.equal(await get('Active'),failure,kind)
      assert.equal(await get('StatusFault'),1,kind)
      const expected=kind==='twice'?['sample','prepare','sample']:
        kind==='setup'?['prepare']:cold?['prepare','sample']:['sample']
      assert.deepEqual(trace,expected,kind)
    })
  }
})
test('a close during a preflight, command, readback or background check never repeats it',async()=>{
  for(const action of ['start','stop']){
    for(const phase of ['before','during','after']){
      await visitWorker(async({arm,set,manual,trace,failure,get})=>{
        if(action==='stop')manual()
        arm('clean',phase==='during'?action:'sample',phase==='after'?1:0)
        await assert.rejects(set(action==='start'?1:0),e=>e===failure)
        assert.equal(await get('StatusFault'),1)
        assert.deepEqual(trace,['sample',action,'sample'].slice(0,{before:1,during:2,after:3}[phase]))
      })
    }
  }
  await visitWorker(async({arm,trace,v})=>{
    arm('clean')
    await assert.rejects(v.read())
    assert.deepEqual(trace,['sample'])
  })
})
test('a clean exit near expiry does not schedule another final check',async()=>{
  for(const display of [false,true]){
    await visitWorker(async({v,set,get,advance,arm,trace,failure})=>{
      await set(1)
      advance(51000)
      assert.equal(await get('RemainingDuration'),9)
      assert.ok(v.watcher)
      advance(9500)
      arm('clean')
      if(display)assert.equal(await get('Active'),failure)
      else await assert.rejects(v.read())
      assert.equal(v.snapshot(),null)
      assert.equal(!!v.watcher,false)
      assert.deepEqual(trace,['sample','start','sample','sample','sample'])
    })
  }
})

// Exercise the production adapter, operation lock and valve with synthetic
// worker messages. The clock includes time to refresh each status.
async function countdownCases(rows,run) {
  let now=5000,index=0
  const t=mock({time:{now:()=>now}})
  const {io,v,calls}=t
  try {
    await io.warm()
    const send=io.child.reply
    io.child.reply=original=>{
      if(!original.mode)return send(original)
      const {ms=1350,age=0,before,...reply}=rows[index++] ?? {error:'unknown-state'}
      now+=ms+age
      before?.(t)
      send({sampleMs:ms,...reply})
    }
    await run({...t,clock:()=>now,advance:ms=>{now+=ms}})
  } finally {v.close()}
}
const counting=(seconds,extra)=>({mode:'countdown',seconds,...extra})
test('a rain reading cannot carry Start over the transition back to idle',async()=>{
  const rain={mode:'rain',seconds:0,ms:1960}
  const idle={mode:'idle',seconds:0}
  const manual={mode:'manual',seconds:59}
  await countdownCases([rain,rain,idle,idle,manual,manual,idle],async({v,advance,calls})=>{
    assert.equal((await v.read()).mode,'rain')
    advance(3100)
    // The original tap loses its preflight when the display sees Rain Off.
    const reader=v.read()
    const tap=v.setActive(1)
    await Promise.all([assert.rejects(reader),assert.rejects(tap)])
    advance(4000)
    assert.equal((await v.read()).mode,'idle')
    await defer()
    assert.deepEqual(calls,Array(3).fill({action:'sample'}))
    // Only a new, explicit tap and its own complete check can now start.
    assert.equal((await v.setActive(1)).mode,'manual')
    assert.equal((await v.setActive(0)).mode,'idle')
    assert.deepEqual(calls.slice(3),[
      {action:'sample',purpose:'start'},{action:'start',seconds:60},{action:'sample'},
      {action:'sample'},{action:'stop'},{action:'sample'}
    ])
  })
})
test('Stop after the rain display follows a new manual reading without touching an idle timer',async()=>{
  const rain={mode:'rain',seconds:0,ms:1960}
  const idle={mode:'idle',seconds:0}
  for(const active of [false,true]){
    const next=active?{mode:'manual',seconds:57}:idle
    await countdownCases([rain,next,idle],async({v,calls})=>{
      assert.equal((await v.read()).mode,'rain')
      assert.equal((await v.setActive(0)).mode,'idle')
      assert.deepEqual(calls.map(c=>c.action),active?['sample','sample','stop','sample']:['sample','sample'])
    })
  }
})
test('a countdown after rain can be shown without becoming a manual run',async()=>{
  const rain={mode:'rain',seconds:0,ms:1960}
  await countdownCases([rain,counting(56),counting(55)],async({v,calls,advance})=>{
    assert.equal((await v.read()).mode,'rain')
    advance(3100)
    assert.deepEqual(await v.read(),{active:true,seconds:55,mode:'countdown'})
    for(const n of [0,1])await assert.rejects(v.setActive(n),/busy/)
    assert.deepEqual(calls,Array(3).fill({action:'sample'}))
  })
})
test('unverified rain fields or duplicate modes cannot report an inactive valve',async()=>{
  for(const line of ['{"mode":"rain","seconds":0,"sampleMs":1850,"active":true}',
                     '{"mode":"manual","mode":"rain","seconds":0,"sampleMs":1850}',
                     '{"mode":"rain","mode":"idle","seconds":0,"sampleMs":1850}']){
    let now=7000
    const {io,v,calls}=mock({time:{now:()=>now}})
    try{
      await io.warm()
      io.child.reply=()=>{now+=1860;io.child.stdout.write(line+'\n')}
      await assert.rejects(v.read())
      assert.equal(v.snapshot(),null)
      assert.ok(calls.every(c=>c.action!=='start'&&c.action!=='stop'))
    }finally{v.close()}
  }
})
test('observed rain can display zero but cannot authorize a command',async()=>{
  const report={mode:'rain',seconds:0,ms:1900}
  await countdownCases([report,report,report,{mode:'idle',seconds:0}],async({io,v,calls,advance})=>{
    const expected={active:false,mode:'rain',seconds:0}
    assert.deepEqual(await v.read(),expected)
    assert.equal(io.idleSample,false)
    assert.equal(v.displayIdle(),null)
    for(const op of [{action:'start',seconds:60},{action:'stop'}])
      await assert.rejects(io.request(op,io.lastSample.signal,v.maximumDuration),/Unavailable/)
    advance(3000)
    assert.equal(v.snapshot(),null)
    assert.deepEqual(await v.read(),expected)
    assert.ok(calls.every(c=>c.action==='sample'))
  })
})
test('unverified rain never clears an earlier watering observation',async()=>{
  for(const row of [{mode:'rain',ms:1799,seconds:0},{mode:'rain',ms:1801,seconds:1},
                    {mode:'rain',ms:1999,seconds:0,age:3000}]){
    await countdownCases([row],async({v})=>{await assert.rejects(v.read());assert.equal(v.snapshot(),null)})
  }
  for(const prior of [{mode:'manual',seconds:40},counting(40)]){
    const first=prior.mode==='countdown'?[prior,counting(39)]:[prior]
    await countdownCases([...first,{mode:'rain',seconds:0,ms:2000}],async({v,calls,advance})=>{
      await v.read()
      advance(4000)
      await assert.rejects(v.read())
      assert.ok(v.manualVeto || v.programVeto)
      assert.ok(calls.every(c=>c.action==='sample'))
    })
  }
})
test('two same-worker observations show the falling count without giving taps a preflight',async()=>{
  await countdownCases([counting(45),counting(44),{mode:'idle',seconds:0},{mode:'idle',seconds:0}],
    async({io,v,advance,calls})=>{
      const [a,b]=await Promise.all([v.read(),v.read()])
      assert.deepEqual(a,{active:true,mode:'countdown',seconds:44})
      assert.deepEqual(a,b)
      assert.deepEqual(await v.read(),a)
      for(const value of [1,0]) await assert.rejects(v.setActive(value),/busy/)
      for(const op of [{action:'start',seconds:60},{action:'stop'}])
        await assert.rejects(io.request(op,io.lastSample.signal,v.maximumDuration),/Unavailable/)
      assert.equal(calls.length,2)
      advance(35000)
      assert.equal(v.snapshot(),null)
      await assert.rejects(v.read(),/unknown/)
      await assert.rejects(v.setActive(1),/busy/)
      advance(10000)
      assert.equal(v.snapshot(),null)
      await assert.rejects(v.setActive(0),/busy/)
      assert.equal((await v.read()).mode,'idle')
      assert.equal(v.programVeto,undefined)
      assert.deepEqual(calls,Array(4).fill({action:'sample'}))
    })
})
test('a tap during confirmation is refused independently and cannot change the display operation',async()=>{
  let taps
  await countdownCases([counting(73),counting(71,{before:({v})=>{
    assert.equal(v.snapshot(),null)
    assert.ok(v.programVeto)
    taps=Promise.all([1,0,1].map(n=>assert.rejects(v.setActive(n),/busy/)))
  }})],async({v,calls})=>{
    assert.equal((await v.read()).seconds,71)
    await taps
    assert.deepEqual(calls,[{action:'sample'},{action:'sample'}])
  })
})
test('stale, frozen, increasing, wrong-mode and inconsistent pairs never authorize control or display',async()=>{
  for (const second of [counting(10),counting(11),counting(5),counting(9,{ms:4800}),
      counting(9,{age:1600}),counting(8,{ms:1100}),{mode:'idle',seconds:0},
      {mode:'rain',seconds:0,ms:1960},
      {mode:'manual',seconds:9},{error:'link-transient'},{error:'check-rain'}]) {
    await countdownCases([counting(10),second],async({v,calls})=>{
      await assert.rejects(v.read())
      assert.ok(v.programVeto)
      assert.equal(v.snapshot(),null)
      for (const n of [0,1]) await assert.rejects(v.setActive(n),/busy/)
      assert.deepEqual(calls,[{action:'sample'},{action:'sample'}])
    })
  }
})
test('a read-only countdown refuses joined and independent taps even at the end of a run',async()=>{
  for(const join of [false,true]) for(const n of [0,1]) {
    await countdownCases([counting(1)],async({v,calls})=>{
      const read=join?v.read():undefined
      const results=await Promise.allSettled([v.setActive(n),...(join?[read]:[])])
      assert.ok(results.every(x=>x.status==='rejected'))
      assert.equal(v.snapshot(),null)
      assert.ok(v.programVeto)
      assert.deepEqual(calls.map(q=>q.action),['sample'])
    })
  }
})
test('an unclassified countdown after a command keeps its result unknown',async()=>{
  for(const n of [0,1]) {
    await countdownCases([n?{mode:'idle',seconds:0}:{mode:'manual',seconds:48},counting(39)],
    async({v,calls,io,advance})=>{
      const dispatchedWorker=io.child
      await assert.rejects(v.setActive(n),/unknown/)
      assert.equal(v.snapshot(),null)
      assert.ok(v.programVeto)
      assert.equal(io.child,undefined)
      assert.equal(io.ready,false)
      await assert.rejects(v.setActive(0),/busy/)
      await assert.rejects(v.setActive(1),/busy/)
      assert.deepEqual(calls.map(x=>x.action),['sample',n?'start':'stop','sample'])
      advance(45000)
      await io.warm()
      assert.notEqual(io.child,dispatchedWorker)
      const send=io.child.reply
      io.child.reply=row=>send(row.mode?{mode:'idle',seconds:0}:row)
      assert.equal((await v.read()).mode,'idle')
      assert.equal(v.programVeto,undefined)
    })
  }
})
// A failed opening sent no profile or valve request. With little
// time left, another listener alone cannot justify a replacement. The same
// reader must still want the original activity field when Bluetooth reopens.
for (const reason of ['pending-connect-lost','connect-lost']) {
  test(reason+' permits one slow recovery for the original activity reader',async()=>{
    const early=reason==='connect-lost'?[
      ['Active',1201,1381,false],['InUse',3000,3180,true],['Active',4000,4180,false]
    ]:[]
    for (const [key,loss,wake,run] of [
      ...early,['Active',4001,4181,false],['InUse',4900,5080,true],
      ['Active',5400,5580,false],['Active',6000,6180,true],['InUse',6450,6750,false]
    ]) await pendingVisit(async x=>{
      x.io.release(x.io.child)
      x.arm('stall','prepare')
      const first=x.fetch(key)
      await defer()
      x.advance(loss)
      await x.lose(reason)
      assert.equal(x.v.snapshot(),null)
      x.advance(wake-loss)
      if(run)x.manual()
      assert.equal(await first,Number(run),key+' at '+loss)
      assert.deepEqual(x.trace,['prepare','prepare','sample'])
      assert.equal(x.v.snapshot()?.mode,run?'manual':'idle')
    })
  })

  test(reason+' cannot borrow a subscription or outlive its reader',async()=>{
    for (const name of ['leave','revoke','unsubscribed','supersede','different field','tap','shutdown',
      'late','wake late','clock','after deadline','veto','local run','program','joined startup',
      'veto during pause']) await pendingVisit(async x=>{
      x.io.release(x.io.child)
      x.arm('stall','prepare')
      if(name==='unsubscribed')x.leave()
      const startup=name==='joined startup' && assert.rejects(x.io.warm())
      const key=name==='different field'?'RemainingDuration':'Active'
      const first=x.fetch(key)
      await defer()
      if(name==='unsubscribed')x.listen()
      const loss=name==='late'?6451:5400
      x.advance(loss)
      if(name==='program')x.v.programVeto={}
      if(name==='veto')x.v.manualVeto=x.v.clock()+3000
      if(name==='local run')x.v.localVeto=x.v.clock()+3000
      await x.lose(reason)
      await startup
      if(name==='leave')x.leave()
      if(name==='revoke')x.revoke()
      if(name==='tap')await assert.rejects(x.set(1))
      if(name==='shutdown')x.v.close()
      const later=name==='supersede' && x.fetch(key)
      if(name==='veto during pause')x.v.programVeto={}
      x.advance(name==='wake late'?301:name==='clock'?-1:name==='after deadline'?3400:180)
      assert.equal(await first,x.failure,name)
      if(later)assert.equal(await later,x.failure)
      assert.deepEqual(x.trace,['prepare'],name)
      assert.equal(x.v.snapshot(),null)
    })
  })

  test(reason+' preserves the first deadline and never loops',async()=>{
    for(const scenario of ['timeout','repeat','stop'])await pendingVisit(async x=>{
      x.io.release(x.io.child)
      x.arm('stall','prepare')
      const first=x.fetch('Active')
      await defer()
      x.advance(5400)
      await x.lose(reason)
      x.advance(180)
      if(scenario==='stop'){
        x.manual()
        await x.set(0)
        assert.equal(await first,x.failure)
        assert.deepEqual(x.trace,['prepare','prepare','sample','stop','sample'])
        assert.equal(x.v.snapshot()?.mode,'idle')
        return
      }
      x.arm('stall','prepare')
      await x.replacement()
      if(scenario==='repeat'){
        await x.lose(reason)
        assert.equal(await first,x.failure)
        assert.deepEqual(x.trace,['prepare','prepare'])
        assert.equal(x.v.snapshot(),null)
        return
      }
      x.advance(8750-5580)
      x.expireFirst()
      assert.equal(await first,x.failure)
      assert.equal(x.v.snapshot(),null)
      x.manual()
      x.io.child.stdout.write('{"ready":true}\n')
      await defer();await defer();await defer()
      assert.equal(x.v.snapshot()?.mode,'manual')
      assert.deepEqual(x.trace,['prepare','prepare','sample'])
    })
  })

  // The activity fields share a microtask batch. An unrelated connection can
  // enter the same turn, and an unsubscribe can be followed by a new listener.
  test(reason+' pins the original connection across a multi-field GET',async()=>{
    for (const how of ['same','other','later batch','depart','new listener','new read','inactive','warm']) {
      await pendingVisit(async x=>{
        x.io.release(x.io.child)
        x.arm('stall','prepare')
        if(how==='warm')x.v.localVeto=x.v.clock()+6000
        const left=x.fetch('RemainingDuration')
        if(how==='later batch')await defer()
        if(how==='inactive')x.leave()
        const active=x.fetch('Active',how==='other'?x.client():x.reader)
        await defer()
        if(how==='inactive')x.listen()
        x.advance(5400)
        await x.lose(reason)
        if(how==='depart'||how==='new listener'||how==='new read'){
          x.ch('Active').emit('unsubscribe')
          if(how!=='depart')x.ch('Active').emit('subscribe')
        }
        const replacement=how==='new read' && x.fetch('Active')
        x.advance(180)
        const wanted=how==='same'?0:x.failure
        assert.deepEqual(await Promise.all([left,active]),[wanted,wanted],how)
        if(replacement)assert.equal(await replacement,x.failure,how)
        assert.deepEqual(x.trace,how==='same'?['prepare','prepare','sample']:['prepare'],how)
      })
    }
  })
}

// All connections, times and radio behavior here are simulated.
async function overview(x,why,delay){
 x.io.release(x.io.child)
 x.arm('stall','prepare')
 x.reader.handlingRequest=true
 if(why==='not subscribed')x.leave()
 const first=x.fetch('Active')
 if(why==='separate batch')await defer()
 const read=why==='only'?null:x.fetch('InUse',why==='other socket'?x.client():x.reader)
 await defer();await defer()
 assert.deepEqual(x.trace,['prepare'])
 x.advance(8750)
 x.expireFirst()
 if(read)x.expireFirst()
 assert.equal(await first,x.failure)
 if(read)assert.equal(await read,x.failure)
 x.reader.handlingRequest=why==='draining'
 assert.equal(x.v.snapshot(),null)
 if(why==='not subscribed')x.listen()
 if(why==='left')x.leave()
 if(why==='revoked')x.revoke()
 if(why==='program')x.v.programVeto={}
 if(why==='manual')x.v.manualVeto=x.v.clock()+12000
 if(why==='local')x.v.localVeto=x.v.clock()+12000
 if(why==='tapped')await assert.rejects(x.set(1))
 if(why==='no drain evidence')delete x.reader.handlingRequest
 if(why==='unsubscribed'){
  x.ch('Active').emit('unsubscribe')
  x.ch('Active').emit('subscribe')
 }
 const extra=why==='different reader'&&x.fetch('Active',x.client())
 x.advance(delay-8750)
 const issue={'ambiguous':'connect-lost','profile':'att-denied','timeout':'connect-timeout','generic':'link-transient'}[why]
 await x.lose(issue)
 assert.equal(x.v.snapshot(),null)
 assert.equal(x.ch('StatusFault').value,1)
 return {extra}
}
for(const [why,ms] of Object.entries({
 'idle':11200,'running':11600,'limit':12750,'over budget':12751,'only':11300,'other socket':9900,
 'separate batch':11700,'no drain evidence':11700,'draining':11600,'not subscribed':9800,
 'left':11600,'revoked':11600,'manual':10800,'program':11000,'local':12000,'tapped':10700,
 'unsubscribed':11700,'different reader':10100,'timeout':11600,'generic':11100,'profile':11200,
 'ambiguous':11100,'pause revoke':11700,'pause unsubscribe':11200,'pause leave':11600,
 'pause veto':11100,'pause tap':11700,'pause replace':11200,'pause shutdown':11500,
 'wake late':11300,'backwards':11600,'second failure':11600,'stop':11600,'stale reply':11600
})){
 test('two subscribed fields with no second GET · '+why,async()=>{
  await pendingVisit(async x=>{
   const {extra}=await overview(x,why,ms)
   if(why==='running')x.manual()
   if(why==='pause revoke')x.revoke()
   if(why==='pause leave')x.leave()
   if(why==='pause unsubscribe'){
     x.ch('InUse').emit('unsubscribe')
     x.ch('InUse').emit('subscribe')
   }
   if(why==='pause veto')x.v.programVeto={}
   if(why==='pause tap')await assert.rejects(x.set(1))
   if(why==='pause shutdown')x.v.close()
   const later=why==='pause replace'&&x.fetch()
   if(['second failure','stale reply'].includes(why))x.arm('stall','prepare')
   if(why==='stop'){x.manual(); await x.set(0)}
   x.advance(why==='wake late'?301:why==='backwards'?-1:180)
   if(why==='second failure'||why==='stale reply'){
     await x.replacement()
     const failed=x.io.child
     await x.lose()
     if(why==='stale reply')failed.stdout.write('{"ready":true}\n{"mode":"idle","seconds":0}\n')
   }
   if(extra)assert.equal(await extra,x.failure)
   if(later)assert.equal(await later,x.failure)
   await new Promise(r=>setTimeout(r,260))
   await defer()
   if(why==='stop'){
    assert.deepEqual(x.trace,['prepare','prepare','sample','stop','sample'])
    assert.equal(x.v.snapshot()?.mode,'idle')
   }else if(['idle','running','limit'].includes(why)){
    assert.deepEqual(x.trace,['prepare','prepare','sample'])
    assert.equal(x.v.snapshot()?.mode,why==='running'?'manual':'idle')
    assert.equal(x.ch('Active').value,Number(why==='running'))
    assert.equal(x.ch('InUse').value,Number(why==='running'))
    assert.equal(x.ch('StatusFault').value,0)
   }else{
    assert.deepEqual(x.trace,['second failure','stale reply'].includes(why)?['prepare','prepare']:['prepare'])
    assert.equal(x.v.snapshot(),null)
    assert.equal(x.ch('StatusFault').value,1)
   }
  })
 })
}

for(const edge of ['stop running','stop idle','stop lose','disconnect','disconnect fail','shutdown','start','lost after start']){
 test('already admitted event replacement · '+edge,async()=>{
  await pendingVisit(async x=>{
   await overview(x,'idle',11500)
   x.arm('stall','prepare')
   x.advance(180)
   await x.replacement()
   assert.deepEqual(x.trace,['prepare','prepare'])
   assert.equal(x.v.snapshot(),null)
   const start=edge==='start'||edge==='lost after start'
   const stop=edge.startsWith('stop')
   const lost=edge==='stop lose'||edge==='disconnect fail'||edge==='lost after start'
   if(edge==='stop running'||edge==='stop lose')x.manual()
   if(edge.startsWith('disconnect')){
    x.leave();x.revoke()
    x.ch('Active').emit('unsubscribe')
    x.ch('InUse').emit('unsubscribe')
   }
   const stops=stop?Promise.allSettled([x.set(0),x.set(0)]):null
   if(stop||start)await assert.rejects(x.set(1))
   if(stop){await defer();assert.equal(x.v.pending?.kind,'stop')}
   if(edge==='shutdown')x.v.close()
   else if(lost)await x.lose()
   else x.io.child.stdout.write('{"ready":true}\n')
   if(stop)for(const result of await stops)assert.equal(result.status,lost?'rejected':'fulfilled')
   await defer();await defer()
   await new Promise(r=>setTimeout(r,245))
   assert.equal(x.trace.includes('start'),false)
   if(edge==='shutdown'||lost){
    assert.deepEqual(x.trace,['prepare','prepare'])
    assert.equal(x.v.snapshot(),null)
   }else{
    assert.deepEqual(x.trace,edge==='stop running'?['prepare','prepare','sample','stop','sample']:['prepare','prepare','sample'])
    assert.equal(x.v.snapshot()?.mode,'idle')
   }
  })
 })
}
