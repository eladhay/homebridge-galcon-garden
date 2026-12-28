'use strict'

// The trusted owner supplies a canonical private local directory
// and a stable random 128-bit key per timer, independent of its address, area,
// draft and approvals. Provision only on known first use. Never regenerate the
// key or provision missing storage on restart. This assumes one coherent local
// filesystem and no external rollback of the directory or its backups.
const fs = require('node:fs')
const path = require('node:path')
const {createHmac} = require('node:crypto')
const {O_RDONLY,O_WRONLY,O_CREAT,O_EXCL,O_NOFOLLOW,O_DIRECTORY,O_NONBLOCK} = fs.constants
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

// Opening a record checks its owner, format and integrity even on the first
// visit. Only the development reservation code knows how to commit a window.
function openJournal({root,key}) {
  let dir,identity,head,floor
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
    dir=folderFor(root,key)
    identity=fs.lstatSync(dir)
    head=path.join(dir,'head')
    current()
  } catch { unavailable() }

  return Object.freeze({dir,head,current})
}

module.exports={provisionRainHistory,openJournal,syncDir,encode,read,exclusive,write}
