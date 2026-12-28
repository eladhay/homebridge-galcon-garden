'use strict'

// Only a throwaway local socket, a synthetic status link and a fixed clock.
const {test}=require('node:test')
const a=require('node:assert/strict')
const fs=require('node:fs')
const {join}=require('node:path')
const {tmpdir}=require('node:os')
const {once}=require('node:events')
const net=require('node:net')
const {reader}=require('../homebridge-ui/weekly')
const peer={address:'C2:01:02:03:04:05',addressType:'random'}
const legacy={...peer,platform:'GalconGarden',name:'Sample',enabled:true,enableControl:false}
const block={...legacy,enableScheduleEdits:true}
const review={...peer,confirm:'review-change',date:'2032-04-16',zone:'UTC',hour:11,
  nextDay:false,field:'weekly_minutes',current:15,proposed:1}
const challenge='cb'.repeat(24)
const save={...review,confirm:'save-change',challenge}
const line=record=>JSON.stringify(record)+'\n'

function fixture(t,settings=block,expected=review){
  const folder=fs.mkdtempSync(join(process.platform==='darwin'?'/tmp':tmpdir(),'gg-test-'))
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}))
  const file=join(folder,'config.json')
  fs.writeFileSync(file,line({platforms:[settings]}),{mode:0o600})
  t.mock.method(Date,'now',()=>Date.parse('2032-04-16T07:15:00Z'))
  const dir=join(folder,'.galcon-program')
  const journal=join(dir,'receipt')
  const path=join(dir,'one.sock')
  const requests=[]
  let count=0,cancelled=0,approved=0,complete
  const modal=reader(file,{allowed:()=>true,launch(){
    count++
    return {ready:Promise.resolve(true),done:new Promise(r=>{complete=r}),
      authorize(){approved++;return true},cancel(){cancelled++;complete('blocked')}}
  }})
  t.after(()=>modal.close())
  return {modal,requests,counts:()=>[count,cancelled,approved],
    async start(receipt=true,replies={}){
      fs.mkdirSync(dir,{mode:0o700})
      if(receipt)fs.mkdirSync(journal,{mode:0o700})
      const sockets=new Set()
      const server=net.createServer(s=>{
        sockets.add(s)
        let bytes=''
        s.on('data',data=>{
          bytes+=data.toString()
          if(!bytes.endsWith('\n'))return
          const req=JSON.parse(bytes)
          bytes=''
          requests.push(req.action)
          if(req.action==='review'){
            a.ok(req.installation)
            const {field,current,proposed}=expected
            a.equal(req.nextDay,expected.nextDay)
            a.deepEqual([req.field,req.current,req.proposed],[field,current,proposed])
            if(replies.review)return replies.review(s,file)
            s.write(line({state:'matched',challenge,seconds:45,field,current,proposed}))
          }else{
            a.equal(req.action,'save')
            s.end(line({state:replies.save??'stored'}))
            complete(replies.child??'stored')
          }
        })
      })
      server.listen(path)
      await once(server,'listening')
      t.after(async()=>{
        for(const s of sockets)s.destroy()
        await new Promise(r=>server.close(r))
      })
      fs.chmodSync(path,0o600)
    }}
}
// Only a canonical, final pre-offer socket reply may explain a refused review.
// The independent child status remains generic. A refusal cannot grant a save.
for(const state of ['review-link','review-busy','review-mismatch','review-idle']){
  test('one complete refusal before an offer returns just '+state,async t=>{
    const f=fixture(t)
    await f.start(true,{review(s){
      const text=line({state})
      s.write(text.slice(0,8))
      setImmediate(()=>s.end(text.slice(8)))
    }})
    a.deepEqual(await f.modal.reviewChange(review),{state})
    a.deepEqual(await f.modal.saveChange(save),{state:'unsent'})
    a.deepEqual(f.modal.cancelChange({}),{state:'cancelled'})
    a.deepEqual(f.requests,['review'])
    a.deepEqual(f.counts(),[1,1,0])
  })
  test('after dispatch even '+state+' is uncertain and cannot be retried',async t=>{
    const f=fixture(t)
    await f.start(true,{save:state})
    a.equal((await f.modal.reviewChange(review)).state,'matched')
    a.deepEqual(await f.modal.saveChange(save),{state:'uncertain'})
    a.deepEqual(await f.modal.saveChange(save),{state:'uncertain'})
    a.deepEqual(await f.modal.reviewChange(review),{state:'blocked'})
    a.deepEqual(f.modal.cancelChange({}),{state:'uncertain'})
    a.deepEqual(f.requests,['review','save'])
    a.deepEqual(f.counts(),[1,0,1])
  })
}

const denial=line({state:'review-link'})
for(const [name,bytes] of [
  ['extra field',line({state:'review-link',detail:'redacted'})],
  ['offer mixed in',line({state:'review-busy',challenge,seconds:40})],
  ['duplicate key','{"state":"other","state":"review-link"}\n'],
  ['noncanonical','{"state": "review-link"}\n'],
  ['escaped spelling','{"state":"review-\\u006cink"}\n'],
  ['wrong type',line({state:['review-idle']})],
  ['unknown',line({state:'review-unknown'})],
  ['generic',line({state:'blocked'})],
  ['truncated',denial.trimEnd()],
  ['trailing bytes',denial+'x'],
  ['second line',denial+denial],
  ['oversized',line({state:'review-link',detail:'x'.repeat(1024)})]
]){
  test('pre-offer refusal stays generic with '+name,async t=>{
    const f=fixture(t)
    await f.start(true,{review:s=>s.end(bytes)})
    a.deepEqual(await f.modal.reviewChange(review),{state:'blocked'})
    a.deepEqual(await f.modal.saveChange(save),{state:'unsent'})
    a.deepEqual(f.requests,['review'])
    a.deepEqual(f.counts(),[1,1,0])
  })
}

for(const cause of ['trailing line','changed link','late close','cancelled']){
  test('a refusal waits for a clean current end of stream, rejecting '+cause,async t=>{
    const f=fixture(t)
    let announce
    const written=new Promise(resolve=>{announce=resolve})
    await f.start(true,{review(s,file){s.write(denial,()=>announce({s,file}))}})
    const task=f.modal.reviewChange(review)
    const {s,file}=await written
    await new Promise(resolve=>setImmediate(resolve))
    if(cause==='changed link')fs.writeFileSync(file,line({platforms:[{...block,enableControl:true}]}))
    if(cause==='late close')t.mock.method(Date,'now',()=>Date.parse('2032-04-16T07:16:00Z'))
    if(cause==='cancelled')a.deepEqual(f.modal.cancelChange({}),{state:'cancelled'})
    s.end(cause==='trailing line'?denial:'')
    a.deepEqual(await task,{state:'blocked'})
    a.deepEqual(await f.modal.saveChange(save),{state:'unsent'})
    a.deepEqual(f.requests,['review'])
    a.deepEqual(f.counts(),[1,1,0])
  })
}

test('a diagnostic following a match retires the offer without a save',async t=>{
  const f=fixture(t)
  let socket
  await f.start(true,{review(s){
    socket=s
    const {field,current,proposed}=review
    s.write(line({state:'matched',challenge,seconds:45,field,current,proposed}))
  }})
  a.equal((await f.modal.reviewChange(review)).state,'matched')
  const closed=once(socket,'close')
  socket.end(denial)
  await closed
  a.deepEqual(await f.modal.saveChange(save),{state:'unsent'})
  a.deepEqual(f.requests,['review'])
  a.deepEqual(f.counts(),[1,1,0])
})

test('a rejected link confirmation retires an existing matched review',async t=>{
  const f=fixture(t)
  await f.start()
  a.equal((await f.modal.reviewChange(review)).state,'matched')
  a.equal(f.modal.confirmLink({}).state,'configuration')
  a.equal((await f.modal.saveChange(save)).state,'unsent')
  a.deepEqual(f.requests,['review'])
  a.deepEqual(f.counts(),[1,1,0])
})
test('a current offer dies when saved schedule consent is removed even if the link is unchanged',async t=>{
  const f=fixture(t)
  let file
  await f.start(true,{review(s,path){
    file=path
    const {field,current,proposed}=review
    s.write(line({state:'matched',challenge,seconds:45,field,current,proposed}))
  }})
  a.equal((await f.modal.reviewChange(review)).state,'matched')
  fs.writeFileSync(file,line({platforms:[legacy]}))
  a.deepEqual(await f.modal.saveChange(save),{state:'unsent'})
  fs.writeFileSync(file,line({platforms:[block]}))
  a.deepEqual(await f.modal.saveChange(save),{state:'unsent'})
  a.deepEqual(f.requests,['review'])
  a.deepEqual(f.counts(),[1,1,0])
})
test('an installed single use approval needs the live child and exact receipt',async t=>{
  const f=fixture(t)
  await f.start()
  a.equal((await f.modal.reviewChange(review)).state,'matched')
  a.equal((await f.modal.saveChange(save)).state,'stored')
  a.equal((await f.modal.saveChange(save)).state,'uncertain')
  a.deepEqual(f.requests,['review','save'])
  a.deepEqual(f.counts(),[1,0,1])
})
for(const [socket,child,expected] of [
  ['save-link','save-link','save-link'],
  ['unsent','unsent','save-stopped'],
  ['interrupted','interrupted','interrupted'],
  ['save-link','stored','uncertain'],
  ['stored','save-link','uncertain'],
  ['save-link','unsent','uncertain'],
  ['unsent','save-link','uncertain'],
  ['save-stopped','save-stopped','uncertain']
])test('Save accepts only matching helper outcomes for '+socket+' and '+child,async t=>{
  const f=fixture(t)
  await f.start(true,{save:socket,child})
  a.equal((await f.modal.reviewChange(review)).state,'matched')
  a.deepEqual(await f.modal.saveChange(save),{state:expected})
  a.deepEqual(await f.modal.saveChange(save),{state:'uncertain'})
  a.deepEqual(f.requests,['review','save'])
  a.equal(f.counts()[2],1)
})
test('a Save connection diagnostic cannot approve or explain a review',async t=>{
  const f=fixture(t)
  await f.start(true,{review(s){s.end(line({state:'save-link'}))}})
  a.deepEqual(await f.modal.reviewChange(review),{state:'blocked'})
  a.deepEqual(await f.modal.saveChange(save),{state:'unsent'})
  a.deepEqual(f.requests,['review'])
})
test('late cancellation cannot claim it cancelled a dispatched save or repeat it',async t=>{
  const f=fixture(t)
  await f.start()
  a.equal((await f.modal.reviewChange(review)).state,'matched')
  const pending=f.modal.saveChange(save)
  a.equal(f.modal.cancelChange({}).state,'uncertain')
  a.equal((await f.modal.saveChange(save)).state,'uncertain')
  a.equal((await pending).state,'stored')
  a.deepEqual(f.requests,['review','save'])
  a.deepEqual(f.counts(),[1,0,1])
})
test('a socket without a receipt directory cannot receive a review',async t=>{
  const f=fixture(t)
  await f.start(false)
  a.equal((await f.modal.reviewChange(review)).state,'blocked')
  a.deepEqual(f.requests,[])
  a.deepEqual(f.counts(),[1,1,0])
})
for(const val of [null,{},false]){
  test('even an empty host scope prevents enrollment and scheduling '+JSON.stringify(val),async t=>{
    const f=fixture(t,{...block,plugin_map:val})
    a.equal((await f.modal.reviewChange(review)).state,'blocked')
    a.deepEqual(f.counts(),[0,0,0])
  })
}

// A direct recurrence change must never authorize a duration change, a
// different first day or an implicit change of mode. Use only synthetic
// socket replies here. The Linux helper checks the actual 20-byte records.
const repeats=[
  ['weekly_days',false,127,10,'wd'],
  ['weekly_days_1',false,1,126,'ws'],
  ['cycle_days',true,3,4,'cd'],
  ['cycle_days_1',true,6,3,'cs']
]
const catalogRequest={...peer,confirm:'catalog-program',zone:review.zone,date:review.date,hour:review.hour}
function directLookup(t,answer,settings=block){
  const folder=fs.mkdtempSync(join(tmpdir(),'repeat-test-'))
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}))
  const file=join(folder,'config.json')
  fs.writeFileSync(file,line({platforms:[settings]}),{mode:0o600})
  t.mock.method(Date,'now',()=>Date.parse('2032-04-16T07:15:00Z'))
  const calls=[]
  const modal=reader(file,{allowed:()=>true,launch(path,request){
    a.equal(path,file)
    calls.push(request)
    return {ready:Promise.resolve(true),done:Promise.resolve(answer(request)),
      authorize(){a.fail('unexpected write')},cancel(){a.fail('unexpected cancel')}}
  }})
  t.after(()=>modal.close())
  return {modal,calls}
}
for(const value of [undefined,false,0,1,null,'true','false',[true],{allowed:true}]){
  test('saved schedule consent '+JSON.stringify(value)+' leaves observation and recovery available only',async t=>{
    const results={catalog:'catalog:1:-:-',capture:'captured',recover:'original'}
    const {modal,calls}=directLookup(t,input=>results[input.action],{...legacy,enableScheduleEdits:value})
    a.deepEqual(await modal.reviewChange(review),{state:'blocked'})
    a.deepEqual(await modal.reviewChange({...review,enableScheduleEdits:true}),{state:'blocked'})
    a.deepEqual(await modal.saveChange({...save,enableScheduleEdits:true}),{state:'unsent'})
    a.equal(calls.length,0)
    a.deepEqual(await modal.catalogProgram(catalogRequest),{state:'catalog',mask:1,before:'-',after:'-'})
    a.deepEqual(await modal.captureProgram({...catalogRequest,confirm:'capture-program',name:'weekly'}),{state:'captured'})
    a.deepEqual(await modal.recoverProgram({...review,confirm:'recover-program'}),{state:'original'})
    a.deepEqual(calls.map(c=>c.action),['catalog','capture','recover'])
    a.ok(calls.every(c=>!Object.hasOwn(c,'enableScheduleEdits')))
  })
}
test('schedule editing cannot be enabled on a manual link or through a request',async t=>{
  const denied=fixture(t,{...block,enableControl:true})
  a.deepEqual(await denied.modal.reviewChange(review),{state:'blocked'})
  a.deepEqual(denied.counts(),[0,0,0])
  const approved=fixture(t)
  a.deepEqual(await approved.modal.reviewChange({...review,enableScheduleEdits:true}),{state:'blocked'})
  a.deepEqual(approved.counts(),[0,0,0])
})
for(const [field,nextDay,current,proposed,prefix] of repeats){
  for(const reverse of [false,true]){
    test('review and accept an exact single-use recurrence '+field+(reverse?' return':''),async t=>{
      const data={...review,field,nextDay,current:reverse?proposed:current,proposed:reverse?current:proposed}
      const f=fixture(t,block,data)
      await f.start()
      const answer=await f.modal.reviewChange(data)
      a.deepEqual(answer,{state:'matched',field,current:data.current,proposed:data.proposed,challenge,seconds:45})
      const accept={...data,confirm:'save-change',challenge}
      a.equal((await f.modal.saveChange(accept)).state,'stored')
      a.equal((await f.modal.saveChange(accept)).state,'uncertain')
      a.deepEqual(f.counts(),[1,0,1])
      a.deepEqual(f.requests,['review','save'])
    })
  }
  test('recurrence '+field+' cannot switch between long and short after review',async t=>{
    const data={...review,field,nextDay,current,proposed}
    const f=fixture(t,block,data)
    await f.start()
    a.equal((await f.modal.reviewChange(data)).state,'matched')
    const accept={...data,confirm:'save-change',challenge}
    const other=field.endsWith('_1')?field.slice(0,-2):field+'_1'
    a.equal((await f.modal.saveChange({...accept,field:other})).state,'unsent')
    a.equal((await f.modal.saveChange(accept)).state,'unsent')
    a.deepEqual(f.counts(),[1,1,0])
    a.deepEqual(f.requests,['review'])
  })
  test('only accepted repetition values and delays can reach lookup '+field,async t=>{
    const {modal,calls}=directLookup(t,request=>{
      a.equal(request.action,'recover')
      return 'proposed'
    })
    const request={...review,confirm:'recover-program',field,nextDay,current,proposed}
    const valid=nextDay?[3,4,6]:Array.from({length:127},(_,i)=>i+1)
    const invalid=[-1,0,128,255,2.5,'4',null,{},[],NaN,Infinity,true,false,undefined,...(nextDay?[1,2,5,7,12]:[])]
    for(const bad of invalid)for(const which of ['current','proposed']){
      a.equal((await modal.recoverProgram({...request,[which]:bad})).state,'blocked')
    }
    for(const patch of [{nextDay:!nextDay},{current:proposed},{minutes:15},{field:field+'_1_1'}]){
      a.equal((await modal.recoverProgram({...request,...patch})).state,'blocked')
    }
    a.equal(calls.length,0)
    for(const value of valid){
      const end=value===current?proposed:current
      a.equal((await modal.recoverProgram({...request,current:value,proposed:end})).state,'proposed')
    }
    a.equal(calls.length,valid.length)
  })
  test('pending direct '+field+' needs the original anchor and a canonical direction',async t=>{
    const mask=nextDay?256:1
    const route=nextDay?'catalog2:8:':'catalog:'
    const left=prefix+'-'+current,right=prefix+'-'+proposed
    const valid=route+mask+':'+left+':'+right
    let result=valid
    const {modal}=directLookup(t,({action})=>{
      a.ok(['catalog','view_catalog'].includes(action))
      return result
    })
    const expected={state:'catalog',mask,before:left,after:right,...(nextDay?{seed:8}:{})}
    a.deepEqual(await modal.catalogProgram(catalogRequest),expected)
    for(const bad of [left,'weekly','wm-1','cn-3',prefix+'-0',prefix+'-01',prefix+'-128',
      prefix+'-1x',prefix+'-1.0',prefix+'-3\n',prefix+'-1:2',...(nextDay?[prefix+'-5']:[]),
      (nextDay?prefix==='cd'?'cs':'cd':prefix==='wd'?'ws':'wd')+'-'+proposed]){
      result=route+mask+':'+left+':'+bad
      a.equal((await modal.catalogProgram(catalogRequest)).state,'blocked')
    }
    result=(nextDay?'catalog:1:':'catalog2:8:256:')+left+':'+right
    a.equal((await modal.catalogProgram(catalogRequest)).state,'blocked')
  })
}

// A review after an earlier single-field edit must preserve the *other*
// setting. Hundreds identify the repeat, the last two digits the minutes.
// The BLE wire format is unchanged. Only the on-host companion builds it.
const composed=[
  ['weekly_plan',false,'wp',8415,8412,4215],    // length, selected days
  ['weekly_plan',false,'wp',8412,12712,8415],   // selected to every day
  ['weekly_plan',false,'wp',101,159,102],       // duration boundaries
  ['weekly_plan',false,'wp',159,12759,115],     // weekday boundaries
  ['cycle_plan',true,'cp',615,612,415],
  ['cycle_plan',true,'cp',612,312,615],
  ['cycle_plan',true,'cp',401,459,402],
  ['cycle_plan',true,'cp',459,659,415]
]
for(const [field,nextDay,prefix,left,right,other] of composed){
  for(const [current,proposed] of [[left,right],[right,left]]){
    test('preserve the other setting across '+field+' '+current+' to '+proposed,async t=>{
      const data={...review,field,nextDay,current,proposed}
      const f=fixture(t,block,data)
      await f.start()
      a.deepEqual(await f.modal.reviewChange(data),{state:'matched',field,current,proposed,challenge,seconds:45})
      const accept={...data,confirm:'save-change',challenge}
      a.equal((await f.modal.saveChange(accept)).state,'stored')
      a.equal((await f.modal.saveChange(accept)).state,'uncertain')
      a.deepEqual(f.counts(),[1,0,1])
      a.deepEqual(f.requests,['review','save'])
    })
  }
  test('new value retires the original '+field+' review '+left+' to '+right,async t=>{
    const data={...review,field,nextDay,current:left,proposed:right}
    const f=fixture(t,block,data)
    await f.start()
    a.equal((await f.modal.reviewChange(data)).state,'matched')
    const accept={...data,confirm:'save-change',challenge}
    a.equal((await f.modal.saveChange({...accept,proposed:other})).state,'unsent')
    a.equal((await f.modal.saveChange(accept)).state,'unsent')
    a.deepEqual(f.counts(),[1,1,0])
    a.deepEqual(f.requests,['review'])
  })
  test('recover direction of '+field+' '+left+' to '+right+' from one anchor',async t=>{
    const mask=nextDay?256:1,route=nextDay?'catalog2:8:':'catalog:'
    const [before,after]=[left,right].map(n=>prefix+'-'+n)
    let result=route+mask+':'+before+':'+after
    const {modal,calls}=directLookup(t,request=>request.action==='recover'?'original':result)
    const expected={state:'catalog',mask,before,after,...(nextDay?{seed:8}:{})}
    a.deepEqual(await modal.catalogProgram(catalogRequest),expected)
    const request={...review,field,nextDay,current:left,proposed:right,confirm:'recover-program'}
    a.deepEqual(await modal.recoverProgram(request),{state:'original'})
    a.equal(calls.length,2)
    a.deepEqual(calls.map(x=>x.action),['catalog','recover'])
    a.equal(calls[1].current,left)
    a.equal(calls[1].proposed,right)
    result=route+mask+':'+after+':'+before
    a.deepEqual(await modal.catalogProgram(catalogRequest),{...expected,before:after,after:before})
    for(const bad of [before,'weekly','tomorrow-3','wm-12','cn-3','wd-84','cd-4',prefix+'-0'+right,
      prefix+'-0',prefix+'-12801',prefix+'-3.0',prefix+'-3\n',prefix+'-30100',prefix+'--452',prefix+'-400',
      prefix+'-460',prefix+'-411x',prefix+'-100001',(nextDay?'wp-':'cp-')+right]){
      result=route+mask+':'+before+':'+bad
      a.equal((await modal.catalogProgram(catalogRequest)).state,'blocked')
    }
    result='catalog:'+(nextDay?'1':'0')+':'+before+':'+after
    a.equal((await modal.catalogProgram(catalogRequest)).state,'blocked')
  })
}
for(const nextDay of [false,true]){
  const field=nextDay?'cycle_plan':'weekly_plan'
  test(field+' refuses invalid values, mixed edits, wrong slots and duplicate receipt routes before launch',async t=>{
    let result
    const {modal,calls}=directLookup(t,()=>result)
    const reject=async change=>{
      const count=calls.length
      a.equal((await modal.recoverProgram({...change,confirm:'recover-program'})).state,'blocked')
      a.equal((await modal.reviewChange(change)).state,'blocked')
      a.equal(calls.length,count)
    }
    const proposal={...review,nextDay,field,current:412,proposed:413}
    const common=[undefined,null,-0,0,60,100,-112,12,400,460,12760,12801,50004,NaN,Infinity,415.5,
      Number.MAX_SAFE_INTEGER,2**32+413,'412',true,[],{},{valueOf(){return 413}}]
    for(const n of [...common,...nextDay?[101,212,512,712,12712]:[]]){
      for(const k of ['current','proposed'])await reject({...proposal,[k]:n})
    }
    for(const patch of [{field:field+'s'},{nextDay:!nextDay},{nextDay:1},{minutes:12},{proposed:412},
      {field:'constructor'},{field:'__proto__'},{field:'weekly_plan\n'}])await reject({...proposal,...patch})
    const duplicates=nextDay?[[301,315],[315,359],[301,601],[415,615]]:[[12701,12715],[12715,12759],[101,12701],[415,615]]
    const unsafe=[[412,613],[401,615],[413,413],...duplicates]
    for(const [left,right] of unsafe){
      for(const [current,proposed] of [[left,right],[right,left]]){
        await reject({...proposal,current,proposed})
        result=(nextDay?'catalog2:8:256:cp-':'catalog:1:wp-')+current+(nextDay?':cp-':':wp-')+proposed
        a.equal((await modal.catalogProgram(catalogRequest)).state,'blocked')
      }
    }
    a.ok(calls.every(req=>req.action==='catalog'))
  })
}

test('short capture-only seed 13 permits a reference but no named transition',async t=>{
  const name='tomorrow-3-short'
  let result='captured'
  const {modal,calls}=directLookup(t,()=>result)
  const request={...catalogRequest,name,confirm:'capture-program'}
  a.deepEqual(await modal.captureProgram(request),{state:'captured'})
  a.equal(calls[0].name,name)
  for(const invalid of ['tomorrow-4-short','ct-1',name+' ',name+'\n']){
    a.deepEqual(await modal.captureProgram({...request,name:invalid}),{state:'blocked'})
  }
  a.equal(calls.length,1)
  for(const mask of [8192,16383]){
    result='catalog2:13:'+mask+':-:-'
    a.deepEqual(await modal.catalogProgram(catalogRequest),{state:'catalog',mask,seed:13,before:'-',after:'-'})
  }
  for(const wrong of ['catalog:8192','catalog:16385','catalog2:14:16383','catalog2:13:8191',
    'catalog2:013:8192','catalog2:13:08192','catalog2:13:24576']){
    result=wrong+':-:-'
    a.deepEqual(await modal.catalogProgram(catalogRequest),{state:'blocked'})
  }
  for(const other of ['weekly','weekly-1','today-3','today-3-short','tomorrow-3','tomorrow-4','cn-1']){
    for(const [a1,b1] of [[other,name],[name,other]]){
      result='catalog2:13:16383:'+a1+':'+b1
      a.deepEqual(await modal.catalogProgram(catalogRequest),{state:'blocked'})
    }
  }
  // Five decimal mask digits and two of the longest existing names still fit.
  result='catalog2:13:16383:weekly-sun-mon-tue:weekly-sun-wed-thu'
  a.equal((await modal.catalogProgram(catalogRequest)).state,'catalog')
})

test('all direct receipt families recognize only their short or full reference, independent of seed',async t=>{
  let result
  const {modal}=directLookup(t,()=>result)
  for(const [seed,original,prefix,from,to] of [
    [11,0,'wm',1,59],[11,0,'wd',127,42],[11,0,'ws',127,42],[11,0,'wp',4201,4259],
    [12,7,'ct',1,59],[13,8,'cn',1,59],[13,8,'cd',3,6],[13,8,'cs',3,6],[13,8,'cp',401,459]
  ]){
    for(const [first,last] of [[from,to],[to,from]]){
      const before=prefix+'-'+first,after=prefix+'-'+last
      for(const mask of [1<<seed,(1<<seed)|(1<<original),16383]){
        result='catalog2:'+seed+':'+mask+':'+before+':'+after
        a.deepEqual(await modal.catalogProgram(catalogRequest),{state:'catalog',seed,mask,before,after})
      }
      for(const missing of [11,12,13].filter(i=>i!==seed)){
        result='catalog2:'+missing+':'+(1<<missing)+':'+before+':'+after
        a.deepEqual(await modal.catalogProgram(catalogRequest),{state:'blocked'})
      }
    }
  }
})
