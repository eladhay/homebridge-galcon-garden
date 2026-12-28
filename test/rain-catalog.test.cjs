'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const fs=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {createHash}=require('node:crypto')
const {guardCatalog}=require('../homebridge-ui/rain/catalog.cjs')

const peer={address:'C2:01:02:03:04:05',addressType:'random'}
const clock={date:'2032-02-29',zone:'UTC',hour:7}
const denied=/^Error: Saved catalog unavailable$/
const write=(file,bytes)=>fs.writeFileSync(file,bytes,{mode:0o600})
const mkdir=dir=>fs.mkdirSync(dir,{mode:0o700})

// The real reader validates the saved link, date, payload and response.
// Only the catalog subprocess is simulated. Its 64-byte inputs are dummies.
function fixture(t,{manual=false,plans=['weekly'],reply='catalog:1:-:-'}={}){
  const base=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'rain-book-')))
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
  const file=join(base,'config.json'),root=join(base,'.galcon-program'),receipt=join(root,'receipt')
  const history=join(receipt,'history'),checksums=join(receipt,'checksums')
  const control=new AbortController(),calls=[]
  write(file,JSON.stringify({platforms:[{name:'Sample',platform:'GalconGarden',
    ...peer,enabled:true,enableControl:manual}]}))
  if(plans.length){
    mkdir(root)
    mkdir(receipt)
    write(history,'weekly-1\n')
    write(checksums,createHash('sha256').update('weekly-1\n').digest('hex')+'\n')
    for(const plan of plans)write(join(root,plan),Buffer.alloc(64))
  }
  const s={file,base,root,receipt,history,checksums,control,calls,reply,cancelled:0}
  s.open=fields=>guardCatalog({file,signal:control.signal,peer,manual,...clock,...fields},
    {allowed:()=>true,launch(path,payload){
      calls.push({path,payload})
      return {done:Promise.resolve(s.reply),cancel(){s.cancelled++}}
    }})
  return s
}
function today(t){
  t.mock.method(Date,'now',()=>Date.parse('2032-02-29T06:00:00Z'))
}

test('empty storage needs one real catalog route even for manual control, and stays empty',async t=>{
  today(t)
  for(const manual of [false,true]){
    const s=fixture(t,{manual,plans:[],reply:'catalog:0:-:-'})
    const guard=await s.open()
    a.ok(Object.isFrozen(guard))
    a.deepEqual(Object.keys(guard).sort(),['check','seed'])
    a.equal(guard.seed,'empty')
    a.deepEqual(fs.readdirSync(s.base),['config.json'])
    mkdir(join(s.base,'.galcon-rain'))
    a.equal(guard.check(),true)
    const stat=fs.lstatSync(s.file,{bigint:true})
    const revision=[stat.dev,stat.ino,stat.ctimeNs,stat.size].join('/')
    a.deepEqual(s.calls,[{path:s.file,payload:{action:manual?'view_catalog':'catalog',
      ...peer,...clock,revision}}])
    mkdir(s.root)
    a.throws(guard.check,denied)
    fs.rmdirSync(s.root)
    a.throws(guard.check,denied)
  }
})

test('only the verified first reference is returned, even with multiple saved records',async t=>{
  today(t)
  for(const [reply,seed] of [['catalog:2049:-:-','0'],['catalog2:11:2049:-:-','11']]){
    const s=fixture(t,{plans:['weekly','weekly-1'],reply})
    const guard=await s.open()
    a.equal(guard.seed,seed)
    a.equal(guard.check(),true)
    a.equal(guard.check(),true)
    a.equal(s.calls.length,1)
    s.control.abort()
    a.throws(guard.check,denied)
  }
})

test('a pending direction, refusal, malformed row or different mask blocks inspection',async t=>{
  today(t)
  for(const manual of [false,true]){
    const s=fixture(t,{manual})
    for(s.reply of ['pending','blocked','catalog:1:wm-15:wm-1','catalog:0:-:-','catalog:2049:-:-',
        'catalog2:11:1:-:-','catalog:01:-:-','catalog:1:-:-:extra','catalog:1:-:-\n',null])
      await a.rejects(s.open(),denied)
  }
  const empty=fixture(t,{plans:[]})
  await a.rejects(empty.open(),denied)
})

test('the saved access mode, timer and local date must match before launch',async t=>{
  today(t)
  for(const manual of [false,true]){
    const s=fixture(t,{manual})
    for(const fields of [{manual:!manual},{manual:1},{peer:{...peer,addressType:'public'}},
      {date:'2032-02-28'},{hour:24},{peer:{...peer,confirm:'capture-program'}}])
      await a.rejects(s.open(fields),denied)
    s.control.abort()
    await a.rejects(s.open(),denied)
    a.equal(s.calls.length,0)
  }
})

test('aborting during inventory cancels the helper and rejects even a valid late reply',async t=>{
  today(t)
  const s=fixture(t)
  const pending=s.open()
  s.control.abort()
  await a.rejects(pending,denied)
  a.equal(s.calls.length,1)
  a.equal(s.cancelled,1)
})

test('a new or replaced file invalidates the snapshot both during and after the helper',async t=>{
  today(t)
  function replace(path){
    write(path+'.next',fs.readFileSync(path))
    fs.renameSync(path+'.next',path)
  }
  for(const mutate of [s=>replace(s.file),s=>replace(join(s.root,'weekly')),
    s=>fs.appendFileSync(s.history,'x'),s=>fs.appendFileSync(s.checksums,'x'),
    s=>fs.appendFileSync(join(s.root,'weekly'),'x'),
    s=>write(join(s.root,'weekly-1'),Buffer.alloc(64)),s=>write(join(s.receipt,'settling'),'x')]){
    for(const during of [false,true]){
      const s=fixture(t)
      const pending=s.open()
      const guard=during?null:await pending
      mutate(s)
      if(during)await a.rejects(pending,denied)
      else a.throws(guard.check,denied)
      a.equal(s.calls.length,1)
    }
  }
})

test('incomplete or unsafe private entries never reach the launcher',async t=>{
  today(t)
  for(const mutate of [s=>fs.unlinkSync(s.history),s=>fs.unlinkSync(join(s.root,'weekly')),
    s=>fs.chmodSync(s.checksums,0o644),s=>fs.chmodSync(s.receipt,0o755),
    s=>fs.linkSync(s.history,join(s.base,'alias')),s=>fs.symlinkSync(s.file,join(s.root,'weekly-1')),
    s=>write(join(s.root,'one.sock'),'x'),s=>write(join(s.root,'weekly'),'short')]){
    const s=fixture(t)
    mutate(s)
    await a.rejects(s.open(),denied)
    a.equal(s.calls.length,0)
  }
})
