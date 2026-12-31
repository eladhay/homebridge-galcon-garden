'use strict'
// Fake clock and weather provider. Temporary journal files. No device connection.
const test=require('node:test'), a=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {provisionRainHistory}=require('../diagnostics/rain-history.cjs')
const {rehearsal}=require('./rain-one-run.cjs')
const minute=60000,hour=60*minute,day=24*hour
const from=Date.UTC(2027,0,1,6,30),slot=from+30*minute
const old={mode:'weekly',zone:'UTC',minutes:10,plan:{days:[0,1,2,3,4,5,6],starts:[null,null,null,'07:00']}}
const cycle={mode:'cyclic',zone:'UTC',minutes:10,plan:{at:'07:00',first:'2027-01-01',unit:'days',every:3}}
const consent=Object.freeze({checkTimer:true,shareArea:true,skipOne:true,at:slot})
function setup(t,{program=old,sky='wet',indicator=0,duration=24,until=from+day,fault='',root,key}={}){
 const home=root||fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'rain-rehearsal-')))
 if(!root)t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
 const id=key||'5'.repeat(32)
 if(!root)provisionRainHistory({root:home,key:id})
 const draft=JSON.stringify({version:1,...program,rain:{enabled:true,chance:60,minimum:2}})
 let clock={at:from-10000,tick:10000}
 const trace=[]
 const ctx={home,id,trace,draft,active:true,program,foreign:false}
 ctx.advance=ms=>{clock={at:clock.at+ms,tick:clock.tick+ms}}
 ctx.clock=()=>({...clock})
 ctx.fixture={root:home,key:id,draft,clock:()=>ctx.clock(),latitude:12.3456,longitude:45.6789,from,hours:duration,
   readIndicator:async()=>{trace.push('indicator');return {state:'rain-indicator',indicator}},
   get:async(url,options)=>{
    trace.push('forecast')
    a.equal(url.searchParams.get('latitude'),'12.3')
    a.equal(url.searchParams.get('longitude'),'45.7')
    a.equal(options.credentials,'omit')
    const time=Array.from({length:35},(_,i)=>(Date.UTC(2027,0,1,0)/1000)+3600*i)
    const series=time.map(()=>sky==='wet'?3:0)
    const hourly={time,rain:series,showers:time.map(()=>0),precipitation_probability:time.map(()=>80)}
    return new Response(JSON.stringify({latitude:12.3,longitude:45.7,hourly,utc_offset_seconds:0,
     hourly_units:{time:'unixtime',rain:'mm',showers:'mm',precipitation_probability:'%'}}),
     {headers:{'content-type':'application/json'}})
   }}
 ctx.conditions={
   stillCurrent:()=>ctx.active&&ctx.draft===draft,
   inspect:({binding})=>{
    trace.push('compare')
    ctx.advance(10000)
    const native={binding,at:from,tick:20000,verified:true,program:structuredClone(program),next:slot,
     following:slot+(program.mode==='weekly'?1:3)*day,
     status:{synced:true,enabled:true,mode:'idle',seconds:0,rainHold:false},
     window:{from,until,preservesProgram:true,suppressesStarts:true,resumesOffline:true,cancellable:true}}
    if(fault==='different')native.program.minutes++
    if(fault==='stale')ctx.advance(1500)
    if(fault==='app')native.status.rainHold=true
    if(fault==='revoke')ctx.active=false
    if(fault==='unknown')delete native.window
    if(fault==='duration')native.window.until=from+day+1
    if(fault==='unverified')native.verified=false
    if(fault==='other')native.binding=Symbol('other')
    return native
   },
   intercept:()=>{
    trace.push('reserved')
    if(fault==='interrupted')throw Error('Lost result')
    if(fault==='changed')ctx.draft=''
    if(fault==='withdrawn')ctx.active=false
    if(fault==='expired')ctx.advance(1500)
    if(fault==='foreign')ctx.foreign=true
   },
   hypotheticalClearCheck:()=>!ctx.foreign,
   receipt:()=>fault!=='lost'
 }
 ctx.open=()=>rehearsal(ctx.fixture,ctx.conditions)
 ctx.reopen=()=>setup(t,{root:home,key:id,program})
 return ctx
}
for(const program of [old,cycle])test(program.mode+' saves a single durable window before a simulated attempt',async t=>{
 const f=setup(t,{program})
 const active=f.open()
 const first=active.run(consent)
 a.equal((await active.run(consent)).state,'closed')
 const result=await first
 a.deepEqual(result,{state:'simulated',attempts:1,acknowledged:true,flowProven:false})
 a.deepEqual(f.trace,['indicator','forecast','compare','reserved'])
 const resumed=f.reopen()
 a.equal((await resumed.open().run(consent)).state,'replay')
 a.deepEqual(resumed.trace,[])
})
for(const issue of ['interrupted','changed','withdrawn','foreign','expired','lost'])test('no second forecast or attempt after '+issue,async t=>{
 const f=setup(t,{fault:issue})
 const first=await f.open().run(consent)
 a.equal(first.state,issue==='lost'?'uncertain':'spent')
 a.equal(first.attempts,issue==='lost'?1:0)
 const later=f.reopen()
 a.equal((await later.open().run(consent)).state,'replay')
 a.deepEqual(later.trace,[])
})
for(const issue of ['stale','app','different','revoke','duration','unverified','other','unknown'])test('changed evidence '+issue+' does not consume a slot',async t=>{
 const f=setup(t,{fault:issue})
 const r=await f.open().run(consent)
 a.equal(r.state,'held')
 a.ok(!f.trace.includes('reserved'))
 a.equal((await f.reopen().open().run(consent)).state,'simulated')
})
test('dry forecast, owner pause, or refusal of either permission stops early',async t=>{
 for(const [options,allowed,want] of [[{sky:'dry'},consent,['indicator','forecast']],[{indicator:1},consent,['indicator']],
    [{},{...consent,skipOne:false},[]],[{},{...consent,shareArea:false},[]],[{},{...consent,at:slot+1},[]],
    [{},{...consent,checkTimer:false},[]],[{},{...consent,x:true},[]]]){
  const run=setup(t,options)
  a.equal((await run.open().run(allowed)).state,'held')
  a.deepEqual(run.trace,want)
 }
})
test('two scheduled starts in the possible pause cannot inherit one forecast',async t=>{
 const f=setup(t,{program:{...old,plan:{...old.plan,starts:[null,null,'07:00','08:00']}}})
 a.throws(f.open)
 a.deepEqual(f.trace,[])
})
test('only one of two concurrent reviews can reserve the run',async t=>{
 const f=setup(t)
 const g=f.reopen()
 const records=await Promise.all([f.open().run(consent),g.open().run(consent)])
 a.equal(records.filter(x=>x.state==='simulated').length,1)
 a.equal([...f.trace,...g.trace].filter(x=>x==='reserved').length,1)
})
test('an interrupted pending record cannot be cleared by the next review',async t=>{
 const f=setup(t)
 const dir=path.join(f.home,fs.readdirSync(f.home)[0])
 const tag=path.join(dir,'pending')
 fs.writeFileSync(tag,'incomplete',{mode:0o600,flag:'wx'})
 a.throws(f.open,{name:'Error',message:'Rain history unavailable'})
 a.deepEqual(f.trace,[])
 a.equal(fs.readFileSync(tag,'utf8'),'incomplete')
})
test('revoking the still-open approval during the indicator check stops the provider',async t=>{
 for(const change of ['revoke','profile','reader']){
  const f=setup(t)
  const decision={...consent}
  let api
  f.fixture.readIndicator=async()=>{
    f.trace.push('indicator')
    if(change==='revoke')decision.shareArea=false
    if(change==='profile')f.active=false
    if(change==='reader')api.revoke()
    return {state:'rain-indicator',indicator:0}
  }
  api=f.open()
  const reply=await api.run(decision)
  a.equal(reply.attempts,0)
  a.deepEqual(f.trace,['indicator'])
 }
})
test('the final guard rejects unexpected responses and reentrant revocation',async t=>{
 for(const value of ['yes',{},true]){
  const f=setup(t)
  let api
  f.conditions.hypotheticalClearCheck=()=>{if(value===true)api.revoke();return value}
  api=f.open()
  a.deepEqual(await api.run(consent),{state:'spent',attempts:0})
 }
})
test('the counter is not accepted after a clock callback withdraws the host',async t=>{
 const f=setup(t)
 let invalidate=false
 f.conditions.intercept=()=>{invalidate=true}
 const clock=f.fixture.clock
 f.fixture.clock=()=>{if(invalidate)f.active=false;return clock()}
 a.deepEqual(await f.open().run(consent),{state:'spent',attempts:0})
})
test('an interrupted result blocks a new process from reusing the same period',async t=>{
 const f=setup(t,{fault:'lost'})
 a.deepEqual(await f.open().run(consent),{state:'uncertain',attempts:1})
 const runner=require('node:child_process')
 const modulePath=require.resolve('../diagnostics/rain-history.cjs')
 const code=`const {openRainHistory}=require(process.argv[1]);const record=openRainHistory({root:process.argv[2],key:'5'.repeat(32),clock:()=>({at:0,tick:0})});
 process.stdout.write(JSON.stringify([record.conflict(Number(process.argv[3])),record.conflict(Number(process.argv[4]))]))`
 const proc=runner.spawnSync(process.execPath,['-e',code,modulePath,f.home,String(from),String(from+day-1)],{
    encoding:'utf8',timeout:8000,cwd:f.home,env:{HOME:f.home,TMPDIR:f.home,TZ:'UTC'}})
 a.equal(proc.signal,null)
 a.equal(proc.status,0)
 a.equal(proc.stderr,'')
 a.deepEqual(JSON.parse(proc.stdout),['replay','replay'])
})
test('a new service cannot resolve a missing journal as a clean slate',async t=>{
 const f=setup(t)
 const fingerprint=fs.readdirSync(f.home)
 const head=path.join(f.home,fingerprint[0],'head')
 fs.unlinkSync(head)
 a.throws(f.open,{name:'Error',message:'Rain history unavailable'})
 a.deepEqual(f.trace,[])
 a.equal(fs.existsSync(head),false)
})

test('elapsed time crossing the start vetoes a slower wall clock',()=>{
 const {inTime}=require('./rain-one-run.cjs')
 const recorded={at:slot-500,tick:10000}
 a.equal(inTime(recorded,{at:slot-100,tick:10400},slot),true)
 a.equal(inTime(recorded,{at:slot-100,tick:10500},slot),false)
 a.equal(inTime(recorded,{at:slot-100,tick:10499.1},slot),false)
 a.equal(inTime(recorded,{at:slot,tick:10400},slot),false)
 a.equal(inTime(recorded,{at:slot-100,tick:9999},slot),false)
})
test('the result can be lost after the journal rename, with no simulated call',async t=>{
 const f=setup(t)
 const rename=fs.renameSync
 let fault=false
 const patch=t.mock.method(fs,'renameSync',(...args)=>{
   const result=rename(...args)
   if(args[1].endsWith('/head')){fault=true;throw Error('Lost storage reply')}
   return result
 })
 const outcome=await f.open().run(consent)
 patch.mock.restore()
 a.equal(fault,true)
 a.deepEqual(outcome,{state:'held',attempts:0,reservation:'unconfirmed'})
 const other=f.reopen()
 a.equal((await other.open().run(consent)).state,'replay')
 a.deepEqual(other.trace,[])
})
test('an asynchronous answer cannot authorize a simulated dispatch',async t=>{
 const f=setup(t)
 f.conditions.hypotheticalClearCheck=async()=>false
 a.deepEqual(await f.open().run(consent),{state:'spent',attempts:0})
})
