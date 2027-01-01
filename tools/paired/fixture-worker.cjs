'use strict'

// Run the installed entry point with a synthetic Linux host. Only the worker
// boundary is simulated. No Python process, Bluetooth address lookup or device.
const assert=require('node:assert/strict')
const {readFileSync,fstatSync,statSync}=require('node:fs')
const {createHash}=require('node:crypto')
const {join}=require('node:path')
const {createRequire}=require('node:module')
const {compileFunction}=require('node:vm')
const {EventEmitter}=require('node:events')
const {PassThrough}=require('node:stream')

// Simulate Linux permissions on Linux and macOS alike. Keep all file
// descriptor and digest checks on the installed files themselves.
function serviceFiles(fs,mask) {
  return Object.assign(Object.create(fs),{
    readFileSync(path,encoding){
      if(path!=='/proc/thread-self/status')return fs.readFileSync(path,encoding)
      assert.equal(encoding,'latin1')
      return ['CapInh','CapEff','CapPrm','CapAmb'].map(k=>k+':\t'+mask).join('\n')
    }
  })
}

module.exports=function install(root,api,seconds,timer,control,maximumDuration) {
  const events={workers:0,profiles:0,samples:0,startChecks:0,commands:[],closed:0,killed:0}
  const previous=createHash('sha256').update(readFileSync(join(root,'transport.js'))).digest('hex')===
    '14fc2a34b91d37af1643f2820ae22512c1908bfe50e05cb92b8645cb3a88eff3'
  function start(program,args,options) {
    // The pinned preview.4 fixture used the old pathname during rollback.
    if(previous){
      assert.equal(program,'/usr/bin/python3')
      assert.deepEqual(args,['-ISBu',join(root,'transport.py')])
    }else{
      assert.equal(program,'/usr/bin/setpriv')
      assert.deepEqual(args.slice(0,5),['--no-new-privs','--inh-caps=-all','--ambient-caps=-all','--','/usr/bin/python3'])
      args=args.slice(5)
      assert.deepEqual(args.slice(0,2),['-ISBu','-c'])
      assert.equal(args.length,3)
      assert.match(args[2],/open\(3,'rb'\)/)
      assert.equal(fstatSync(options.stdio[3]).ino,statSync(join(root,'transport.py')).ino)
    }
    assert.equal(options.shell,false)
    events.workers++
    const worker=Object.assign(new EventEmitter(),{
      stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
      kill(){events.killed++}
    })
    let ready=false, startChecked=false
    worker.stdin.on('data',chunk=>{
      const op=JSON.parse(chunk)
      if(!ready) {
        assert.deepEqual(op,{address:timer,addressType:'public',control,maximumDuration})
        ready=true
        events.profiles++
        setImmediate(()=>worker.stdout.write(JSON.stringify({ready:true,manualLimit:control?maximumDuration:0})+'\n'))
        return
      }
      if(op.action==='close'){
        events.closed++
        return
      }
      let response
      if(op.action==='sample'){
        // Only the current adapter tags the fresh sample immediately before Start.
        // The earlier adapter, status reads and both readbacks use a plain sample.
        startChecked=!previous && op.purpose==='start'
        assert.deepEqual(op,startChecked?{action:'sample',purpose:'start'}:{action:'sample'})
        if(startChecked){
          assert.ok(control && seconds===0)
          events.startChecks++
        }
        events.samples++
        response={mode:seconds?'manual':'idle',seconds}
      } else {
        assert.ok(['start','stop'].includes(op.action))
        assert.equal(startChecked,!previous && op.action==='start')
        startChecked=false
        events.commands.push(op)
        seconds=op.action==='start'?op.seconds:0
        response={ack:true}
      }
      setImmediate(()=>worker.stdout.write(JSON.stringify(response)+'\n'))
    })
    return worker
  }
  const host={platform:'linux',getuid:()=>1,env:{}}
  function load(name) {
    const filename=join(root,name+'.js'), local=createRequire(filename)
    const module={exports:{}}
    const link=key=>{
      if(key==='node:fs')return serviceFiles(local(key),'2400')
      if(key==='node:child_process')return {spawn:start}
      if(key==='./transport')return load('transport')
      assert.ok(['./platform','./valve','node:fs','node:crypto','node:path'].includes(key))
      return local(key)
    }
    compileFunction(readFileSync(filename,'utf8'),['module','require','__dirname','process'],{filename})(
      module,link,root,host)
    return module.exports
  }
  load('index')(api)
  return events
}

// Exercise the shipping JS adapter through HomeKit, substituting only
// its worker process. The recovery case never receives an initial idle.
const address=Array(6).fill('C2').join(':')
module.exports.identity=createHash('sha256').update('public-'+address).digest('hex')
module.exports.pending=function pending(now,trace,lossMs,hold,recovery,second,ordinary=false) {
  assert.ok(!ordinary || (lossMs===5400 && !recovery && !second))
  const overviewLoss=lossMs===11200 || lossMs===11600
  assert.ok(lossMs===2000 || lossMs===3600 || lossMs===5400 || overviewLoss)
  if(overviewLoss)assert.ok(!ordinary&&!hold&&!recovery&&!second)
  const file=require.resolve('../../transport.js')
  const mod={exports:{}}
  const host={platform:'linux',getuid:()=>1000,env:{}}
  const load=compileFunction(readFileSync(file,'utf8'),
    ['module','require','__dirname','process','performance'],{filename:file})
  const local=createRequire(file)
  load(mod,key=>key==='node:fs'?serviceFiles(local(key),'0000'):local(key),require('node:path').dirname(file),host,{now})
  function start(){
    // Let the adapter observe a real startup failure, with no idle sample.
    if(recovery && !trace.length){
      trace.push('startup-failed')
      throw Error('Simulated startup failure')
    }
    const worker=Object.assign(new EventEmitter(),{
      stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
      kill(){worker.emit('close',null,'SIGTERM')}
    })
    worker.stdin.on('data',line=>{
      const msg=JSON.parse(line)
      if(msg.action==='close')return
      const reply=(obj,ms)=>setTimeout(()=>worker.stdout.write(JSON.stringify(obj)+'\n'),ms)
      if(!msg.action){
        assert.deepEqual(msg,{address,addressType:'public',control:false,maximumDuration:300})
        trace.push('open')
        if(second){
          if(trace.length===2)return hold.then(()=>reply({error:'pending-connect-lost'},100))
          assert.equal(trace.length,3)
          return reply({ready:true},100)
        }
        if(recovery){
          if(trace.length===2)return reply({error:'pending-connect-lost'},lossMs)
          if(trace.length===3)return hold.then(()=>reply({error:'pending-connect-lost'},100))
          assert.equal(trace.length,4)
          return reply({ready:true},100)
        }
        if(trace.length===1)return reply({ready:true},0)
        if(trace.length===3)return reply({error:ordinary?'connect-lost':'pending-connect-lost'},lossMs)
        assert.equal(trace.length,4)
        if(hold)return hold.then(()=>reply({ready:true},0))
        return reply({ready:true},overviewLoss?100:2200)
      }
      assert.deepEqual(msg,{action:'sample'})
      trace.push('status')
      if(trace.length===2)return reply({mode:'idle',seconds:0},0)
      assert.equal(trace.length,second?4:5)
      if(lossMs===11200 || (recovery && !second))return reply({mode:'idle',seconds:0,sampleMs:1400},1450)
      reply({mode:'manual',seconds:58,sampleMs:1400},1450)
    })
    return worker
  }
  const io=new mod.exports.Adapter({address,addressType:'public'},start)
  io.homeSession=true
  return io
}
