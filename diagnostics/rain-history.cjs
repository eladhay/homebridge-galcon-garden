'use strict'

// Source only. The trusted owner supplies a canonical private local directory
// and a stable random 128-bit key per timer, independent of its address, area,
// draft and approvals. Provision only on known first use. Never regenerate the
// key or provision missing storage on restart. This assumes one coherent local
// filesystem and no external rollback of the directory or its backups.
const fs = require('node:fs')
const path = require('node:path')
const {createRainWindow,snapshotEvidence,evidenceChange} = require('./rain-window.cjs')
const Rain = require('../demo/rain')
const {openJournal,provisionRainHistory,syncDir,encode,read,exclusive,write} =
  require('../homebridge-ui/rain/record.cjs')
const blocked = reason => ({decision:'blocked',reason})
function unavailable() { throw Error('Rain history unavailable') }
function requireOK(ok) { if (!ok) unavailable() }

// The handle binding is process-local. Bind fresh plain-data evidence and
// independent approval to it as in createRainWindow. Only "reserved" returns
// a window. Even a blocked or lost result can have consumed it, so never
// assume an error permits a retry. There is no release or timer command.
function openRainHistory({root,key,clock}) {
  requireOK(typeof clock==='function')
  const {dir,head,current}=openJournal({root,key})
  const pending=path.join(dir,'pending')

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
  // Read-only early veto. No history contents or authority to release a
  // pause leave this handle. The exclusive commit still resolves races.
  function conflict(from) {
    if (busy) return 'busy'
    if (fault) return fault
    try {
      requireOK(Number.isSafeInteger(from) && from>=0)
      return from<current().until ? 'replay' : null
    } catch {
      fault='history'
      return fault
    }
  }
  return Object.freeze({binding,reserve,conflict})
}
module.exports={provisionRainHistory,openRainHistory}
