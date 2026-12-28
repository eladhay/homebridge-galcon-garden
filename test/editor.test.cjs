'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {initial,update,readResult,stageDraft}=require('../homebridge-ui/public/editor')
const {verify}=require('../setup/status.cjs')
const {normalize}=require('../transport')
const {durationSettings}=require('../valve')
const blueprint={platform:'GalconGarden',name:'Garden',address:Array(6).fill('C2').join(':'),addressType:'public',enabled:true,enableControl:false,maximumDuration:300,duration:60}
const prior={...blueprint,_bridge:{name:'Sample bridge'},_comment:'Keep this'}
const selection={enabled:true,name:'Flower bed',enableControl:false,duration:60,maximumDuration:300,ack:false}
test('the packed page disables Save before the external editor can fail to load',()=>{
 const html=require('node:fs').readFileSync(require.resolve('../homebridge-ui/public/index.html'),'utf8')
 const first=html.match(/^<script>([^<]+)<\/script>/)
 a.ok(first,'Guard must load before the panel and editor')
 const {runInNewContext}=require('node:vm')
 const calls=[]
 const homebridge={disableSaveButton(){calls.push('disable')},enableSaveButton(){calls.push('enable')}}
 runInNewContext(first[1],{window:{homebridge}})
 a.deepEqual(calls,['disable'])
 runInNewContext(first[1],{window:{}})
 runInNewContext(first[1],{window:{homebridge:{disableSaveButton:homebridge.disableSaveButton}}})
 a.deepEqual(calls,['disable'])
 a.match(html,/close without saving/i)
})
test('status and editor reject a static address with no random bits set',()=>{
 const address=['c0',...Array(5).fill('00')].join(':')
 const bad={...blueprint,address,addressType:'random'}
 for(const validate of [normalize,v=>readResult(JSON.stringify(v))]){
   a.throws(()=>validate(bad))
   a.equal(validate({...bad,addressType:'public'}).address,address.toUpperCase())
   a.equal(validate({...bad,address:address.slice(0,-1)+'1'}).address,address.toUpperCase().slice(0,-1)+'1')
 }
})
test('HOOBS plugin-scoped blocks omit the alias, unrelated blocks still fail',()=>{
 const {hostBlocks}=require('../homebridge-ui/public/editor')
 const scoped={...blueprint};delete scoped.platform
 a.deepEqual(hostBlocks([scoped]),[blueprint])
 a.equal(initial(hostBlocks([scoped])).known.address,blueprint.address)
 a.equal('platform' in scoped,false)
 for(const extra of [{platform:'Unknown'},{accessory:'Other'},{plugin_map:{plugin_name:'other'}}])
   a.throws(()=>initial(hostBlocks([{...scoped,...extra}])))
 a.throws(()=>readResult(JSON.stringify(scoped)))
})
test('the exact qualified Homebridge alias is valid only in host configuration',()=>{
 const {hostBlocks}=require('../homebridge-ui/public/editor')
 const qualified={...prior,platform:'homebridge-galcon-garden.GalconGarden'}
 const blocks=hostBlocks([qualified])
 a.deepEqual(blocks,[prior])
 a.deepEqual(update(blocks,selection),[{...prior,name:selection.name}])
 a.throws(()=>initial(hostBlocks([{...qualified,platform:'other.GalconGarden'}])))
 a.throws(()=>readResult(JSON.stringify({...blueprint,platform:qualified.platform})))
})
test('the local enrollment helper result goes directly into a safe status-only entry',async()=>{
 const name='GL7001A--'+'F'.repeat(7)
 const {address,addressType}=blueprint
 const payload=JSON.stringify({name,address,addressType,seenAt:50})
 const output=await verify(payload,'STATUS '+name,75,cfg=>({
   binding:normalize(cfg),sample:async()=>({active:false,verified:true,mode:'idle',seconds:0}),close(){}}))
 const raw=JSON.stringify(output,null,2)
 a.deepEqual(update([],{...selection,raw}),[{...blueprint,name:selection.name}])
 a.throws(()=>update([],{...selection,raw,enableControl:true,ack:true}))
 a.throws(()=>update([],{...selection,raw,enabled:false}))
 a.throws(()=>readResult(JSON.stringify({...output,password:'fake'})))
 a.throws(()=>readResult(JSON.stringify({...output,enableControl:true})))
 a.throws(()=>readResult(JSON.stringify({...output,addressType:'dynamic'})))
})
test('a repeated or escaped identity field in the pasted result cannot select a timer',()=>{
 const raw=JSON.stringify(blueprint)
 const other=Array(6).fill('C3').join(':')
 for(const field of ['"address":"'+other+'"','"addr\\u0065ss":"'+other+'"',
   '"enabled":false','"enableControl":true','"platform":"Other"','"addressType":"random"']){
   const duplicate='{'+field+','+raw.slice(1)
   a.throws(()=>readResult(duplicate))
   a.throws(()=>update([],{...selection,raw:duplicate}))
 }
 a.deepEqual(readResult(raw.replaceAll(':C2','\\u003aC2')),
   {address:blueprint.address,addressType:blueprint.addressType})
})
test('changing control requires consent and preserves per-bridge configuration and identity',()=>{
 a.throws(()=>update([prior],{...selection,enableControl:true}))
 a.throws(()=>update([{...prior,enabled:false}],{...selection,enableControl:true,ack:true}))
 const [edited]=update([prior],{...selection,enableControl:true,ack:true,duration:120,maximumDuration:180})
 a.deepEqual(edited,{...prior,name:selection.name,enableControl:true,duration:120,maximumDuration:180})
 a.deepEqual(durationSettings(edited),{duration:120,maximumDuration:180})
 a.equal(prior.enableControl,false)
 const [paused]=update([edited],{...selection,enableControl:false,enabled:false})
 a.equal(paused.address,prior.address)
 a.equal(paused.enableControl,false)
 a.equal(paused.enabled,false)
})
test('a mismatched binding, second instance or unsupported value cannot be applied',()=>{
 for(const entries of [[prior,prior],[{...prior,platform:'Other'}],[{...prior,address:null}],[{...prior,addressType:'unspecified'}],[{...prior,enableControl:1}],[{...prior,duration:90}],null])a.throws(()=>initial(entries))
 for(const bad of [{name:' '},{name:'X\nY'},{duration:180,maximumDuration:120},{duration:80},{enableControl:'false'},{raw:JSON.stringify(blueprint)},{enabled:false,enableControl:true,ack:true}])a.throws(()=>update([prior],{...selection,...bad}))
})
test('extending manual control needs separate consent and preserves the one minute default',()=>{
 const changed={...selection,ack:true,enableControl:true,maximumDuration:10800}
 a.throws(()=>update([prior],changed))
 const [long]=update([prior],{...changed,longAck:true})
 a.deepEqual(durationSettings(long),{maximumDuration:10800,duration:60})
 a.equal(long.address,prior.address)
 a.throws(()=>update([long],{...changed,maximumDuration:10860,longAck:true}))
 a.throws(()=>update([long],changed),/consent/)
 a.throws(()=>update([long],{...changed,longAck:true,ack:false}),/consent/)
 a.deepEqual(update([long],{...changed,longAck:true}),[long])
})

test('plugin draft saves and removals preserve the configured valve and manual preferences',()=>{
 const codec=require('../demo/draft')
 const Plan=require('../demo/planner')
 const now=Date.UTC(2027,0,1)
 const draft={version:1,mode:'weekly',zone:'UTC',minutes:85,
   plan:{days:[1,3],starts:[null,'04:00',null,'13:00']},rain:{enabled:true,chance:80,minimum:3}}
 const panel={encode:()=>codec.encode(draft,Plan,now)}
 const existing=update([prior],selection)
 const [saved]=stageDraft(existing,'store',panel)
 a.deepEqual(codec.decode(saved.programDraft,Plan,now),draft)
 a.equal(saved.enableControl,false)
 a.deepEqual(durationSettings(saved),{duration:60,maximumDuration:300})
 a.equal(normalize(saved).control,false)
 a.deepEqual(stageDraft([saved],'clear',panel),existing)
 a.ok(!Object.hasOwn(existing[0],'programDraft'))
 a.deepEqual(stageDraft([saved],'keep',null),[saved])
})
test('cannot stage unknown actions or save an invalid draft',()=>{
 const guard={encode(){throw Error('invalid plan')}}
 a.deepEqual(stageDraft([prior],'keep',guard),[prior])
 for(const action of ['store','clear','start',undefined])
   a.throws(()=>stageDraft([prior],action,guard))
 a.throws(()=>stageDraft([prior],'store',null))
 a.throws(()=>stageDraft([prior],'store',{encode:()=>({action:'start'})}))
 a.throws(()=>stageDraft([prior],'store',{encode:()=>' '.repeat(2049)}))
})
// Exercise the host's Apply handler, including its lock, without a browser or bridge.
async function draftEditor(block,host,clock={}){
 const fields={},writes=[]
 const field=id=>fields[id]??={value:'',options:[],classList:{toggle(){}},
   setAttribute(key,value){this[key]=value},
   add(item){this.options.push(item)},focus(){}}
 const action=field('draftAction')
 action.value='keep'
 action.options=['keep','store','clear'].map(value=>({value}))
 const panel=field('planner').gardenPlanner={
   draft:'sample',load(value){this.draft=value.trim()},
   encode(){if(!this.draft)throw Error('incomplete');return this.draft}
 }
 const homebridge=host||{getPluginConfig:async()=>[block],updatePluginConfig:async value=>{
   writes.push(value[0])
   return structuredClone(value)
 }}
 const source=require('node:fs').readFileSync(require.resolve('../homebridge-ui/public/editor'),'utf8')
 const root={querySelector:selector=>field(selector.slice(4))}
 const window={homebridge}
 require('node:vm').runInNewContext(source,{window,performance,setTimeout,clearTimeout,...clock,
   document:{getElementById:id=>id==='gg'?root:null},Option:class{constructor(text,value){this.text=text;this.value=value}}})
 await new Promise(resolve=>setImmediate(resolve))
 return {field,action,panel,writes,apply:()=>field('apply').onclick(),replaceHost:next=>{window.homebridge=next}}
}
// Homebridge UI X 5.30.2 reads its own modal snapshot, merges each
// incoming block, and serializes the result as JSON only on host Save.
function settingsModal(block,transfer=structuredClone){
 const modal=structuredClone(block)
 const state={saved:structuredClone(block),canSave:true,updates:0}
 state.host={
   disableSaveButton(){state.canSave=false},
   enableSaveButton(){state.canSave=true},
   async getPluginConfig(){return [structuredClone(modal)]},
   async updatePluginConfig(next){
     state.updates++
     Object.assign(modal,transfer(next[0]))
     return [structuredClone(modal)]
   }
 }
 state.save=()=>{if(state.canSave)state.saved=JSON.parse(JSON.stringify(modal))}
 return state
}
const flush=()=>new Promise(done=>setImmediate(done))
function editorClock(){
 let stamp=0,wall=0
 const pending=new Map()
 return {
   globals:{
     performance:{now:()=>stamp},Date:{now:()=>wall},
     setTimeout(fn,ms){pending.set(fn,stamp+ms);return fn},
     clearTimeout(fn){pending.delete(fn)}
   },
   get waiting(){return pending.size},
   async advance(ms,sleep=false){
     wall+=ms
     if(!sleep){
       stamp+=ms
       for(const [fn,when] of pending)if(when<=stamp){pending.delete(fn);fn()}
     }
     await flush()
   }
 }
}
test('a silent host on open leaves a useful message and a late reply cannot unlock settings',async()=>{
 const clock=editorClock(),modal=settingsModal(prior)
 let reply
 modal.host.getPluginConfig=()=>new Promise(resolve=>{reply=resolve})
 const {field}=await draftEditor(prior,modal.host,clock.globals)
 await clock.advance(10000)
 a.match(field('intro').textContent||'',/close without saving/i)
 a.match(field('message').textContent,/did not respond/i)
 reply([prior])
 await flush()
 a.equal(field('fields').disabled,true)
 a.equal(field('apply').onclick,undefined)
 a.equal(modal.canSave,false)
 a.equal(clock.waiting,0)
})
for(const step of ['preflight','update','readback'])test('one Apply deadline covers a missing '+step+' and ignores its late reply',async()=>{
 const clock=editorClock(),modal=settingsModal(prior)
 const {field,apply}=await draftEditor(prior,modal.host,clock.globals)
 a.equal(clock.waiting,0)
 let resolveCheck,reply,reads=0
 modal.host.getPluginConfig=()=>++reads===1?
   new Promise(resolve=>{resolveCheck=resolve}):new Promise(resolve=>{reply=resolve})
 modal.host.updatePluginConfig=()=>{
   modal.updates++
   if(step==='update')return new Promise(resolve=>{reply=resolve})
 }
 const task=apply()
 await clock.advance(7500)
 if(step==='preflight')reply=resolveCheck
 else resolveCheck([prior])
 await clock.advance(0)
 await clock.advance(2499)
 a.equal(clock.waiting,1)
 await clock.advance(1)
 a.match(field('message').textContent||'',step==='preflight'?/nothing was staged/i:/may be staged/i)
 const message=field('message').textContent
 a.match(message,/close without saving/i)
 reply([prior])
 await task
 await apply()
 a.equal(field('message').textContent,message)
 a.equal(field('fields').disabled,true)
 a.equal(modal.canSave,false)
 a.equal(modal.updates,step==='preflight'?0:1)
 a.equal(reads,step==='readback'?2:1)
 a.equal(clock.waiting,0)
})
test('time asleep counts even when the browser has suspended its timer queue',async()=>{
 const clock=editorClock(),modal=settingsModal(prior)
 const {field,apply}=await draftEditor(prior,modal.host,clock.globals)
 modal.host.getPluginConfig=async()=>{await clock.advance(11000,true);return [prior]}
 await apply()
 a.equal(modal.updates,0)
 a.equal(modal.canSave,false)
 a.match(field('message').textContent,/nothing was staged/i)
 a.equal(clock.waiting,0)
})
test('a host rejection cancels the deadline and never displays the error payload',async()=>{
 const clock=editorClock(),modal=settingsModal(prior)
 const {field,apply}=await draftEditor(prior,modal.host,clock.globals)
 modal.host.updatePluginConfig=()=>Promise.reject(Error('private data'))
 await apply()
 a.match(field('message').textContent,/cancel and reopen/i)
 a.doesNotMatch(field('message').textContent,/private data/)
 a.equal(clock.waiting,0)
 a.equal(modal.canSave,false)
})
test('a synchronous failure to open settings is distinct from an invalid configuration',async()=>{
 const clock=editorClock(),modal=settingsModal(prior)
 modal.host.getPluginConfig=()=>{throw Error('private data')}
 const {field}=await draftEditor(prior,modal.host,clock.globals)
 a.match(field('intro').textContent,/could not load settings/i)
 a.doesNotMatch(field('message').textContent,/private data/)
 a.equal(clock.waiting,0)
 a.equal(modal.canSave,false)
})
test('a valid reply within the budget clears all timeouts and enables one Save',async()=>{
 const clock=editorClock(),modal=settingsModal(prior)
 const {field,apply}=await draftEditor(prior,modal.host,clock.globals)
 const stage=modal.host.updatePluginConfig
 modal.host.updatePluginConfig=async next=>{await clock.advance(9999);return stage(next)}
 await apply()
 await clock.advance(10000)
 a.equal(clock.waiting,0)
 a.match(field('message').textContent,/ready to save/i)
 a.equal(modal.updates,1)
 a.equal(modal.canSave,true)
})
test('timed-out forms cannot change the replacement host or show a late warning',async()=>{
 const clock=editorClock(),old=settingsModal(prior),next=settingsModal(prior)
 const {field,apply,replaceHost}=await draftEditor(prior,old.host,clock.globals)
 next.canSave=false
 old.host.updatePluginConfig=()=>new Promise(()=>{})
 const message=field('message').textContent
 const task=apply()
 await flush()
 replaceHost(next.host)
 await clock.advance(10000)
 await task
 a.equal(field('message').textContent,message)
 a.equal(clock.waiting,0)
 a.equal(next.canSave,false)
 a.equal(old.canSave,false)
})
test('the access preview follows the proposed limits and revocation without applying anything',async()=>{
 const {field,writes}=await draftEditor({...prior,enableControl:true,maximumDuration:10800,duration:180})
 const render=field('fields').oninput
 a.equal(field('access').hidden,false)
 a.equal(field('access-mode').textContent,'Manual watering allowed')
 a.match(field('access-detail').textContent,/3 min.*3 h/)
 a.equal(field('access-warning').hidden,true)
 a.equal(field('apply').disabled,true)
 field('length').value='4380'
 render()
 a.match(field('access-detail').textContent,/1 h 13 min.*3 h/)
 field('cap').value='60'
 render()
 a.match(field('access-detail').textContent,/1 min.*1 min/)
 field('control').checked=false
 render()
 a.equal(field('access-mode').textContent,'Status only')
 a.match(field('access-detail').textContent,/Start and Stop/)
 a.equal(field('access-warning').hidden,false)
 field('enabled').checked=false
 render()
 a.equal(field('access-mode').textContent,'Bluetooth status off')
 a.match(field('access-detail').textContent,/unavailable/)
 a.equal(field('access-warning').hidden,false)
 field('enabled').checked=true
 render({type:'input',target:field('enabled')})
 a.equal(field('access-mode').textContent,'Status only')
 a.equal(field('access-warning').hidden,false)
 a.equal(writes.length,0)
})
test('the visible offline sample and bad input cannot link a timer or stage a draft',async()=>{
 const preview=require('node:fs').readFileSync(require.resolve('../demo/preview-host.html'),'utf8')
 const label=preview.match(/<textarea id="sample-result"[^>]*>([^<]+)<\/textarea>/)[1]
 a.match(label,/Offline sample.*••••/)
 a.doesNotMatch(label,/(?:[\da-f]{2}:){5}[\da-f]{2}/i)
 const modal=settingsModal({platform:'GalconGarden'})
 const {field,action,apply}=await draftEditor(null,modal.host)
 action.value='store'
 field('fields').onchange({type:'change',target:action})
 for(const raw of [label,'{private-input',JSON.stringify({...blueprint,enableControl:true})]){
   a.throws(()=>readResult(raw))
   a.throws(()=>update([],{...selection,raw}))
   field('result').value=raw
   field('fields').oninput({type:'input',target:field('result')})
   a.equal(field('result')['aria-invalid'],'true')
   a.match(field('status-first').textContent,/complete JSON.*Idle verified/)
   a.doesNotMatch(field('status-first').textContent,/private-input/)
   a.equal(field('access').hidden,true)
   a.equal(field('enabled').checked,false)
   a.equal(field('apply').disabled,true)
   await apply()
   a.equal(modal.updates,0)
   a.equal(modal.canSave,false)
 }
 field('result').value=''
 field('fields').oninput()
 a.equal(field('result')['aria-invalid'],'false')
 a.equal(field('apply').disabled,false)
 await apply()
 modal.save()
 a.equal(modal.saved.programDraft,'sample')
 a.equal(modal.saved.address,undefined)
 a.equal(modal.saved.enabled,false)
})
test('silent or substituted status JSON cannot link a timer during a draft save',async()=>{
 for(const priorInput of [false,true]){
   const block={platform:'GalconGarden',programDraft:'prior'}
   const modal=settingsModal(block)
   const {field,action,apply}=await draftEditor(null,modal.host)
   const result=field('result')
   if(priorInput){
     result.value=JSON.stringify({...blueprint,address:Array(6).fill('C3').join(':')})
     field('fields').oninput({type:'input',target:result})
     a.equal(field('enabled').checked,true)
   }
   result.value=JSON.stringify(blueprint)
   action.value='store'
   field('fields').oninput({type:'input',target:action})
   await apply()
   a.equal(modal.updates,0)
   a.equal(modal.canSave,false)
   a.equal(field('apply').disabled,true)
   a.equal(field('enabled').checked,false)
   a.match(field('status-first').textContent,/paste.*again/i)
   a.ok(!field('status-first').textContent.includes(blueprint.address))
   result.value=''
   field('fields').oninput({type:'input',target:result})
   await apply()
   modal.save()
   a.equal(modal.saved.enabled,false)
   a.equal(modal.saved.programDraft,'prior')
   a.equal(modal.saved.address,undefined)
 }
})
test('the discovery result directs the owner to verification and a valid result links status only',async()=>{
 const modal=settingsModal({platform:'GalconGarden',programDraft:'saved'})
 const {field,apply}=await draftEditor(null,modal.host)
 a.match(field('intro').textContent,/new timer.*node setup\/status.cjs --link.*Idle verified/)
 const {address,addressType}=blueprint
 field('result').value=JSON.stringify({name:'GL7001A--'+'F'.repeat(7),address,addressType,seenAt:50})
 field('fields').oninput({type:'input',target:field('result')})
 const hint=field('status-first').textContent
 a.match(hint,/discovery result.*Clear this field/)
 a.match(hint,/same Linux bridge.*node setup\/status.cjs --verify/)
 a.match(hint,/second scanner.*node setup\/status.cjs --from-scanner.*fresh scan.*Idle verified/)
 a.ok(!hint.includes('GL7001A--'+'F'.repeat(7)))
 a.ok(!field('status-first').textContent.includes(address))
 a.equal(field('result')['aria-invalid'],'true')
 a.equal(field('apply').disabled,true)
 await apply()
 a.equal(modal.updates,0)
 field('result').value=JSON.stringify(blueprint,null,2)
 field('fields').oninput({type:'input',target:field('result')})
 a.equal(field('result')['aria-invalid'],'false')
 a.equal(field('apply').disabled,false)
 a.equal(field('enabled').checked,true)
 a.equal(field('manual').hidden,true)
 await apply()
 modal.save()
 a.deepEqual(modal.saved,{...blueprint,programDraft:'saved'})
})
test('a stale modal cannot silently restore manual control by saving a rename',async()=>{
 const block={...prior,enableControl:true,maximumDuration:10800}
 const modal=settingsModal(block)
 const {field,apply}=await draftEditor(block,modal.host)
 modal.saved.enableControl=false
 field('name').value='Renamed'
 field('fields').oninput()
 a.equal(field('consent').hidden,false)
 a.equal(field('long-note').hidden,false)
 a.equal(field('ack').checked,false)
 a.equal(field('long-ack').checked,false)
 await apply()
 modal.save()
 a.equal(modal.saved.enableControl,false)
 a.equal(modal.updates,0)
 field('control').checked=false
 field('fields').oninput()
 await apply()
 a.equal(modal.canSave,true)
 modal.save()
 a.equal(modal.saved.name,'Renamed')
 a.equal(modal.saved.enableControl,false)
})
test('a first link uses the verified defaults even after a draft and hidden form restoration',async()=>{
 for(const saved of [{},{duration:7200,maximumDuration:10800,programDraft:'saved'}]){
   const block={platform:prior.platform,_bridge:prior._bridge,...saved}
   const modal=settingsModal(block)
   const {field,apply}=await draftEditor(block,modal.host)
   a.equal(field('durations').hidden,true)
   field('length').value=field('cap').value='10800'
   field('result').value=JSON.stringify(blueprint,null,2)
   field('fields').oninput({type:'input',target:field('result')})
   a.equal(field('access-mode').textContent,'Status only')
   a.match(field('status-first').textContent,/New timer ending C2:C2 .*Status only/)
   a.ok(!field('status-first').textContent.includes(blueprint.address))
   await apply()
   modal.save()
   a.deepEqual(modal.saved,{...block,...blueprint})
   const next=await draftEditor(modal.saved)
   next.field('control').checked=true
   next.field('fields').oninput({type:'input',target:next.field('control')})
   a.match(next.field('access-detail').textContent,/1 min.*5 min/)
   a.equal(next.field('apply').disabled,true)
 }
})
test('only an explicit missing Homebridge version warns about a separate child save for an unlinked draft',async()=>{
 const missing={env:{homebridgeVersion:null}}
 const existing={_bridge:{name:'Sample child'}}
 for(const [serverEnv,extra,warn] of [
   [missing,{},true],[missing,existing,false],
   [{env:{homebridgeVersion:'2.6.0'}},{},false],
   [{env:{}},{},false],[undefined,{},false]
 ]){
   const block={platform:'GalconGarden',...extra}
   const modal=settingsModal(block)
   modal.host.serverEnv=serverEnv
   const {field,action,apply}=await draftEditor(block,modal.host)
   a.equal(modal.canSave,false)
   action.value='store'
   field('fields').onchange({type:'change',target:action})
   await apply()
   const text=field('message').textContent
   a.match(text,/Draft change ready/)
   a.equal(text.includes('child bridge'),warn)
   if(warn)a.match(text,/Homebridge version.*child bridge.*close the tab without saving again/i)
   a.equal(modal.canSave,true)
   modal.save()
   a.equal(modal.updates,1)
   a.deepEqual(modal.saved,{...block,name:'Garden',enabled:false,enableControl:false,
     duration:60,maximumDuration:300,programDraft:'sample'})
 }
})
test('a draft with no link cannot acquire unreviewed durations through a hidden input',async()=>{
 const block={platform:prior.platform}
 const modal=settingsModal(block)
 const {field,action,apply}=await draftEditor(block,modal.host)
 field('length').value=field('cap').value='10800'
 action.value='store'
 field('fields').onchange({type:'change',target:action})
 await apply()
 modal.save()
 a.deepEqual(modal.saved,{...block,name:'Garden',enabled:false,enableControl:false,
   duration:60,maximumDuration:300,programDraft:'sample'})
})
for(const id of ['name','control','enabled']){
 test('a status-only save keeps linked limits after changing '+id,async()=>{
   const block={...prior,enableControl:id!=='name',duration:120,maximumDuration:240}
   const modal=settingsModal(block)
   const {field,apply}=await draftEditor(block,modal.host)
   if(id!=='name'){
     // Edit a duration while visible, then revoke access without saving it.
     field('length').value='180'
     field('fields').oninput({type:'input',target:field('length')})
     field(id).checked=false
     field('fields').oninput({type:'input',target:field(id)})
   }
   a.equal(field('durations').hidden,true)
   field('length').value=field('cap').value='10800'
   field('name').value='Front'
   field('fields').oninput({type:'input',target:field('name')})
   await apply()
   modal.save()
   a.deepEqual(modal.saved,{...block,name:'Front',enabled:id!=='enabled',enableControl:false})
 })
}
test('turning on manual access starts with saved times before accepting new choices',async()=>{
 const block={...prior,duration:120,maximumDuration:240}
 const modal=settingsModal(block)
 const {field,apply}=await draftEditor(block,modal.host)
 const input=id=>field('fields').oninput({type:'input',target:field(id)})
 field('length').value=field('cap').value='10800'
 field('control').checked=true
 input('control')
 a.match(field('access-detail').textContent,/2 min.*4 min/)
 a.equal(field('apply').disabled,true)
 field('cap').value='10800'
 input('cap')
 field('length').value='180'
 input('length')
 field('control').checked=false
 input('control')
 field('control').checked=true
 input('control')
 a.match(field('access-detail').textContent,/2 min.*4 min/)
 field('length').value='180'
 input('length')
 field('ack').checked=true
 input('ack')
 await apply()
 modal.save()
 a.deepEqual(modal.saved,{...block,duration:180,enableControl:true})
})
for(const id of ['length','cap']){
 test('a blank hidden '+id+' cannot prevent revoking manual access',async()=>{
   const block={...prior,enableControl:true,duration:180,maximumDuration:420}
   const modal=settingsModal(block)
   const {field,apply}=await draftEditor(block,modal.host)
   field('control').checked=false
   field('fields').oninput({type:'input',target:field('control')})
   field(id).value=''
   await apply()
   modal.save()
   a.deepEqual(modal.saved,{...block,enableControl:false})
 })
}
test('a draft save cannot silently promote the displayed status-only access',async()=>{
 for(const limit of [300,10800]){
   const block={...prior,programDraft:'saved',maximumDuration:limit}
   const modal=settingsModal(block)
   const {field,panel,action,apply}=await draftEditor(block,modal.host)
   panel.draft='reviewed'
   action.value='store'
   field('fields').oninput({type:'input',target:action})
   field('control').checked=true
   field('ack').checked=true
   field('long-ack').checked=limit>300
   a.equal(field('consent').hidden,true)
   a.equal(field('access-mode').textContent,'Status only')
   await apply()
   modal.save()
   a.equal(modal.updates,0)
   a.equal(modal.canSave,false)
   a.deepEqual(modal.saved,block)
   a.equal(field('control').checked,false)
   a.equal(field('ack').checked,false)
 }
})
test('restoring Bluetooth or manual access silently cannot grant it on the next draft edit',async()=>{
 for(const enabled of [false,true]){
   const block={...prior,enabled}
   const modal=settingsModal(block)
   const {field,action,apply}=await draftEditor(block,modal.host)
   field('enabled').checked=true
   field('control').checked=true
   field('ack').checked=true
   action.value='store'
   field('fields').oninput({type:'input',target:action})
   await apply()
   modal.save()
   a.equal(modal.saved.programDraft,'sample')
   a.equal(modal.saved.enabled,enabled)
   a.equal(modal.saved.enableControl,false)
 }
})
test('other input cannot confirm silently restored acknowledgements',async()=>{
 const block={...prior,enableControl:true,maximumDuration:360}
 const modal=settingsModal(block)
 const {field,action,apply}=await draftEditor(block,modal.host)
 field('ack').checked=true
 field('long-ack').checked=true
 action.value='store'
 field('fields').onchange({target:action,type:'change'})
 a.equal(field('ack').checked,false)
 a.equal(field('long-ack').checked,false)
 a.equal(field('apply').disabled,true)
 await apply()
 a.equal(modal.updates,0)
})
test('confirmations belong to the reviewed duration and cap even after a silent change',async()=>{
 for(const [id,value,notify] of [['cap','10800',true],['length','300',true],['cap','10800',false],['length','300',false]]){
   const block={...prior,enableControl:true,maximumDuration:360}
   const modal=settingsModal(block)
   const {field,apply}=await draftEditor(block,modal.host)
   for(const key of ['ack','long-ack']){
     field(key).checked=true
     field('fields').oninput({type:'input',target:field(key)})
   }
   a.equal(field('apply').disabled,false)
   field(id).value=value
   if(notify)field('fields').onchange({type:'change',target:field(id)})
   await apply()
   a.equal(modal.updates,0)
   a.equal(modal.canSave,false)
   a.equal(field('ack').checked,false)
   a.equal(field('long-ack').checked,false)
 }
})
test('silent changes during the host preflight cancel staging',async()=>{
 const block={...prior,enableControl:true}
 const modal=settingsModal(block)
 const {field,apply}=await draftEditor(block,modal.host)
 field('ack').checked=true
 field('fields').oninput({type:'input',target:field('ack')})
 a.equal(field('apply').disabled,false)
 const pending=apply()
 field('ack').checked=false
 await pending
 a.equal(modal.updates,0)
 a.equal(modal.canSave,false)
})
for(const saveGuard of [true,false])for(const [choice,drift] of [
 ['store','restored rain checkbox'],['keep','replaced weekly preview'],['store',null]
]){
 const client=saveGuard?'Guarded':'Plugin-scoped'
 test(client+' '+choice+' preflight with '+(drift||'unchanged preview'),async()=>{
   const {open,deferred}=require('./weekly-editor-fixture.cjs')
   const draft={version:1,mode:'weekly',zone:'UTC',minutes:10,
     plan:{days:[1,3,5],starts:['07:00',null,null,null]},rain:{enabled:true,chance:80,minimum:5}}
   const block={...blueprint,programDraft:JSON.stringify(draft)}
   if(!saveGuard)delete block.platform
   const {field,$,panel,host,state}=await open({blocks:[block],saveGuard,request:false})
   field('name').value='Flower bed'
   field('fields').oninput({type:'input',target:field('name')})
   if(choice==='store'){
     $('chance').value='90%'
     $('chance').oninput()
     field('draftAction').value=choice
     field('fields').onchange({type:'change',target:field('draftAction')})
   }
   const reviewed=panel.encode(),gate=deferred()
   host.getPluginConfig=()=>{state.reads++;return gate.promise}
   host.updatePluginConfig=async blocks=>{
     state.writes++
     state.blocks=structuredClone(blocks)
     return state.blocks
   }
   const pending=field('apply').onclick()
   a.equal(state.reads,2) // Open and the pending Apply check.
   a.equal(field('planner').inert,true)
   a.equal(state.writes,0)
   if(drift&&choice==='store'){
     $('rainOpt').checked=false // Restore without an event while the host read is pending.
     a.throws(()=>panel.encode(),/preview-changed/)
   }else if(drift){
     panel.load(JSON.stringify({...draft,minutes:20}))
     a.notEqual(panel.encode(),reviewed)
   }
   gate.resolve([structuredClone(block)])
   await pending
   if(drift){
     a.equal(state.writes,0)
     a.equal(field('fields').disabled,true)
     a.match(field('message').textContent,/Settings changed while this page was open/)
     if(saveGuard)a.equal(state.canSave,false)
     else a.match(field('message').textContent,/close without saving/i)
   }else{
     a.equal(state.writes,1)
     a.equal(state.blocks[0].programDraft,reviewed)
     a.equal(JSON.parse(reviewed).rain.chance,90)
     a.equal(state.canSave,true)
   }
 })
}
for(const step of ['update','readback'])for(const change of ['draft','control']){
 test('a changed '+change+' while waiting for '+step+' never unlocks Save or repeats Apply',async()=>{
   const block={...prior,programDraft:'sample'},modal=settingsModal(block)
   const {field,action,panel,apply}=await draftEditor(block,modal.host)
   panel.draft='reviewed'
   action.value='store'
   field('fields').oninput({type:'input',target:action})
   const gate=require('./weekly-editor-fixture.cjs').deferred()
   const update=modal.host.updatePluginConfig
   let staged,reads=0
   modal.host.getPluginConfig=async()=>++reads===1?[block]:gate.promise
   modal.host.updatePluginConfig=async value=>{
     staged=await update(value)
     if(step==='update')return gate.promise
   }
   const pending=apply()
   await flush()
   a.equal(modal.updates,1)
   a.equal(reads,step==='update'?1:2)
   a.equal(staged[0].programDraft,'reviewed')
   if(change==='draft')panel.draft='another draft'
   else field('control').checked=true
   gate.resolve(staged)
   await pending
   a.equal(modal.canSave,false)
   a.match(field('message').textContent,/may be staged.*close without saving/i)
   a.equal(modal.saved.programDraft,'sample')
   await apply()
   a.equal(modal.updates,1)
 })
}
test('a slow first preview check cannot start a new ten-second host window',async()=>{
 const modal=settingsModal(prior)
 let now=0,reads=0
 const {field,panel,apply}=await draftEditor(prior,modal.host,{
   performance:{now:()=>now},Date:{now:()=>now}
 })
 modal.host.getPluginConfig=async()=>{reads++;return [prior]}
 panel.encode=()=>{now=10000;return 'sample'}
 await apply()
 a.equal(reads,0)
 a.equal(modal.updates,0)
 a.equal(modal.canSave,false)
 a.match(field('message').textContent,/Nothing was staged/)
})
for(const step of ['update','readback'])test('the Apply deadline includes preview validation after '+step,async()=>{
 const modal=settingsModal(prior)
 let now=0,returned=false,checks=0,reads=0
 const {field,panel,apply}=await draftEditor(prior,modal.host,{
   performance:{now:()=>now},Date:{now:()=>now}
 })
 panel.encode=()=>{
   if(returned){checks++;now+=2}
   return 'sample'
 }
 const finish=value=>{now=9999;returned=true;return value}
 const {getPluginConfig,updatePluginConfig}=modal.host
 modal.host.getPluginConfig=async()=>{
   const value=await getPluginConfig()
   return ++reads===2?finish(value):value
 }
 modal.host.updatePluginConfig=async next=>{
   const value=await updatePluginConfig(next)
   if(step==='update')return finish(value)
 }
 await apply()
 a.equal(checks,1)
 a.equal(now,10001)
 a.equal(reads,step==='readback'?2:1)
 a.equal(modal.updates,1)
 a.equal(modal.canSave,false)
 a.match(field('message').textContent,/may be staged.*close without saving/i)
})
test('explicit Discard and Remove ignore an incomplete preview during preflight',async()=>{
 for(const choice of ['discard','clear']){
   const block={...prior,programDraft:'saved'},modal=settingsModal(block)
   const {field,action,panel,apply}=await draftEditor(block,modal.host)
   panel.draft='edited'
   await apply() // Make Discard available.
   action.value=choice
   field('fields').onchange({type:'change',target:action})
   let reply
   modal.host.getPluginConfig=()=>new Promise(resolve=>{reply=resolve})
   const pending=apply()
   panel.draft=''
   reply([block])
   await pending
   a.equal(modal.updates,1)
   a.equal(modal.canSave,true)
   modal.save()
   a.equal(modal.saved.programDraft,choice==='discard'?'saved':undefined)
 }
})
test('saving with manual control requires fresh confirmation, even for an unchanged limit',async()=>{
 const block={...prior,enableControl:true,maximumDuration:360}
 const modal=settingsModal(block)
 const {field,apply}=await draftEditor(block,modal.host)
 field('ack').checked=true
 field('fields').onchange({type:'change',target:field('ack')})
 await apply()
 a.equal(modal.updates,0)
 field('long-ack').checked=true
 field('fields').onchange({type:'change',target:field('long-ack')})
 await apply()
 a.equal(modal.updates,1)
 a.equal(modal.canSave,true)
 modal.save()
 a.deepEqual(modal.saved,block)
})
test('silently restored draft choices cannot remove or replace a saved plan on a rename',async()=>{
 for(const choice of ['store','clear','discard']){
   for(const unrelated of [true,false]){
     const block={...prior,programDraft:'stored'}
     const modal=settingsModal(block)
     const {field,action,panel,apply}=await draftEditor(block,modal.host)
     field('name').value='New name'
     field('fields').oninput({type:'input',target:field('name')})
     panel.draft='other'
     action.value=choice
     if(unrelated)field('fields').onchange({type:'change',target:field('name')})
     await apply()
     modal.save()
     a.equal(modal.saved.programDraft,'stored')
     a.equal(action.value,'keep')
     a.equal(modal.updates,0)
   }
 }
})
test('Remove clears a stored draft after a host merge, Save and reopen',async()=>{
 for(const base of [prior,{platform:'GalconGarden',name:'Draft',enabled:false,enableControl:false}]){
   const block={...base,programDraft:'stored'}
   const modal=settingsModal(block)
   const {action,field,apply}=await draftEditor(block,modal.host)
   action.value='clear'
   field('fields').onchange({type:'change',target:action})
   await apply()
   a.equal(modal.canSave,true)
   modal.save()
   a.deepEqual(modal.saved,{...base,duration:60,maximumDuration:300})
   const reopened=await draftEditor(modal.saved)
   a.equal(reopened.action.options[2].disabled,true)
 }
})
test('a host that drops the clear instruction must not offer to save',async()=>{
 const block={...prior,programDraft:'saved'}
 const modal=settingsModal(block,value=>JSON.parse(JSON.stringify(value)))
 const {action,field,apply}=await draftEditor(block,modal.host)
 action.value='clear'
 field('fields').onchange({type:'change',target:action})
 await apply()
 a.equal(modal.updates,1)
 a.equal(modal.canSave,false)
 a.match(field('message').textContent,/cancel and reopen/i)
})
test('a change visible in the modal stops Apply and keeps host Save blocked',async()=>{
 const modal=settingsModal(prior)
 const {field,apply}=await draftEditor(prior,modal.host)
 modal.host.getPluginConfig=async()=>[{...prior,name:'Different'}]
 await apply()
 a.equal(modal.canSave,false)
 a.equal(modal.updates,0)
 a.match(field('message').textContent,/settings changed/i)
})
for(const phase of ['before Apply','during preflight','after staging'])test('replacing the host '+phase+' never enables Save',async()=>{
 const old=settingsModal(prior),fresh=settingsModal(prior)
 const {apply,field,replaceHost}=await draftEditor(prior,old.host)
 const change=()=>replaceHost(fresh.host)
 if(phase==='before Apply')change()
 if(phase==='during preflight')old.host.getPluginConfig=async()=>{change();return [prior]}
 if(phase==='after staging'){
   const stage=old.host.updatePluginConfig
   old.host.updatePluginConfig=async value=>{const result=await stage(value);change();return result}
 }
 const text=field('message').textContent
 fresh.canSave=false
 await apply()
 a.equal(old.canSave,false)
 a.equal(fresh.canSave,false)
 a.equal(field('message').textContent,text)
 a.equal(old.updates,phase==='after staging'?1:0)
 a.equal(fresh.updates,0)
})
test('Keep stops before locking a changed draft and Store retries the same edit',async()=>{
 const {field,action,panel,writes,apply}=await draftEditor({...prior,programDraft:'saved'})
 panel.draft='edited'
 field('name').value='New name'
 await apply()
 a.equal(writes.length,0)
 a.equal(field('fields').disabled,false)
 a.ok(!field('planner').inert)
 a.equal(field('programs').open,true)
 a.match(field('message').textContent,/Store.*Discard/i)
 a.ok(action.options.some(item=>item.value==='discard'))
 action.value='store'
 field('fields').onchange({type:'change',target:action})
 await apply()
 a.equal(writes.length,1)
 a.equal(writes[0].programDraft,'edited')
 a.equal(writes[0].name,'New name')
 a.equal(field('planner').inert,true)
})
test('Keep accepts restored content and preserves the original stored text',async()=>{
 const {panel,writes,apply}=await draftEditor({...prior,programDraft:' saved '})
 panel.draft='edited'
 await apply()
 a.equal(writes.length,0)
 panel.draft='saved'
 await apply()
 a.equal(writes.length,1)
 a.equal(writes[0].programDraft,' saved ')
})
test('incomplete edits require explicit discard even with a sample plan',async()=>{
 for(const block of [prior,{...prior,programDraft:'saved'}]){
   const {action,panel,field,writes,apply}=await draftEditor(block)
   panel.draft=''
   await apply()
   await apply()
   a.equal(writes.length,0)
   a.equal(action.options.filter(item=>item.value==='discard').length,1)
   action.value='discard'
   field('fields').onchange({type:'change',target:action})
   await apply()
   a.equal(writes.length,1)
   a.equal(writes[0].programDraft,block.programDraft)
   a.equal(writes[0].enableControl,false)
 }
})
test('an unbound draft can be stored, reopened and removed without enabling a timer',()=>{
 const {makeAdapter}=require('../index')
 const metadata={platform:'GalconGarden',_bridge:{name:'Keep me'},plugin_map:{plugin_name:'homebridge-galcon-garden'}}
 const draft=JSON.stringify({version:1,mode:'weekly',zone:'UTC',minutes:15,
   plan:{days:[1],starts:['06:10',null,null,null]},rain:{enabled:false,chance:60,minimum:2}})
 const panel={encode:()=>draft}
 const inert={...selection,raw:'',enabled:false,draftAction:'store'}
 for(const blocks of [[],[metadata]]){
   const base={...(blocks[0]||{}),platform:'GalconGarden',name:selection.name,
     enabled:false,enableControl:false,duration:60,maximumDuration:300}
   const stored=stageDraft(update(blocks,inert),'store',panel)
   a.deepEqual(stored,[{...base,programDraft:draft}])
   a.equal(initial(stored).known,null)
   a.equal(makeAdapter(stored[0],'linux'),null)
   const cleared=stageDraft(update(stored,{...inert,draftAction:'clear'}),'clear',panel)
   a.deepEqual(cleared,[base])
   a.equal(makeAdapter(cleared[0],'linux'),null)
   const linked=update(stored,{...selection,raw:JSON.stringify(blueprint)})
   a.deepEqual(linked,[{...base,...blueprint,name:selection.name,programDraft:draft}])
   a.throws(()=>update(stored,{...selection,raw:JSON.stringify(blueprint),enableControl:true,ack:true}))
 }
})
test('a draft action cannot bypass binding or manual consent checks',()=>{
 const inert={...selection,raw:'',enabled:false,draftAction:'store'}
 for(const bad of [{draftAction:'keep'},{draftAction:'clear'},{draftAction:undefined},{enabled:true},
     {enableControl:true,ack:true},{raw:'{'},{raw:JSON.stringify(blueprint)},
     {raw:JSON.stringify({...blueprint,enableControl:true}),enabled:true}]){
   a.throws(()=>update([],{...inert,...bad}))
 }
 a.throws(()=>update([{platform:'GalconGarden',address:blueprint.address}],inert))
 a.throws(()=>update([{platform:'GalconGarden',enabled:true}],inert))
 a.throws(()=>update([prior],{...selection,draftAction:'store',raw:JSON.stringify(blueprint)}))
})
