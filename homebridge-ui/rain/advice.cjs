'use strict'

// One signed-in settings child. No location, forecast, write, reservation
// or client-selected peer. The last check consumes the match immediately.
const {randomBytes}=require('node:crypto')
const {isDeepStrictEqual:same}=require('node:util')
const {openingRevision}=require('../weekly')
const {saved}=require('./config.cjs')
const {openLocalProfile}=require('./profile.cjs')
const {openJournal}=require('./record.cjs')
const {snapshotEvidence}=require('./snapshot.cjs')
const {advance,sameGardenDay,matchesPlan,readStored}=require('./compare.cjs')
const Draft=require('./draft')
const Plan=require('./planner')
const blocked=Object.freeze({state:'blocked'})
const ensure=ok=>{if(!ok)throw Error('Review unavailable')}
const token=()=>randomBytes(16).toString('hex')
function savedAdvice(file,readerOptions,onExisting){
  const revision=openingRevision(file)
  let active,closed=false
  function cancel(){
    const old=active
    active=undefined
    if(old){
      clearTimeout(old.alarm)
      old.abort.abort()
    }
  }
  function mark(t){
    ensure(!closed&&active===t&&!t.abort.signal.aborted)
    const sample=advance(t.last,t.first,Date.now(),performance.now())
    t.first??=sample
    t.last=sample
    if(t.phase)ensure(Math.max(sample.at-t.phase.at,sample.tick-t.phase.tick)<t.limit)
    if(t.day)ensure(sameGardenDay(sample,t.draft.zone,t.day))
    if(t.slot)ensure(sample.latest<t.slot)
    return sample
  }
  function phase(t,name,limit){
    const sample=mark(t)
    t.phase=sample
    t.name=name
    t.limit=limit
    clearTimeout(t.alarm)
    t.alarm=setTimeout(()=>{if(active===t)cancel()},limit)
    t.alarm.unref?.()
  }
  function current(t){
    mark(t)
    ensure(revision&&openingRevision(file)===revision)
    const link=t.resolve(t.peer)
    ensure(same(t.link,link))
    const entry=t.journal.current()
    ensure(t.head.equals(entry.bytes)&&entry.until<=t.first.at)
    return mark(t)
  }
  async function review(t){
    phase(t,'opening',15000)
    const {id,peer,manual,draft}=saved(file)
    ensure(id===revision)
    const profile=await openLocalProfile({file,signal:t.abort.signal,onExisting},readerOptions,
      resolve=>{t.resolve=resolve})
    mark(t)
    ensure(profile.state==='linked')
    t.peer=peer
    t.manual=manual
    t.link=t.resolve(peer)
    t.journal=openJournal(t.link)
    t.head=t.journal.current().bytes
    const start=t.first.at
    t.draft=snapshotEvidence(Draft.decode(draft,Plan,start))
    const {mode,zone,plan,minutes,rain}=t.draft
    t.day=Plan.localDate(zone,start)
    const [row]=Plan[mode]({...plan,zone,minutes,now:start,count:1})
    ensure(!row.reason&&Number.isSafeInteger(row.utc)&&row.utc>start)
    t.slot=row.utc
    t.visit=token()
    current(t)
    phase(t,'ready',120000)
    return Object.freeze({state:'ready',visit:t.visit,...profile.summary,minutes,plan,
      chance:rain.chance,minimum:rain.minimum,slot:t.slot})
  }
  async function compare(t){
    const began=current(t)
    phase(t,'reading',50000)
    const {peer,manual}=t
    const record=await readStored({file,peer,manual,readerOptions,current:()=>current(t)},
      t.abort.signal,()=>Boolean(current(t)))
    const result=snapshotEvidence(record)
    const end=current(t)
    // Keep the reason from this specific comparison without issuing a
    // match. A connection failure says nothing about Rain Off or the plan.
    for(const [state,reason] of [['check-rain','possible-pause'],['no-link','no-link'],['busy','reader-busy']]){
      if(same(result,{state})){
        cancel()
        return {state:reason}
      }
    }
    ensure(matchesPlan(result,t.draft,began.at,end.at))
    const match=token()
    current(t)
    phase(t,'matched',45000)
    t.match=match
    return {state:'matched',match}
  }
  async function run(input){
    let t=active
    try{
      const body=snapshotEvidence(input)
      ensure(!closed)
      if(same(body,{action:'cancel'})){cancel();return {state:'cancelled'}}
      if(same(body,{action:'review'})){
        cancel()
        active=t={abort:new AbortController()}
        return await review(t)
      }
      ensure(t)
      if(t.name==='ready'&&same(body,{action:'compare',visit:t.visit,checkTimer:true})){
        return await compare(t)
      }
      if(t.name==='matched'&&same(body,{action:'recheck',match:t.match})){
        current(t)
        cancel()
        return {state:'current'}
      }
      throw Error()
    }catch{
      if(t===active)cancel()
      return blocked
    }
  }
  return {run,cancel,close(){closed=true;cancel()}}
}
module.exports={savedAdvice}
