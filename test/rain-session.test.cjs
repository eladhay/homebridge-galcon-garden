'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {rainSetup}=require('../homebridge-ui/rain/session.cjs')
const inspect={action:'inspect'},cancel={action:'cancel'}
const link=visit=>({action:'link',visit,firstUse:true,linkHistory:true})
const summary={ending:'04:05',zone:'UTC',mode:'weekly',manual:false}
const denied={state:'blocked'}

function scenario(){
  const calls=[],requests=[],holds=[]
  const state={calls,requests,holds}
  const session=rainSetup(__filename,async ctx=>{
    a.equal(ctx.file,__filename)
    requests.push(ctx)
    if(state.delay)await new Promise(resolve=>holds.push(resolve))
    return {
      state:state.linked?'linked':'new',summary,
      review(){throw Error('No timer request expected')},
      enroll(seen,choice){
        a.equal(seen,summary)
        a(!ctx.signal.aborted)
        calls.push(choice)
        return state.stop?denied:{state:'linked'}
      }
    }
  })
  return Object.assign(state,session)
}

test('inspection and cancellation alone grant nothing and expose only a summary',async()=>{
  const s=scenario()
  const {visit,...shown}=await s.run(inspect)
  a.match(visit,/^[a-f0-9]{32}$/)
  a.deepEqual(shown,{state:'new',...summary})
  a.equal(s.calls.length,0)
  a.deepEqual(await s.run(cancel),{state:'cancelled'})
  a(s.requests[0].signal.aborted)
  a.deepEqual(await s.run(link(visit)),denied)
  a.equal(s.calls.length,0)
})

test('the server consumes both choices once, even when a setup did not finish',async()=>{
  for(const stop of [false,true]){
    const s=scenario()
    s.stop=stop
    const {visit}=await s.run(inspect)
    a.deepEqual(await s.run(link(visit)),stop?denied:{state:'created'})
    a.deepEqual(await s.run(link(visit)),denied)
    a.deepEqual(s.calls,[{firstUse:true,linkHistory:true}])
    a(s.requests[0].signal.aborted)
  }
})

test('existing history never offers the creation operation',async()=>{
  const s=scenario()
  s.linked=true
  a.deepEqual(await s.run(inspect),{state:'linked',...summary})
  a.deepEqual(await s.run(link(undefined)),denied)
  a.equal(s.calls.length,0)
})

test('extra fields, missing choices and attempts to select storage consume the visit',async()=>{
  for(const invalid of [{firstUse:false},{linkHistory:null},{path:'sample'},{action:'save'},
    {from:0},{visit:''},{area:'sample'},{checkTimer:true},{shareArea:true}]){
    const s=scenario()
    const {visit}=await s.run(inspect)
    a.deepEqual(await s.run({...link(visit),...invalid}),denied)
    a.deepEqual(await s.run(link(visit)),denied)
    a(s.requests[0].signal.aborted)
    a.equal(s.calls.length,0)
  }
})

test('a late inspection cannot cancel a new one or survive disconnection',async()=>{
  for(const lose of [false,true]){
    const s=scenario()
    s.delay=true
    const one=s.run(inspect)
    s.delay=false
    const {visit}=await s.run(inspect)
    a(s.requests[0].signal.aborted)
    s.holds.shift()()
    a.deepEqual(await one,denied)
    if(lose)s.close()
    a.deepEqual(await s.run(link(visit)),lose?denied:{state:'created'})
    a.equal(s.calls.length,lose?0:1)
  }
})

test('changed file metadata blocks inspection before or during it and at approval',async t=>{
  const fs=require('node:fs'),path=require('node:path')
  const base=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'garden-revision-'))
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}))
  for(const when of ['missing','before','during','approval']){
    const file=path.join(base,when)
    const replace=()=>{fs.writeFileSync(file+'.pending','{}');fs.renameSync(file+'.pending',file)}
    if(when!=='missing')replace()
    let opens=0,links=0
    const s=rainSetup(file,async()=>{
      opens++
      if(when==='during')replace()
      return {state:'new',summary,enroll(){links++;return {state:'linked'}}}
    })
    if(when==='missing'||when==='before')replace()
    const reply=await s.run(inspect)
    if(when==='approval'){
      a.equal(reply.state,'new')
      replace()
      a.deepEqual(await s.run(link(reply.visit)),denied)
    }else a.deepEqual(reply,denied)
    a.equal(links,0)
    a.equal(opens,Number(['during','approval'].includes(when)))
    s.close()
  }
})
