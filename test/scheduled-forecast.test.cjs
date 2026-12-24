'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const fs=require('node:fs')
const {join}=require('node:path')
const {tmpdir}=require('node:os')
const {cli,terminalCredit}=require('../tools/rain-advice.cjs')
const {credit}=require('../tools/forecast-client.js')
const Rain=require('../demo/rain')
const Plan=require('../demo/planner')
const Window=require('../demo/rain-window')(Plan,require('../demo/draft'),Rain)
const {createRainWindow}=require('../diagnostics/rain-window.cjs')
test('forecast credit links are fixed and plain outside a supported interactive terminal',()=>{
  const tty={isTTY:true},env={TERM_PROGRAM:'iTerm.app',TERM:'xterm-256color'}
  for(const props of [{TERM_PROGRAM:'Apple_Terminal'},{TERM:'dumb'},{STY:'screen'},{TMUX:'session'}]){
    a.equal(terminalCredit(tty,{...env,...props}),credit)
  }
  for(const stream of [{},{isTTY:false}])a.equal(terminalCredit(stream,env),credit)
  const linked=terminalCredit(tty,env)
  const targets=[]
  const visible=linked.replace(/\x1b\]8;;([^\x1b]*)\x1b\\/g,(_,url)=>{targets.push(url);return ''})
  a.deepEqual(targets,['https://open-meteo.com/','','https://creativecommons.org/licenses/by/4.0/',''])
  a.equal(visible,credit)
})
const {encodeForecast}=Rain
const draft={version:1,mode:'weekly',zone:'UTC',minutes:7,
  plan:{days:[1,2,3,4,5],starts:['02:15',null,'09:00','17:05']},
  rain:{enabled:true,chance:60,minimum:2}}
const now=Date.UTC(2027,0,1,0,5)
function fixture(t){
  const dir=fs.mkdtempSync(join(tmpdir(),'garden-forecast-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'private-draft.json')
  fs.writeFileSync(file,JSON.stringify(draft))
  return file
}
function forecast(start=Date.UTC(2027,0,1),berlin=false){
  const time=Array.from({length:168},(_,i)=>start/1000+i*3600)
  return Response.json({latitude:berlin?52.52:31.81,longitude:berlin?13.41:35.21,utc_offset_seconds:0,
    hourly_units:{time:'unixtime',rain:'mm',showers:'mm',precipitation_probability:'%'},
    hourly:{time,rain:time.map((_,i)=>i===4?2:0),showers:time.map(()=>0),
      precipitation_probability:time.map(()=>75)}})
}
async function run(args,answer='',response=()=>forecast(undefined,args.includes('--berlin-example')),clock=()=>now){
  const calls=[],output=[],answers=['31.777, 35.229',answer]
  let opened=0,closed=0
  const code=await cli(args,{now:clock,tick:clock,log:text=>output.push(text),
    prompt:()=>{opened++;return {question:async()=>answers.shift(),close(){closed++}}},
    get:async(url,opts)=>{calls.push({url,opts});return response()}})
  a.equal(closed,opened)
  const json=output.find(line=>line.startsWith('{'))
  return {code,calls,opened,output,result:json&&JSON.parse(json)}
}
function workingDirectory(t){
  const prior=process.cwd()
  const dir=fs.mkdtempSync(join(tmpdir(),'garden-save-'))
  t.after(()=>{process.chdir(prior);fs.rmSync(dir,{recursive:true,force:true})})
  process.chdir(dir)
  return dir
}
test('draft requires one explicit mode and one valid regular file before city consent',async t=>{
  const file=fixture(t),link=file+'.link'
  fs.symlinkSync(file,link)
  for(const args of [[],['--draft',file],['--city','--draft'],['--city','--draft',''],
    ['--city','--draft',file,'--berlin-example'],['--wrong','--draft',file],
    ['--city','--draft',link],['--city','--draft',join(file,'..')],['--city','--draft',file+'.absent']]){
    const r=await run(args,'FORECAST')
    a.equal(r.code,args.length?1:0)
    a.equal(r.calls.length+r.opened,0)
  }
  for(const text of ['','{',JSON.stringify({...draft,action:'start'}),JSON.stringify(draft).padEnd(2049)]){
    fs.writeFileSync(file,text)
    const r=await run(['--city','--draft',file],'FORECAST')
    a.equal(r.code,1)
    a.equal(r.calls.length+r.opened,0)
  }
})
test('city mode discloses logging before asking for an area and can be cancelled',async()=>{
  const lines=[],answers=['52.52, 13.41','']
  let requests=0
  const code=await cli(['--city'],{
    log:text=>lines.push(text),
    prompt:()=>({question:async()=>{
      if(answers.length===2)a.match(lines.join(' '),/Open-Meteo.*IP address.*coordinates.*90 days/)
      return answers.shift()
    },close(){}}),
    get:async()=>{requests++;return forecast()}
  })
  a.equal(code,0)
  a.equal(requests,0)
  a.equal(answers.length,0)
})
test('disabled drafts stay offline in both modes, and city consent must be exact',async t=>{
  const file=fixture(t)
  for(const answer of ['','forecast','FORECAST ']){
    const r=await run(['--city','--draft',file],answer)
    a.equal(r.opened,1)
    a.equal(r.calls.length,0)
  }
  fs.writeFileSync(file,JSON.stringify({...draft,rain:{...draft.rain,enabled:false}}))
  for(const mode of ['--city','--berlin-example']){
    const r=await run([mode,'--draft',file],'FORECAST')
    a.equal(r.code,0)
    a.equal(r.calls.length+r.opened,0)
  }
})
test('one seven-day lookup shares only the rounded area and fixed forecast fields',async t=>{
  const file=fixture(t)
  fs.writeFileSync(file,JSON.stringify(draft).padEnd(2048))
  for(const [args,latitude,longitude] of [[['--city','--draft',file],'31.8','35.2'],
    [['--draft',file,'--berlin-example'],'52.5','13.4']]){
    const r=await run(args,'FORECAST')
    a.equal(r.code,0)
    a.equal(r.calls.length,1)
    a.equal(r.output.find(line=>line.includes('CC BY 4.0')),credit)
    a.ok(credit.includes('https://open-meteo.com/'))
    a.ok(credit.includes('https://creativecommons.org/licenses/by/4.0/'))
    a.match(credit,/Garden computes/)
    const {url,opts}=r.calls[0]
    a.equal(url.origin+url.pathname,'https://api.open-meteo.com/v1/forecast')
    a.deepEqual([...url.searchParams],[['latitude',latitude],['longitude',longitude],['forecast_days','7'],
      ['timeformat','unixtime'],['timezone','GMT'],['hourly','precipitation_probability,rain,showers'],['precipitation_unit','mm']])
    a.equal(opts.body,undefined)
    a.deepEqual(opts.headers,{Accept:'application/json'})
    a.equal(opts.redirect,'error')
    a.equal(opts.credentials,'omit')
    a.equal(r.result.decision,'preview')
    a.deepEqual(r.result.slots.map(s=>[s.at,s.decision]),[['02:15','skip'],['09:00','clear'],['17:05','clear']])
    a.ok(r.result.slots.every(slot=>slot.refreshBeforeStart))
    a.ok(r.output.some(line=>line.startsWith('Recheck starts marked refreshBeforeStart')))
  }
})
test('service failures and missing coverage return review without retries',async t=>{
  const file=fixture(t)
  for(const failure of [()=>{throw Error('offline')},()=>Response.json({}),()=>new Response('bad')]){
    const r=await run(['--berlin-example','--draft',file],'',failure)
    a.equal(r.code,2)
    a.equal(r.calls.length,1)
    a.equal(r.result.decision,'review')
  }
})
test('without a draft both explicit modes still advise on a single current slot',async()=>{
  for(const mode of ['--berlin-example','--city']){
    const r=await run([mode],'FORECAST')
    a.equal(r.code,0)
    a.equal(r.calls.length,1)
    a.equal(r.calls[0].url.searchParams.get('forecast_days'),'2')
    a.equal(r.result.decision,'skip')
    a.equal(r.result.slots,undefined)
  }
})
test('no location prompt, request or export when none of the three weather windows can fit',async t=>{
  const dir=workingDirectory(t),file=fixture(t)
  for(const first of ['2027-01-07','2027-01-09']){
    // Day seven ends with the 23:00 label. 11:00 fits, 11:01 does not.
    const plan={first,at:'11:01',every:3,unit:'days'}
    fs.writeFileSync(file,JSON.stringify({...draft,mode:'cyclic',plan}))
    for(const mode of ['--city','--berlin-example']){
      const r=await run([mode,'--draft',file,'--save-forecast'],'FORECAST')
      a.equal(r.opened+r.calls.length,0)
      a.equal(r.code,2)
      a.equal(r.result.reason,'coverage')
    }
  }
  a.deepEqual(fs.readdirSync(dir),[])
  const plan={first:'2027-01-07',at:'11:00',every:3,unit:'days'}
  fs.writeFileSync(file,JSON.stringify({...draft,mode:'cyclic',plan}))
  const r=await run(['--city','--draft',file],'FORECAST')
  a.equal(r.calls.length,1)
  a.equal(r.result.slots[0].decision,'clear')
  a.equal(r.result.slots[1].reason,'coverage')
})
for(const mode of ['weekly','cyclic']){
  const start=Date.UTC(2027,0,1,2,15)
  const plan=mode==='weekly'?draft.plan:{first:'2027-01-01',at:'02:15',every:3,unit:'hours'}
  for(const phase of ['confirm','dispatch','reply']){
    test(mode+' draft keeps the same three starts through '+phase,async t=>{
      const dir=workingDirectory(t),file=fixture(t)
      fs.writeFileSync(file,JSON.stringify({...draft,mode,plan}))
      // The last millisecond of the first slot can pass on either clock,
      // including after calendar work but before dispatching the request.
      for(const [wall,elapsed,reason] of [[499,499,null],[500,499,'changed'],
        [499,500,'changed'],[500,500,'changed'],[0,2001,'clock'],[-1,1,'clock']]){
        const output=[],answers=['31.777, 35.229','FORECAST']
        let time=start-500,tick=0,samples=0,requests=0
        function advance(){time+=wall;tick+=elapsed}
        const args=['--city','--draft',file]
        if(reason)args.push('--save-forecast')
        const code=await cli(args,{
          now(){if(++samples===3&&phase==='dispatch')advance();return time},
          tick:()=>tick,log:text=>output.push(text),
          prompt:()=>({question:async()=>answers.shift(),close(){if(phase==='confirm')advance()}}),
          get:async()=>{requests++;if(phase==='reply')advance();return forecast()}
        })
        const report=JSON.parse(output.find(line=>line.startsWith('{')))
        a.ok(output.some(line=>line.startsWith('Draft starts · UTC · 2027-01-01 02:15')))
        const sent=!reason||phase==='reply'
        a.equal(requests,Number(sent),JSON.stringify({phase,wall,elapsed,report}))
        a.equal(code,reason?2:0)
        a.equal(output.some(line=>line.includes('No request made')),!sent)
        if(reason){
          a.deepEqual(report,{decision:'review',reason,slots:[]})
          a.ok(output.some(line=>/clock|starts changed/.test(line)))
        }else{
          a.equal(report.slots.length,3)
          a.equal(report.slots[0].utc,start)
          a.equal(report.slots[0].decision,'skip')
        }
        a.deepEqual(fs.readdirSync(dir),[])
      }
    })
  }
}
test('the elapsed clock can expire only the last start at the two-hour forecast limit',async t=>{
  const file=fixture(t),midnight=Date.UTC(2027,0,1)
  fs.writeFileSync(file,JSON.stringify({...draft,plan:{days:[5],starts:['01:30','02:00',null,null]}}))
  for(const flags of [[],['--pause-hours','6'],['--pause-until','2027-01-01T03:00']]){
    for(const ahead of [0,1,1200]){
      let time=midnight-1000,tick=0
      const output=[]
      const code=await cli(['--berlin-example','--draft',file,...flags],{
        now:()=>time,tick:()=>tick,log:text=>output.push(text),
        get:async()=>{time=midnight;tick=1000+ahead;return forecast(midnight,true)}
      })
      const report=JSON.parse(output.find(line=>line.startsWith('{')))
      const [early,edge]=report.slots
      a.equal(early.decision,'skip')
      a.equal(early.refreshBeforeStart,undefined)
      a.equal(edge.refreshBeforeStart,ahead?true:undefined)
      const stale=!!(flags.length&&ahead)
      a.equal(edge.decision,stale?'review':'skip')
      if(stale)a.equal(report.reason,'stale')
      // Next Friday is outside the three-start forecast either way.
      a.equal(code,!flags.length||stale?2:0)
    }
  }
})
test('a pause requires one enabled draft, an exact duration and the usual area consent',async t=>{
  const file=fixture(t),base=['--city','--draft',file],flag='--pause-hours'
  for(const args of [['--city',flag,'6'],[...base,flag],[...base,flag,'6',flag,'12'],
    [...base,'--save-forecast',flag,'6'],...['0','06','6.0','6h','6 ','-6','18','96'].map(v=>[...base,flag,v])]){
    const r=await run(args,'FORECAST')
    a.equal(r.code,1)
    a.equal(r.opened+r.calls.length,0)
  }
  const args=[...base,flag,'6']
  const cancel=await run(args,'')
  a.equal(cancel.opened,1)
  a.equal(cancel.calls.length,0)
  fs.writeFileSync(file,JSON.stringify({...draft,rain:{...draft.rain,enabled:false}}))
  const off=await run(args,'FORECAST')
  a.equal(off.opened+off.calls.length,0)
})
test('a fixed local end survives consent and download without reaching another start',async t=>{
  const file=fixture(t),localUntil='2027-01-01T06:55'
  const plan={days:[5],starts:['06:30',null,'07:00',null]}
  fs.writeFileSync(file,JSON.stringify({...draft,zone:'Asia/Kathmandu',plan}))
  const args=['--city','--draft',file,'--pause-until',localUntil]
  const cancel=await run(args,'')
  a.equal(cancel.opened,1)
  a.equal(cancel.calls.length,0)
  // 05:50 local at the prompt. A moving end would include 07:00 by receipt.
  let time=now
  const replies=['31.777, 35.229','FORECAST'],output=[],requests=[]
  const code=await cli(args,{
    now:()=>time,tick:()=>time,log:s=>output.push(s),
    prompt:()=>({question:async()=>replies.shift(),close(){time+=10*60000}}),
    get:async url=>{requests.push(url);time+=60000;return forecast()}
  })
  a.equal(code,0)
  a.equal(requests.length,1)
  a.equal(requests[0].href,(await run(args.slice(0,3),'FORECAST')).calls[0].url.href)
  const {pause,slots}=JSON.parse(output.find(s=>s.startsWith('{')))
  a.equal(pause.localUntil,localUntil)
  a.equal(pause.hours,undefined)
  a.equal(pause.from,time)
  a.equal(pause.until,Date.UTC(2027,0,1,1,10))
  a.deepEqual(slots.map(s=>s.at),['06:30'])
  a.equal(pause.next.at,'07:00')
  a.match(output.join(' '),/fixed end.*06:55.*Asia\/Kathmandu/)
})
test('invalid, expired or uncertain pause ends stop before a location prompt',async t=>{
  const file=fixture(t),base=['--city','--draft',file],flag='--pause-until',end='2027-01-01T03:00'
  for(const args of [['--city',flag,end],[...base,flag],[...base,flag,end,flag,end],
      [...base,flag,end,'--pause-hours','6'],[...base,'--pause-hours','6',flag,end]]){
    const r=await run(args,'FORECAST')
    a.equal(r.code,1)
    a.equal(r.opened+r.calls.length,0)
  }
  for(const label of ['24','2027-01-01','2027-01-01 03:00',end+'Z',end+':00',end+'+01:00',
      end+'\n','2027-02-30T06:00','2027-01-01T00:05','2027-01-04T00:06']){
    const r=await run([...base,flag,label],'FORECAST')
    a.equal(r.code,2)
    a.equal(r.result.reason,'expiry')
    a.equal(r.opened+r.calls.length,0)
  }
  for(const [label,reason] of [['01:00','empty'],['02:15','boundary'],['02:20','partial']]){
    const r=await run([...base,flag,'2027-01-01T'+label],'FORECAST')
    a.equal(r.result.reason,reason)
    a.equal(r.opened+r.calls.length,0)
  }
  fs.writeFileSync(file,JSON.stringify({...draft,zone:'America/New_York'}))
  for(const label of ['2027-03-14T02:15','2027-11-07T01:15']){
    const r=await run([...base,flag,label],'FORECAST',undefined,()=>Date.parse(label.slice(0,10)+'T04:00Z'))
    a.equal(r.result.reason,'expiry')
    a.equal(r.opened+r.calls.length,0)
  }
})
test('a pause with no whole, unambiguous set of future runs needs no location',async t=>{
  const file=fixture(t)
  for(const [time,reason] of [['08:00','empty'],['00:05','underway'],['06:05','boundary'],['06:00','partial']]){
    fs.writeFileSync(file,JSON.stringify({...draft,plan:{days:[5],starts:[time,null,null,null]}}))
    const r=await run(['--city','--draft',file,'--pause-hours','6'],'FORECAST')
    a.equal(r.code,2)
    a.equal(r.result.reason,reason)
    a.equal(r.opened+r.calls.length,0)
  }
  for(const date of ['2027-03-14','2027-11-07']){
    const plan={first:date,at:'01:15',every:1,unit:'hours'}
    fs.writeFileSync(file,JSON.stringify({...draft,zone:'America/New_York',mode:'cyclic',plan}))
    const r=await run(['--city','--draft',file,'--pause-hours','6'],'FORECAST',undefined,
      ()=>Date.parse(date+'T04:00Z'))
    a.equal(r.result.reason,'clock')
    a.equal(r.opened+r.calls.length,0)
  }
})
test('a delayed confirmation or reply cannot silently change which runs a pause covers',async t=>{
  const dir=workingDirectory(t),file=fixture(t),six=Date.UTC(2027,0,1,6)
  const plan={days:[5],starts:['06:40','12:00',null,null]}
  fs.writeFileSync(file,JSON.stringify({...draft,plan}))
  for(const phase of ['confirm','receive']){
    let time=six-500,requests=0
    const output=[],answers=['31.777, 35.229','FORECAST']
    const code=await cli(['--city','--draft',file,'--pause-hours','6','--save-forecast'],{
      now:()=>time,tick:()=>time,log:text=>output.push(text),
      prompt:()=>({question:async()=>answers.shift(),close(){if(phase==='confirm')time=six+10*60000}}),
      get:async()=>{requests++;time=six;return forecast()}
    })
    a.equal(code,2)
    a.equal(requests,phase==='confirm'?0:1)
    const result=JSON.parse(output.find(line=>line.startsWith('{')))
    a.equal(result.reason,phase==='confirm'?'changed':'boundary')
    a.deepEqual(result.slots,[])
    a.deepEqual(fs.readdirSync(dir),[])
  }
})
test('elapsed time reaching either end of a draft pause blocks consent or invalidates the reply',async t=>{
  const dir=workingDirectory(t),file=fixture(t),six=Date.UTC(2027,0,1,6)
  const base=['--city','--draft',file]
  for(const [start,next,reason,until] of [['06:00',null,'underway'],['06:40','12:00','boundary'],
                                         ['06:00',null,'underway','2027-01-01T08:00']]){
    const args=until?[...base,'--pause-until',until]:[...base,'--pause-hours','6']
    const plan={days:[5],starts:[start,next,null,null]}
    fs.writeFileSync(file,JSON.stringify({...draft,plan}))
    const payload=await forecast().json()
    payload.hourly.rain[8]=3
    for(const phase of ['confirm','receive'])for(const elapsed of [999,1000,2501]){
      let time=six-1000,tick=0,requests=0
      function advance(){time=six-500;tick=elapsed}
      const output=[],answers=['31.777, 35.229','FORECAST']
      const blocked=elapsed>=1000
      const code=await cli(blocked?[...args,'--save-forecast']:args,{
        now:()=>time,tick:()=>tick,log:text=>output.push(text),
        prompt:()=>({question:async()=>answers.shift(),close(){if(phase==='confirm')advance()}}),
        get:async()=>{requests++;if(phase==='receive')advance();return Response.json(payload)}
      })
      const result=JSON.parse(output.find(line=>line.startsWith('{')))
      a.equal(code,blocked?2:0,JSON.stringify({phase,elapsed,start,result}))
      a.equal(requests,blocked&&phase==='confirm'?0:1)
      if(blocked){
        a.equal(result.reason,elapsed>2500?'clock':reason)
        a.deepEqual(result.slots,[])
        a.deepEqual(fs.readdirSync(dir),[])
      }else{
        a.equal(result.decision,'preview')
        a.equal(result.pause.from,time)
      }
    }
  }
})
test('the final check at dispatch catches a start reached during calendar validation',async t=>{
  const dir=workingDirectory(t),file=fixture(t)
  const boundary=Date.UTC(2027,0,1,6),base=['--city','--draft',file]
  // The final calendar check begins a millisecond before the boundary.
  // Advance only after that sample, just before handing the URL to get().
  for(const [flag,end,first,next,reason] of [
    ['--pause-until','2027-01-01T08:00','06:00',null,'underway'],
    ['--pause-hours','6','06:00',null,'underway'],
    ['--pause-hours','6','06:40','12:00','boundary']
  ]){
    fs.writeFileSync(file,JSON.stringify({...draft,plan:{days:[5],starts:[first,next,null,null]}}))
    for(const source of ['wall','elapsed','both','backward']){
      const output=[],answers=['31.777, 35.229','FORECAST']
      let samples=0,requests=0
      const code=await cli([...base,flag,end,'--save-forecast'],{
        now:()=>boundary-1+(++samples<=2||source==='elapsed'?0:source==='backward'?-1:2),
        tick:()=>samples<=2||source==='wall'?0:2,log:text=>output.push(text),
        prompt:()=>({question:async()=>answers.shift(),close(){}}),
        get:async()=>{requests++;return forecast()}
      })
      a.equal(requests,0,source)
      a.equal(code,2)
      a.match(output.at(-1),/No request made/)
      a.equal(JSON.parse(output.find(line=>line.startsWith('{'))).reason,source==='backward'?'clock':reason)
      a.deepEqual(fs.readdirSync(dir),[])
    }
  }
})
test('CLI pause checks the fourth start against the editor and whole-period policy',async t=>{
  const dir=workingDirectory(t),file=fixture(t),from=Date.UTC(2027,0,1,6),hour=3600000
  const args=['--city','--draft',file,'--pause-hours','6']
  for(const [last,wet,cut,reason] of [['07:10',8,false,'threshold'],['07:10',9,false,null],
    ['07:10',9,true,'forecast'],['08:01',10,false,'stale']]){
    const program={mode:'weekly',zone:'UTC',minutes:10,
      plan:{days:[0,1,2,3,4,5,6],starts:['06:40','06:50','07:00',last]}}
    const value={...draft,...program},text=JSON.stringify(value)
    fs.writeFileSync(file,text)
    const payload=await forecast().json()
    payload.hourly.rain.fill(0)
    payload.hourly.rain[wet]=2
    if(cut)for(const array of Object.values(payload.hourly))array.length=20
    const provider=()=>Response.json(payload)
    const usual=await run(args.slice(0,3),'FORECAST',provider,()=>from)
    a.deepEqual(usual.result.slots.map(s=>s.decision),['skip','skip','skip'])
    const r=await run(reason?args:[...args,'--save-forecast'],'FORECAST',provider,()=>from)
    a.equal(r.calls.length,1)
    a.equal(r.calls[0].url.href,usual.calls[0].url.href)
    a.equal(r.code,reason?2:0)
    a.equal(r.result.decision,reason?'review':'preview')
    a.equal(r.result.reason,reason||undefined)
    a.equal(r.output.some(line=>/First start below threshold.*07:10/.test(line)),reason==='threshold')
    a.equal(r.output.some(line=>/Every listed start meets/.test(line)),!reason)
    const {slots,pause}=r.result
    const fixed=await run([...args.slice(0,3),'--pause-until','2027-01-01T08:30'],'FORECAST',provider,()=>from)
    a.equal(fixed.code,r.code)
    a.equal(fixed.result.reason,r.result.reason)
    a.deepEqual(fixed.result.slots,slots)
    a.deepEqual(slots.map(row=>row.number),[1,2,3,4])
    a.equal(pause.totalMinutes,40)
    a.equal(pause.until,from+6*hour)
    a.equal(pause.next.utc,from+24*hour+40*60000)
    const forecastText=encodeForecast({received:from,payload})
    if(!reason)a.equal(fs.readFileSync(join(dir,'Garden-forecast-'+from+'.json'),'utf8'),forecastText)
    const rows=Plan.pauseImpact(value,from,6).rows
    const check=Window.analysis(value,from,forecastText).check
    a.deepEqual(slots.map(s=>s.decision),rows.map(row=>{
      const answer=check(row)
      return answer.refreshBeforeStart?'review':answer.decision
    }))
    // Supply synthetic proof only to the source policy. The CLI needs none.
    const binding=Symbol(),tick=1000,until=from+6*hour,targets=rows.map(row=>row.utc)
    const decide=createRainWindow({binding,previousEnd:0,clock:()=>({at:from,tick})})
    const result=decide({draft:text,approval:{binding,enabled:true,draft:text,from,until,targets},
      forecast:{binding,source:'provider',text:forecastText,tick},
      native:{binding,at:from,tick,verified:true,program,next:targets[0],following:pause.next.utc,
        status:{synced:true,enabled:true,mode:'idle',seconds:0,rainHold:false},
        window:{from,until,preservesProgram:true,suppressesStarts:true,resumesOffline:true,cancellable:true}}})
    a.equal(result.decision,reason?'blocked':'candidate')
    a.equal(result.reason,r.result.reason)
    a.doesNotMatch(r.output.join(' '),/candidate|reserved|private-draft|31\.777|35\.229/)
  }
})
test('all pause lengths keep Cyclic dates and require rechecks past two hours',async t=>{
  const file=fixture(t),from=Date.UTC(2027,0,1,6)
  const plan={first:'2027-01-01',at:'12:05',unit:'hours',every:1}
  fs.writeFileSync(file,JSON.stringify({...draft,mode:'cyclic',zone:'Asia/Kathmandu',plan}))
  const payload=await forecast(undefined,true).json()
  payload.hourly.rain.fill(2)
  const dir=workingDirectory(t)
  const fixed=await run(['--draft',file,'--berlin-example','--pause-until','2027-01-01T13:00',
    '--save-forecast'],'',()=>Response.json(payload),()=>from)
  a.equal(fixed.code,0)
  a.deepEqual(fixed.result.slots.map(s=>s.at),['12:05'])
  a.equal(fixed.result.pause.next.at,'13:05')
  a.equal(fs.readFileSync(join(dir,'Garden-forecast-'+from+'.json'),'utf8'),encodeForecast({received:from,payload}))
  for(const hours of [6,12,24,48,72]){
    const r=await run(['--draft',file,'--berlin-example','--pause-hours',String(hours)],'',
      ()=>Response.json(payload),()=>from)
    a.equal(r.calls.length,1)
    a.equal(r.result.slots.length,hours)
    a.equal(r.result.slots[0].at,'12:05')
    a.equal(r.result.pause.next.utc,from+hours*3600000+20*60000)
    a.deepEqual(r.result.pause.counts,{skip:2,clear:0,review:hours-2})
    a.equal(r.result.reason,'stale')
    a.equal(r.code,2)
  }
})
test('save is opt-in, last and requires one mode plus one draft',async t=>{
  const dir=workingDirectory(t),file=fixture(t),save='--save-forecast'
  for(const args of [[save],['--city',save],['--berlin-example',save],['--draft',file,save],
    ['--city',save,'--draft',file],['--draft',file,save,'--city'],['--city','--draft',save],
    ['--city','--draft',file,save,save],['--city','--draft',file,save,'other.json'],
    ['--berlin-example','--draft',file+'.missing',save]]){
    const r=await run(args,'FORECAST')
    a.equal(r.code,1)
    a.equal(r.opened+r.calls.length,0)
  }
  for(const mode of ['--city','--berlin-example']){
    const plain=await run([mode,'--draft',file],'FORECAST')
    a.equal(plain.code,0)
    a.equal(plain.calls.length,1)
  }
  for(const answer of ['','forecast','FORECAST ']){
    const r=await run(['--city','--draft',file,save],answer)
    a.equal(r.code,0)
    a.equal(r.calls.length,0)
  }
  fs.writeFileSync(file,JSON.stringify({...draft,rain:{...draft.rain,enabled:false}}))
  for(const mode of ['--city','--berlin-example']){
    const r=await run([mode,'--draft',file,save],'FORECAST')
    a.equal(r.code,0)
    a.equal(r.opened+r.calls.length,0)
  }
  a.deepEqual(fs.readdirSync(dir),[])
})
test('one request saves only the sanitized forecast with receipt time and private permissions',async t=>{
  const dir=workingDirectory(t),file=fixture(t),received=now+5000
  const name=`Garden-forecast-${received}.json`
  const clean=await forecast().json()
  for(const args of [['--city','--draft',file],['--berlin-example','--draft',file],
    ['--draft',file,'--city'],['--draft',file,'--berlin-example']]){
    const payload=await forecast(undefined,args.includes('--berlin-example')).json()
    // Advance both clocks on receipt, independent of how many checks
    // happen while the user is answering the location prompt.
    let time=now
    const provider=()=>{time=received;return Response.json({...payload,timezone:'test metadata'})}
    const r=await run([...args,'--save-forecast'],'FORECAST',provider,()=>time)
    a.equal(r.code,0)
    a.equal(r.opened,Number(args.includes('--city')))
    a.equal(r.calls.length,1)
    a.equal(r.calls[0].url.searchParams.get('forecast_days'),'7')
    a.deepEqual(fs.readdirSync(dir),[name])
    a.equal(fs.statSync(name).mode&0o777,0o600)
    a.equal(fs.readFileSync(name,'utf8'),encodeForecast({received,payload:clean}))
    a.ok(r.output.some(text=>text.includes(name)))
    fs.unlinkSync(name)
  }
})
test('a forecast for a different city never gives advice or creates a file',async t=>{
  const dir=workingDirectory(t),file=fixture(t)
  for(const flags of [[],['--save-forecast']]){
    const r=await run(['--berlin-example','--draft',file,...flags],'',()=>forecast())
    a.equal(r.calls.length,1)
    a.equal(r.code,2)
    a.deepEqual(r.result,{decision:'review',reason:'unavailable'})
    a.deepEqual(fs.readdirSync(dir),[])
  }
})
test('a valid forecast survives review for a later date beyond coverage',async t=>{
  const dir=workingDirectory(t),file=fixture(t)
  fs.writeFileSync(file,JSON.stringify({...draft,plan:{days:[5],starts:['02:15',null,null,null]}}))
  const plain=await run(['--berlin-example','--draft',file])
  const r=await run(['--berlin-example','--draft',file,'--save-forecast'])
  a.equal(r.code,2)
  a.equal(plain.code,r.code)
  a.deepEqual(plain.result,r.result)
  a.equal(r.calls.length,1)
  a.equal(r.result.slots[1].reason,'coverage')
  a.deepEqual(fs.readdirSync(dir),[`Garden-forecast-${now}.json`])
})
test('a missing local start during a clock change leaves a valid forecast available',async t=>{
  const dir=workingDirectory(t),file=fixture(t),at=Date.UTC(2027,2,14)
  fs.writeFileSync(file,JSON.stringify({...draft,mode:'cyclic',zone:'America/New_York',
    plan:{first:'2027-03-14',at:'02:15',unit:'hours',every:1}}))
  const r=await run(['--city','--draft',file,'--save-forecast'],'FORECAST',()=>forecast(at),()=>at)
  a.equal(r.code,2)
  a.equal(r.calls.length,1)
  a.equal(r.result.slots[0].reason,'gap')
  a.deepEqual(fs.readdirSync(dir),[`Garden-forecast-${at}.json`])
})
test('draft advice rejects invalid forecasts equally with and without saving',async t=>{
  const dir=workingDirectory(t),file=fixture(t)
  const malformed=await forecast().json()
  const broken=Buffer.from(JSON.stringify({...malformed,metadata:'X'}))
  broken[broken.length-3]=255
  malformed.hourly.showers[160]=null
  for(const response of [()=>{throw Error('unavailable')},()=>Response.json({},{status:503}),
    ()=>new Response('bad'),()=>Response.json(malformed),()=>Response.json({}),
    ()=>new Response(broken,{headers:{'Content-Type':'application/json'}}),
    ()=>Response.json(' '.repeat(65537))]){
    const plain=await run(['--city','--draft',file],'FORECAST',response)
    const r=await run(['--city','--draft',file,'--save-forecast'],'FORECAST',response)
    a.equal(r.code,2)
    a.equal(plain.code,r.code)
    a.deepEqual(plain.result,r.result)
    a.equal(plain.calls.length,1)
    a.equal(r.calls.length,1)
    a.deepEqual(fs.readdirSync(dir),[])
  }
})
test('conflicting repeated weather fields never yield advice or a file',async t=>{
  const dir=workingDirectory(t),file=fixture(t)
  const data=await forecast().json()
  const source=JSON.stringify({...data,metadata:'notes: "rain": 3 \\ 😀',place:{rain:'area'}})
  const body=text=>()=>new Response(text,{headers:{'Content-Type':'application/json'}})
  const args=['--city','--draft',file]
  a.equal((await run(args,'FORECAST',body(source))).code,0)
  const rain=JSON.stringify(data.hourly.rain.map(()=>4))
  for(const text of [source.replace('"hourly":','"hourly":{},"hourly":'),
      source.replace('"rain":[','"rain":'+rain+',"rain":['),
      source.replace('"rain":[','"r\\u0061in":'+rain+',"rain":[')]){
    a.notEqual(text,source)
    for(const options of [args,[...args,'--save-forecast']]){
      const r=await run(options,'FORECAST',body(text))
      a.equal(r.calls.length,1)
      a.equal(r.code,2)
      a.deepEqual(r.result,{decision:'review',reason:'unavailable'})
      a.deepEqual(fs.readdirSync(dir),[])
    }
  }
})
test('a collision never overwrites a file or follows or removes a symbolic link',async t=>{
  const dir=workingDirectory(t),file=fixture(t),name=`Garden-forecast-${now}.json`
  for(const symlink of [false,true]){
    if(symlink)fs.symlinkSync(file,name)
    else fs.writeFileSync(name,'existing')
    const r=await run(['--berlin-example','--draft',file,'--save-forecast'])
    a.equal(r.code,1)
    a.equal(r.result.decision,'preview')
    a.equal(r.calls.length,1)
    a.deepEqual(fs.readdirSync(dir),[name])
    a.equal(fs.lstatSync(name).isSymbolicLink(),symlink)
    a.equal(fs.readFileSync(name,'utf8'),symlink?JSON.stringify(draft):'existing')
    fs.unlinkSync(name)
  }
})
test('failed saves clean up their own partial file and leave replacements alone',async t=>{
  const dir=workingDirectory(t),file=fixture(t),name=`Garden-forecast-${now}.json`
  for(const replace of [false,true]){
    const mock=t.mock.method(fs,'fsyncSync',()=>{
      if(replace){fs.unlinkSync(name);fs.writeFileSync(name,'replacement')}
      throw Error('private failure detail')
    })
    const r=await run(['--berlin-example','--draft',file,'--save-forecast'])
    mock.mock.restore()
    a.equal(r.code,1)
    a.equal(r.calls.length,1)
    a.ok(r.output.every(s=>!s.includes('private failure detail')))
    a.deepEqual(fs.readdirSync(dir),replace?[name]:[])
    if(replace)a.equal(fs.readFileSync(name,'utf8'),'replacement')
  }
})
