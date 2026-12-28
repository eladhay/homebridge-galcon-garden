'use strict'

// Exercise the host's real selection, catalog parser and approval state machine.
// Model the launch, clock, file identities and one-shot socket entirely in memory.
const {test}=require('node:test')
const a=require('node:assert/strict')
const {EventEmitter}=require('node:events')
const path=require('node:path').posix
const source=require.resolve('../homebridge-ui/program')
const load=require('node:vm').compileFunction(require('node:fs').readFileSync(source,'utf8'),
  ['module','require','__dirname','process','Date','performance'],{filename:source})
const peer={address:'C2:01:02:03:04:05',addressType:'random'}
const clock={...peer,zone:'UTC',date:'2032-02-29',hour:6}
const read={...clock,confirm:'catalog-program'}
const challenge='5e'.repeat(24)
const edit=current=>({...clock,nextDay:false,field:'short_cycle',current,proposed:1-current})
const delayed=current=>({...edit(current),nextDay:true,field:'short_next_cycle'})
const delayOnly=current=>({...delayed(current),field:'short_delay'})
const switches=[edit,delayed,delayOnly]
const review=choice=>({...choice,confirm:'review-change'})
const recover=choice=>({...choice,confirm:'recover-program',
  ...(['short_cycle','short_next_cycle','short_delay'].includes(choice.field)?{firstWeekly:false}:{})})
const save=choice=>({...choice,confirm:'save-change',challenge})
const row=({field,current,proposed})=>({field,current,proposed})

function host(t){
  const file='/sample/config.json',dir='/sample/.galcon-program',root='/sample/plugin'
  const f={calls:[],writes:[],approved:0,cancelled:0,now:Date.parse('2032-02-29T04:00:00Z'),
    reply:'blocked',final:'stored',exit:'stored',allow:true,identity:1n}
  const fs={lstatSync(name){
    const socket=name===dir+'/one.sock',folder=name===dir||name===dir+'/receipt'
    const file=['transport.py','setup/weekly.py','homebridge-ui/program.js'].includes(name.slice(root.length+1))
    return {uid:101n,nlink:1n,ino:socket?f.identity:7n,dev:9n,size:8n,ctimeNs:4n,
      mode:folder?0o700n:socket?0o600n:0o644n,isDirectory:()=>folder,isFile:()=>file,isSocket:()=>socket}
  }}
  class Socket extends EventEmitter{
    connect({path}){a.equal(path,dir+'/one.sock');this.writable=true;this.emit('connect')}
    destroy(){this.destroyed=true;this.writable=false}
    write(bytes){
      const request=JSON.parse(bytes)
      f.writes.push(request)
      const first=request.action==='review'
      const answer=first?{state:'matched',challenge,seconds:45,...row(request),...f.offer}:{state:f.final}
      this.emit('data',Buffer.from(JSON.stringify(answer)+'\n'))
      if(!first){this.emit('end');f.finish(f.exit)}
    }
  }
  const modules={'node:fs':fs,'node:net':{Socket},'node:path':path}
  const module={}
  load(module,name=>modules[name],root+'/homebridge-ui',{getuid:()=>101},
    class extends Date{static now(){return f.now}},{now:()=>0})
  const binding=(request,action)=>{
    a.deepEqual(request,peer)
    if(action==='open'&&f.withdrawn)throw Error('Revoked')
    return peer
  }
  f.api=module.exports.changes(file,binding,JSON.parse,(target,request)=>{
    a.equal(target,file)
    f.calls.push(request)
    const open=request.action==='open'&&!f.pending
    return {ready:Promise.resolve(open),
      done:open?new Promise(resolve=>{f.finish=resolve}):Promise.resolve(f.pending?'pending':f.reply),
      authorize(){f.approved++;if(f.withdrawOnApproval)f.withdrawn=true;return f.allow},
      cancel(){f.cancelled++;f.finish('blocked')}}
  },'9/7/4/8')
  t.after(()=>f.api.retire())
  return f
}

for(const point of ['response','save','approval']){
  test('schedule consent withdrawn at '+point+' retires the offer before dispatch',async t=>{
    const f=host(t),choice=edit(0)
    if(point==='response'){
      f.offer={get seconds(){f.withdrawn=true;return 45}}
      a.deepEqual(await f.api.reviewChange(review(choice)),{state:'blocked'})
    }else{
      a.equal((await f.api.reviewChange(review(choice))).state,'matched')
      if(point==='save')f.withdrawn=true
      else f.withdrawOnApproval=true
    }
    a.deepEqual(await f.api.saveChange(save(choice)),{state:'unsent'})
    f.withdrawn=false
    a.deepEqual(await f.api.saveChange(save(choice)),{state:'unsent'})
    a.deepEqual(f.writes.map(x=>x.action),['review'])
    a.equal(f.approved,point==='approval'?1:0)
    a.equal(f.cancelled,1)
  })
}

test('a pending short switch needs its exact one-minute Weekly reference in either direction',async t=>{
  const f=host(t)
  const labels=['sc-0','sc-1','sn-0','sn-1','sd-0','sd-1']
  for(const before of labels){
    const after=before.slice(0,3)+(before.endsWith('0')?'1':'0')
    for(const [seed,mask] of [[11,2048],[11,6144],[0,2049],[12,6144],[13,16383]]){
      const first=seed?{seed}:{}
      f.reply=(seed?'catalog2:'+seed+':':'catalog:')+mask+':'+before+':'+after
      a.deepEqual(await f.api.catalogProgram(read),{state:'catalog',...first,mask,before,after})
      a.deepEqual(await f.api.viewCatalog({...read,confirm:'view-catalog'}),{state:'blocked'})
    }
    for(const header of ['catalog:1','catalog:14335','catalog2:12:4096','catalog2:13:8192',
      'catalog2:12:2048','catalog2:11:02048','catalog2:011:2048','catalog2:11:18432']){
      f.reply=header+':'+before+':'+after
      a.deepEqual(await f.api.catalogProgram(read),{state:'blocked'},header)
    }
    for(const bad of [...labels.filter(s=>s!==after),'-','weekly','weekly-1','today-3-short','tomorrow-3-short','wm-1','ws-1',
      'sd-','sd-00','sd-01','sd-2','sd--1','sd-0.0','sd-1\n','SD-0',
      'sn-','sn-00','sn-01','sn-2','sn--1','sn-0.0','sn-1\n',
      'sc-','sc-00','sc-01','sc-2','sc--1','sc-+1','sc-0.0','sc-1\n','sc-1:','SC-1',' sc-0']){
      f.reply='catalog2:11:16383:'+before+':'+bad
      a.deepEqual(await f.api.catalogProgram(read),{state:'blocked'},bad)
    }
    a.deepEqual(await f.api.captureProgram({...clock,confirm:'capture-program',name:before}),{state:'blocked'})
  }
  f.reply='catalog2:11:2048:weekly-1:today-3-short'
  a.deepEqual(await f.api.catalogProgram(read),{state:'blocked'})
  f.reply='catalog2:11:6144:weekly-1:today-3-short'
  a.deepEqual(await f.api.catalogProgram(read),
    {state:'catalog',mask:6144,seed:11,before:'weekly-1',after:'today-3-short'})
  a.ok(f.calls.every(x=>['catalog','view_catalog'].includes(x.action)))
  a.equal(f.writes.length,0)
})

test('short switch rejects invalid or aliased parameters before opening a helper',async t=>{
  const f=host(t)
  const invalid=[{nextDay:0},{nextDay:1},{nextDay:null},{nextDay:undefined},{minutes:1},{delay:0},{challenge},{hour:'6'},
    {field:'sd-0'},{field:'short_delay '},{field:'short_delay_1'},
    {field:'sn-0'},{field:'short_next_cycle '},{field:'short_next_cycle_1'},
    {field:'sc-0'},{field:'short_cycle '},{field:'short_cycle_1'},{date:'2032-02-28'},
    {date:'2032-02-30'},{date:'2032-03-01'},{zone:'Not/AZone'}]
  for(const key of ['current','proposed']){
    for(const value of [-0,-1,2,0.5,NaN,Infinity,false,true,null,undefined,'0','1',[],{}]){
      invalid.push({[key]:value})
    }
  }
  for(const make of switches)for(const current of [0,1]){
    const choice=make(current)
    for(const patch of [...invalid,{nextDay:!choice.nextDay},{proposed:current}]){
      const proposal={...choice,...patch}
      a.deepEqual(await f.api.reviewChange(review(proposal)),{state:'blocked'})
      a.deepEqual(await f.api.recoverProgram(recover(proposal)),{state:'blocked'})
    }
  }
  a.deepEqual(f.calls,[])
  a.deepEqual(f.writes,[])
})

for(const make of switches)for(const current of [0,1]){
  const choice=make(current)
  const direction=make===delayOnly?'moving the Cyclic start to '+(current?'today':'tomorrow'):
    (current?'return to Weekly from ':'switch to ')+'Cyclic starting '+(choice.nextDay?'tomorrow':'today')
  test(direction+' requires one approval for the same field and same direction',async t=>{
    const f=host(t)
    a.deepEqual(await f.api.saveChange(save(choice)),{state:'unsent'})
    a.deepEqual(await f.api.reviewChange(review(choice)),{state:'matched',challenge,seconds:45,...row(choice)})
    a.deepEqual(await f.api.saveChange(save(choice)),{state:'stored'})
    a.deepEqual(await f.api.saveChange(save(choice)),{state:'uncertain'})
    a.deepEqual(f.calls,[{action:'open',...choice,revision:'9/7/4/8'}])
    a.deepEqual(f.writes,[{action:'review',...choice,installation:'9/7/4/8|9/7/4/8|9/7/4/8'},
      {action:'save',challenge,...row(choice)}])
    a.equal(f.approved,1)
  })
  test(direction+' recovery requires a fresh lookup date and never grants save access',async t=>{
    const f=host(t)
    f.now=Date.parse('2032-02-29T08:30:00Z')
    a.deepEqual(await f.api.reviewChange(review(choice)),{state:'blocked'})
    for(const reply of ['original','proposed','pending','clear','wait','matched','stored','captured']){
      f.reply=reply
      const state=['matched','stored','captured'].includes(reply)?'blocked':reply
      a.deepEqual(await f.api.recoverProgram(recover(choice)),{state})
      a.deepEqual(f.calls.at(-1),{action:'recover',...choice,firstWeekly:false,revision:'9/7/4/8'})
      a.deepEqual(await f.api.saveChange(save(choice)),{state:'unsent'})
    }
    f.now=Date.parse('2032-03-01T00:00:00Z')
    a.deepEqual(await f.api.recoverProgram(recover(choice)),{state:'blocked'})
    a.equal(f.calls.length,8)
    const fresh={...choice,date:'2032-03-01'}
    f.reply=make===delayOnly?'cycle-pending':choice.current===0?'original':'proposed'
    a.deepEqual(await f.api.recoverProgram(recover(fresh)),{state:f.reply})
    a.equal(f.calls.length,9)
    a.deepEqual(f.calls.at(-1),{action:'recover',...fresh,firstWeekly:false,revision:'9/7/4/8'})
    a.deepEqual(await f.api.saveChange(save(fresh)),{state:'unsent'})
    a.equal(f.approved,0)
    a.deepEqual(f.writes,[])
  })
}

test('only short switch verification accepts an independent return or an undated cycle',async t=>{
  for(const make of switches)for(const n of [0,1])for(const result of ['restored','cycle-pending']){
    const f=host(t)
    f.reply=result
    const choice=make(n)
    const old={...choice,confirm:'recover-program'}
    for(const bad of [old,...[null,0,1,'true',undefined].map(firstWeekly=>({...old,firstWeekly}))]){
      a.deepEqual(await f.api.recoverProgram(bad),{state:'blocked'})
    }
    a.equal(f.calls.length,0)
    a.deepEqual(await f.api.recoverProgram({...recover(choice),firstWeekly:true}),{state:result})
    a.deepEqual(await f.api.recoverProgram(recover(choice)),{state:result==='restored'?'blocked':result})
    const other={...edit(n),field:'one_minute_mode'}
    a.deepEqual(await f.api.recoverProgram(recover(other)),{state:'blocked'})
    a.deepEqual(await f.api.captureProgram({...clock,confirm:'capture-program',name:'weekly'}),{state:'blocked'})
    a.deepEqual(await f.api.saveChange(save(choice)),{state:'unsent'})
    a.equal(f.approved,0)
    a.deepEqual(f.writes,[])
  }
})
test('only delay recovery can report the independent short Weekly anchor, with either first seed',async t=>{
  const f=host(t)
  f.reply='weekly-short'
  f.now=Date.parse('2032-03-01T00:00:00Z')
  for(const firstWeekly of [true,false])for(const current of [0,1])for(const make of switches){
    const choice={...make(current),date:'2032-03-01'}
    const result=await f.api.recoverProgram({...recover(choice),firstWeekly})
    a.deepEqual(result,{state:make===delayOnly?'weekly-short':'blocked'})
    a.deepEqual(f.calls.at(-1),{action:'recover',...choice,firstWeekly,revision:'9/7/4/8'})
    a.deepEqual(await f.api.saveChange(save(choice)),{state:'unsent'})
  }
  for(const field of ['day_mode','one_minute_mode']){
    const choice={...edit(0),date:'2032-03-01',field}
    a.deepEqual(await f.api.recoverProgram(recover(choice)),{state:'blocked'})
  }
  a.equal(f.approved,0)
  a.deepEqual(f.writes,[])
})

test('the launcher binds recovery replies to the complete delay request, never to open or Save',()=>{
  // Expose the real serializer and reply selection to this test only.
  const child=require.resolve('../homebridge-ui/program-child')
  const loadChild=require('node:vm').compileFunction(require('node:fs').readFileSync(child,'utf8')+
    '\nreturn {request,initialReplies,final}', ['module','require','__dirname'],{filename:child})
  const {request,initialReplies,final}=loadChild({},id=>id==='node:path'?path:{},'/sample/homebridge-ui')
  const revision='9/7/4/8'
  a.ok(!final.includes('weekly-short'))
  for(const current of [0,1])for(const firstWeekly of [false,true]){
    const input={...delayOnly(current),revision,action:'recover',firstWeekly}
    const {firstWeekly:unused,...without}=input
    for(const bad of [without,{...input,firstWeekly:1},{...input,nextDay:false},{...input,nextDay:1},
      {...input,current:-0},{...input,proposed:current},{...input,action:'open'},
      {...input,field:'short_cycle'},{...input,field:'one_minute_mode'}])
      a.throws(()=>request(bad),/Blocked/)
    const message=request(input)
    a.deepEqual(JSON.parse(message.line),input)
    const allowed=initialReplies(message)
    a.ok(allowed.includes('cycle-pending')&&allowed.includes('weekly-short'))
    a.equal(allowed.includes('restored'),firstWeekly)
    for(const other of [{...without,action:'open'},{...input,...delayed(current)},
      {...input,...edit(current)},{...without,field:'day_mode'}]){
      a.ok(!initialReplies(request(other)).includes('weekly-short'))
    }
  }
})

test('an unexpected recovery line after approval leaves the delay change uncertain',async t=>{
  for(const current of [0,1]){
    const f=host(t),choice=delayOnly(current)
    f.final=f.exit='weekly-short'
    a.equal((await f.api.reviewChange(review(choice))).state,'matched')
    for(let i=0;i<2;i++)a.deepEqual(await f.api.saveChange(save(choice)),{state:'uncertain'})
    a.equal(f.approved,1)
    a.deepEqual(f.writes.map(x=>x.action),['review','save'])
  }
})

test('named, today, tomorrow and delay changes cannot substitute for each other at offer or Save',async t=>{
  for(const current of [0,1]){
    const options=[...switches.map(make=>make(current)),{...edit(current),field:'one_minute_mode'}]
    for(const choice of options)for(const alternate of options){
      if(alternate===choice)continue
      const other=alternate.field
      const mismatch=host(t)
      mismatch.offer={field:other}
      a.deepEqual(await mismatch.api.reviewChange(review(choice)),{state:'blocked'})
      a.equal(mismatch.approved,0)
      for(const patch of [{field:other},alternate,{current:1-current,proposed:current},
        {firstWeekly:true},{nextDay:!choice.nextDay},{hour:7},
        {date:'2032-03-01'},{zone:'Etc/UTC'},{challenge:'74'.repeat(24)}]){
        const f=host(t)
        a.equal((await f.api.reviewChange(review(choice))).state,'matched')
        a.deepEqual(await f.api.saveChange({...save(choice),...patch}),{state:'unsent'})
        a.deepEqual(await f.api.saveChange(save(choice)),{state:'unsent'})
        a.equal(f.approved,0)
        a.deepEqual(f.writes.map(x=>x.action),['review'])
      }
    }
  }
})

test('tomorrow is a garden date, with today’s cutoff and a unique offset-stable first hour',async t=>{
  for(const operation of [delayed(0),delayOnly(0),delayOnly(1)])
  for(const [date,hour,utc] of [['2027-03-13',2,'05:00'],['2027-11-06',1,'04:00'],
    ['2027-03-13',6,'05:00']]){
    const f=host(t)
    f.now=Date.parse(date+'T'+utc+':00Z')
    const choice={...operation,date,hour,zone:'America/New_York'}
    a.deepEqual(await f.api.reviewChange(review(choice)),{state:'blocked'})
    a.equal(f.calls.length,0)
    f.reply='cycle-pending'
    a.deepEqual(await f.api.recoverProgram(recover(choice)),{state:'cycle-pending'})
    a.equal(f.approved,0)
  }
  const f=host(t)
  f.now=Date.parse('2032-02-28T18:20:00Z') // already leap day in Kathmandu
  const choice={...delayed(0),zone:'Asia/Kathmandu'}
  a.deepEqual(await f.api.reviewChange(review({...choice,date:'2032-02-28'})),{state:'blocked'})
  a.equal((await f.api.reviewChange(review(choice))).state,'matched')
  a.deepEqual(await f.api.saveChange(save(choice)),{state:'stored'})
  a.equal(f.calls.length,1)
})

test('pending, changed, late and uncertain short switches never permit a second dispatch',async t=>{
  for(const choice of [edit(0),delayed(0),delayOnly(0),delayOnly(1)])
  for(const cause of ['pending','socket','expired','cutoff','denied','disagreement']){
    const f=host(t)
    f.pending=cause==='pending'
    // 06:00 UTC less the 30-minute margin and 145-second verification budget.
    if(cause==='cutoff')f.now=Date.parse('2032-02-29T05:27:30Z')
    const result=await f.api.reviewChange(review(choice))
    a.equal(result.state,f.pending?'pending':'matched')
    if(cause==='cutoff')a.equal(result.seconds,5)
    if(cause==='socket')f.identity++
    if(cause==='expired')f.now+=45000
    if(cause==='cutoff')f.now+=6000
    if(cause==='denied')f.allow=false
    if(cause==='disagreement')f.exit='unsent'
    const sent=cause==='disagreement'
    const answer={state:sent?'uncertain':'unsent'}
    a.deepEqual(await f.api.saveChange(save(choice)),answer)
    a.deepEqual(await f.api.saveChange(save(choice)),answer)
    a.equal(f.approved,Number(sent||cause==='denied'))
    a.deepEqual(f.writes.map(x=>x.action),f.pending?[]:sent?['review','save']:['review'])
  }
})

for(const current of [0,5])test('one-minute start from minute '+current+' requires distinct approval and receipt',async t=>{
  const f=host(t)
  const choice={...clock,nextDay:false,field:'weekly_start_1',current,proposed:5-current}
  for(const bad of [{nextDay:true},{current:5-current},{proposed:1},{current:60},{current:-0},{proposed:'05'}]){
    a.deepEqual(await f.api.reviewChange(review({...choice,...bad})),{state:'blocked'})
  }
  for(const head of ['catalog:1','catalog:5','catalog:2049','catalog2:11:2048']){
    f.reply=head+':st-'+current+':st-'+(5-current)
    const result=await f.api.catalogProgram(read)
    a.equal(result.state,['catalog:1','catalog:5'].includes(head)?'blocked':'catalog')
  }
  for(const bad of ['st-1','st-00','st-05','st-0\n','st-'+current,'sd-0','ws-5','weekly-05']){
    f.reply='catalog:2049:st-'+current+':'+bad
    a.deepEqual(await f.api.catalogProgram(read),{state:'blocked'})
  }
  a.deepEqual(await f.api.reviewChange(review(choice)),{state:'matched',challenge,seconds:45,...row(choice)})
  a.deepEqual(await f.api.saveChange(save(choice)),{state:'stored'})
  a.deepEqual(await f.api.saveChange(save(choice)),{state:'uncertain'})
  a.equal(f.approved,1)
  a.equal(f.writes.filter(x=>x.action==='save').length,1)
})
