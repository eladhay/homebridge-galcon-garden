'use strict'

// This module is used only by the UI X settings child. It never receives
// a path, command, complete timer record or scan result from the browser.
const fs = require('node:fs')
const {randomBytes} = require('node:crypto')
const {join, isAbsolute} = require('node:path')
const {spawn} = require('node:child_process')
const {pythonSpec}=require('../transport')
const {initial,validName} = require('./public/editor.js')
const {changes,scheduleWindow}=require('./program')
const {link,linkLifetime}=require('./link')

const helper = join(__dirname,'..','setup','editor_weekly.py')
const plugin = 'homebridge-galcon-garden'
const aliases = ['GalconGarden',plugin+'.GalconGarden']
const requireMatch = ok => { if (!ok) throw Error('Unavailable') }
const unavailable = () => ({state:'unavailable'})
const readerBusy = Symbol('readerBusy')
const noLink = Symbol('no-link')
const cycleCounter = Symbol('cycle-counter')
const openingChecks = new Set(['time-idle','program-status','rain-status','rain-plan-status'])
const checkRain = Symbol('check-rain')
const programChecks = new Set(['weekly','cycle-days','weekly-status','cycle-days-status','program-status','rain-plan-status'])
const programLifetime=5*60*1000

// JSON.parse silently picks the final occurrence of a repeated field. After
// syntax validation, walk only strings and object delimiters, including escaped
// keys. Decline ambiguous documents even when the last block looks usable.
function parseFile(bytes,integerKey) {
  const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  const doc = JSON.parse(text)
  const stack=[]
  for(const match of text.matchAll(/("(?:[^"\\]|\\.)*")\s*:?|[{}]/g)){
    const [token,key]=match
    if(token==='{')stack.push(new Set())
    else if(token==='}')stack.pop()
    else if(token.endsWith(':')){
      const name=JSON.parse(key)
      // A JSON decimal or exponent can round to 1 in JavaScript. Require
      // the scheduler's version to use the same integer as its Python reader.
      if(integerKey!==undefined && stack.length===1 && name===integerKey){
        requireMatch(/^\s*1\s*[,}]/.test(text.slice(match.index+token.length)))
      }
      const fields=stack.at(-1)
      requireMatch(!fields.has(name))
      fields.add(name)
    }
  }
  return doc
}

const revision=stat=>[stat.dev,stat.ino,stat.ctimeNs,stat.size].join('/')
function openingRevision(file){
  // Remember only metadata before UI X signals ready. No config contents
  // are read until an explicit timer action. A missing file cannot vouch
  // for a configuration that appears later in this editor visit.
  try{
    if(isAbsolute(file)){
      const stat=fs.lstatSync(file,{bigint:true})
      if(stat.isFile())return revision(stat)
    }
  }catch{}
}
function savedGarden(file,select) {
  requireMatch(isAbsolute(file))
  const {O_RDONLY,O_NONBLOCK,O_NOFOLLOW}=fs.constants
  const fd=fs.openSync(file,O_RDONLY|O_NONBLOCK|O_NOFOLLOW)
  try {
    const s=fs.fstatSync(fd,{bigint:true})
    requireMatch(s.isFile() && s.size>0n && s.size<=4194304n && !(s.mode&0o022n) &&
      s.uid===BigInt(process.getuid()))
    const bytes=Buffer.alloc(Number(s.size))
    requireMatch(fs.readSync(fd,bytes,0,bytes.length,0)===bytes.length)
    const doc=parseFile(bytes)
    requireMatch(doc && Object.getPrototypeOf(doc)===Object.prototype)
    requireMatch(!Object.hasOwn(doc,'plugins') ||
      (Array.isArray(doc.plugins) && doc.plugins.includes(plugin)))
    const platforms=Object.hasOwn(doc,'platforms')?doc.platforms:[]
    requireMatch(Array.isArray(platforms) && (!Object.hasOwn(doc,'disabledPlugins') ||
      (Array.isArray(doc.disabledPlugins) && !doc.disabledPlugins.includes(plugin))))
    const binding=select(platforms.filter(block=>aliases.includes(block?.platform)))
    // Recheck the path after parsing and again after the helper has exited.
    const end=fs.lstatSync(file,{bigint:true})
    requireMatch(revision(end)===revision(s))
    return {binding,revision:revision(s)}
  } finally { fs.closeSync(fd) }
}
function snapshot(file,request,confirmation,scheduler=false) {
  const rain=confirmation==='rain-status'||confirmation==='view-rain'
  requireMatch(request && !Array.isArray(request) && typeof request==='object' &&
    Object.getPrototypeOf(request)===Object.prototype &&
    Reflect.ownKeys(request).length===(confirmation?3:2) &&
    Object.hasOwn(request,'address') && Object.hasOwn(request,'addressType'))
  if(rain||confirmation==='view-countdown'||confirmation==='copy-draft'){
    requireMatch(['address','addressType','confirm'].every(key=>{
      const field=Object.getOwnPropertyDescriptor(request,key)
      return field?.enumerable && Object.hasOwn(field,'value')
    }))
  }
  requireMatch(!confirmation || (Object.hasOwn(request,'confirm') && request.confirm===confirmation))
  return savedGarden(file,blocks=>{
    requireMatch(blocks.length===1)
    const record=blocks[0]
    // The installed editor requires one unscoped UI X platform. A scoped
    // block with an alias is not proof that the host is the intended UI.
    if(scheduler||rain)requireMatch(!Object.hasOwn(record,'plugin_map'))
    if(rain||confirmation==='check-manual'||confirmation==='check-status'||confirmation==='edit-schedule'){
      const active=entry=>entry && Object.getPrototypeOf(entry)===Object.prototype &&
        (!Object.hasOwn(entry,'disabled') || entry.disabled===false)
      requireMatch(active(record) && (!Object.hasOwn(record,'_bridge') || active(record._bridge)))
    }
    // Only explicit display routes accept a link with manual control.
    // Import, enrollment and writes still require status only.
    const control=confirmation==='view-program'||confirmation==='view-countdown'||
      confirmation==='view-catalog'||confirmation==='view-rain'||confirmation==='check-manual'
    requireMatch(validName(record.name) && record.enabled===true && record.enableControl===control && !record.disabled &&
      !record._bridge?.disabled && !Object.hasOwn(record,'accessory'))
    // A saved status-only link predating schedule editing grants no write
    // access. Read consent from this exact record, never from the request.
    if(confirmation==='edit-schedule')
      requireMatch(Object.hasOwn(record,'enableScheduleEdits') && record.enableScheduleEdits===true)
    const {known}=initial([{...record,platform:'GalconGarden'}])
    requireMatch(known.address===request.address && known.addressType===request.addressType)
    return known
  })
}
function firstSetup(file,opening){
  const saved=savedGarden(file,blocks=>{
    if(!blocks.length)return
    const [draft]=blocks
    requireMatch(blocks.length===1 && validName(draft.name) && draft.enabled===false &&
      draft.enableControl===false && !['accessory','address','addressType'].some(k=>Object.hasOwn(draft,k)) &&
      (!Object.hasOwn(draft,'disabled')||draft.disabled===false) &&
      (!Object.hasOwn(draft,'_bridge')||(draft._bridge && Object.getPrototypeOf(draft._bridge)===Object.prototype &&
        (!Object.hasOwn(draft._bridge,'disabled')||draft._bridge.disabled===false))) &&
      (!Object.hasOwn(draft,'programDraft')||(typeof draft.programDraft==='string' &&
        draft.programDraft.length>0 && draft.programDraft.length<=2048)))
    requireMatch(!initial([{...draft,platform:'GalconGarden'}]).known)
  })
  requireMatch(saved.revision===opening)
}

function validateOutput(bytes) {
  const line=bytes.toString('utf8')
  const match=/^Garden Weekly estimate \| ([A-Za-z ]{3,27}) \| Start [1-4] \| (?:[01]\d|2[0-3]):[0-5]\d \| (?:[1-9]|[1-5]\d) min\n$/.exec(line)
  requireMatch(match)
  const week=['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
  let prev=-1
  for(const day of match[1].split(' ')){
    const position=week.indexOf(day)
    requireMatch(position>prev)
    prev=position
  }
  return line.slice(0,-1)
}

const intervals=[3,4,6]
function cycleValue(value) {
  if(intervals.includes(value))return {days:value}
  requireMatch(Object.getPrototypeOf(value)===Object.prototype &&
    Reflect.ownKeys(value).length===4 && ['days','delay','at','minutes'].every(key=>Object.hasOwn(value,key)))
  const {days,delay,at,minutes}=value
  requireMatch(intervals.includes(days) && (delay===1 || (delay===0 && days===3)) &&
    typeof at==='string' && /^(?:0[1-9]|1\d|2[0-3]):00$/.test(at) &&
    Number.isInteger(minutes) && minutes>=1 && minutes<=59)
  return {days,delay,at,minutes}
}
function validateCycleDetails(bytes) {
  const match=/^Garden Cyclic estimate \| ([346]) days \| Delay ([01]) \| (\d\d:00) \| ([1-9]|[1-5]\d) min\n$/.exec(bytes.toString('utf8'))
  if(match)return cycleValue({days:Number(match[1]),delay:Number(match[2]),at:match[3],minutes:Number(match[4])})
}
function validateInterval(bytes) {
  // An older helper can report just the interval. Never fill missing fields.
  return validateCycleDetails(bytes) ??
    intervals.find(days=>bytes.equals(Buffer.from('Garden Cyclic estimate | '+days+' days\n'))) ?? null
}
function validateProgram(bytes) {
  // This notice never becomes a stored program or receives a copy ticket.
  if(bytes.equals(Buffer.from('Garden Cyclic counter | 3\n')))return cycleCounter
  // One helper call, one complete record. An interval alone is insufficient.
  return validateCycleDetails(bytes) ?? validateOutput(bytes)
}
// Console only. Do not add a dashboard route or accept an old estimate.
function validateRainPlan(bytes) {
  const prefix=Buffer.from('Rain fields clear | ')
  requireMatch(bytes.subarray(0,prefix.length).equals(prefix))
  const result=validateProgram(bytes.subarray(prefix.length))
  requireMatch(result&&result!==cycleCounter)
  return result
}
function countdownValue(value) {
  requireMatch(Object.getPrototypeOf(value)===Object.prototype && Reflect.ownKeys(value).length===2 &&
    Object.hasOwn(value,'kind') && Object.hasOwn(value,'seconds'))
  const {kind,seconds}=value
  requireMatch((kind==='manual' || kind==='unclassified') && Number.isInteger(seconds) && seconds>=1 && seconds<=10800)
  return {kind,seconds}
}
function validateCountdown(bytes) {
  const match=/^Garden countdown \| ([a-z]+) \| ([1-9]\d{0,4})\n$/.exec(bytes.toString('utf8'))
  requireMatch(match)
  return countdownValue({kind:match[1],seconds:Number(match[2])})
}
// Preserve a zero observation. This field does not establish a duration,
// a release time or permission to run the valve.
function rainValue(value) {
  requireMatch(value && Object.getPrototypeOf(value)===Object.prototype && Reflect.ownKeys(value).length===1)
  const field=Object.getOwnPropertyDescriptor(value,'indicator')
  requireMatch(field?.enumerable && Object.hasOwn(field,'value'))
  const indicator=field.value
  requireMatch(Number.isInteger(indicator) && !Object.is(indicator,-0) && indicator>=0 && indicator<=255)
  return {indicator}
}
function validateRain(bytes) {
  const match=/^Garden rain indicator \| (0|[1-9]\d{0,2})\n$/.exec(bytes.toString('utf8'))
  return match ? rainValue({indicator:Number(match[1])}) : null
}
const hostCodes=['platform','account','inspect-unavailable','one-adapter-needed','radio-unavailable',
  'worker-unavailable','selection-needed','check-discovery']
function validateHost(bytes) {
  return hostCodes.find(code=>bytes.equals(Buffer.from(code+'\n'))) ?? null
}
const bindingCodes=['bluez-registered','bluez-absent','bindings-unavailable']
function validateBindings(bytes) {
  return bindingCodes.find(code=>bytes.equals(Buffer.from(code+'\n'))) ?? null
}

// The route fixes both the operation and the only permitted reply. Never
// infer an operation from a reply or try a different one on failure.
const commands=new Map([
  ['weekly',[helper,'--estimate',validateOutput]],
  ['cycle-days',[helper,'--cycle-days',validateInterval]],
  ['weekly-status',[helper,'--weekly-status',validateOutput,'weekly-status']],
  ['cycle-days-status',[helper,'--cycle-days-status',validateInterval,'cycle-days-status']],
  ['program-status',[helper,'--program-status',validateProgram,'program-status']],
  ['rain-plan-status',[helper,'--rain-plan-status',validateRainPlan,'rain-plan-status']],
  ['time-idle',[helper,'--time-idle',bytes=>bytes.equals(Buffer.from('Garden idle verified\n'))?true:null,'idle-only']],
  ['countdown',[helper,'--countdown',validateCountdown,'countdown-only']],
  ['rain-status',[helper,'--rain-status',validateRain,'rain-status']],
  ['check-host',[join(__dirname,'..','setup','check_host.py'),'--editor-access',validateHost]],
  ['check-bluez',[join(__dirname,'..','setup','bluez_select.py'),'--check-discovery-support',validateBindings]]
])
function inspect(binding,signal,start=spawn,kind='weekly') {
  const bindings=kind==='check-bluez', local=kind==='check-host'||bindings
  if((bindings||kind==='rain-status'||kind==='rain-plan-status')&&signal.aborted)return Promise.resolve(null)
  if(!commands.has(kind) || (local ? binding!==undefined : !binding))return Promise.resolve(null)
  const [script,flag,decode]=commands.get(kind)
  return new Promise(resolve=>{
    // Only the explicit BlueZ support check needs the system Python site here.
    const child=start(...pythonSpec([bindings?'-IB':'-ISB',script,flag]),{
      cwd:'/', env:{PATH:'/usr/bin:/bin', LC_ALL:'C'},shell:false,
      stdio:['pipe','pipe','pipe']
    })
    let output=Buffer.alloc(0), failed=false
    function cancel(){
      if(failed)return
      failed=true
      if(child.exitCode===null && child.signalCode===null)try{child.kill('SIGKILL')}catch{}
    }
    child.on('error',cancel)
    for(const pipe of [child.stdin,child.stdout,child.stderr])pipe?.on('error',cancel)
    child.stderr?.on('data',cancel)
    child.stdout?.on('data',chunk=>{
      if(!failed && output.length+chunk.length<=128)output=Buffer.concat([output,chunk])
      else cancel()
    })
    child.once('close',(code,killed)=>{
      signal.removeEventListener('abort',cancel)
      if(!failed && !signal.aborted && killed===null){
        if(!local && code===75 && output.length===0)return resolve(readerBusy)
        if(openingChecks.has(kind) && code===76 && output.length===0)return resolve(noLink)
        if(programChecks.has(kind) && code===77 && output.length===0)return resolve(checkRain)
        if(code===0)try{return resolve(decode(output))}catch{}
      }
      resolve(null)
    })
    signal.addEventListener('abort',cancel,{once:true})
    if(signal.aborted||!child.stdin||!child.stdout||!child.stderr)return cancel()
    try{
      if(local)child.stdin.end()
      else child.stdin.end(JSON.stringify(binding)+'\n')
    }catch{cancel()}
  })
}

function supported(){
  return process.platform==='linux' && process.getuid()!==0 && process.geteuid()===process.getuid()
}

// All actions share the same modal lock and abort controller. The program
// helper also excludes concurrent timer readers in other settings windows.
function reader(file,{start=spawn,allowed=supported,limit=50000,launch,makeLinkAdapter,inspectSchedule,
  probe=(binding,signal,kind)=>inspect(binding,signal,start,kind)}={}) {
  const opening=openingRevision(file)
  let active,review,pendingWeekly,program,pendingProgram,pendingRead,linked,closed=false
  const change=changes(file,(peer,action)=>{
    requireMatch(!closed && !active && allowed())
    requireMatch(['open','capture','check_first','catalog','view_catalog','recover'].includes(action))
    // The helper action comes from the selected route, never the request body.
    // Capture and its optional copy use the same strict status-only
    // access check, including the platform and child bridge flags.
    const confirm=action==='open'?'edit-schedule':action==='view_catalog'?'view-catalog':
      action==='capture'||action==='check_first'?'check-status':undefined
    const saved=confirm?snapshot(file,{...peer,confirm},confirm,true):snapshot(file,peer,undefined,true)
    requireMatch(saved.revision===opening)
    return saved.binding
  },parseFile,launch,opening)
  let selection,pendingLocal
  function freshSelection(ticket){
    if(!ticket)return false
    const wall=Date.now(),tick=performance.now()
    return wall>=ticket.finishedWall && tick>=ticket.finished &&
      wall-ticket.wall<programLifetime && tick-ticket.began<programLifetime
  }
  // A second attempt can arrive before the first helper closes. Never
  // let the older reply restore permission to copy after that happens.
  function retireWeekly(){
    review=pendingWeekly=undefined
  }
  function retireOther(){
    selection=pendingLocal=linked=pendingRead=undefined
    if(program?.copyId)program=undefined
  }
  function retireCopies(){
    retireOther()
    retireWeekly()
    program=pendingProgram=undefined
  }
  function retireProgram(){
    retireOther()
    program=pendingProgram=undefined
    change.retire()
  }
  // No saved record, UI review or identity is forwarded to the local diagnostic.
  // Require a fresh binding on both sides of it, even for display-only results.
  async function checkSchedule(request){
    const changing=change.busy()
    retireCopies()
    change.retire()
    if(closed||!allowed()||typeof inspectSchedule!=='function')return {state:'unsupported'}
    if(changing||active||change.busy())return {state:'busy'}
    const keys=['confirm','address','addressType','zone','date','hour','manual']
    let input,verify
    try{
      requireMatch(request && Object.getPrototypeOf(request)===Object.prototype &&
        Reflect.ownKeys(request).length===keys.length && keys.every(k=>{
          const field=Object.getOwnPropertyDescriptor(request,k)
          return field?.enumerable && Object.hasOwn(field,'value')
        }))
      const {address,addressType,zone,date,hour,manual}=request
      requireMatch(request.confirm==='check-schedule' && typeof manual==='boolean' &&
        typeof date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        Number.isInteger(hour) && hour>=1 && hour<=23 && typeof zone==='string' &&
        zone.length<=80 && /^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){1,2})$/.test(zone))
      const confirm=manual?'check-manual':'check-status'
      verify=()=>requireMatch(opening!==undefined && allowed() &&
        snapshot(file,{address,addressType,confirm},confirm,true).revision===opening)
      verify()
      input=Object.freeze({zone,hour,date,manual,revision:opening})
    }catch{return {state:'configuration'}}
    const pending=active=pendingLocal=new AbortController()
    const began=performance.now(),wall=Date.now(),ms=Math.min(limit,7000)
    const cancelled=new Promise(resolve=>pending.signal.addEventListener('abort',()=>resolve(null),{once:true}))
    const timeout=setTimeout(()=>pending.abort(),ms)
    async function run(){
      try{return await inspectSchedule(file,input,pending.signal)}
      catch{return null}
      finally{if(active===pending)active=undefined}
    }
    try{
      const result=await Promise.race([run(),cancelled])
      if(closed||pendingLocal!==pending||pending.signal.aborted)return unavailable()
      verify()
      const elapsed=Date.now()-wall,tick=performance.now()-began
      if(elapsed<0||tick<0||Math.max(elapsed,tick)>=ms)return unavailable()
      if(result==='configuration')return {state:'configuration'}
      const results=['system','account','python','timezone','layout','path','folder','busy',
        'clock','too-close','offset',input.manual?'manual':'status']
      if(!results.includes(result))return unavailable()
      const issue=(result==='manual'||result==='status')&&scheduleWindow(input)
      return {state:'schedule',result:issue||result}
    }catch{return {state:'configuration'}}
    finally{
      clearTimeout(timeout)
      if(pendingLocal===pending)pendingLocal=undefined
    }
  }
  async function linkTimer(request){
    const changing=change.busy()
    retireWeekly()
    retireProgram()
    if(closed||!allowed())return {state:'unsupported'}
    if(active||changing)return {state:'busy'}
    const pending=active=new AbortController()
    const ticket=linked={}
    const cancelled=new Promise(resolve=>pending.signal.addEventListener('abort',
      ()=>resolve(closed?unavailable():{state:'expired'}),{once:true}))
    const timer=setTimeout(()=>pending.abort(),linkLifetime)
    async function run(){
      try{
        const result=await link(request,{start,probe,allowed,makeLinkAdapter,signal:pending.signal,
          current:()=>{
            requireMatch(linked===ticket && active===pending && !closed && !pending.signal.aborted)
            firstSetup(file,opening)
          }})
        if(closed||pending.signal.aborted)return unavailable()
        if(result.state==='verified'){
          if(linked!==ticket)return {state:'configuration'}
          const linkId=randomBytes(16).toString('hex')
          linked={wall:Date.now(),tick:performance.now(),linkId,config:Object.freeze({...result.config})}
          return {...result,linkId}
        }
        return result
      }catch{return unavailable()}
      finally{
        clearTimeout(timer)
        if(linked===ticket)linked=undefined
        active=undefined
      }
    }
    // A cancelled scan still owns the radio until the helper has closed.
    return Promise.race([run(),cancelled])
  }
  function confirmLink(request){
    change.retire()
    const ticket=linked
    retireOther()
    try{
      requireMatch(ticket?.linkId && !active && !closed && !change.busy() && allowed() && request &&
        Object.getPrototypeOf(request)===Object.prototype && Reflect.ownKeys(request).length===1)
      const id=Object.getOwnPropertyDescriptor(request,'linkId')
      requireMatch(id?.enumerable && id.value===ticket.linkId)
      firstSetup(file,opening)
      const wall=Date.now()-ticket.wall,elapsed=performance.now()-ticket.tick
      requireMatch(wall>=0 && elapsed>=0 && Math.max(wall,elapsed)<programLifetime)
      return {state:'current',config:{...ticket.config}}
    }catch{return {state:'configuration'}}
  }
  function captureProgram(request){
    retireCopies()
    const began=performance.now(),wall=Date.now()
    return change.captureProgram(request,(value,verify)=>{
      // Each inspection waits twice for 1.4 s and once for 1.2 s.
      // The second starts at least 1.5 s after closing the first link.
      const result=typeof value==='string'
        ?{state:'program',pattern:'weekly',line:validateOutput(Buffer.from(value+'\n'))}
        :{state:'program',pattern:'cyclic',...cycleValue(value)}
      const copyId=randomBytes(16).toString('hex')
      const finished=performance.now(),finishedWall=Date.now()
      requireMatch(finished-began>=9500 && finished-began<105000 &&
        finishedWall>=wall && finishedWall-wall<105000)
      program=Object.freeze({result:Object.freeze({...result}),copyId,verify,began,wall,finished,finishedWall})
      return {state:'captured',copyId,program:result}
    })
  }
  function confirmProgram(request){
    const sample=program
    retireProgram()
    try {
      requireMatch(sample && !active && !closed && allowed())
      if(sample.copyId)sample.verify(request,sample.copyId)
      else {
        const current=snapshot(file,request,'copy-draft')
        requireMatch(current.revision===opening && current.revision===sample.revision &&
          current.binding.address===sample.binding.address && current.binding.addressType===sample.binding.addressType)
      }
      // Include the lookup and the final file check. Neither clock may
      // go backwards from the reading or reach the five-minute limit.
      const wall=Date.now(),mono=performance.now()
      requireMatch(wall>=sample.finishedWall && mono>=sample.finished &&
        wall-sample.wall<programLifetime && mono-sample.began<programLifetime)
      return sample.result
    } catch {return {state:'configuration'}}
  }
  // UI X can return a modal snapshot long after the saved timer has
  // changed. Keep one successful read in this child. Only the random
  // reference goes to the editor, never the config revision or binding.
  function confirmWeekly(request){
    retireOther()
    change.retire()
    if(pendingProgram)retireProgram()
    try {
      requireMatch(!closed && allowed() && !active && review && request &&
        Object.getPrototypeOf(request)===Object.prototype && Reflect.ownKeys(request).length===1 &&
        Object.hasOwn(request,'reviewId') && request.reviewId===review.id)
      const {binding,revision}=review
      review=undefined
      requireMatch(snapshot(file,binding).revision===revision)
      return {state:'current'}
    } catch {return {state:'configuration'}}
  }
  async function read(request,operation){
    // A view shares the existing helper, with separate permission and no copy ticket.
    const viewing=operation==='view-program'||operation==='view-countdown'||operation==='view-rain'
    const rain=operation==='view-rain'||operation==='rain-status'
    const kind=rain?'rain-status':operation==='view-program'?'program-status':operation==='view-countdown'?'countdown':operation
    const weekly=kind==='weekly'||kind==='weekly-status'
    // The optional import may be the very next action only. Consume the
    // previous host result even when this request is rejected or interrupted.
    const bindings=kind==='check-bluez',ticket=selection
    const changing=change.busy()
    if(bindings||viewing||rain||weekly||kind==='program-status')retireWeekly()
    retireProgram()
    if(closed || !allowed())return {state:'unsupported'}
    const local=kind==='check-host'||bindings
    const confirmation=viewing?operation:commands.get(kind)[3]
    const timeout=Math.min(limit,local?9000:50000)
    const began=performance.now(),wall=Date.now()
    const remaining=()=>{
      const elapsed=Date.now()-wall
      return elapsed<0?0:timeout-Math.max(performance.now()-began,elapsed)
    }
    let saved
    try {
      // The local check is available before linking. It receives no timer
      // binding and never opens the Homebridge configuration.
      if(local){
        requireMatch(request && typeof request==='object' &&
          Object.getPrototypeOf(request)===Object.prototype && Reflect.ownKeys(request).length===(bindings?1:0))
        if(bindings){
          const confirm=Object.getOwnPropertyDescriptor(request,'confirm')
          requireMatch(confirm?.enumerable && confirm.value==='check-bluez-service' && freshSelection(ticket))
        }
      }
      else {
        saved=snapshot(file,request,confirmation)
        // The cached modal can outlive an edit to just the saved draft.
        requireMatch(saved.revision===opening)
      }
    }catch{return {state:'configuration'}}
    // A busy helper cannot vouch for another request's saved binding.
    if(active||changing||change.busy())return {state:'busy'}
    const budget=remaining()
    const timedOut=()=>local?unavailable():{state:'expired'}
    if(budget<=0)return timedOut()
    const pending=active=new AbortController()
    if(local)pendingLocal=pending
    // A Cyclic check that acquired the lock supersedes a Weekly review,
    // including a reply still awaiting delivery. Even a failed check can
    // have seen conflicting status before the worker reclaimed the link.
    if(kind==='cycle-days'||kind==='cycle-days-status')review=pendingWeekly=undefined
    if(viewing||rain||programChecks.has(kind))pendingRead=pending
    if(weekly)pendingWeekly=pending
    if(operation==='program-status')pendingProgram=pending
    function stored(result){
      if(operation==='program-status'){
        // Even a display-only result can clear a rain warning. Discard a
        // superseded read without forcing a settings reload on overlap.
        if(pendingRead!==pending||pendingProgram!==pending)return unavailable()
        // Keep only the sanitized flat fields, independent of both the
        // helper's value and the object handed back to the editor.
        program=Object.freeze({result:Object.freeze({...result}),binding:Object.freeze({...saved.binding}),
          revision:saved.revision,began,wall,finished:performance.now(),finishedWall:Date.now()})
      }
      return result
    }
    // A kill request does not mean the child has closed. Reply on abort,
    // but let only the completed probe release this reader for another call.
    const cancelled=new Promise(resolve=>{
      pending.signal.addEventListener('abort',()=>resolve(null),{once:true})
    })
    const timer=setTimeout(()=>pending.abort(),budget)
    async function run(){
      try{
        const value=await probe(saved?.binding,pending.signal,kind)
        if(value===checkRain&&!programChecks.has(kind))return null
        return value
      }
      catch{return null}
      finally{active=null}
    }
    try {
      const value=await Promise.race([run(),cancelled])
      if(closed)return unavailable()
      const expired=pending.signal.aborted || remaining()<=0
      // Failed checks and timeouts can coincide with an access change.
      // Report it even when there is no reading to deliver to the editor.
      if(!local)try{
        requireMatch(snapshot(file,request,confirmation).revision===saved.revision)
        if(kind==='program-status'&&(value===noLink||value===cycleCounter))
          requireMatch(pendingRead===pending && (viewing||pendingProgram===pending) && allowed())
        else if(viewing||rain||value===checkRain)requireMatch(pendingRead===pending && allowed())
        else if(operation==='program-status')requireMatch(allowed())
      }catch{return {state:'configuration'}}
      const left=remaining()
      if(expired || !(left>0 && left<=timeout))return timedOut()
      if(!value)return unavailable()
      if(local){
        if(pendingLocal!==pending||!allowed())return unavailable()
        if(bindings)return freshSelection(ticket)&&bindingCodes.includes(value)?
          {state:'bluez',result:value}:unavailable()
        if(!hostCodes.includes(value))return unavailable()
        if(value==='selection-needed')selection={wall,began,finishedWall:Date.now(),finished:performance.now()}
        return {state:'host',result:value}
      }
      if(value===readerBusy)return {state:'busy'}
      // Opening failed before the status request. There is no sample to settle or time.
      if(value===noLink)return openingChecks.has(kind)?{state:'no-link'}:unavailable()
      if(value===checkRain){
        // Either status check can block the estimate. Checking Rain off
        // is only advice. Never infer a pause or issue a copy ticket.
        const minimum=confirmation?1200:0
        return timeout-left>=minimum && performance.now()-began>=minimum?{state:'check-rain'}:unavailable()
      }
      if(confirmation){
        // Allow for status settling, plus the gap between program samples.
        // A wall-clock jump alone cannot attest to either delay.
        const elapsed=timeout-left
        // The rain helper settles for 1.2 s and separates the status reads by 0.6 s.
        const minimum=rain?1800:kind==='countdown'||kind==='time-idle'?1200:2600
        if(!(elapsed>=minimum && performance.now()-began>=minimum))return unavailable()
        if(rain)return {state:'rain-indicator',...rainValue(value)}
        if(kind==='countdown')return {state:'countdown',...countdownValue(value)}
        // Time the entire idle check, including both config checks and shutdown.
        if(kind==='time-idle')return value===true?{state:'idle',elapsedMs:Math.ceil(elapsed)}:unavailable()
      }
      if(kind==='program-status'&&value===cycleCounter)return {state:'cycle-counter'}
      if(kind==='cycle-days'||kind==='cycle-days-status')return {state:'interval',...cycleValue(value)}
      if(kind==='program-status' && typeof value==='object')
        return stored({state:'program',pattern:'cyclic',...cycleValue(value)})
      if(typeof value!=='string' || value.length>128)return unavailable()
      const line=validateOutput(Buffer.from(value+'\n'))
      if(kind==='program-status')return stored({state:'program',pattern:'weekly',line})
      if(pendingWeekly!==pending)return {state:'configuration'}
      review={id:randomBytes(16).toString('hex'),binding:saved.binding,revision:saved.revision}
      return {state:'estimate',line,reviewId:review.id}
    }catch{return unavailable()}
    finally {
      if(pendingLocal===pending)pendingLocal=undefined
      if(pendingRead===pending)pendingRead=undefined
      if(pendingWeekly===pending)pendingWeekly=undefined
      if(pendingProgram===pending)pendingProgram=undefined
      clearTimeout(timer)
    }
  }
  return {
    close(){closed=true;retireWeekly();retireProgram();change.cancelChange({});active?.abort()},
    linkTimer,confirmLink,checkSchedule,
    reviewChange(request){
      retireCopies()
      return change.reviewChange(request)
    },
    catalogProgram(request){
      retireCopies()
      return change.catalogProgram(request)
    },
    viewCatalog(request){
      retireCopies()
      return change.viewCatalog(request)
    },
    checkFirstPlan(request){
      retireCopies()
      return change.checkFirstPlan(request)
    },
    captureProgram,
    recoverProgram(request){
      retireCopies()
      return change.recoverProgram(request)
    },
    saveChange(request){retireOther();return change.saveChange(request)},
    cancelChange(request){retireOther();return change.cancelChange(request)},
    confirmWeekly,confirmProgram,
    retireProgram(){retireCopies();change.retire()},
    read:request=>read(request,'weekly'),
    cycleDays:request=>read(request,'cycle-days'),
    weeklyStatus:request=>read(request,'weekly-status'),
    cycleDaysStatus:request=>read(request,'cycle-days-status'),
    programStatus:request=>read(request,'program-status'),
    viewProgram:request=>read(request,'view-program'),
    timeIdle:request=>read(request,'time-idle'),
    countdown:request=>read(request,'countdown'),
    viewCountdown:request=>read(request,'view-countdown'),
    rainStatus:request=>read(request,'rain-status'),
    viewRain:request=>read(request,'view-rain'),
    checkHost:request=>read(request,'check-host'),
    checkBluez:request=>read(request,'check-bluez')
  }
}

module.exports={reader,inspect,parseFile,openingRevision}
