'use strict'
// One-time enrollment. The CLI and local settings child share the same
// explicitly confirmed status check. Importing this module starts nothing.
const {createInterface}=require('node:readline/promises')
const {Writable}=require('node:stream')
const {spawnSync}=require('node:child_process')
const {join}=require('node:path')
const {Adapter,normalize}=require('../transport')
// This comparison never shortens setup verification.
const {HOME_REPLY_MS}=require('../valve')
const fail=()=>{throw Error('verification refused')}
// Translate only the sample's explicit failure codes. A generic disconnect
// can happen at several stages. Never include a worker message in the output.
class SetupHint extends Error {}
class ExpiredSetup extends SetupHint {}
const expiredSetup=()=>new ExpiredSetup('Guided setup expired. Start again with --link. Allow time for the idle check.')
function sampleFailure(error){
  switch(error?.message){
    case 'connect-lost':
    case 'pending-connect-lost':
    case 'connect-timeout':
      return new SetupHint('Bluetooth connection failed before the profile check. Close other timer apps and check the distance from the bridge.')
    case 'service-mismatch':
    case 'characteristic-mismatch':
      return new SetupHint('The Bluetooth profile did not match. Stop here and confirm the model and identifier.')
    case 'status-format':
    case 'unknown-state':
      return new SetupHint('Garden could not interpret the status. In Galcon BT, check Rain off and Status > Next irrigation. '+
        'Keep intentional or unfamiliar pauses in place. Disconnect the app and try again only when the timer is idle.')
    default:return error
  }
}
// Include the time spent choosing a timer and confirming its identifier.
// A wall clock adjustment must not buy more time after the scan.
function sessionClock(wall=Date.now,ticks=()=>performance.now()){
  const start=wall(),begin=ticks()
  let previous=start
  return ()=>{
    const current=wall(),projected=start+ticks()-begin
    if(!Number.isSafeInteger(current)||!Number.isFinite(projected)||current<previous||
       projected<start||Math.abs(current-projected)>1000)fail()
    previous=current
    return Math.floor(Math.max(projected,current)/1000)
  }
}
function checkHost(invoke,log){
  const options={shell:false,cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'}}
  const host=invoke('/usr/bin/python3',['-ISB',join(__dirname,'check_host.py'),'--check-host','--json'],
    {...options,stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:1024})
  if(host.signal||host.error||host.stderr?.length)fail()
  const info=JSON.parse(host.stdout.toString('utf8'))
  const direct=info.result==='check-discovery'
  if(host.status!==0||(!direct&&info.result!=='selection-needed')||info.discoveryListed!==direct||
     ![info.singleAdapter,info.powered,info.le,info.socketAvailable,info.regularAccount].every(v=>v===true)){
    if(['radio-unavailable','one-adapter-needed','worker-unavailable','inspect-unavailable','platform'].includes(info.result))
      log('Local check returned '+info.result+'. See the local access table in docs/INSTALL.md.')
    fail()
  }
  return {direct,options}
}
function discover(invoke=spawnSync,log=console.log,endMs=Date.now()+90000){
  // The child owns the terminal until discovery has finished and released
  // the radio. Only the selected record crosses the private local pipe.
  const {direct,options}=checkHost(invoke,log)
  log(direct?'The host lists direct discovery.':
    'This account needs optional BlueZ discovery. Proceed only if BlueZ and its Python bindings are already available.')
  log('Status must be verified within 90 seconds of launch. Press Control+C to cancel.')
  const scan=invoke('/usr/bin/python3',[direct?'-ISB':'-IB',join(__dirname,direct?'find_timer.py':'bluez_select.py'),
    '--find','--to-status'],{...options,env:{...options.env,GARDEN_SETUP_END_MS:String(endMs)},
      stdio:['inherit','inherit','inherit','pipe'],maxBuffer:240})
  const result=scan.output?.[3]
  if(scan.error||scan.status!==0||scan.signal||!Buffer.isBuffer(result)||!result.length||result.length>240)fail()
  return result.toString('utf8')
}
function candidate(payload,now){
  if (typeof payload!=='string'||payload.length>240||!Number.isSafeInteger(now))fail()
  const d=JSON.parse(payload)
  // Discovery produces a flat four-field record. JSON.parse silently keeps
  // the last occurrence of a repeated field, including escaped spellings.
  const members=payload.replace(/"(?:[^"\\]|\\.)*"/g,'').split(':').length-1
  if (members!==4)fail()
  if (!d||Object.keys(d).sort().join(',')!=='address,addressType,name,seenAt')fail()
  if (typeof d.name!=='string'||!/^GL7001A--[0-9A-F]{7}$/.test(d.name))fail()
  if (!Number.isSafeInteger(d.seenAt)||d.seenAt<0||now<d.seenAt||now-d.seenAt>=90)fail()
  const binding=normalize(d)
  return {name:d.name,address:binding.address,addressType:binding.addressType,seenAt:d.seenAt}
}
// Only for a trusted second scanner. Check the original compact selection
// and both clocks. The record is a private observation, not authentication.
function scannerRecord(raw,opened,now){
  const seen=candidate(raw,now)
  if(!Number.isSafeInteger(opened)||opened<0||now-opened>=90||seen.seenAt<opened||
     raw!==JSON.stringify(seen))fail()
  return seen
}
async function attempt(payload,confirmed,now,make=config=>new Adapter(config),ticks=()=>performance.now(),
  deadline=Infinity,signal){
  if(signal?.aborted)fail()
  const clock=typeof now==='function'?now:()=>now
  const began=ticks()
  const at=clock()
  if(!Number.isFinite(began)||began<0)fail()
  if(!(began<deadline))throw expiredSetup()
  const seen=candidate(payload,at)
  if(confirmed!=='STATUS '+seen.name)fail()
  // Keep the original sighting window even when the event loop delays a timer.
  const end=Math.min(deadline,began+Math.min(38500,(90-(at-seen.seenAt))*1000))
  let previous=began
  function tick(){
    const value=ticks()
    if(!Number.isFinite(value)||value<previous)fail()
    if(value>=deadline)throw expiredSetup()
    if(value>=end)fail()
    previous=value
    return value
  }
  function checkedTime(){
    const current=clock()
    if(!Number.isSafeInteger(current)||current<at)fail()
    const value=tick()
    if(current-seen.seenAt>=90)fail()
    return value
  }
  const config=Object.freeze({platform:'GalconGarden',name:'Garden',enabled:true,enableControl:false,
    address:seen.address,addressType:seen.addressType,duration:60,maximumDuration:300})
  const started=tick()
  if(signal?.aborted)fail()
  const adapter=make(config)
  const abort=new AbortController()
  let timeout,cancel
  try{
    if(adapter.binding?.control!==false||adapter.binding.address!==seen.address||adapter.binding.addressType!==seen.addressType)fail()
    adapter.homeSession=false
    const budget=end-checkedTime()
    if(signal?.aborted)fail()
    const expired=new Promise((_,reject)=>{
      cancel=()=>{abort.abort();reject(Error('verification refused'))}
      timeout=setTimeout(cancel,budget)
      signal?.addEventListener('abort',cancel,{once:true})
    })
    let state
    try{
      // Observe both failures even if cancellation and a synchronous
      // adapter error happen during the same call.
      const reading=new Promise(resolve=>resolve(adapter.sample(abort.signal)))
      state=await Promise.race([reading,expired])
    }catch(error){
      if(abort.signal.aborted){
        if(end===deadline)throw expiredSetup()
        fail()
      }
      throw sampleFailure(error)
    }
    if(abort.signal.aborted||!state||state.verified!==true||state.mode!=='idle'||state.active!==false||state.seconds!==0)fail()
    const finished=checkedTime()
    return {config,elapsedMs:Math.ceil(finished-started)}
  }finally{
    if(cancel)signal?.removeEventListener('abort',cancel)
    clearTimeout(timeout)
    adapter.close()
  }
}
// Callers receive only the original checked configuration, never diagnostics.
async function verify(payload,confirmed,now,...options){
  return (await attempt(payload,confirmed,now,...options)).config
}
async function run(){
  if(process.argv.length!==3||!['--verify','--link','--from-scanner'].includes(process.argv[2])){
    console.log('For a new timer use --link. For an existing discovery result use --verify. For a second Linux scanner use --from-scanner before the scan. No connection attempted.')
    return
  }
  if(process.platform!=='linux'||!process.stdin.isTTY||!process.stdout.isTTY||process.getuid()===0||process.geteuid()!==process.getuid())fail()
  const guided=process.argv[2]==='--link'
  const remote=process.argv[2]==='--from-scanner'
  if(remote && checkHost(spawnSync,console.log).direct)
    throw new SetupHint('This host lists local discovery. Start again with --link.')
  // A clock correction confined to the child process can make a sighting
  // look newer. Bound the whole guided operation on the parent's clock too.
  const bounded=guided||remote
  const deadline=bounded?performance.now()+90000:Infinity
  const now=sessionClock()
  const selected=guided?discover():null
  if(performance.now()>=deadline)throw expiredSetup()
  // Never echo the pasted discovery record or complete the expected
  // identifier for the operator. The final idle configuration is private.
  const hidden=remote?new Writable({write(_chunk,_encoding,done){done()}}):null
  const tty=createInterface({input:process.stdin,output:hidden??process.stdout,terminal:true,historySize:0})
  function ask(message){
    if(hidden){
      if(!process.stdin.isRaw)fail()
      process.stdout.write(message)
    }
    return tty.question(hidden?'':message,{signal:cancel.signal})
  }
  // Closing a readline interface with an unanswered question can leave
  // the Promise pending on older Node releases. Reject explicitly on exit.
  const cancel=new AbortController()
  const stop=()=>cancel.abort()
  let timedOut=false
  const timeout=bounded?setTimeout(()=>{
    timedOut=true
    if(hidden&&tty.line){
      console.log('\nTime expired. Press Return to discard the partial input.')
    }else stop()
  },Math.max(1,Math.ceil(deadline-performance.now()))):undefined
  tty.once('SIGINT',stop)
  tty.once('close',stop)
  let raw,answer
  try{
    const opened=remote?now():null
    if(remote){
      console.log('Ready for a fresh scan. Start --find on your trusted Linux scanner now.')
      console.log('Finish in 90 seconds. Input is hidden. Press Control+C to cancel.')
    }
    raw=selected??await ask('Paste the private result from the discovery helper > ')
    if(timedOut||cancel.signal.aborted)fail()
    if(remote)console.log()
    const d=remote?scannerRecord(raw,opened,now()):candidate(raw,now())
    console.log('Check the identifier carefully. This briefly connects, verifies the profile and sends a status refresh.')
    console.log('The timer must be idle. Close Galcon BT first. No pairing, watering or program changes.')
    answer=await ask(remote?'Type STATUS, a space and the full identifier from your own record > ':
      'To continue, type STATUS '+d.name+' > ')
    if(timedOut||cancel.signal.aborted)fail()
    if(remote)console.log()
  }catch(error){
    if(timedOut)throw expiredSetup()
    throw error
  }finally{
    clearTimeout(timeout)
    tty.removeListener('close',stop)
    tty.close()
    hidden?.end()
  }
  const {config,elapsedMs}=await attempt(raw,answer,now,undefined,undefined,deadline)
  const advice=elapsedMs>=HOME_REPLY_MS
    ? 'This may be too slow for Home. Keep manual watering off and try moving the bridge closer.'
    : 'Home can still time out. Check the tile twice with manual watering off.'
  console.log('Idle check took '+elapsedMs+' ms (rounded up). Garden allows '+HOME_REPLY_MS+' ms for a Home display read. '+advice)
  console.log('Idle verified. Use these private fields in one local bridge. Manual watering is off.')
  console.log(JSON.stringify(config,null,2))
}
module.exports={scannerRecord,candidate,attempt,verify,discover,sessionClock}
if(require.main===module)run().catch(error=>{
  if(error instanceof SetupHint){
    const expired=process.argv[2]==='--from-scanner'&&error instanceof ExpiredSetup
    console.error('Setup check · '+(expired?'Scanner window expired. Start a new --from-scanner session and a fresh scan.':error.message))
  }
  console.error('Could not confirm this idle timer. Keep control disabled. No settings saved.')
  process.exitCode=1
})
