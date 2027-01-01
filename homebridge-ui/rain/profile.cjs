'use strict'

// Private Homebridge settings child. The process supplies the config path,
// lifetime and dependencies. No path, key, peer or journal comes from a page.
// Opening a profile never initializes, repairs or resets local storage.
const fs=require('node:fs')
const {dirname,join}=require('node:path')
const {randomBytes,createHmac}=require('node:crypto')
const {isDeepStrictEqual:same}=require('node:util')
const {saved}=require('./config.cjs')
const {guardCatalog}=require('./catalog.cjs')
const {snapshotEvidence}=require('./snapshot.cjs')
const {openJournal,provisionRainHistory,read}=require('./record.cjs')
const Draft=require('./draft')
const Plan=require('./planner')
const {advance,sameGardenDay}=require('./compare.cjs')
const {O_RDONLY,O_WRONLY,O_CREAT,O_EXCL,O_NOFOLLOW,O_NONBLOCK,O_DIRECTORY}=fs.constants
const blocked=Object.freeze({state:'blocked'})
const unavailable=()=>{throw Error('Rain profile unavailable')}
const check=ok=>{if(!ok)unavailable()}
const stat=path=>fs.lstatSync(path,{bigint:true,throwIfNoEntry:false})
const stamp=s=>s&&[s.dev,s.ino,s.ctimeNs,s.size].join('/')
const magic=Buffer.from('GGR1\0','ascii')
const size=magic.length+1+16+32

function directory(folder,privateOnly){
  const d=stat(folder)
  check(d?.isDirectory() && fs.realpathSync(folder)===folder &&
    d.uid===BigInt(process.getuid()) && !(d.mode&0o022n) &&
    (!privateOnly || (d.mode&0o7777n)===0o700n))
  return [d.dev,d.ino].join('/')
}
function sync(folder){
  const fd=fs.openSync(folder,O_RDONLY|O_DIRECTORY|O_NOFOLLOW)
  try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
}
function marker(fd){
  const m=fs.fstatSync(fd,{bigint:true})
  check(m.isFile() && m.nlink===1n && m.uid===BigInt(process.getuid()) &&
    (m.mode&0o7777n)===0o600n && m.size===BigInt(size))
  return stamp(m)
}
// A random local key names one reservation history. The marker detects
// accidental reuse with a different saved timer, installation or initial
// reference. It cannot protect against someone able to edit the profile.
function encode(key,file,peer,origin){
  const tag=createHmac('sha256',key).update(JSON.stringify([
    'Garden rain v1',process.getuid(),file,peer.address,peer.addressType,origin])).digest()
  return Buffer.concat([magic,Buffer.from([origin]),key,tag])
}
const seedId=seed=>seed==='empty'?0:Number(seed)+1
function lookup(root,file,peer,seed){
  const owner=join(root,'rain-owner')
  const id=directory(root,true)
  const entries=fs.readdirSync(root)
  check(entries.length===2 && entries.includes('rain-owner') &&
    entries.some(n=>/^rain-[a-f0-9]{64}$/.test(n)))
  const fd=fs.openSync(owner,O_RDONLY|O_NOFOLLOW|O_NONBLOCK)
  try{
    const st=marker(fd),data=Buffer.alloc(size)
    check(fs.readSync(fd,data,0,size,0)===size && marker(fd)===st && stamp(stat(owner))===st)
    const origin=data[magic.length],raw=data.subarray(magic.length+1,magic.length+17)
    check((!origin||origin===seedId(seed)) && data.equals(encode(raw,file,peer,origin)))
    const key=raw.toString('hex')
    const history=join(root,'rain-'+createHmac('sha256',key).update('directory').digest('hex'))
    const journal=directory(history,true)
    check(id===directory(root,true))
    return {id,journal,st,history,link:{root,key,...peer}}
  }finally{fs.closeSync(fd)}
}
function provision(root,file,peer,seed,guard,absent){
  const key=randomBytes(16),bytes=encode(key,file,peer,seedId(seed))
  const parent=dirname(file),owner=join(root,'rain-owner')
  guard()
  // Some hosts allow mkdir but deny directory flushes. Check before
  // claiming first use, then revalidate the plan and consent.
  sync(parent)
  guard()
  // Even a partial creation consumes the slot. The new entry still
  // needs its own flush. Never delete or recreate incomplete records.
  // Reject a first-use choice if a history could have appeared and
  // disappeared during review or while flushing the parent. Once our
  // own directory exists, its creation legitimately changes the parent.
  absent()
  fs.mkdirSync(root,{mode:0o700})
  const id=directory(root,true)
  sync(parent)
  guard()
  check(directory(root,true)===id)
  provisionRainHistory({root,key:key.toString('hex')})
  guard()
  check(directory(root,true)===id)
  const fd=fs.openSync(owner,O_WRONLY|O_NOFOLLOW|O_CREAT|O_EXCL,0o600)
  try{
    check(fs.writeSync(fd,bytes)===size)
    fs.fsyncSync(fd)
    check(marker(fd)===stamp(stat(owner)))
  }finally{fs.closeSync(fd)}
  sync(root)
  const fresh=lookup(root,file,peer,seed)
  check(fresh.id===id && fresh.link.key===key.toString('hex'))
  openJournal(fresh.link)
  guard()
}

// Inspection can explain a hold. It never reads the proposed bytes,
// settles the check or passes access to the timer or forecast routines.
function unfinished(original,verify){
  const {history,link}=original
  const pending=join(history,'pending'),head=join(history,'head')
  const entry=stat(pending)
  if(!entry)return false
  check(entry.isFile()&&entry.nlink===1n&&entry.uid===BigInt(process.getuid())&&
    (entry.mode&0o7777n)===0o600n&&entry.size<=4096n)
  const id=stamp(entry),dir=stamp(stat(history)),prior=stamp(stat(head))
  check(same(fs.readdirSync(history).sort(),['head','pending']))
  read(head,link.key)
  verify()
  check(id===stamp(stat(pending))&&dir===stamp(stat(history))&&prior===stamp(stat(head)))
  return true
}

async function openLocalProfile({file,signal,onExisting},readerOptions,onLinked){
  try{
    check(signal instanceof AbortSignal && !signal.aborted)
    const parent=dirname(file),root=join(parent,'.galcon-rain')
    const base=directory(parent,false)
    const generation=stamp(stat(parent))
    const inspecting=onExisting!==undefined&&onLinked===undefined
    if(onExisting!==undefined)check(typeof onExisting==='function')
    const before=stamp(stat(root))
    if(before)onExisting?.()
    function absent(){
      const missing=!stat(root)
      if(!missing)onExisting?.()
      check(missing&&generation===stamp(stat(parent)))
    }
    const {id,peer,manual,draft}=saved(file)
    const origin=advance(null,null,Date.now(),performance.now())
    const first=origin.at
    let last=origin
    const {mode,zone,plan,rain}=Draft.decode(draft,Plan,first)
    check(rain.enabled)
    const times=mode==='weekly'?plan.starts.filter(n=>n!==null):[plan.at]
    check(times.length===1 && (mode==='weekly'||plan.unit==='days'))
    const hour=Number(times[0].slice(0,2)),date=Plan.localDate(zone,first)
    const catalog=await guardCatalog({file,signal,peer,manual,zone,hour,date},readerOptions)
    function current(){
      check(directory(parent,false)===base && stamp(stat(file))===id && catalog.check())
      last=advance(last,origin,Date.now(),performance.now())
      check(!signal.aborted && last.latest-first<300000 && sameGardenDay(last,zone,date))
    }
    const after=stamp(stat(root))
    if(!before&&after)onExisting?.()
    check(after===before)
    current()
    let used=false
    const summary=Object.freeze({ending:peer.address.slice(-5),zone,mode,manual})
    if(!before){
      absent()
      // Requires a separate owner decision for a known first use. Never
      // treat a missing profile as proof that a timer has no prior history.
      function enroll(seen,consent){
        if(used)return blocked
        used=true
        try{
          const guard=()=>{
            current()
            check(seen===summary && same(snapshotEvidence(consent),{firstUse:true,linkHistory:true}))
          }
          absent()
          provision(root,file,peer,catalog.seed,guard,absent)
          return Object.freeze({state:'linked'})
        }catch{return blocked}
      }
      return Object.freeze({state:'new',summary,enroll})
    }
    const original=lookup(root,file,peer,catalog.seed)
    if(inspecting&&unfinished(original,()=>{
      check(same(lookup(root,file,peer,catalog.seed),original))
      current()
    }))return Object.freeze({state:'pending',summary})
    openJournal(original.link)
    current()
    function resolve(target){
      check(same(target,peer) && same(lookup(root,file,peer,catalog.seed),original))
      current()
      return original.link
    }
    if(onLinked)onLinked(resolve)
    return Object.freeze({state:'linked',summary})
  }catch{unavailable()}
}
module.exports={openLocalProfile}
