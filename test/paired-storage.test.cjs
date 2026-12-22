'use strict'

const {test} = require('node:test')
const a = require('node:assert/strict')
const fs = require('node:fs')
const {join} = require('node:path')
const {tmpdir} = require('node:os')
const storage = require('../tools/paired/storage.cjs')

test('the disposable store reopens private records and rejects unrelated files and links', async () => {
  const dir = fs.mkdtempSync(join(fs.realpathSync(tmpdir()),'test-garden-'))
  const key = 'AccessoryInfo.020000000001.json'
  try {
    const store = storage.fixture(dir)
    a.equal(store.getItem(key),undefined)
    await store.setItem(key,{sample:1})
    const file = join(dir,key)
    a.equal(fs.statSync(file).mode & 0o777,0o600)
    a.deepEqual(storage.fixture(dir).getItem(key),{sample:1})
    await store.setItem(key,{sample:2})
    a.deepEqual(storage.fixture(dir).getItem(key),{sample:2})
    for (const other of ['../other','controller.json',key+'\n',key+'.backup','AccessoryInfo.112233445566.json']) {
      a.throws(()=>store.getItem(other))
      await a.rejects(store.setItem(other,{}))
      await a.rejects(store.removeItem(other))
    }
    const link = join(dir,'extra')
    fs.linkSync(file,link)
    a.throws(()=>store.getItem(key))
    await a.rejects(store.setItem(key,{}))
    await a.rejects(store.removeItem(key))
    fs.unlinkSync(link)
    await store.removeItem(key)
    fs.writeFileSync(link,'{}',{mode:0o600})
    fs.symlinkSync(link,file)
    a.throws(()=>store.getItem(key))
    await a.rejects(store.setItem(key,{}))
    await a.rejects(store.removeItem(key))
    a.equal(fs.readFileSync(link,'utf8'),'{}')
    fs.unlinkSync(file)
    fs.unlinkSync(link)
    await store.removeItem(key)
    a.deepEqual(fs.readdirSync(dir),[])
  } finally { fs.rmSync(dir,{recursive:true,force:true}) }
})

test('paired rehearsals keep native storage outside the restricted 2.6.0 fixture', () => {
  const calls=[]
  const disk={setCustomStoragePath:path=>calls.push(path),setStore:()=>a.fail('unexpected test store')}
  for(const [version,restricted] of [['1.8.4',true],['2.5.1',true],['2.6.0',false]]) {
    storage.configure(disk,'test',version,restricted)
  }
  a.deepEqual(calls,['test','test','test'])
  a.throws(()=>storage.configure(disk,tmpdir(),'2.6.0',true))
})
