'use strict'
const a=require('node:assert/strict')
const {test}=require('node:test')
const {execFileSync}=require('node:child_process')
const {basename}=require('node:path')
const {candidate,verify,discover,sessionClock}=require('../setup/status.cjs')
const {normalize}=require('../transport')
const name='GL7001A--'+'1'.repeat(7)
const sample={name,address:Array(6).fill('C1').join(':'),addressType:'public',seenAt:1000}
const command='STATUS '+name
const raw=JSON.stringify(sample)
function fixture(reply={},force=false){
 const actions=[]
 const make=options=>{
   actions.push('create')
   a.ok(Object.isFrozen(options))
   a.equal(options.enableControl,false)
   return {binding:{...normalize(options),control:force},
     sample:async()=>{actions.push('status');return {seconds:0,active:false,verified:true,mode:'idle',...reply}},
     close:()=>actions.push('close')}
 }
 return {actions,make}
}
test('the setup tool accepts just a timely local selection with no extra settings',()=>{
 a.equal(candidate(raw,1089).name,name)
 for(const t of [999,1090,NaN,undefined])a.throws(()=>candidate(raw,t))
 for(const patch of [{addressType:'private'},{addressType:'random',address:Array(6).fill('00').join(':')},{address:'bad'},{name:name+'?'},{enableControl:true},{name:name.replace('7001','6100')},{seenAt:'1000'}])a.throws(()=>candidate(JSON.stringify({...sample,...patch}),1001))
 for(const v of [raw.repeat(3),'','{}','[]','null'])a.throws(()=>candidate(v,1001))
})
test('refuse duplicate selection fields before making a connection',async()=>{
 const f=fixture()
 for(const field of ['"address":"00:00:00:00:00:00"', '"\\u006eame":"other"','"seenAt":1','"addressType":"random"']) {
   const conflicting='{'+field+','+raw.slice(1)
   await a.rejects(verify(conflicting,command,1001,f.make))
 }
 a.deepEqual(f.actions,[])
 a.equal(candidate(JSON.stringify(sample,null,2),1001).name,name)
})
test('simulated Linux discovery hands both stable address types to the private status check',async()=>{
 const input=execFileSync(process.env.PYTHON||'python3',['-ISB','-c',String.raw`
import json,sys
from pathlib import Path
sys.path.insert(0,str(Path.cwd()))
from unittest.mock import patch
from test_discovery import D,Radio,packet,report,name
for mode in (1,2):
    radio=Radio([packet(18,report(mode=mode))])
    with patch('find_timer.time.time',return_value=1000):
        result=D.proposed(D.find(radio),name.decode())
    assert radio.sent==[4,58,36]
    print(json.dumps(result,separators=(',',':')))
`],{cwd:__dirname,encoding:'utf8',timeout:10000}).trim().split(/\r?\n/)
 a.equal(input.length,2)
 for(const [i,payload] of input.entries()){
   const f=fixture()
   const confirmed='STATUS GL7001A--'+'B'.repeat(7)
   const config=await verify(payload,confirmed,1089,f.make)
   a.equal(config.address,'C1:02:08:03:04:81')
   a.equal(config.addressType,i?'random':'public')
   a.equal(config.enableControl,false)
   a.deepEqual(f.actions,['create','status','close'])
   await a.rejects(verify(payload,confirmed,1090,f.make))
   a.deepEqual(f.actions,['create','status','close'])
 }
})
test('status requires confirmation of the exact selection before creating any transport',async()=>{
 const f=fixture()
 for(const v of [null,undefined,true,'','STATUS','STATUS Other','status '+name])await a.rejects(verify(raw,v,1001,f.make))
 a.deepEqual(f.actions,[])
})
test('a late idle reply cannot outlive the selection or the status deadline',async()=>{
 for(const [confirmed,limit] of [[1089,1000],[1001,38500]]){
   let elapsed=0
   const f=fixture()
   const make=cfg=>{
     const io=f.make(cfg)
     return {...io,sample:async()=>{const status=await io.sample();elapsed=limit;return status}}
   }
   await a.rejects(verify(raw,command,confirmed,make,()=>elapsed))
   a.deepEqual(f.actions,['create','status','close'])
 }
})
test('the remaining selection lifetime bounds a stalled sample and closes it once',async t=>{
 const f=fixture()
 let expiry,budget,signal
 const stub=t.mock.method(globalThis,'setTimeout',(handler,ms)=>{expiry=handler;budget=ms})
 const result=verify(raw,command,1089,cfg=>({...f.make(cfg),sample:s=>{
   signal=s
   return new Promise(()=>{})
 }}),()=>0)
 stub.mock.restore()
 a.equal(budget,1000)
 a.equal(signal.aborted,false)
 expiry()
 await a.rejects(result,/verification refused/)
 a.equal(signal.aborted,true)
 a.deepEqual(f.actions,['create','close'])
})
test('the live clock must still confirm a fresh selection before and after status',async()=>{
 for(const phase of ['confirmation','created','sampled','backwards','timely']){
   let at=1088
   const f=fixture()
   a.equal(candidate(raw,at).name,name)
   if(phase==='confirmation')at=1090
   const make=cfg=>{
     const io=f.make(cfg)
     if(phase==='created')at=1090
     return {...io,sample:async()=>{
       const result=await io.sample()
       at=phase==='backwards'?1087:phase==='timely'?1089:1090
       return result
     }}
   }
   const result=verify(raw,command,()=>at,make)
   if(phase==='timely')a.equal((await result).enableControl,false)
   else await a.rejects(result)
   a.deepEqual(f.actions,phase==='confirmation'?[]:phase==='created'?['create','close']:['create','status','close'])
 }
})
test('one confirmed idle sample returns only a status configuration and releases the link',async()=>{
 const f=fixture()
 const config=await verify(raw,command,1001,f.make)
 a.deepEqual(f.actions,['create','status','close'])
 a.deepEqual(config,{platform:'GalconGarden',name:'Garden',address:sample.address,addressType:sample.addressType,duration:60,maximumDuration:300,enabled:true,enableControl:false})
 a.equal(normalize(config).control,false)
})
test('the Home display cutoff is advisory and never changes the private status configuration',async()=>{
 for(const elapsed of [8749,8749.1,8750,8751,38500-0.1]){
   let tick=100
   const f=fixture()
   const config=await verify(raw,command,1001,cfg=>{
     const io=f.make(cfg)
     tick+=125
     return {...io,sample:async signal=>{
       a.equal(signal.aborted,false)
       tick+=elapsed-125
       return io.sample()
     }}
   },()=>tick)
   a.deepEqual(f.actions,['create','status','close'])
   a.ok(Object.isFrozen(config))
   a.deepEqual(config,{platform:'GalconGarden',name:'Garden',address:sample.address,
     addressType:sample.addressType,duration:60,maximumDuration:300,enabled:true,enableControl:false})
 }
})
test('invalid elapsed time or expiry while preparing the adapter cannot produce a result',async()=>{
 for(const [times,actions] of [
   [[-1],[]],[[10,9],[]],[[0,38500],[]],[[0,NaN],[]],
   [[10,20,19],['create','close']],
   [[10,20,30,29],['create','status','close']],
   [[10,20,30,Infinity],['create','status','close']],
   [[10,20,30,38510],['create','status','close']]
 ]){
   const f=fixture()
   await a.rejects(verify(raw,command,1001,f.make,()=>times.shift()),/verification refused/)
   a.deepEqual(f.actions,actions)
   a.equal(times.length,0)
 }
})
test('a busy, expired, inconsistent or unknown state yields no configuration',async()=>{
 for(const detail of [{mode:'manual'},{mode:'program'},{seconds:2},{active:true},{verified:false}]){
   const f=fixture(detail)
   await a.rejects(verify(raw,command,1001,f.make))
   a.deepEqual(f.actions,['create','status','close'])
 }
 const enabled=fixture({},true)
 await a.rejects(verify(raw,command,1001,enabled.make))
 a.deepEqual(enabled.actions,['create','close'])
})
test('a failed observation closes the adapter without retry or secret in the result',async()=>{
 const f=fixture()
 await a.rejects(verify(raw,command,1002,cfg=>({...f.make(cfg),sample:async()=>{throw Error('link')}})))
 a.deepEqual(f.actions,['create','close'])
})

function localHost(direct=true,patch={}){
  return {regularAccount:true,le:true,powered:true,singleAdapter:true,socketAvailable:true,
    discoveryListed:direct,result:direct?'check-discovery':'selection-needed',...patch}
}
function hostReply(host){
  return {status:0,signal:null,stdout:Buffer.from(JSON.stringify(host))}
}
test('guided setup selects one host route and passes the result only through a local pipe',async()=>{
  for(const direct of [true,false]){
    const steps=[],messages=[]
    const timer=sample.name
    const chosen=discover((command,args,opts)=>{
      a.equal(command,'/usr/bin/python3')
      a.equal(opts.shell,false)
      const base={PATH:'/usr/bin:/bin',LC_ALL:'C'}
      a.deepEqual(opts.env,steps.length?{...base,GARDEN_SETUP_END_MS:'1090000'}:base)
      a.equal(opts.cwd,'/')
      const [flags,file,...extra]=args
      steps.push(basename(file))
      if(steps.length===1){
        a.deepEqual([flags,...extra],['-ISB','--check-host','--json'])
        a.deepEqual(opts.stdio,['ignore','pipe','pipe'])
        return hostReply(localHost(direct))
      }
      a.equal(steps.length,2)
      a.deepEqual([flags,...extra],[direct?'-ISB':'-IB','--find','--to-status'])
      a.deepEqual(opts.stdio,['inherit','inherit','inherit','pipe'])
      a.equal(opts.maxBuffer,240)
      return {status:0,signal:null,output:[null,null,null,Buffer.from(raw)]}
    },message=>messages.push(message),1090000)
    a.deepEqual(steps,['check_host.py',direct?'find_timer.py':'bluez_select.py'])
    a.doesNotMatch(messages.join(' '),/address|:.*:/i)
    const f=fixture()
    await a.rejects(verify(chosen,'FIND',1001,f.make))
    await a.rejects(verify(chosen,'STATUS '+timer,1090,f.make))
    a.deepEqual(f.actions,[])
    const config=await verify(chosen,'STATUS '+timer,1001,f.make)
    a.equal(config.enableControl,false)
    a.equal(config.address,sample.address)
    a.deepEqual(f.actions,['create','status','close'])
  }
})
test('guided setup refuses blocked and inconsistent host reports without starting discovery',()=>{
  for(const change of [{regularAccount:false},{singleAdapter:false},{socketAvailable:false},{powered:false},
    {le:0},{discoveryListed:1},{result:'selection-needed'},{result:'radio-unavailable'},{result:'unknown'},
    {result:'worker-unavailable'},{result:'platform'},{result:'inspect-unavailable'},{result:'one-adapter-needed'}]){
    let calls=0
    a.throws(()=>discover(()=>{calls++;return hostReply(localHost(true,change))},()=>{}))
    a.equal(calls,1)
  }
})
test('no fallback or retry after a discovery failure or an invalid transfer',()=>{
  const ok={status:0,signal:null,output:[null,null,null,Buffer.from(raw)]}
  for(const bad of [{status:1},{signal:'SIGINT'},{error:Error('failed')},{output:[]},
    {output:[null,null,null,Buffer.alloc(0)]},{output:[null,null,null,Buffer.alloc(241)]}]){
    let calls=0
    a.throws(()=>discover(()=>++calls===1?hostReply(localHost()):{...ok,...bad},()=>{}))
    a.equal(calls,2)
  }
})
test('moving either clock during discovery and confirmation cannot renew a selection',()=>{
  for(const [wall,elapsed] of [[0,2000],[10000,4000],[-1,20]]){
    let ms=1000000, tick=5000
    const now=sessionClock(()=>ms,()=>tick)
    ms+=wall
    tick+=elapsed
    a.throws(now)
  }
  let ms=1000000,tick=0
  const now=sessionClock(()=>ms,()=>tick)
  ms+=89999
  tick+=90000
  a.throws(()=>candidate(raw,now()))
})
test('guided verification expires even if a temporary clock change made the sighting look recent',async()=>{
  const frozen=JSON.stringify({...sample,seenAt:1031})
  const f=fixture()
  await a.rejects(verify(frozen,command,1101,f.make,()=>101000,90000),/Guided setup expired/)
  a.deepEqual(f.actions,[])
  let ms=89000
  await a.rejects(verify(frozen,command,1089,cfg=>{
    const io=f.make(cfg)
    return {...io,sample:async()=>{ms=90000;return io.sample()}}
  },()=>ms,90000),/Guided setup expired/)
  a.deepEqual(f.actions,['create','status','close'])
})
test('a simultaneous sighting and setup expiry gives only the guided client restart advice',async()=>{
  for(const guided of [true,false]){
    const f=fixture()
    let ms=89000
    await a.rejects(verify(raw,command,()=>1000+Math.floor(ms/1000),cfg=>{
      const io=f.make(cfg)
      return {...io,sample:async()=>{ms=90000;return io.sample()}}
    },()=>ms,guided?90000:Infinity),guided?/Guided setup expired/:/verification refused/)
    a.deepEqual(f.actions,['create','status','close'])
  }
})

test('a second scanner must hand over the exact compact line from this intake window',()=>{
 const {scannerRecord}=require('../setup/status.cjs')
 a.deepEqual(scannerRecord(raw,1000,1001),sample)
 const other={...sample,addressType:'random'}
 a.deepEqual(scannerRecord(JSON.stringify(other),999,1002),other)
 for(const args of [[raw,1001,1001],[raw,999,999],[raw,1000,1090],[raw,998,1088],
   [raw,NaN,1001],[raw,-1,1001],[raw,999.5,1001],[raw+' ',1000,1001],
   [JSON.stringify({...other,address:other.address.toLowerCase()}),999,1001],
   [JSON.stringify({seenAt:1000,...sample}),1000,1001],[raw.replace('1000','1e3'),1000,1001],
   [raw.replace('1000','1000,"seenAt":1000'),1000,1001]]){
   a.throws(()=>scannerRecord(...args))
 }
 a.equal(scannerRecord(raw,999,1088).seenAt,1000)
 a.deepEqual(candidate(' '+raw+' ',1001),sample) // Preserve the local paste route.
})
