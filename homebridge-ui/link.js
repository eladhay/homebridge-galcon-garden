'use strict'

// Explicit first link only. The host, never a request field, chooses one
// discovery helper. Only its private fourth pipe may carry a selection.
const {join}=require('node:path')
const {pythonSpec}=require('../transport')
const {attempt,candidate,sessionClock}=require('../setup/status.cjs')
const linkLifetime=90000
const state=state=>({state})
const check=ok=>{if(!ok)throw Error('Refused')}

function identifier(request){
  check(request && Object.getPrototypeOf(request)===Object.prototype && Reflect.ownKeys(request).length===2)
  const name=Object.getOwnPropertyDescriptor(request,'name')
  const confirm=Object.getOwnPropertyDescriptor(request,'confirm')
  check(name?.enumerable && confirm?.enumerable && confirm.value==='link-timer' &&
    typeof name.value==='string' && /^GL7001A--[0-9A-F]{7}$/.test(name.value))
  return name.value
}

function scan(name,direct,endMs,start,signal){
  return new Promise(resolve=>{
    const script=join(__dirname,'..','setup',direct?'find_timer.py':'bluez_select.py')
    const child=start(...pythonSpec([direct?'-ISB':'-IB',script,'--match-status']),{
      cwd:'/',shell:false,stdio:['pipe','pipe','pipe','pipe'],
      env:{PATH:'/usr/bin:/bin',LC_ALL:'C',GARDEN_SETUP_END_MS:String(endMs)}
    })
    const selected=child.stdio?.[3]
    const pipes=[child.stdin,child.stdout,child.stderr,selected].filter(Boolean)
    let failed=false,finished=false,grace,bytes=Buffer.alloc(0)
    function finish(code,killed){
      if(finished)return
      finished=true
      clearTimeout(grace)
      signal.removeEventListener('abort',cancel)
      if(!failed && !signal.aborted && killed===null){
        if(code===3 && !bytes.length)return resolve('not-found')
        if(code===0 && bytes.length)return resolve(bytes)
      }
      resolve(null)
    }
    function kill(sig){
      if(child.exitCode===null && child.signalCode===null){
        try{child.kill(sig)}catch{}
      }
    }
    function cancel(){
      if(failed || finished)return
      failed=true
      // A direct scan may still owe the controller a Stop Discovery.
      // Allow the 12 s receive window and 4 s cleanup request to finish.
      grace=setTimeout(()=>{
        kill('SIGKILL')
        for(const pipe of pipes)pipe.destroy()
        child.unref()
        finish()
      },18000)
      kill('SIGTERM')
    }
    child.on('error',cancel)
    child.once('close',finish)
    for(const pipe of pipes)pipe.on('error',cancel)
    child.stdout?.on('data',cancel)
    child.stderr?.on('data',cancel)
    selected?.on('data',chunk=>{
      if(failed || finished)return
      if(bytes.length+chunk.length>240)return cancel()
      bytes=Buffer.concat([bytes,chunk])
    })
    signal.addEventListener('abort',cancel,{once:true})
    if(signal.aborted || pipes.length!==4)return cancel()
    try{child.stdin.end(name+'\n')}catch{cancel()}
  })
}

async function link(request,{start,probe,allowed,makeLinkAdapter,signal,current}){
  const begin=performance.now(),deadline=begin+linkLifetime,endMs=Date.now()+linkLifetime
  const now=sessionClock()
  let previous=begin,failure='configuration'
  function time(){
    failure='expired'
    const tick=performance.now()
    check(tick>=previous && tick<deadline && Date.now()<endMs)
    previous=tick
    return now()
  }
  function guard(){
    failure='unsupported'
    check(!signal.aborted && allowed())
    failure='configuration'
    current()
    return time()
  }
  try{
    const name=identifier(request)
    guard()
    failure='unavailable'
    const host=await probe(undefined,signal,'check-host')
    guard()
    if(host==='platform'||host==='account')return state('unsupported')
    if(host!=='check-discovery' && host!=='selection-needed')return state('unavailable')

    const earliest=Math.floor(Date.now()/1000)
    failure='unavailable'
    const result=await scan(name,host==='check-discovery',endMs,start,signal)
    const at=guard()
    if(result==='not-found')return state(result)
    failure='unavailable'
    check(Buffer.isBuffer(result))
    const raw=result.toString('utf8')
    const seen=candidate(raw,at)
    // A CLI paste can contain human formatting. A scan must produce the
    // exact canonical proposed() record, including order and address case.
    check(seen.name===name && seen.seenAt>=earliest && Buffer.from(JSON.stringify(seen)).equals(result))

    // Use the same one-attempt idle check as setup. The UI has already
    // explicitly confirmed the identifier. No shell or interactive prompts.
    let verified
    try{
      verified=await attempt(raw,'STATUS '+name,time,makeLinkAdapter,undefined,deadline,signal)
    }catch{}
    guard()
    if(!verified)return state('unverified')
    return {state:'verified',config:verified.config,elapsedMs:verified.elapsedMs}
  }catch{return state(failure)}
}

module.exports={link,linkLifetime}
