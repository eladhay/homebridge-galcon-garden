'use strict'
// Listen for HAP events with real elapsed time, a simulated BLE wait and simulated valves.
// No timers are contacted. No sockets, no work in the live bridge, no active subscriptions there.
const a=require('node:assert/strict')
const {join}=require('node:path')
const {existsSync}=require('node:fs')
const {pathToFileURL}=require('node:url')
const {setTimeout:delay}=require('node:timers/promises')
const {register}=require('../platform')
const time=()=>performance.now()
async function measure(HomebridgeAPI,seconds,signal,run){
 const api=new HomebridgeAPI()
 try{return await run(api,seconds,signal)}
 catch(error){throw new Error(seconds+'s simulated valve failed',{cause:error})}
 finally{api.emit('shutdown')}
}
async function exercise(api,seconds,signal){
 const origin=time()
 const updates=[],wire=[],modes=[],faults=[],log=[]
 let Type,device,seq=0,started,end=0
 const io={identity:'synthetic-elapsed-'+seconds,homeSession:true,followManual:true,ready:true,localCountdown:true,confirmsManualLimit:()=>true,async warm(){},
   async sample(){
     await delay(1200)
     const t=time(),left=Math.max(0,Math.ceil((end-t)/1000))
     return {active:left>0,mode:left?'manual':'idle',at:t,seconds:left,sequence:++seq,verified:true}
   },
   async request(op){
     wire.push(op.action)
     if(op.action!=='start'||op.seconds!==seconds||end)throw Error('unexpected')
     started=time();end=started+op.seconds*1000
     await delay(400)
   }
 }
 api.on('registerPlatform',(id,T)=>{Type=T})
 api.on('registerPlatformAccessories',items=>{a.equal(items.length,1);device=items[0]})
 register(api,()=>io,time)
 const platform=new Type({error(){throw Error('startup')},warn(m){log.push(m)}},
   {name:'Fixture',duration:seconds,maximumDuration:Math.max(300,seconds)})
 api.emit('didFinishLaunching')
 const service=device.getService(api.hap.Service.Valve)
 const c=key=>service.getCharacteristic(api.hap.Characteristic[key])
 a.equal(await c('Active').handleGetRequest(),0)
 c('RemainingDuration').on('change',e=>updates.push([Math.round(time()-origin),e.newValue]))
 c('InUse').on('change',e=>modes.push(e.newValue))
 c('StatusFault').on('change',e=>{if(e.newValue)faults.push(e.newValue)})
 await c('Active').handleSetRequest(1)
 // There are no reads from a client during the countdown. Only the plugin's own
 // monotonic watcher can publish intermediate time reports and the final zero.
 const finishBy=end+11500
 while(time()<finishBy&&(!updates.length||updates.at(-1)[1]!==0)){
   // Keep the isolated process alive without waking it several times a
   // second for hours. Homebridge itself supplies no pending listener.
   await delay(Math.max(300,Math.min(30000,end-time())),undefined,{signal})
 }
 const last=updates.at(-1),elapsed=last[0]-(started-origin)
 a.equal(platform.valve.latest?.mode,'idle')
 a.equal(last[1],0)
 a.ok(elapsed>=seconds*1000&&elapsed<seconds*1000+11000)
 a.deepEqual(wire,['start'])
 // HAP emits a change event on every updateValue(), including 1 -> 1.
 // Repeated telemetry is valid. Only a single on period ending in off is allowed.
 a.ok(modes.length>=2&&modes.at(-1)===0&&modes.slice(0,-1).every(v=>v===1))
 a.deepEqual(modes.filter((v,i)=>!i||v!==modes[i-1]),[1,0])
 a.deepEqual(faults,[])
 a.deepEqual(log,[])
 const gap=checkTimes(updates,seconds,end-origin)
 const result={seconds,events:updates.length,first:updates[0][1],last:last[1],elapsedMs:Math.round(elapsed),maxUpdateGapMs:gap,statusFaults:faults.length,start:wire.length,stop:0}
 console.log('Synthetic',JSON.stringify(result))
 return result
}
function checkTimes(updates,seconds,deadline){
 a.ok(updates.length>=6)
 a.ok(updates[0][1]<=seconds&&updates[0][1]>=seconds-4)
 a.ok(updates.every((r,i)=>!i||r[1]<updates[i-1][1]))
 for(const [t,reported] of updates){
   const expected=Math.max(0,Math.ceil((deadline-t)/1000))
   a.ok(Math.abs(expected-reported)<=1,'Countdown drift at '+t+' ms')
 }
 const gaps=updates.slice(1).map((r,i)=>r[0]-updates[i][0])
 a.ok(Math.max(...gaps)<16000,'Unexpected gap in simulated timer updates')
 return Math.max(...gaps)
}
async function together(HomebridgeAPI,durations,run=exercise){
 const controller=new AbortController()
 return Promise.all(durations.map(n=>measure(HomebridgeAPI,n,controller.signal,run)))
   .finally(()=>controller.abort())
}
async function main(){
 const root=process.env.HOMEBRIDGE_ROOT||'/usr/local/lib/node_modules/homebridge'
 const {HomebridgeAPI}=await import(pathToFileURL(['lib/api.js','dist/api.js'].map(f=>join(root,f)).find(existsSync)))
 const args=process.argv.slice(2)
 a.ok(!args.length||(args.length===1&&args[0]==='--extended'),'Use no flags or --extended')
 const durations=args.length?[3540,3600,3660,10800]:[60,120,180,240,300]
 console.log('Concurrent synthetic countdowns in seconds',durations,'No BLE adapter is loaded.')
 const results=await together(HomebridgeAPI,durations)
 console.log(JSON.stringify({synthetic:true,realClock:true,results}))
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1})
module.exports={checkTimes,together}
