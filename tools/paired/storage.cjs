'use strict'

// Test-only storage for disposable loopback clients. In restricted Node 26
// processes the default 2.6.0 file store cannot call FileHandle.sync().
// Exercise the library's setStore interface there. Keep its normal disk
// path in the other jobs, including the unrestricted 2.6.0 host.
const a = require('node:assert/strict')
const fs = require('node:fs')
const {basename, join} = require('node:path')

function fixture(dir) {
  a.ok(/^test-garden-[a-zA-Z0-9]{6}$/.test(basename(dir)))
  const first = fs.lstatSync(dir)
  a.ok(first.isDirectory() && first.uid===process.getuid() && (first.mode&0o077)===0)
  a.ok(fs.realpathSync(dir)===dir)
  function locate(key) {
    a.ok(typeof key==='string' && /^(AccessoryInfo|IdentifierCache)\.02[A-F0-9]{10}\.json$/.test(key))
    const now = fs.lstatSync(dir)
    a.ok(now.isDirectory() && now.ino===first.ino && now.dev===first.dev &&
      now.uid===first.uid && (now.mode&0o077)===0)
    const path = join(dir,key)
    const info = fs.lstatSync(path,{throwIfNoEntry:false})
    if(info) a.ok(info.isFile() && info.nlink===1 && info.uid===first.uid &&
      (info.mode&0o077)===0 && info.size>0 && info.size<=16384)
    return {path,exists:Boolean(info)}
  }
  return {
    getItem(key) {
      const {path,exists} = locate(key)
      if(!exists) return undefined
      const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
      try { return JSON.parse(fs.readFileSync(fd,'utf8')) }
      finally { fs.closeSync(fd) }
    },
    async setItem(key,value) {
      const {path}=locate(key)
      const data=Buffer.from(JSON.stringify(value))
      a.ok(data.length>0 && data.length<=16384)
      const temp=path+'.new'
      fs.writeFileSync(temp,data,{mode:0o600,flag:'wx'})
      fs.renameSync(temp,path)
    },
    async removeItem(key) {
      const {path,exists}=locate(key)
      if(exists) fs.unlinkSync(path)
    },
  }
}

function configure(storage,dir,version,restricted) {
  if (version==='2.6.0' && restricted) {
    a.ok(dir===process.cwd() && dir===process.env.HOME)
    storage.setStore(fixture(dir))
  } else {
    storage.setCustomStoragePath(dir)
  }
}

module.exports={configure,fixture}
