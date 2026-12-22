'use strict'

// Source only. The trusted owner supplies a canonical private local directory
// and a stable random 128-bit key per timer, independent of its address, area,
// draft and approvals. Provision only on known first use. Never regenerate the
// key or provision missing storage on restart. This assumes one coherent local
// filesystem and no external rollback of the directory or its backups.
const fs = require('node:fs')
const path = require('node:path')
const {createHmac} = require('node:crypto')
const {createRainWindow,snapshotEvidence,evidenceChange} = require('./rain-window.cjs')
const Rain = require('../demo/rain')
const {O_RDONLY,O_WRONLY,O_CREAT,O_EXCL,O_NOFOLLOW,O_DIRECTORY,O_NONBLOCK} = fs.constants
const blocked = reason => ({decision:'blocked',reason})
function unavailable() { throw Error('Rain history unavailable') }
function requireOK(ok) { if (!ok) unavailable() }
function privateEntry(stat, directory=false) {
  requireOK(stat.uid===process.getuid() && (stat.mode & 0o7777)===(directory?0o700:0o600) &&
    (directory ? stat.isDirectory() : stat.isFile() && stat.nlink===1))
}
function syncDir(folder) {
  const fd=fs.openSync(folder,O_RDONLY|O_DIRECTORY|O_NOFOLLOW)
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}
const mac = (key,value) => createHmac('sha256',key).update(value).digest('hex')
function folderFor(root,key) {
  requireOK(typeof key==='string' && /^[0-9a-f]{32}$/.test(key) &&
    typeof root==='string' && path.isAbsolute(root) && fs.realpathSync(root)===root)
  privateEntry(fs.lstatSync(root),true)
  return path.join(root,'rain-'+mac(key,'directory'))
}

// A single high-water mark suffices because createRainWindow rejects any
// overlap. Authenticate the canonical record to detect damage and misplaced
// records. No forecast, configuration, timer identifiers or receipts on disk.
// Keep preset records and the empty record in their original format. A
// fixed end is a separately tagged UTC minute. The local label and time
// zone are needed only during validation, never to compare future overlaps.
function encode(key,{from,until,targets},version=1) {
  const body=JSON.stringify([version,from,until,targets])
  return Buffer.from(body+'\n'+mac(key,body)+'\n')
}
function read(file,key) {
  privateEntry(fs.lstatSync(file))
  const fd=fs.openSync(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK)
  try {
    const stat=fs.fstatSync(fd)
    privateEntry(stat)
    requireOK(stat.size>0 && stat.size<=4096)
    const bytes=fs.readFileSync(fd)
    const [version,from,until,targets]=JSON.parse(bytes.toString().split('\n')[0])
    const window={from,until,targets}
    requireOK(bytes.equals(encode(key,window,version)) && Array.isArray(targets) &&
      ((version===1 && from===0 && until===0 && targets.length===0) ||
       (Number.isSafeInteger(from) && from>=0 && Number.isSafeInteger(until) &&
        ((version===1 && [6,12,24,48,72].includes((until-from)/3600000)) ||
         (version===2 && until%60000===0 && until>from && until-from<=72*3600000)) &&
        targets.length>0 &&
        targets.every((t,i)=>Number.isSafeInteger(t) && t%60000===0 &&
          t>(i?targets[i-1]:from) && t<until))))
    return {until,bytes}
  } finally { fs.closeSync(fd) }
}
const exclusive = file => fs.openSync(file,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW,0o600)
function write(fd,bytes) {
  privateEntry(fs.fstatSync(fd))
  requireOK(fs.writeSync(fd,bytes)===bytes.length)
  fs.fsyncSync(fd)
}
function provisionRainHistory({root,key}) {
  try {
    const dir=folderFor(root,key)
    fs.mkdirSync(dir,{mode:0o700})
    syncDir(root)
    const fd=exclusive(path.join(dir,'head'))
    try { write(fd,encode(key,{from:0,until:0,targets:[]})) } finally { fs.closeSync(fd) }
    syncDir(dir)
  } catch { unavailable() }
}

// The handle binding is process-local. Bind fresh plain-data evidence and
// independent approval to it as in createRainWindow. Only "reserved" returns
// a window. Even a blocked or lost result can have consumed it, so never
// assume an error permits a retry. There is no release or timer command.
function openRainHistory({root,key,clock}) {
  let dir,identity,head,pending,floor
  function current(locked=false) {
    const stat=fs.lstatSync(dir)
    privateEntry(stat,true)
    requireOK(stat.dev===identity.dev && stat.ino===identity.ino && folderFor(root,key)===dir)
    const names=fs.readdirSync(dir)
    requireOK(names.length===(locked?2:1) && names.includes('head') && (!locked || names.includes('pending')))
    const record=read(head,key)
    requireOK(!floor || record.until>floor.until || record.bytes.equals(floor.bytes))
    return floor=record
  }
  try {
    requireOK(typeof clock==='function')
    dir=folderFor(root,key)
    identity=fs.lstatSync(dir)
    head=path.join(dir,'head')
    pending=path.join(dir,'pending')
    current()
  } catch { unavailable() }

  // Exclusive creation serializes processes. A surviving pending file means
  // uncertain history and requires owner investigation. Never clear it on open.
  function commit(before,bytes) {
    const fd=exclusive(pending)
    try {
      syncDir(dir)
      if (!current(true).bytes.equals(before.bytes)) {
        // Another process committed between validation and exclusive create.
        // Only this still-empty marker can safely be abandoned.
        const marker=fs.lstatSync(pending)
        requireOK(marker.ino===fs.fstatSync(fd).ino && marker.size===0)
        fs.unlinkSync(pending)
        syncDir(dir)
        return false
      }
      write(fd,bytes)
    } finally { fs.closeSync(fd) }
    requireOK(read(pending,key).bytes.equals(bytes))
    fs.renameSync(pending,head)
    syncDir(dir)
    requireOK(current().bytes.equals(bytes))
    return true
  }
  const binding=Symbol()
  let last,busy=false,fault
  function sample() {
    fault='clock'
    const {at,tick}=clock()
    requireOK(Number.isSafeInteger(at) && at>=0 && Number.isFinite(tick) && tick>=0 &&
      (!last || Rain.clockOK(last.at,last.tick,at,tick)))
    fault=undefined
    return last={at,tick}
  }
  function reserve(input) {
    if (busy) return blocked('busy')
    if (fault) return blocked(fault)
    busy=true
    try {
      const fixed=snapshotEvidence(input)
      if (!fixed) return blocked('changed')
      const change=()=>evidenceChange(fixed,input)
      const start=sample(), initialChange=change()
      if (initialChange) return blocked(initialChange)
      const before=current()
      // Re-evaluate with the ORIGINAL start, expiry floor and receipts. The
      // final clock read must include validation and all durable storage I/O.
      function check() {
        const checkpoint=last
        let reads=0
        const result=createRainWindow({binding,previousEnd:before.until,checkpoint,
          clock:()=>reads++===0 ? start : sample()})(fixed)
        if (result.reason==='clock') fault='clock'
        const reason=change()
        return reason ? blocked(reason) : result
      }
      const first=check()
      if (first.decision!=='candidate') return first
      const {from,until,targets}=fixed.approval
      const window={from,until,targets}
      const version=Object.hasOwn(fixed.approval,'localUntil') ? 2 : 1
      if (!commit(before,encode(key,window,version))) return blocked('replay')
      if (change()) return blocked('changed')
      const final=check()
      if (final.decision!=='candidate') return final
      return Object.freeze({decision:'reserved',...window,count:final.count})
    } catch {
      fault=fault || 'history'
      return blocked(fault)
    } finally { busy=false }
  }
  return Object.freeze({binding,reserve})
}
module.exports={provisionRainHistory,openRainHistory}
