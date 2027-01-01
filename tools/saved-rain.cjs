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

// A one-day label does not have a verified release time. Require
// the same single start and following start under both interpretations.
function coverage(plan,due){
  const {mode,zone,minutes,slot}=plan
  check(due===slot-90*minute)
  const deadline=slot-75*minute
  const midnight=Plan.firstDay(zone,due,1)+'T00:00'
  check(Plan.localDate(zone,due)===Plan.localDate(zone,slot))
  let following
  for(const now of [due,deadline]){
    for(const length of [midnight,24]){
      const {rows,end,next}=Plan.pauseImpact({mode,zone,minutes,plan:plan.plan},now,length)
      check(rows?.length===1&&rows[0].utc===slot&&rows[0].minutes===minutes&&
        end>slot+minutes*minute&&Number.isSafeInteger(next?.utc)&&next.utc>end)
      following??=next.utc
      check(following===next.utc)
    }
  }
  return Object.freeze({slot,due,deadline,following})
}

const stoppedComparisons=new Set(['possible-pause','no-link','reader-busy'])
function savedCheck(options){return appointment(options)}
// Read-only, explicit terminal review of the entire proposed one-day
// interval. No profile history or timer settings are changed.
function verifyRainPlan(options){return appointment(options,true)}
async function appointment({file,chooseArea,confirm,signal,readerOptions,tomorrow=false,
  get=globalThis.fetch,wait=ms=>sleep(ms,null,{signal})},verifyRain=false){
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
  const inventory=readerOptions?.verify
  function verifyInstallation(){
    check(inventory===readerOptions.verify)
    const value=inventory?.call(readerOptions)
    if(value instanceof Promise){
      value.catch(()=>{})
      throw Error('Asynchronous inventory')
    }
    check(value===true||(!verifyRain&&value===undefined))
  }
  let readUntil
  function preRadio(){
    check(phase==='timer'&&validate().latest+2600<readUntil)
    return true
  }
  const reader={...readerOptions,start:(cmd,args,options)=>readerOptions.start(cmd,args,options,preRadio)}
  if(verifyRain){
    const {inspect}=require('../homebridge-ui/weekly')
    reader.probe=(peer,signal,kind)=>{
      check(kind==='program-status'&&!signal.aborted)
      return inspect(peer,signal,reader.start,'rain-plan-status')
    }
  }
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
    if(verifyRain)check(typeof inventory==='function')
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
    const lead=verifyRain?90:30
    const startDay=tomorrow?Plan.firstDay(zone,first.at,1):day
    check(Plan.localDate(zone,slot)===startDay)
    if(tomorrow)check(Plan.localDate(zone,slot-lead*minute)===startDay)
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
    check(slot-previewed.latest>=(verifyRain?91:5)*minute)
    const window=verifyRain?coverage(plan,slot-lead*minute):null
    const {ending,mode,minutes,chance,minimum}=plan
    const preview=Object.freeze({ending,mode,minutes,chance,minimum,zone,slot,tomorrow,
      ...(verifyRain?{verifyRain:true,following:window.following}:{})})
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
    const due=Math.max(shown.at,slot-lead*minute)
    const proposal=Object.freeze({...preview,area,due})
    phase='approval'
    if(await confirm(proposal)!==true)return {state:'cancelled',sent}
    const accepted=validate()
    if(verifyRain)check(accepted.latest<due)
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
    if(stoppedComparisons.has(match.state))return {state:match.state,sent}
    check(match.state==='matched')
    // A scan after the timer read can detect a mixed installation. Its
    // time counts against the match lifetime and the dispatch window.
    phase='installation'
    verifyInstallation()
    validate()
    phase='timer'
    check((await api.run({action:'recheck',match:match.match})).state==='current')
    const outgoing=validate()
    check(outgoing.latest<freshUntil)
    phase='forecast'
    const abort=AbortSignal.any([signal,AbortSignal.timeout(8000)])
    const payload=await Provider.download(request,(url,options)=>{
      // Synchronous last check immediately before dispatch. Never retry.
      check(!sent&&inventory===readerOptions.verify&&!abort.aborted&&
        validate().latest<freshUntil&&!abort.aborted)
      sent=true
      return get(url,options)
    },abort)
    const receipt=validate()
    check(!abort.aborted&&receipt.latest-outgoing.earliest<8000)
    const result=Rain.assess({enabled:true,kind:'garden',at:slot,asOf:receipt.at,
      received:receipt.at,ageNow:Math.ceil(receipt.latest-receipt.at),payload,chance,minimum})
    check(!result.refreshBeforeStart&&['skip','clear'].includes(result.decision))
    validate()
    if(verifyRain&&result.decision==='skip'){
      // Use the same response, original receipt and saved schedule. The
      // two post-forecast helpers each own and close one new connection.
      // A pause, interrupted comparison or lost proof never permits retry.
      const verifyWet=()=>{
        const now=validate()
        const ageNow=Math.max(now.latest-receipt.earliest,Math.ceil(now.tick-receipt.tick))
        check(now.earliest>=window.due&&now.latest<window.deadline&&
          Rain.clockOK(receipt.at,receipt.tick,now.at,now.tick))
        const fresh=Rain.assess({enabled:true,kind:'garden',at:slot,asOf:now.at,
          received:receipt.at,ageNow,payload,chance,minimum})
        check(fresh.decision==='skip'&&!fresh.refreshBeforeStart&&same(fresh,result))
        return now
      }
      for(let sample=0;sample<2;sample++){
        phase='timing'
        const released=verifyWet()
        await wait(8025+Math.ceil(released.latest-released.earliest))
        const reopened=verifyWet()
        check(reopened.earliest-released.latest>=8000&&reopened.tick-released.tick>=8000&&
          reopened.latest-released.earliest<15000)
        phase='plan'
        const again=await review()
        check(same(again.plan,plan))
        readUntil=Math.min(window.deadline,verifyWet().earliest+50000)
        phase='timer'
        preRadio()
        const paired=await api.run({action:'compare',visit:again.visit,checkTimer:true})
        if(stoppedComparisons.has(paired.state))return {state:paired.state,sent}
        check(paired.state==='matched')
        phase='installation'
        verifyInstallation()
        verifyWet()
        phase='timer'
        check((await api.run({action:'recheck',match:paired.match})).state==='current')
        stop()
      }
      verifyWet()
      return {state:'reviewed',mm:result.mm,peak:result.peak,following:window.following,
        slot,zone,comparisons:3,sent}
    }
    return {state:'advice',wet:result.decision==='skip',mm:result.mm,peak:result.peak,sent}
  }catch{
    return signal?.aborted?{state:'cancelled',sent}:{state:'blocked',phase,sent}
  }finally{
    signal?.removeEventListener('abort',stop)
    stop()
  }
}

module.exports={savedCheck,verifyRainPlan}
