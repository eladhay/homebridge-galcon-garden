'use strict'
// One optional forecast lookup for personal evaluation. Never imported by Homebridge.
const {assess,encodeForecast,clockOK,pageClock}=require('../demo/rain')
const {decode}=require('../demo/draft')
const Plan=require('../demo/planner')
const {advice,preflight}=require('./advice.cjs')
const {forecastUrl,download,credit}=require('./forecast-client')
function lookup(area,get=globalThis.fetch,now=Date.now){
  return requestOnce(area,get,now)
}
// As in the editor, a slow wall clock cannot keep a start in the future
// or hide an extra start reached by the moving end of a pause.
function draftClock(began,tick,length){
  const origin=tick(),project=pageClock()
  let last=origin,wall=began,checked=began
  project(began,origin)
  return (draft,previous,at,sending=false)=>{
    const elapsed=tick()
    if(!clockOK(began,origin,at,elapsed)||!clockOK(wall,last,at,elapsed))
      return {decision:'review',reason:'clock',slots:[]}
    last=elapsed
    wall=at
    const latest=project(at,elapsed)
    if(sending){
      // No calendar work between this sample and the network call. The
      // exact end cannot move. An elapsed pause reaching a new minute
      // could also cross a clock change outside the reviewed interval.
      const first=previous.rows[0]
      if(latest>=first.utc)
        return {decision:'review',reason:length===undefined?'changed':'underway',slots:[]}
      // A missing or repeated civil minute has no single UTC boundary.
      // Keep partial advice only inside the minute just checked.
      if(first.reason&&Math.floor(latest/60000)!==Math.floor(checked/60000))
        return {decision:'review',reason:'clock',slots:[]}
      if(typeof length==='number'){
        if(latest+length*3600000>=previous.pause.next.utc)
          return {decision:'review',reason:'boundary',slots:[]}
        if(Math.floor(latest/60000)!==Math.floor(checked/60000))
          return {decision:'review',reason:'clock',slots:[]}
      }
      return
    }
    checked=latest
    // Only a minute boundary can move either end across a draft start
    // or clock change. The receipt and pause still use the wall time.
    if(Math.floor(latest/60000)>Math.floor(at/60000)){
      const projected=preflight(draft,latest,length,previous)
      if(projected.decision)return projected
    }
    // Preserve the wall-clock receipt on disk. In this session even a
    // small elapsed lead can put a later start beyond the two-hour limit.
    return {ageNow:latest-at}
  }
}
async function requestOnce(area,get,now,{draft,pauseHours,pauseUntil,previous,checkClock,onForecast}={}){
  const request=forecastUrl(area,!!draft)
  try{
    const payload=await download(request,get)
    const at=now()
    if(draft){
      const timing=checkClock(draft,previous,at)
      if(timing.decision)return timing
      // Validate the whole forecast even when the user only wants terminal advice.
      const text=encodeForecast({received:at,payload})
      const result=advice({draft,pauseHours,pauseUntil,previous,consent:area.consent,now:at,received:at,
        ageNow:timing.ageNow,payload})
      // A later slot can need review even with a valid current forecast.
      if(onForecast&&result.slots?.length)onForecast(at,text)
      return result
    }
    return assess({enabled:true,kind:'garden',at,received:at,payload})
  }catch{return {decision:'review',reason:'unavailable'}}
}
function saveForecast({received,text}){
  const fs=require('node:fs')
  const name=`Garden-forecast-${received}.json`
  const fd=fs.openSync(name,'wx',0o600)
  let created
  try{
    try{
      created=fs.fstatSync(fd,{bigint:true})
      fs.writeFileSync(fd,text)
      fs.fsyncSync(fd)
    }finally{fs.closeSync(fd)}
  }catch(error){
    // A failed exclusive open never reaches here. Avoid deleting a replacement.
    try{
      const entry=fs.lstatSync(name,{bigint:true})
      if(created&&entry.dev===created.dev&&entry.ino===created.ino)fs.unlinkSync(name)
    }catch{}
    throw error
  }
  return name
}
function readDraft(file,now){
  const fs=require('node:fs'),c=fs.constants
  const before=fs.lstatSync(file)
  if(!before.isFile()||!before.size||before.size>2048)throw Error('draft')
  // Avoid following a swapped link or blocking on a pipe. Read at most one extra byte.
  const fd=fs.openSync(file,c.O_RDONLY|c.O_NOFOLLOW|c.O_NONBLOCK)
  try{
    const stat=fs.fstatSync(fd)
    if(!stat.isFile()||stat.dev!==before.dev||stat.ino!==before.ino||stat.size!==before.size)throw Error('draft')
    const data=Buffer.alloc(2049)
    const size=fs.readSync(fd,data,0,data.length,0)
    if(size!==stat.size)throw Error('draft')
    return decode(new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,size)),Plan,now)
  }finally{fs.closeSync(fd)}
}
function terminal(){
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Terminal needed')
  return require('node:readline/promises').createInterface({input:process.stdin,output:process.stdout,historySize:0})
}
function terminalCredit(output=process.stdout,env=process.env){
  // Keep both URLs legible in copied text, plain logs and unsupported hosts.
  if(output.isTTY!==true||env.TERM_PROGRAM!=='iTerm.app'||env.TERM==='dumb'||env.TMUX||env.STY)return credit
  let line=credit
  for(const url of ['https://open-meteo.com/','https://creativecommons.org/licenses/by/4.0/']){
    line=line.replace(url,'\x1b]8;;'+url+'\x1b\\'+url+'\x1b]8;;\x1b\\')
  }
  return line
}
function calendarIssue(reason){
  return {
    coverage:'None of the next three starts has a full 12-hour window in the seven-day forecast.',
    empty:'No starts fall inside this pause.',
    expiry:'Choose a single future minute in the draft time zone within 72 hours. Use YYYY-MM-DDTHH:MM.',
    underway:'A draft run may be in progress.',
    boundary:'A start falls in the minute this pause would end.',
    partial:'The pause would end during the final run.',
    changed:'The affected starts changed while waiting. Check the draft again.',
    clock:'Check the local clock, time zone and any daylight saving changes.'
  }[reason]
}
function noRequest(result,log){
  log(JSON.stringify(result))
  log((calendarIssue(result.reason)||'Check the draft and the local clock.')+' No request made.')
  return 2
}
function describePause({pause,decision,reason,slots},log){
  if(pause){
    const {hours,zone,from,until,counts,totalMinutes,next}=pause
    const fmt=new Intl.DateTimeFormat('en-GB',{timeZone:zone,day:'numeric',month:'short',
      hourCycle:'h23',hour:'2-digit',minute:'2-digit'})
    const span=pause.localUntil?'fixed end':hours+' h'
    log(`Draft pause · ${span} · ${fmt.format(from)} – ${fmt.format(until)} · ${zone}`)
    log(`${slots.length} ${slots.length===1?'start':'starts'} · ${totalMinutes} min · ${counts.skip} at threshold · ${counts.clear} below · ${counts.review} to review`)
    const dry=slots.find(s=>s.decision==='clear')
    if(dry)log(`First start below threshold · ${dry.date} at ${dry.at}`)
    log(`First start after the pause · ${next.date} at ${next.at}`)
    if(decision==='preview')log('Every listed start meets the rain threshold.')
  }
  if(decision==='review')log(calendarIssue(reason)||'Review this pause. Check every affected start and its forecast.')
  log('Weather advice only. No timer was checked or changed.')
}
async function cli(args,{get=globalThis.fetch,now=Date.now,tick=()=>performance.now(),prompt=terminal,log=console.log}={}){
  const save=args.at(-1)==='--save-forecast'
  if(save)args=args.slice(0,-1)
  let pauseHours,pauseUntil
  if(args.length===5&&args[3]==='--pause-hours'&&['6','12','24','48','72'].includes(args[4])){
    pauseHours=Number(args[4])
    args=args.slice(0,3)
  }else if(args.length===5&&args[3]==='--pause-until'&&typeof args[4]==='string'){
    pauseUntil=args[4]
    args=args.slice(0,3)
  }
  const length=pauseUntil??pauseHours
  if(args.length===3&&args[0]==='--draft')args=[args[2],args[0],args[1]]
  const [mode,flag,file]=args
  if(!['--berlin-example','--city'].includes(mode)||
     !((!save&&args.length===1)||(args.length===3&&flag==='--draft'&&file&&!file.startsWith('-')))){
    log('Offline by default. Use --berlin-example or --city, optionally followed by --draft FILE. With a draft, add --pause-hours 6|12|24|48|72 or --pause-until YYYY-MM-DDTHH:MM in the draft time zone. Put --save-forecast last to save in this directory. See docs/WEATHER.md.')
    return args.length||save?1:0
  }
  let draft,previous,checkClock
  if(file){
    const at=now()
    checkClock=draftClock(at,tick,length)
    try{draft=readDraft(file,at)}
    catch{log('Invalid draft. Choose a regular Garden draft file up to 2048 bytes. No request made.');return 1}
    if(!draft.rain.enabled){log('Rain advice is off in this draft. No request made.');return 0}
    previous=preflight(draft,at,length)
    if(previous.decision)return noRequest(previous,log)
  }
  let area={latitude:52.52,longitude:13.41,consent:true}
  if(mode==='--city'){
    const tty=prompt()
    try{
      if(draft&&length===undefined){
        const starts=previous.rows.map(row=>row.date+' '+row.at+(row.reason?' (check clock)':''))
        log('Draft starts · '+draft.zone+' · '+starts.join(' · '))
      }
      log('One request to Open-Meteo. Use a nearby city centre. Its coordinates are rounded to 0.1 degrees before sending.')
      log('Personal use only. The provider sees your IP address and may log these coordinates for 90 days.')
      const input=await tty.question('City latitude, longitude (decimal degrees) > ')
      const values=input.split(',').map(v=>v.trim())
      if(values.length!==2||!values.every(v=>/^[+-]?\d{1,3}(?:\.\d{1,7})?$/.test(v)))throw Error('Invalid input')
      area={latitude:Number(values[0]),longitude:Number(values[1]),consent:false}
      const answer=await tty.question('Type FORECAST to send the rounded area once, or Return to cancel > ')
      if(answer!=='FORECAST')return 0
      area.consent=true
    }finally{tty.close()}
  }
  if(draft){
    const at=now(),timing=checkClock(draft,previous,at)
    if(timing.decision)return noRequest(timing,log)
    previous=preflight(draft,at,length,previous)
    if(previous.decision)return noRequest(previous,log)
  }
  let forecast,withheld
  const dispatch=checkClock?(url,options)=>{
    withheld=checkClock(draft,previous,now(),true)
    if(withheld)throw Error('Request withheld')
    return get(url,options)
  }:get
  const result=await requestOnce(area,dispatch,now,{draft,pauseHours,pauseUntil,previous,checkClock,
    onForecast:save?(received,text)=>{forecast={received,text}}:undefined})
  if(withheld)return noRequest(withheld,log)
  log(log===console.log?terminalCredit():credit)
  log(JSON.stringify(result))
  if(result.slots?.some(row=>row.refreshBeforeStart)){
    log('Recheck starts marked refreshBeforeStart with a fresh forecast. The current forecast expires before those starts.')
  }
  if(length!==undefined)describePause(result,log)
  else if(draft&&calendarIssue(result.reason))
    log(calendarIssue(result.reason)+' No advice issued. Watering stays unchanged.')
  else log(draft?'Advice for the next three draft slots. No valve or schedule was changed.':
    'Advice for a hypothetical Garden slot now. No valve or schedule was accessed.')
  if(forecast){
    let name
    try{name=saveForecast(forecast)}
    catch{log('Could not save the forecast. Check directory permissions and existing files.');return 1}
    log(`Saved ${name} in this directory.`)
  }else if(save)log('No validated forecast was available to save.')
  return result.decision==='review'?2:0
}
module.exports={forecastUrl,lookup,cli,terminalCredit}
if(require.main===module)cli(process.argv.slice(2)).then(code=>{process.exitCode=code}).catch(()=>{
  console.error('No advice. Check the city input and use an interactive terminal.')
  process.exitCode=1
})
