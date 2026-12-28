'use strict'

// Local UI X settings child only. The catalog helper checks the sealed
// references and replays the receipt under lock. Keep no raw record here.
const fs=require('node:fs')
const {dirname,join}=require('node:path')
const {reader}=require('../weekly')
const {launch}=require('../program-child')
const {snapshotEvidence}=require('./snapshot.cjs')

// Persistent mask order in schedule/program_enrollment.py, including the
// capture-only delayed reference. Do not derive it from the display order.
const order=['weekly','weekly-14','weekly-05','weekly-sun-mon-tue','weekly-sun-wed-thu',
  'weekly-mon-wed-fri','weekly-mon-sat','today-3','tomorrow-3','tomorrow-4','tomorrow-6',
  'weekly-1','today-3-short','tomorrow-3-short']
const unavailable=()=>{throw Error('Saved catalog unavailable')}
const requireOK=ok=>{if(!ok)unavailable()}
const stat=path=>fs.lstatSync(path,{bigint:true,throwIfNoEntry:false})
const revision=s=>s&&[s.dev,s.ino,s.mode,s.uid,s.nlink,s.size,s.ctimeNs,s.mtimeNs].join('/')

function inventory(file,signal){
  const base=dirname(file),root=join(base,'.galcon-program'),receipt=join(root,'receipt')
  const stamps=[],uid=BigInt(process.getuid())
  const owner=stat(base)
  let valid=true,mask=0
  function pin(path,directory,privateMode=true){
    const s=stat(path)
    requireOK(s && s.uid===uid && (directory?s.isDirectory():
      s.isFile()&&s.nlink===1n&&s.size>0n&&s.size<=4194304n))
    requireOK(privateMode?(s.mode&0o7777n)===(directory?0o700n:0o600n):!(s.mode&0o022n))
    stamps.push([path,revision(s)])
    return s
  }
  requireOK(owner.isDirectory() && owner.uid===uid && !(owner.mode&0o022n) &&
    file===join(base,'config.json') && fs.realpathSync(file)===file)
  pin(file,false,false)
  if(!stat(root)){
    stamps.push([root,undefined])
  }else{
    pin(root,true)
    pin(receipt,true)
    requireOK(fs.readdirSync(receipt).length===2)
    for(const name of ['history','checksums'])pin(join(receipt,name),false)
    for(const name of fs.readdirSync(root)){
      if(name==='receipt')continue
      const index=order.indexOf(name)
      requireOK(index>=0 && pin(join(root,name),false).size===64n)
      mask|=1<<index
    }
    requireOK(mask!==0)
  }
  function check(){
    try{
      requireOK(valid && !signal.aborted && fs.realpathSync(file)===file)
      const parent=stat(base)
      requireOK(parent.isDirectory() && parent.dev===owner.dev && parent.ino===owner.ino &&
        parent.uid===owner.uid && parent.mode===owner.mode)
      for(const [path,value] of stamps)requireOK(revision(stat(path))===value)
      return true
    }catch{valid=false;unavailable()}
  }
  check()
  function finish(){
    // With no catalog, detect even creation and removal during inspection.
    // After inspection the host may legitimately add its own rain directory.
    if(!mask)requireOK(revision(stat(base))===revision(owner))
    check()
  }
  return {check,mask,finish}
}

async function guardCatalog({file,signal,peer,manual,zone,hour,date},readerOptions={}){
  try{
    const saved=snapshotEvidence(peer)
    requireOK(signal instanceof AbortSignal && !signal.aborted && typeof manual==='boolean' &&
      saved && Object.keys(saved).length===2 && Object.hasOwn(saved,'address') &&
      Object.hasOwn(saved,'addressType'))
    const {check,mask,finish}=inventory(file,signal)
    const api=reader(file,{launch,...readerOptions})
    const close=()=>api.close()
    signal.addEventListener('abort',close,{once:true})
    let reply
    try{
      check()
      const request={...saved,zone,hour,date}
      reply=manual?await api.viewCatalog({...request,confirm:'view-catalog'}):
        await api.catalogProgram({...request,confirm:'catalog-program'})
    }finally{
      signal.removeEventListener('abort',close)
      close()
    }
    // The reader accepts a pending direction for recovery. This consumer
    // must also refuse that case, even if both references are still present.
    requireOK(reply.state==='catalog' && reply.before==='-' && reply.after==='-' && reply.mask===mask)
    finish()
    return Object.freeze({check,seed:mask===0?'empty':String(reply.seed??0)})
  }catch{unavailable()}
}
module.exports={guardCatalog}
