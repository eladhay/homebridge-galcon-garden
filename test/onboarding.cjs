'use strict'
// Load the real platform against in-memory HAP with no adapter or radio code installed.
const {strict:a}=require('node:assert')
const {pathToFileURL}=require('node:url')
const {join}=require('node:path')
const {existsSync}=require('node:fs')

const S=require('../demo/setup')
const peer={name:'GL7001A--'+'B'.repeat(7),address:Array(6).fill('C8').join(':'),addressType:'public',connectable:true,services:[S.uuid(256)]}
function configure(allow,duration=60){
  const evidence={address:peer.address,addressType:peer.addressType,services:S.profile(),refreshed:true,mode:'idle',remaining:0}
  return S.configure({selected:peer.name,rows:[peer],confirmed:true,evidence,allow,duration,name:'Herb Garden'})
}
async function exercise(register){
 const root=process.env.HOMEBRIDGE_ROOT||'/usr/local/lib/node_modules/homebridge'
 const {HomebridgeAPI}=await import(pathToFileURL(['lib/api.js','dist/api.js'].map(f=>join(root,f)).find(existsSync)))
 const apiVersion=new HomebridgeAPI().serverVersion
 function create(cfg,cache=null,identity='sample-a'){
  const api=new HomebridgeAPI(),calls=[],faults=[]
  let Type,device=cache,registered=0,now=9500,seq=0,end=0
  const io={identity,localCountdown:cfg.enableControl===true,confirmsManualLimit:()=>true,binding:{control:cfg.enableControl===true},ready:true,homeSession:true,
   async warm(){},
   async sample(){
    const seconds=Math.max(0,Math.ceil((end-now)/1000))
    return {sequence:++seq,at:now,active:seconds!==0,mode:seconds?'manual':'idle',seconds,verified:true}
   },
   async request(cmd){
     calls.push(cmd.action)
     end=cmd.action==='start'?now+cmd.seconds*1000:0
   }}
  api.on('registerPlatform',(id,K)=>{a.equal(id,'GalconGarden');Type=K})
  api.on('registerPlatformAccessories',items=>{a.equal(items.length,1);registered++;device=items[0]})
  register(api,options=>{a.equal(options,cfg);return io},()=>now)
  const plugin=new Type({error(text){faults.push(text)},warn(){}},cfg)
  if(cache)plugin.configureAccessory(cache)
  api.emit('didFinishLaunching')
  const c=key=>device.getService(api.hap.Service.Valve).getCharacteristic(api.hap.Characteristic[key])
  return {api,plugin,device,registered,calls,faults,c,get:key=>c(key).handleGetRequest(),
    set:(key,val)=>c(key).handleSetRequest(val),tick:ms=>{now+=ms},close:()=>api.emit('shutdown')}
 }
 const view=create(configure(false))
 a.equal(view.registered,1)
 a.equal(view.faults.length,0)
 a.equal(await view.get('Active'),0)
 a.equal(await view.get('SetDuration'),60)
 for(const value of [1,0])await a.rejects(view.set('Active',value))
 await view.set('SetDuration',300)
 await a.rejects(view.set('Active',1))
 a.deepEqual(view.calls,[])
 const key=view.device.UUID
 view.close()
 const allow=create(configure(true,180),view.device)
 a.equal(allow.registered,0)
 a.equal(allow.device.UUID,key)
 a.equal(allow.faults.length,0)
 a.equal(await allow.get('SetDuration'),180)
 await allow.set('Active',1)
 a.equal(await allow.get('RemainingDuration'),180)
 allow.tick(7000)
 a.equal(await allow.get('RemainingDuration'),173)
 await allow.set('Active',0)
 a.equal(await allow.get('Active'),0)
 a.deepEqual(allow.calls,['start','stop'])
 allow.close()
 const disabled=create(configure(false),allow.device)
 a.equal(disabled.registered,0)
 a.equal(disabled.device.UUID,key)
 a.equal(await disabled.get('RemainingDuration'),0)
 await a.rejects(disabled.set('Active',1))
 a.deepEqual(disabled.calls,[])
 disabled.close()
 const wrong=create(configure(true),disabled.device,'sample-other')
 a.equal(wrong.registered,0)
 a.equal(wrong.faults.length,1)
 a.equal(wrong.plugin.valve,undefined)
 a.deepEqual(wrong.calls,[])
 wrong.close()
 return {apiVersion,synthetic:true,controlsBlocked:true,reused:true,defaultSeconds:180,revoked:true,mismatchBlocked:true}
}
module.exports = {exercise}
if (require.main === module) {
  exercise(require('../platform').register).then(report=>console.log(JSON.stringify(report)))
    .catch(e=>{console.error(e);process.exitCode=1})
}
