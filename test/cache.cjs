'use strict'
// No listener or real timer. Use the host's in-memory PlatformAccessory serialization format.
const {strict:a}=require('node:assert')
const {pathToFileURL}=require('node:url')
const {join}=require('node:path')
const {existsSync}=require('node:fs')
const {register}=require('../platform')
const before=existsSync(join(__dirname,'field/platform.js'))?require('./field/platform').register:register
const copy=x=>JSON.parse(JSON.stringify(x))
async function main(){
 const root=process.env.HOMEBRIDGE_ROOT||'/usr/local/lib/node_modules/homebridge'
 const {HomebridgeAPI}=await import(pathToFileURL(['lib/api.js','dist/api.js'].map(f=>join(root,f)).find(existsSync)))
 const hb=new HomebridgeAPI().serverVersion
 const session=Object.freeze({})
 let restored=0
 function launch({state,factory=register,remaining=0,ready=true,offline=false,control=true,enabled=true,duration=60,maximumDuration=300,other=false,config={},failCache=false}={}){
   const api=new HomebridgeAPI(),p=api.platformAccessory,{Characteristic:C,Service:S}=api.hap
   let staged,warnings=0
   let Type,device,samples=0,registered=0,failed=0,now=5000
   const sent=[]
   const io={ready,homeSession:true,identity:other?'elsewhere':'fixture',localCountdown:control,confirmsManualLimit:()=>true,binding:{control},
     async warm(){},
     async sample(){
       ++samples
       if(offline)throw Error('link-transient')
       return {sequence:samples,verified:true,at:now,seconds:remaining,active:remaining>0,mode:remaining?'manual':'idle'}
     },
     async request(msg){
       sent.push(msg)
       remaining=msg.action==='start'?msg.seconds:0
     }}
   api.on('registerPlatform',(alias,T)=>{a.equal(alias,'GalconGarden');Type=T})
   api.on('registerPlatformAccessories',list=>{registered++;a.equal(list.length,1);device=list[0]})
   api.on('updatePlatformAccessories',list=>{
     a.equal(list.length,1)
     a.equal(list[0],device)
     a.equal(staged,undefined)
     if(failCache)throw Error("cache unavailable")
     staged=copy(p.serialize(device))
   })
   api.on('unregisterPlatformAccessories',()=>a.fail('deleted cached valve'))
   factory(api,()=>enabled?io:null,()=>now)
   const plugin=new Type({info(){},warn(){warnings++},error(){failed++}},{name:'Garden',duration,maximumDuration,enabled,enableControl:control,...config})
   if(state){
     device=p.deserialize(copy(state))
     plugin.configureAccessory(device)
     ++restored
   }
   api.emit('didFinishLaunching')
   a.equal(registered,state?0:1)
   a.equal(device.services.filter(s=>s.UUID===S.Valve.UUID).length,1)
   if(state)a.equal(device.UUID,state.UUID)
   const c=k=>device.getService(S.Valve).getCharacteristic(C[k])
   const get=k=>c(k).handleGetRequest(session)
   const set=(k,v)=>c(k).handleSetRequest(v,session)
   return {c,get,set,io,sent,failed,get warnings(){return warnings},get staged(){ return staged },samples:()=>samples,snapshot:()=>copy(p.serialize(device)),
     close:()=>api.emit('shutdown')}
 }

 // A status-only start on a new link is different from revocation. Its first
 // deliberate manual grant keeps the original zone preference.
 const initial=launch({control:false})
 const fresh=initial.snapshot()
 initial.close()
 const first=launch({state:fresh})
 a.equal(await first.get('IsConfigured'),1)
 a.deepEqual(first.sent,[])
 const granted=first.snapshot()
 first.close()
 // A stale host window can save the old manual settings after the owner
 // revoked them. A restored setting alone must not authorize a new Start.
 for(const revoke of [{control:false},{enabled:false}]){
   const off=launch({state:granted,...revoke})
   a.equal(off.failed,0)
   await a.rejects(off.set('Active',1))
   a.deepEqual(off.sent,[])
   const revoked=off.staged
   a.equal(revoked.context.gardenManualAccess,'revoked')
   off.close()
   const replay=launch({state:revoked})
   a.equal(await replay.get('IsConfigured'),0)
   await a.rejects(replay.set('Active',1))
   a.equal(replay.samples(),0)
   a.equal(await replay.get('Active'),0)
   a.deepEqual(replay.sent,[])
   a.equal(replay.staged.context.gardenZoneEnabled,false)
   const guarded=replay.staged
   replay.close()
   const reopened=launch({state:guarded,remaining:29})
   a.equal(await reopened.get('IsConfigured'),0)
   a.equal(await reopened.get('RemainingDuration'),29)
   await a.rejects(reopened.set('Active',1))
   await a.rejects(reopened.set('IsConfigured',1))
   await reopened.set('Active',0)
   a.equal(await reopened.get('Active'),0)
   a.deepEqual(reopened.sent,[{action:'stop'}])
   await reopened.set('IsConfigured',1)
   a.deepEqual(reopened.sent,[{action:'stop'}])
   const confirmed=reopened.staged
   reopened.close()
   const armed=launch({state:confirmed})
   a.equal(await armed.get('IsConfigured'),1)
   await armed.set('Active',1)
   await armed.set('Active',0)
   a.deepEqual(armed.sent,[{action:'start',seconds:60},{action:'stop'}])
   armed.close()
 }
 // A disabled configuration remains a revocation even when another field
 // prevents this particular boot from making it as far as a valid adapter.
 for(const invalid of [
   {enabled:false,config:{name:''}},{enabled:false,duration:3600},
   {control:false,config:{name:'x'.repeat(49)}},{control:false,other:true}
 ]){
   const off=launch({state:granted,...invalid})
   a.equal(off.staged.context.gardenManualAccess,'revoked')
   a.deepEqual(off.sent,[])
   off.close()
   const stale=launch({state:off.staged})
   a.equal(await stale.get('IsConfigured'),0)
   await a.rejects(stale.set('Active',1))
   a.equal(stale.samples(),0)
   a.deepEqual(stale.sent,[])
   stale.close()
 }
 // A synchronous cache failure during the first grant must not leave
 // Start enabled. Stopping a confirmed manual run remains possible.
 const failedSave=launch({state:fresh,failCache:true,remaining:29})
 a.equal(failedSave.warnings,1)
 a.equal(await failedSave.get('IsConfigured'),0)
 a.equal(failedSave.snapshot().context.gardenZoneEnabled,false)
 await a.rejects(failedSave.set('Active',1))
 a.equal(failedSave.samples(),0)
 a.equal(await failedSave.get('RemainingDuration'),29)
 await failedSave.set('Active',0)
 a.equal(await failedSave.get('Active'),0)
 await a.rejects(failedSave.set('IsConfigured',1))
 a.equal(await failedSave.get('IsConfigured'),0)
 a.deepEqual(failedSave.sent,[{action:'stop'}])
 failedSave.close()
 const seed=launch({factory:before})
 a.equal(await seed.get('Active'),0)
 await seed.set('SetDuration',300)
 await seed.set('Active',1)
 a.equal(await seed.get('InUse'),1)
 a.deepEqual(seed.sent,[{action:'start',seconds:300}])
 const state=seed.snapshot()
 a.equal(state.plugin,'homebridge-galcon-garden')
 a.equal(state.platform,'GalconGarden')
 seed.close()
 // Migrate a pre-upgrade accessory in place. Saving metadata must never send a control.
 const legacy=copy(state)
 for(const svc of legacy.services){
   svc.characteristics=svc.characteristics.filter(c=>!c.UUID.startsWith('000000D6-'))
   for(const c of svc.characteristics)if(c.UUID.startsWith('000000D4-'))c.props.maxValue=3600
 }
 const extended=launch({state:legacy,maximumDuration:10800})
 a.equal(extended.failed,0)
 a.equal(extended.staged.UUID,state.UUID)
 a.equal(extended.c('IsConfigured').value,1)
 a.equal(extended.c('RemainingDuration').props.maxValue,10800)
 a.equal(extended.c('SetDuration').props.maxValue,10800)
 a.equal(await extended.get('SetDuration'),60)
 a.deepEqual(extended.sent,[])
 extended.close()
 const reopened=launch({state:extended.staged,maximumDuration:10800,remaining:10799})
 a.equal(reopened.staged,undefined)
 a.equal(await reopened.get('RemainingDuration'),10799)
 a.deepEqual(reopened.sent,[])
 reopened.close()
 // Closing a zone gates new starts across restores, including missing status.
 const pause=launch({state:extended.staged,maximumDuration:10800})
 await pause.set('IsConfigured',0)
 a.equal(await pause.get('IsConfigured'),0)
 a.equal(pause.staged.context.gardenZoneEnabled,false)
 await a.rejects(pause.set('Active',1))
 a.deepEqual(pause.sent,[])
 a.equal(pause.samples(),0)
 pause.close()
 const disabled=launch({state:pause.staged,maximumDuration:10800,remaining:3670})
 a.equal(await disabled.get('IsConfigured'),0)
 await a.rejects(disabled.set('Active',1))
 a.equal(await disabled.get('RemainingDuration'),3670)
 await a.rejects(disabled.set('IsConfigured',1))
 await disabled.set('Active',0)
 a.deepEqual(disabled.sent,[{action:'stop'}])
 await disabled.set('IsConfigured',1)
 a.equal(disabled.staged.context.gardenZoneEnabled,true)
 a.deepEqual(disabled.sent,[{action:'stop'}])
 disabled.close()
 const restoredZone=launch({state:disabled.staged,maximumDuration:10800})
 a.equal(await restoredZone.get('IsConfigured'),1)
 a.deepEqual(restoredZone.sent,[])
 restoredZone.close()
 // An archived On flag may be stale. A restarted instance must query first.
 for(const seconds of [0,17,239]){
   const t=launch({state,remaining:seconds,maximumDuration:120})
   a.equal(t.failed,0)
   a.equal(t.c('StatusFault').value,1)
   a.equal(await t.get('SetDuration'),60)
   a.equal(t.c('SetDuration').props.maxValue,120)
   a.deepEqual(await Promise.all(['Active','InUse','RemainingDuration','StatusFault'].map(t.get)),
     [Number(!!seconds),Number(!!seconds),seconds,0])
   a.equal(t.samples(),1)
   a.deepEqual(t.sent,[])
   await a.rejects(t.set('SetDuration',180))
   await a.rejects(t.set('SetDuration',61))
   a.equal(await t.get('SetDuration'),60)
   if(seconds){
     // An owner can stop their earlier run even after reducing the future cap.
     await t.set('Active',0)
     a.equal(await t.get('RemainingDuration'),0)
     a.deepEqual(t.sent,[{action:'stop'}])
   }
   t.close()
 }
 const down=launch({state,offline:true,ready:false})
 await a.rejects(down.get('Active'))
 a.equal(await down.get('StatusFault'),1)
 await a.rejects(down.set('Active',1))
 a.deepEqual(down.sent,[])
 down.close()
 for(const options of [{other:true},{enabled:false},{duration:180,maximumDuration:60}]){
   const t=launch({state,...options})
   a.equal(t.failed,+!('enabled' in options))
   a.equal(await t.get('StatusFault'),1)
   await a.rejects(t.get('Active'))
   for(const value of [0,1])await a.rejects(t.set('Active',value))
   await a.rejects(t.set('SetDuration',120))
   a.deepEqual(t.sent,[])
   a.equal(t.samples(),0)
   t.close()
 }
 const ro=launch({state,control:false,maximumDuration:60})
 a.equal(await ro.get('Active'),0)
 await a.rejects(ro.set('Active',1))
 a.deepEqual(ro.sent,[])
 const current=ro.snapshot()
 ro.close()
 // An instance-only duration guard must be installed afresh on a
 // deserialized valve, with the same accessory UUID and no stale handler.
 const guard=launch({state:current,duration:10800,maximumDuration:10800})
 a.equal(guard.staged.context.gardenZoneEnabled,false)
 guard.close()
 const combined=launch({state:guard.staged,duration:10800,maximumDuration:10800})
 a.equal(await combined.get('IsConfigured'),0)
 await combined.set('IsConfigured',1)
 await new Promise(resolve=>setImmediate(resolve))
 const invalid=await Promise.allSettled([combined.set('Active',1),combined.set('SetDuration',59)])
 a.ok(invalid.every(r=>r.status==='rejected'))
 a.deepEqual(combined.sent,[])
 await Promise.all([combined.set('Active',1),combined.set('SetDuration',60)])
 a.equal(await combined.get('RemainingDuration'),60)
 await combined.set('Active',0)
 a.deepEqual(combined.sent,[{action:'start',seconds:60},{action:'stop'}])
 a.equal(combined.snapshot().UUID,state.UUID)
 combined.close()
 // Reapply the field settings after a narrower cap.
 const old=launch({state:current,factory:before})
 a.equal(old.failed,0)
 a.equal(await old.get('SetDuration'),60)
 a.equal(old.c('SetDuration').props.maxValue,300)
 a.equal(await old.get('Active'),0)
 a.deepEqual(old.sent,[])
 old.close()
 console.log(JSON.stringify({hb,synthetic:true,restored,fieldToPreview:before!==register,automaticCommands:0,staleOnDiscarded:true,remainingRecovered:true,stopPreserved:true}))
}
main().catch(e=>{console.error(e);process.exitCode=1})
