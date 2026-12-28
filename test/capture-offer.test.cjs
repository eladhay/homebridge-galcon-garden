'use strict'

// In-memory helper and clocks. No process or Bluetooth traffic is required.
const {test}=require('node:test')
const a=require('node:assert/strict')
const fs=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {reader}=require('../homebridge-ui/weekly')

const peer={address:'C2:01:02:03:04:05',addressType:'random'}
const block={...peer,platform:'GalconGarden',name:'Sample',enabled:true,enableControl:false}
const selection={...peer,date:'2032-04-16',hour:8,zone:'UTC',name:'weekly',confirm:'capture-program'}
const request={...selection,offerDraft:true}
const confirm={...peer,confirm:'copy-draft'}
const denied={state:'configuration'}
const captured={state:'captured'}
const blocked={state:'blocked'}
const start=Date.parse('2032-04-16T05:00:00Z')
const weekly=(days='Sun Mon Tue Wed Thu Fri Sat',minutes=15,at='08:00')=>({
  state:'program',pattern:'weekly',line:'Garden Weekly estimate | '+days+' | Start 4 | '+at+' | '+minutes+' min'})
const cyclic=(days,delay,minutes=15)=>({state:'program',pattern:'cyclic',days,delay,at:'08:00',minutes})

function fixture(t){
  const root=fs.mkdtempSync(join(tmpdir(),'garden-test-'))
  const file=join(root,'config.json')
  const f={calls:[],probes:0,allowed:true,mono:0,wall:start,
    advance(ms){f.wall+=ms;f.mono+=ms},
    write(settings){fs.writeFileSync(file,JSON.stringify({platforms:[settings]}),{mode:0o600})},
    replace(){fs.renameSync(file,file+'.previous');f.write(block)},
    complete(output='captured',elapsed=10000){f.advance(elapsed);return output}}
  f.write(block)
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}))
  t.mock.method(Date,'now',()=>f.wall)
  t.mock.method(performance,'now',()=>f.mono)
  f.open=()=>{
    const modal=reader(file,{allowed:()=>f.allowed,launch(path,input){
      f.calls.push(input)
      return {done:Promise.resolve(f.complete()),cancel(){}}
    },probe:async(_peer,_signal,mode)=>{
      f.probes++
      f.advance(2800)
      return mode==='program-status'?weekly().line:null
    }})
    t.after(()=>modal.close())
    return modal
  }
  f.modal=f.open()
  f.offer=async(body=request)=>{
    const reply=await f.modal.captureProgram(body)
    a.equal(reply.state,'captured')
    a.match(reply.copyId,/^[a-f0-9]{32}$/)
    return {...confirm,copyId:reply.copyId}
  }
  return f
}

test('only the verified selection supplies an exact single-use stored projection for all 14 presets',async t=>{
  const {modal,calls}=fixture(t)
  const ids=new Set()
  for(const [name,program] of [
    ['weekly',weekly()],['weekly-14',weekly(undefined,14)],['weekly-05',weekly(undefined,15,'08:05')],
    ['weekly-sun-mon-tue',weekly('Sun Mon Tue')],['weekly-sun-wed-thu',weekly('Sun Wed Thu')],
    ['weekly-mon-wed-fri',weekly('Mon Wed Fri')],['weekly-mon-sat',weekly('Mon Tue Wed Thu Fri Sat')],
    ['today-3',cyclic(3,0)],['tomorrow-3',cyclic(3,1)],['tomorrow-4',cyclic(4,1)],['tomorrow-6',cyclic(6,1)],
    ['weekly-1',weekly(undefined,1)],['today-3-short',cyclic(3,0,1)],['tomorrow-3-short',cyclic(3,1,1)]
  ]){
    const body={...request,name}
    const job=modal.captureProgram(body)
    body.name='weekly-14'
    body.hour=19
    const reply=await job
    const {copyId}=reply
    a.match(copyId,/^[a-f0-9]{32}$/)
    a.deepEqual(reply,{state:'captured',copyId,program})
    const {revision,...sent}=calls.at(-1)
    a.match(revision,/^\d+\/\d+\/\d+\/\d+$/)
    a.deepEqual(sent,{action:'capture',...peer,date:selection.date,zone:'UTC',hour:8,name})
    ids.add(copyId)
    reply.program.pattern='modified'
    a.deepEqual(modal.confirmProgram({...confirm,copyId}),program)
    a.deepEqual(modal.confirmProgram({...confirm,copyId}),denied)
  }
  a.equal(ids.size,14)
  a.equal(calls.length,14)
})

test('legacy and non-success replies never produce capture tickets or copy authority',async t=>{
  const f=fixture(t)
  a.deepEqual(await f.modal.captureProgram(selection),captured)
  a.deepEqual(f.modal.confirmProgram(confirm),denied)
  const invalid=[null,{...request,extra:true},{...request,name:'tomorrow-6-short'},
    {...request,confirm:'copy-draft'},{...request,addressType:'public'},
    Object.create(request),Object.defineProperty({...request},'offerDraft',{get(){throw Error('invalid')}}),
    Object.defineProperty({...request},'name',{enumerable:false}),
    ...[false,0,1,undefined,'true',null,{},[]].map(offerDraft=>({...request,offerDraft}))]
  for(const body of invalid)a.deepEqual(await f.modal.captureProgram(body),blocked)
  a.equal(f.calls.length,1)
  for(const output of ['pending','captured\n',{},null,'blocked','original','proposed','clear','matched']){
    f.complete=()=>{f.advance(10000);return output}
    a.deepEqual(await f.modal.captureProgram(request),output==='pending'?{state:'pending'}:blocked)
    a.deepEqual(f.modal.confirmProgram(confirm),denied)
  }
  for(const settings of [{...block,enableControl:true},{...block,plugin_map:{}},{...block,disabled:true},
    {...block,_bridge:{disabled:true}},{...block,enabled:false},{...block,_bridge:null},
    {...block,_bridge:{disabled:0}},{...block,disabled:null}]){
    f.write(settings)
    const count=f.calls.length
    a.deepEqual(await f.open().captureProgram(request),blocked)
    a.equal(f.calls.length,count)
  }
})

test('confirmation consumes a capture before validation and never crosses readers or aliases',async t=>{
  const f=fixture(t),other=f.open()
  const first=await f.offer()
  a.deepEqual(other.confirmProgram(first),denied)
  a.deepEqual(f.modal.confirmProgram(first),weekly())
  for(const change of [()=>null,()=>confirm,()=>first,v=>({...v,copyId:[v.copyId]}),
    v=>({...v,extra:true}),v=>({...v,copyId:v.copyId+'\n'}),v=>({...v,confirm:'review-change'}),
    v=>({...v,address:'C2:01:02:03:04:06'}),v=>({...v,addressType:'public'}),
    v=>Object.create(v),v=>Object.defineProperty({...v},'confirm',{enumerable:false}),
    v=>Object.defineProperty({...v},'copyId',{get(){throw Error('invalid')}})]){
    const valid=await f.offer()
    a.deepEqual(f.modal.confirmProgram(change(valid)),denied)
    a.deepEqual(f.modal.confirmProgram(valid),denied)
  }
  const prior=await f.offer()
  const next=await f.offer()
  a.deepEqual(f.modal.confirmProgram(prior),denied)
  a.deepEqual(f.modal.confirmProgram(next),denied)
  const stale=await f.offer()
  a.deepEqual(await f.modal.programStatus({...peer,confirm:'program-status'}),weekly())
  a.deepEqual(f.modal.confirmProgram(stale),denied)
  a.deepEqual(f.modal.confirmProgram(confirm),denied)
  a.equal(f.probes,1)
})

test('copy rechecks the exact opening configuration and permissions even after helper shutdown',async t=>{
  const f=fixture(t)
  const old=await f.offer()
  f.allowed=false
  a.deepEqual(f.modal.confirmProgram(old),denied)
  f.allowed=true
  a.deepEqual(f.modal.confirmProgram(old),denied)
  const current=await f.offer()
  f.replace()
  a.deepEqual(f.modal.confirmProgram(current),denied)
  for(const alter of [()=>{f.allowed=false},f.replace,()=>f.write({...block,enableControl:true})]){
    const modal=f.open()
    const job=modal.captureProgram(request)
    alter()
    a.deepEqual(await job,blocked)
    f.allowed=true
    a.deepEqual(modal.confirmProgram(confirm),denied)
  }
  a.equal(f.calls.length,5)
  a.equal(f.probes,0)
})

test('both clocks include capture, with the monotonic minimum and calendar checked again on Copy',async t=>{
  const f=fixture(t)
  for(const [elapsed,wall,mono,success] of [
    [9500,290499,290499,true],[9500,290500,1,false],[20000,1,280000,false],
    [104999,-1,1,false],[104999,1,-1,false],[104999,1000,1000,true]]){
    f.wall=start
    f.complete=()=>{f.advance(elapsed);return 'captured'}
    const ticket=await f.offer()
    f.wall+=wall
    f.mono+=mono
    a.deepEqual(f.modal.confirmProgram(ticket),success?weekly():denied)
    a.deepEqual(f.modal.confirmProgram(ticket),denied)
  }
  f.wall=start
  f.complete=()=>{f.mono+=9499;f.wall+=20000;return 'captured'}
  a.deepEqual(await f.modal.captureProgram(request),captured)
  a.deepEqual(f.modal.confirmProgram(confirm),denied)
  f.complete=()=>{f.advance(105000);return 'captured'}
  a.deepEqual(await f.modal.captureProgram(request),blocked)
  f.wall=Date.parse('2032-04-16T07:29:40Z')
  f.complete=()=>{f.advance(10000);return 'captured'}
  const ticket=await f.offer()
  f.advance(10001)
  a.deepEqual(f.modal.confirmProgram(ticket),denied)
  f.wall=start
  a.deepEqual(await f.modal.captureProgram({...request,date:'2032-04-15'}),blocked)
  a.deepEqual(await f.modal.captureProgram({...request,hour:0}),blocked)
  a.deepEqual(await f.modal.captureProgram({...request,zone:'Unknown/Place'}),blocked)
})

test('an intervening action revokes even a yet-to-return captured result',async t=>{
  const f=fixture(t)
  const catalog={...peer,zone:'UTC',hour:8,date:selection.date,confirm:'catalog-program'}
  for(const interrupt of [
    m=>m.confirmWeekly({}),m=>m.confirmLink({}),m=>m.confirmProgram({}),
    m=>m.checkHost(null),m=>m.rainStatus(null),
    m=>m.checkSchedule(null),m=>m.reviewChange({}),m=>m.cancelChange({}),m=>m.saveChange({}),
    m=>m.viewCatalog({}),m=>m.catalogProgram(catalog),m=>m.recoverProgram({}),
    m=>m.captureProgram({}),m=>m.retireProgram(),m=>m.close()
  ]){
    const valid=await f.offer()
    await interrupt(f.modal)
    a.deepEqual(f.modal.confirmProgram(valid),denied)
    f.modal=f.open()
    const job=f.modal.captureProgram(request)
    await interrupt(f.modal)
    a.deepEqual(await job,blocked)
    a.deepEqual(f.modal.confirmProgram(confirm),denied)
    f.modal=f.open()
  }
  a.ok(f.calls.every(c=>c.action==='capture'||c.action==='catalog'))
  a.equal(f.probes,0)
})
