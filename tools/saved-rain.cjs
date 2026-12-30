'use strict'
// A single local appointment. No server, recurring schedule, saved consent,
// new link, reservation, pause, valve control or fallback to a draft.
const fs=require('node:fs')
const {dirname,join}=require('node:path')
const {isDeepStrictEqual:same}=require('node:util')
const {setTimeout:sleep}=require('node:timers/promises')
const {savedAdvice}=require('../homebridge-ui/rain/advice.cjs')
const {advance,sameGardenDay}=require('../homebridge-ui/rain/compare.cjs')
const {saved}=require('../homebridge-ui/rain/config.cjs')
const Plan=require('../homebridge-ui/rain/planner')
const Rain=require('../homebridge-ui/rain/rain')
const Provider=require('./forecast-client')
const check=v=>{if(!v)throw Error('Unavailable')}
const minute=60000

// A UI review lasts minutes, so never extend it across a scheduled wait.
// Pin the configuration, owner, journal and receipt through both reviews.
// Only metadata is retained, including revisions of the private directories.
function revisions(file){
  const current=saved(file)
  check(current.manual===false)
  const marks=[current.id]
  function visit(path,depth,optional=false){
    const s=fs.lstatSync(path,{bigint:true,throwIfNoEntry:false})
    if(!s&&optional){marks.push(null);return}
    check(s && depth<=2 && s.uid===BigInt(process.getuid()) &&
      (s.isDirectory()||s.isFile()&&s.nlink===1n) &&
      (s.mode&0o7777n)===(s.isDirectory()?0o700n:0o600n))
    marks.push([path,s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs])
    if(s.isDirectory()){
      const names=fs.readdirSync(path)
      check(names.length<=32)
      for(const n of names.sort())visit(join(path,n),depth+1)
    }
  }
  visit(join(dirname(file),'.galcon-program'),0,true)
  visit(join(dirname(file),'.galcon-rain'),0)
  return marks
}

async function savedCheck({file,chooseArea,confirm,signal,readerOptions,tomorrow=false,
  get=globalThis.fetch,wait=ms=>sleep(ms,null,{signal})}){
  let phase='setup',sent=false,api,first,last,day,zone,slot,original
  const stop=()=>api?.close()
  function clock(){
    signal.throwIfAborted()
    last=advance(last,first,Date.now(),performance.now())
    first??=last
    if(slot)check(last.latest<slot&&sameGardenDay(last,zone,day))
    return last
  }
  function validate(){
    check(same(revisions(file),original))
    return clock()
  }
  let readUntil
  function preRadio(){
    check(phase==='timer'&&validate().latest+2600<readUntil)
    return true
  }
  const reader={...readerOptions,start:(cmd,args,options)=>readerOptions.start(cmd,args,options,preRadio)}
  async function review(){
    stop()
    api=savedAdvice(file,reader)
    const {visit,...plan}=await api.run({action:'review'})
    check(plan.state==='ready'&&!plan.manual&&visit)
    return {plan,visit}
  }
  try{
    signal.throwIfAborted()
    check(typeof tomorrow==='boolean')
    signal.addEventListener('abort',stop,{once:true})
    clock()
    original=revisions(file)
    const {plan}=await review()
    stop()
    zone=plan.zone
    day=Plan.localDate(zone,first.at)
    slot=plan.slot
    phase='start'
    // Only the next saved start qualifies. Never advance past an earlier run.
    const startDay=tomorrow?Plan.firstDay(zone,first.at,1):day
    check(Plan.localDate(zone,slot)===startDay)
    if(tomorrow)check(Plan.localDate(zone,slot-30*minute)===startDay)
    phase='unsupported'
    check(plan.minutes>=1&&plan.minutes<=59)
    if(plan.mode==='cyclic'){
      check(plan.plan.unit==='days'&&plan.plan.every===3&&plan.plan.first===startDay&&
        !plan.plan.at.startsWith('00:')&&plan.plan.at.endsWith(':00'))
    }
    // Check eligibility with local data before asking for a location. Do
    // not expose the full peer, day pattern, bundled catalog or review token.
    phase='start'
    const previewed=validate()
    check(slot-previewed.latest>=5*minute)
    const {ending,mode,minutes,chance,minimum}=plan
    const preview=Object.freeze({ending,mode,minutes,chance,minimum,zone,slot,tomorrow})
    phase='area'
    const choice=await chooseArea(preview)
    if(choice===null)return {state:'cancelled',sent}
    const {latitude,longitude}=choice
    // Construct the rounded preview locally. The URL stays private to this call.
    const request=Provider.forecastUrl({latitude,longitude,consent:true},true)
    const area=['latitude','longitude'].map(n=>request.searchParams.get(n)).join(', ')
    phase='review'
    const shown=validate()
    check(shown.latest-previewed.earliest<minute)
    phase='start'
    check(slot-shown.latest>=5*minute)
    const due=Math.max(shown.at,slot-30*minute)
    const proposal=Object.freeze({...preview,area,due})
    phase='approval'
    if(await confirm(proposal)!==true)return {state:'cancelled',sent}
    const accepted=validate()
    check(accepted.latest-shown.earliest<minute)
    phase='timing'
    if(due>accepted.earliest)await wait(Math.ceil(due-accepted.earliest)+25)
    // Only a completed wait can cross midnight. Both clocks must be on
    // the selected date. Open a new review and compare the exact slot again.
    day=startDay
    const start=validate()
    check(start.earliest>=due&&start.latest<due+minute)
    phase='plan'
    const fresh=await review()
    check(same(fresh.plan,plan))
    const freshUntil=Math.min(due+minute,start.earliest+55000)
    // A synchronous installation check cannot rely on a JS timeout firing.
    readUntil=Math.min(freshUntil,validate().earliest+50000)
    phase='timer'
    preRadio()
    const match=await api.run({action:'compare',visit:fresh.visit,checkTimer:true})
    if(match.state==='possible-pause')return {state:'possible-pause',sent}
    check(match.state==='matched')
    // A scan after the timer read can detect a mixed installation. Its
    // time counts against the match lifetime and the dispatch window.
    phase='installation'
    readerOptions.verify?.()
    validate()
    phase='timer'
    check((await api.run({action:'recheck',match:match.match})).state==='current')
    const outgoing=clock()
    check(outgoing.latest<freshUntil)
    phase='forecast'
    const abort=AbortSignal.any([signal,AbortSignal.timeout(8000)])
    const payload=await Provider.download(request,(url,options)=>{
      // Synchronous last check immediately before dispatch. Never retry.
      check(!sent&&!abort.aborted&&clock().latest<freshUntil)
      sent=true
      return get(url,options)
    },abort)
    const receipt=validate()
    check(!abort.aborted&&receipt.latest-outgoing.earliest<8000)
    const result=Rain.assess({enabled:true,kind:'garden',at:slot,asOf:receipt.at,
      received:receipt.at,ageNow:Math.ceil(receipt.latest-receipt.at),payload,chance,minimum})
    check(!result.refreshBeforeStart&&['skip','clear'].includes(result.decision))
    validate()
    return {state:'advice',wet:result.decision==='skip',mm:result.mm,peak:result.peak,sent}
  }catch{
    return signal?.aborted?{state:'cancelled',sent}:{state:'blocked',phase,sent}
  }finally{
    signal?.removeEventListener('abort',stop)
    stop()
  }
}

module.exports={savedCheck}
