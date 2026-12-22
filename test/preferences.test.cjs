'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {join}=require('node:path')
const {pathToFileURL}=require('node:url')
const {existsSync}=require('node:fs')
const {register}=require('../platform')
const {Valve}=require('../valve')
const schema=require('../config.schema.json').schema
const {Adapter}=require('../transport')
const {makeAdapter}=require('../index')
const target={address:Array(6).fill('CA').join(':'),addressType:'public',enabled:true}
const silent=()=>{throw Error('No radio worker in this test')}
test('unconfigured entries are inert and enabled entries use the bounded Home session by default',()=>{
 a.equal(makeAdapter({},'linux',silent),null)
 a.equal(makeAdapter({...target,enabled:'true'},'linux',silent),null)
 a.throws(()=>makeAdapter(target,'darwin',silent))
 const io=makeAdapter(target,'linux',silent)
 a.equal(io.homeSession,true);a.equal(io.binding.control,false);a.equal(io.child,undefined)
 io.close()
})
test('duration and upper bound must be whole minutes and agree before opening a worker',()=>{
 for(const maximumDuration of [0,1,-1,90,305,10860,null,true,'60',NaN])a.throws(()=>makeAdapter({...target,maximumDuration},'linux',silent))
 for(const duration of [0,1,100,240,360,null,'60'])a.throws(()=>makeAdapter({...target,maximumDuration:120,duration},'linux',silent))
 for(const key of ['duration','maximumDuration']){
   a.equal(schema.properties[key].maximum,10800)
   a.equal(schema.properties[key].multipleOf,60)
 }
 a.equal(schema.properties.enabled.default,false)
 a.equal(schema.properties.enableControl.default,false)
 a.equal(schema.properties.duration.default,60)
 a.equal(schema.properties.maximumDuration.default,300)
})
test('duration cap applies below the Home controls as well',async()=>{
 for(const cap of [60,120,180,240,300,360,3540,3600,3660,7200,10740,10800]){
   let arming=0,requests=0
   const v=new Valve({},60,()=>{},()=>0,8500,cap)
   v.setDuration(cap)
   a.throws(()=>v.setDuration(cap+60))
   const io=new Adapter({...target,enableControl:true,maximumDuration:cap},()=>{arming++})
   io.ready=true;io.child={}
   const start=new AbortController(), stop=new AbortController()
   io.exchange=async(signal,op)=>{
     if(op.action==='sample')return signal===start.signal ? {mode:'idle',seconds:0} : {mode:'manual',seconds:cap}
     requests++
     return {ack:true}
   }
   await io.sample(start.signal)
   await a.rejects(io.request({action:'start',seconds:cap+60},start.signal),/Invalid/)
   a.equal(requests,0)
   await io.request({action:'start',seconds:cap},start.signal)
   await io.sample(stop.signal)
   await io.request({action:'stop'},stop.signal)
   a.equal(requests,2);a.equal(arming,0)
   io.child=undefined;io.close();v.close()
 }
})
async function launch(config,cache=null,enabled=true,identity='sample'){
 const root=process.env.HOMEBRIDGE_ROOT||'/usr/local/lib/node_modules/homebridge'
 const file=['lib/api.js','dist/api.js'].map(f=>join(root,f)).find(existsSync)
 const {HomebridgeAPI}=await import(pathToFileURL(file))
 let type,device=cache,registers=0,seq=0,writes=[],errors=0,until=0
 const api=new HomebridgeAPI()
 const io={ready:true,identity,localCountdown:true,homeSession:true,async warm(){},
   async sample(){return {mode:until?'manual':'idle',seconds:until,active:!!until,sequence:++seq,at:1000,verified:true}},
   async request(cmd){writes.push(cmd);until=cmd.seconds||0}}
 api.on('registerPlatform',(_,Type)=>{type=Type})
 api.on('registerPlatformAccessories',items=>{registers++;device=items[0]})
 register(api,()=>enabled?io:null,()=>1000)
 const plugin=new type({warn(){},error(){errors++}},{name:'Garden',...config})
 if(cache)plugin.configureAccessory(cache)
 api.emit('didFinishLaunching')
 const char=k=>device.getService(api.hap.Service.Valve).getCharacteristic(api.hap.Characteristic[k])
 const get=k=>char(k).handleGetRequest()
 const set=(k,v,session)=>char(k).handleSetRequest(v,session)
 return {get,set,char,plugin,api,io,device,registers,writes,errors,close:()=>api.emit('shutdown')}
}
const full={duration:10800,maximumDuration:10800}
const phone=Object.freeze({})
async function together(x,fields){
 return Promise.allSettled(fields.map(([key,value,client=phone])=>x.set(key,value,client||undefined)))
}
for(const order of ['Active first','duration first']){
 const pair=(seconds,client=phone)=>{
   const fields=[['Active',1],['SetDuration',seconds,client]]
   return order==='Active first'?fields:fields.reverse()
 }
 const index=order==='Active first'?0:1
 test(order+' uses the new time for a single Start, including a joined status read',async()=>{
   for(const read of [false,true])for(const seconds of [60,3660,10800]){
     const x=await launch({...full,duration:seconds===60?10800:60})
     try{
       const joined=read?x.get('Active'):null
       const result=await together(x,pair(seconds))
       if(joined)a.equal(await joined,1)
       a.deepEqual(result.map(r=>r.status),['fulfilled','fulfilled'])
       a.deepEqual(x.writes,[{action:'start',seconds}])
       a.equal(await x.get('SetDuration'),seconds)
       a.equal(await x.get('RemainingDuration'),seconds)
       await x.set('Active',0,phone)
       a.deepEqual(x.writes.at(-1),{action:'stop'})
     }finally{x.close()}
   }
 })
 test(order+' rejects a stale longer Start after the same valve is capped at one minute',async()=>{
   const prior=await launch({duration:60,maximumDuration:300})
   try{await prior.set('SetDuration',300,phone)}finally{prior.close()}
   const x=await launch({duration:60,maximumDuration:60},prior.device)
   try{
     a.equal(x.registers,0)
     a.equal(x.errors,0)
     a.equal(x.char('SetDuration').props.maxValue,60)
     a.equal(await x.get('SetDuration'),60)
     const stale=await together(x,pair(300))
     a.equal(stale[index].status,'rejected')
     a.equal(stale[1-index].reason,x.api.hap.HAPStatus.INVALID_VALUE_IN_REQUEST)
     a.deepEqual(x.writes,[])
     a.equal(await x.get('SetDuration'),60)
     const accepted=await together(x,pair(60))
     a.deepEqual(accepted.map(r=>r.status),['fulfilled','fulfilled'])
     a.equal(await x.get('RemainingDuration'),60)
     await x.set('Active',0,phone)
     a.deepEqual(x.writes,[{action:'start',seconds:60},{action:'stop'}])
   }finally{x.close()}
 })
 test(order+' rejects invalid times without falling back to three hours',async()=>{
   // 61 reaches the plugin. Values outside the advertised range or type
   // can be rejected by HAP before it calls the duration setter.
   for(const bad of [59,61,10860,'60',60.5])for(const read of [false,true]){
     const x=await launch(full)
     try{
       const joined=read?x.get('Active').catch(()=>{}):null
       const result=await together(x,pair(bad))
       await joined
       a.deepEqual(x.writes,[],String(bad))
       a.equal(result[index].status,'rejected')
       a.equal(result[1-index].reason,x.api.hap.HAPStatus.INVALID_VALUE_IN_REQUEST)
       a.equal(await x.get('SetDuration'),10800)
       await x.set('SetDuration',60,phone)
       await x.set('Active',1,phone)
       a.deepEqual(x.writes,[{action:'start',seconds:60}])
     }finally{x.close()}
   }
 })
 test(order+' never combines different or missing controller identities',async()=>{
   for(const client of [Object.freeze({}),null]){
     const x=await launch(full)
     try{
       const result=await together(x,pair(60,client))
       a.equal(result[index].status,'rejected')
       a.deepEqual(x.writes,[])
     }finally{x.close()}
   }
 })
 test(order+' leaves duplicate or disabled requests unable to extend a run',async()=>{
   const x=await launch({maximumDuration:10800})
   try{
     await x.set('Active',1,phone)
     await together(x,pair(10800))
     a.equal(await x.get('RemainingDuration'),60)
     a.deepEqual(x.writes,[{action:'start',seconds:60}])
     await x.set('Active',0,phone)
     await x.set('IsConfigured',0,phone)
     const blocked=await together(x,pair(60))
     a.equal(blocked[index].status,'rejected')
     a.deepEqual(x.writes,[{action:'start',seconds:60},{action:'stop'}])
   }finally{x.close()}
 })
}
test('an ambiguous group or zone change cannot start water',async()=>{
 const on=['Active',1], time=['SetDuration',60], off=['Active',0]
 for(const fields of [[on,time,time],[time,on,time],[time,time,on],[on,time,off],[off,time,on],
   [on,['IsConfigured',0]],[['IsConfigured',0],on],[['IsConfigured',1],on]]){
   const x=await launch(full)
   try{
     if(fields[0][0]==='IsConfigured'&&fields[0][1]===1)await x.set('IsConfigured',0,phone)
     const result=await together(x,fields)
     a.deepEqual(x.writes,[],JSON.stringify(fields))
     a.equal(result[fields.indexOf(on)].status,'rejected')
   }finally{x.close()}
 }
})
test('a new turn cannot change a pending Start, and Stop still wins',async()=>{
 for(const stop of [true,false]){
   const x=await launch(full)
   try{
     const request=together(x,[['Active',1],['SetDuration',60]])
     await Promise.resolve()
     const later=x.set('SetDuration',10800,phone)
     const cancel=stop?x.set('Active',0,phone):null
     await a.rejects(later)
     await request
     await cancel
     a.deepEqual(x.writes,stop?[]:[{action:'start',seconds:60}])
   }finally{x.close()}
 }
})
test('a bad duration never blocks an explicit Stop in either order',async()=>{
 for(const reverse of [false,true]){
   const x=await launch(full)
   try{
     await x.set('Active',1,phone)
     const fields=[['SetDuration',59],['Active',0]]
     const result=await together(x,reverse?fields.reverse():fields)
     a.equal(result[reverse?0:1].status,'fulfilled')
     a.deepEqual(x.writes,[{action:'start',seconds:10800},{action:'stop'}])
   }finally{x.close()}
 }
})
test('a rejected duplicate preserves the confirmed countdown and its original watcher',async()=>{
 for(const invalid of [59,61])for(const reverse of [false,true]){
   const x=await launch({})
   x.io.followManual=true
   try{
     await x.set('Active',1,phone)
     const v=x.plugin.valve, {watchUntil,watcher,latest}=v
     a.ok(watcher&&latest&&watchUntil)
     const fields=[['Active',1],['SetDuration',invalid]]
     const results=await together(x,reverse?fields.reverse():fields)
     a.ok(results.every(r=>r.status==='rejected'))
     a.equal(v.latest,latest)
     a.equal(v.watcher,watcher)
     a.equal(v.watchUntil,watchUntil)
     a.equal(x.char('StatusFault').value,0)
     await a.rejects(x.set('IsConfigured',0,phone))
     a.deepEqual(x.writes,[{action:'start',seconds:60}])
     await x.set('Active',0,phone)
     a.deepEqual(x.writes.at(-1),{action:'stop'})
   }finally{x.close()}
 }
})
test('a refused tap leaves an earlier read and its real result alone',async()=>{
 for(const state of ['manual','idle','lost']){
   const x=await launch(full)
   try{
     const v=x.plugin.valve
     if(state==='manual')await x.set('Active',1,phone)
     if(state==='lost')x.io.sample=async()=>{throw Error('lost')}
     v.latest=undefined
     const read=x.get('Active')
     const result=together(x,[['Active',1],['SetDuration',61]])
     if(state==='lost')await a.rejects(read)
     else a.equal(await read,Number(state==='manual'))
     a.ok((await result).every(r=>r.status==='rejected'))
     a.equal(x.char('StatusFault').value,Number(state==='lost'))
     a.equal(x.writes.length,Number(state==='manual'))
   }finally{x.close()}
 }
})
test('enabling a zone can set a shorter time in either order but cannot start in the same group',async()=>{
 for(const reverse of [true,false])for(const withStart of [true,false]){
   const x=await launch(full)
   try{
     await x.set('IsConfigured',0,phone)
     const fields=[['IsConfigured',1],['SetDuration',60]]
     if(reverse)fields.reverse()
     if(withStart)fields.splice(1,0,['Active',1])
     const result=await together(x,fields)
     a.deepEqual(result.map(r=>r.status),fields.map(([k])=>k==='Active'?'rejected':'fulfilled'))
     a.deepEqual(x.writes,[])
     a.equal(await x.get('SetDuration'),60)
     await x.set('Active',1,phone)
     a.deepEqual(x.writes,[{action:'start',seconds:60}])
   }finally{x.close()}
 }
})
test('duration guard stays local to this accessory and detaches on shutdown',async()=>{
 const x=await launch(full)
 const field=x.char('SetDuration')
 const proto=Object.getPrototypeOf(field)
 a.equal(Object.getOwnPropertyDescriptor(field,'handleSetRequest').enumerable,false)
 a.notEqual(field.handleSetRequest,proto.handleSetRequest)
 x.close()
 a.equal(field.handleSetRequest,proto.handleSetRequest)
 const y=await launch(full,x.device)
 try{
   a.ok((await together(y,[['Active',1],['SetDuration',59]])).every(r=>r.status==='rejected'))
   await y.set('Active',1,phone)
   delete field.handleSetRequest
   await a.rejects(y.set('Active',1,phone))
   await y.set('Active',0,phone)
   await a.rejects(y.set('Active',1,phone))
   a.deepEqual(y.writes,[{action:'start',seconds:10800},{action:'stop'}])
   a.equal(await y.get('Active'),0)
 }finally{y.close()}
})
test('a busy zone change and time edit never claim they were saved',async()=>{
 const x=await launch(full)
 try{
   const result=await together(x,[['Active',1],['IsConfigured',0],['SetDuration',60]])
   a.ok(result.every(r=>r.status==='rejected'))
   a.equal(await x.get('IsConfigured'),1)
   a.equal(await x.get('SetDuration'),10800)
   a.deepEqual(x.writes,[])
 }finally{x.close()}
})
test('a host with an existing duration override can report status and Stop but cannot Start',async()=>{
 const x=await launch(full)
 x.close()
 const field=x.char('SetDuration')
 const original=field.handleSetRequest
 const custom=function(...args){return Reflect.apply(original,this,args)}
 Object.defineProperty(field,'handleSetRequest',{value:custom,configurable:true})
 const y=await launch(full,x.device)
 try{
   a.equal(field.handleSetRequest,custom)
   await a.rejects(y.set('Active',1,phone))
   let running=true,n=0
   y.io.sample=async()=>({active:running,seconds:running?55:0,mode:running?'manual':'idle',sequence:++n,verified:true,at:1000})
   y.io.request=async cmd=>{y.writes.push(cmd);running=false}
   a.equal(await y.get('Active'),1)
   await y.set('Active',0,phone)
   a.equal(await y.get('Active'),0)
   a.deepEqual(y.writes,[{action:'stop'}])
 }finally{y.close()}
 a.equal(field.handleSetRequest,custom)
})
test('cached accessories adopt a lower restart limit without changing UUID or extending active runs',async()=>{
 const x=await launch({duration:300,maximumDuration:300})
 a.equal(x.registers,1)
 a.equal(await x.get('SetDuration'),300)
 x.close()
 const y=await launch({duration:60,maximumDuration:120},x.device)
 a.equal(y.registers,0);a.equal(y.errors,0)
 a.equal(y.device.UUID,x.device.UUID)
 a.equal(y.char('SetDuration').props.maxValue,120)
 a.equal(await y.get('SetDuration'),60)
 await y.set('SetDuration',120)
 await y.set('Active',1)
 await y.set('SetDuration',60)
 a.equal(await y.get('RemainingDuration'),120)
 await y.set('Active',0)
 a.deepEqual(y.writes,[{action:'start',seconds:120},{action:'stop'}])
 y.close()
 const z=await launch({duration:300,maximumDuration:300},y.device)
 a.equal(await z.get('SetDuration'),300)
 a.equal(z.char('SetDuration').props.maxValue,300)
 z.close()
})
test('invalid limits and disabled or mismatched cached accessories cannot return stale success',async()=>{
 const old=await launch({})
 await old.get('Active')
 old.close()
 for(const [cfg,on,id] of [[{maximumDuration:120,duration:300},true,'sample'],[{},false,'sample'],[{},true,'other']]){
   const x=await launch(cfg,old.device,on,id)
   a.equal(x.registers,0)
   a.equal(x.plugin.valve,undefined)
   a.equal(await x.get('StatusFault'),1)
   for(const k of ['Active','InUse','RemainingDuration','SetDuration'])await a.rejects(x.get(k))
   await a.rejects(x.set('Active',1))
   a.deepEqual(x.writes,[])
   x.close()
 }
 const y=await launch({},old.device)
 a.equal(y.registers,0);a.equal(await y.get('Active'),0);a.equal(await y.get('StatusFault'),0)
 y.close()
})
test('all 15 short start and limit combinations work with an actual HAP valve',async()=>{
 let count=0
 for(const maximumDuration of [60,120,180,240,300]){
   for(let duration=60;duration<=maximumDuration;duration+=60){
     const x=await launch({maximumDuration,duration})
     a.equal(x.registers,1)
     a.equal(x.errors,0)
     const props=x.char('SetDuration').props
     a.equal(props.minValue,60)
     a.equal(props.minStep,60)
     a.equal(props.maxValue,maximumDuration)
     a.equal(await x.get('SetDuration'),duration)
     await x.set('Active',1)
     a.equal(await x.get('RemainingDuration'),duration)
     a.deepEqual(x.writes,[{action:'start',seconds:duration}])
     await x.set('Active',0)
     a.equal(await x.get('RemainingDuration'),0)
     count++
     x.close()
   }
 }
 a.equal(count,15)
})
