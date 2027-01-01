'use strict'
// One disposable UI X child per settings visit. An inspection is read-only.
// Only the matching next request may create a first-use record. Neither
// request can start a timer check, send a forecast or change watering.
const {randomBytes}=require('node:crypto')
const {isDeepStrictEqual:same}=require('node:util')
const {snapshotEvidence}=require('./snapshot.cjs')
const {openLocalProfile}=require('./profile.cjs')
const {openingRevision}=require('../weekly')
const blocked=Object.freeze({state:'blocked'})
function rainSetup(file,open=openLocalProfile){
  const revision=openingRevision(file)
  // A transient create and move can leave no entry for a later inspection.
  // Keep the original storage directory revision across all tickets in
  // this settings child. A change affects first use only, never a read.
  function generation(){
    try{
      if(revision){
        const parent=require('node:path').dirname(file)
        const s=require('node:fs').lstatSync(parent,{bigint:true})
        if(s.isDirectory())return [s.dev,s.ino,s.ctimeNs,s.size].join('/')
      }
    }catch{}
  }
  const opened=generation()
  const allowNew=()=>!claimed&&!!opened&&generation()===opened
  const current=()=>!!revision&&revision===openingRevision(file)
  let active,closed=false,claimed=false
  function remember(){claimed=true}
  function cancel(){
    const old=active
    active=undefined
    if(old){
      clearTimeout(old.timer)
      old.abort.abort()
    }
  }
  async function run(input){
    const old=active
    let started
    try{
      const body=snapshotEvidence(input)
      if(closed)return blocked
      if(same(body,{action:'cancel'})){
        cancel()
        return {state:'cancelled'}
      }
      if(!current())throw Error()
      if(same(body,{action:'inspect'})){
        cancel()
        const ticket={abort:new AbortController()}
        active=started=ticket
        ticket.timer=setTimeout(()=>{if(active===ticket)cancel()},240000)
        ticket.timer.unref?.()
        // This flag is one way. A failed inspection, cancellation or
        // subsequent missing directory cannot restore first-use rights.
        const profile=await open({file,signal:ticket.abort.signal,onExisting:remember})
        if(closed||active!==ticket)return blocked
        if(!current())throw Error()
        const {state,summary}=profile
        if(state==='pending'){
          claimed=true
          cancel()
          const {ending,mode,zone,manual}=summary
          return {state,ending,mode,zone,manual}
        }
        if(state==='linked'){
          claimed=true
          cancel()
          return {state,...summary}
        }
        if(state!=='new'||!allowNew())throw Error()
        ticket.visit=randomBytes(16).toString('hex')
        ticket.profile=profile
        return {state,...summary,visit:ticket.visit}
      }
      if(!old?.profile || !allowNew() || active!==old || !same(body,{
        action:'link',visit:old.visit,firstUse:true,linkHistory:true
      }))throw Error()
      active=undefined
      clearTimeout(old.timer)
      try{
        claimed=true
        const {profile}=old
        const result=profile.enroll(profile.summary,{firstUse:true,linkHistory:true})
        return result.state==='linked'?{state:'created'}:blocked
      }finally{old.abort.abort()}
    }catch{
      // A superseded inspection must not retire a later visit.
      if(active===old||active===started)cancel()
      return blocked
    }
  }
  function close(){closed=true;cancel()}
  return {run,cancel,close,remember}
}
module.exports={rainSetup}
