'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {EventEmitter}=require('node:events')
const fs=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {PassThrough}=require('node:stream')
const {pythonSpec}=require('../transport')
const {openLocalProfile}=require('../homebridge-ui/rain/profile.cjs')
const {savedAdvice}=require('../homebridge-ui/rain/advice.cjs')

const peer={address:'C2:01:02:03:04:05',addressType:'random'}
const line='Garden Weekly estimate | Sun Mon Tue Wed Thu Fri Sat | Start 4 | 07:00 | 10 min\n'
const from=Date.UTC(2027,0,1,6)

// Simulate the catalog and timer subprocesses. Keep the normal reader,
// saved configuration, request framing, minimum read time and reply parser.
async function setup(t,enableControl=false){
  const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'garden-route-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const file=join(root,'config.json')
  const programDraft=JSON.stringify({version:1,zone:'UTC',mode:'weekly',minutes:10,
    plan:{days:[0,1,2,3,4,5,6],starts:[null,null,null,'07:00']},
    rain:{enabled:true,minimum:2,chance:60}})
  const block={platform:'GalconGarden',name:'Garden',enabled:true,enableControl,
    ...peer,duration:60,maximumDuration:300,programDraft}
  fs.writeFileSync(file,JSON.stringify({platforms:[block]}),{mode:0o600})
  const kills=[],starts=[],catalog=[]
  const network=t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected forecast')})
  let at=from-90000,tick=20000,input='',child
  t.mock.method(Date,'now',()=>at)
  t.mock.method(performance,'now',()=>tick)
  function start(...args){
    starts.push(args)
    child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,
      stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
      kill(signal){kills.push(signal);return true}})
    child.stdin.on('data',data=>{input+=data})
    return child
  }
  const options={allowed:()=>true,start,launch(path,msg){
    assert.equal(path,file)
    catalog.push(msg.action)
    return {done:Promise.resolve('catalog:0:-:-'),cancel(){}}
  }}
  const link=await openLocalProfile({file,signal:new AbortController().signal},options)
  assert.deepEqual(link.enroll(link.summary,{firstUse:true,linkHistory:true}),{state:'linked'})
  const api=savedAdvice(file,options)
  t.after(()=>{
    api.close()
    assert.deepEqual(catalog,Array(2).fill(enableControl?'view_catalog':'catalog'))
    assert.equal(network.mock.callCount(),0)
  })
  const {state,visit}=await api.run({action:'review'})
  assert.equal(state,'ready')
  assert.deepEqual(starts,[])
  const request=()=>api.run({action:'compare',visit,checkTimer:true})
  async function read({code=0,text=line,elapsed=2600,cancel=false}={}){
    const pending=request()
    await new Promise(resolve=>setImmediate(resolve))
    assert.deepEqual(starts,[[...pythonSpec(['-ISB',join(__dirname,'..','setup','editor_weekly.py'),
      '--program-status']),{cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},
      shell:false,stdio:['pipe','pipe','pipe']}]])
    assert.equal(input,JSON.stringify(peer)+'\n')
    if(cancel)assert.deepEqual(await api.run({action:'cancel'}),{state:'cancelled'})
    at+=elapsed
    tick+=elapsed
    if(text)child.stdout.write(text)
    child.emit('close',code,null)
    return pending
  }
  return {read,request,starts,api,kills}
}

for(const manual of [false,true])
  test('one saved '+(manual?'manual':'status-only')+' check returns only a single-use match',async t=>{
    const {read,request,starts,api,kills}=await setup(t,manual)
    const reply=await read({elapsed:manual?49999:2600})
    assert.match(reply.match,/^[a-f0-9]{32}$/)
    assert.deepEqual(reply,{state:'matched',match:reply.match})
    const recheck={action:'recheck',match:reply.match}
    assert.deepEqual(await api.run(recheck),{state:'current'})
    assert.deepEqual(await api.run(recheck),{state:'blocked'})
    assert.deepEqual(await request(),{state:'blocked'})
    assert.deepEqual([starts.length,kills.length],[1,0])
  })

for(const [why,scenario,state='blocked'] of [
  ['expired read',{elapsed:50000}],['implausibly fast read',{elapsed:2599}],
  ['no link',{code:76,text:''},'no-link'],
  ['busy reader',{code:75,text:''},'reader-busy'],
  ['connection error with output',{code:76}],
  ['busy error with output',{code:75}],
  ['connection failure after expiry',{code:76,text:'',elapsed:50000}],
  ['cancel during connection failure',{code:76,text:'',cancel:true}],
  ['possible hold',{code:77,text:''},'possible-pause'],
  ['nonempty hold refusal',{code:77}],
  ['different duration',{text:line.replace('10 min','11 min')}],
  ['extra reply',{text:line+line}],['cancel before a valid reply',{cancel:true}]
])test(why+' blocks advice without contacting the provider or retrying',async t=>{
  const {read,request,starts,kills}=await setup(t)
  assert.deepEqual(await read(scenario),{state})
  assert.deepEqual(await request(),{state:'blocked'})
  assert.equal(starts.length,1)
  if(scenario.cancel)assert.deepEqual(kills,['SIGKILL'])
})
