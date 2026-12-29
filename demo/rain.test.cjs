'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {assess,example,encodeForecast,decodeForecast,atStart}=require('./rain')
const Plan=require('./planner')
const at=Date.UTC(2026,0,1,23,30),h=3600000
const sample=(scenario='rain',time=at)=>({enabled:true,kind:'garden',at:time,...example(time,scenario)})
test('Rain Check samples use one forecast for starts sharing twelve complete hours',()=>{
 const page=require('./rain-window')(Plan,require('./draft'),require('./rain'))
 const now=Date.UTC(2027,0,1,12)
 const report=last=>page.report({version:1,mode:'weekly',zone:'UTC',minutes:10,
   plan:{days:[0,1,2,3,4,5,6],starts:['12:15','12:35',last,null]},
   rain:{enabled:true,chance:60,minimum:2}},now,null)
 const rows=report('13:00')
 a.deepEqual(rows.map(r=>[r.decision,r.mm,r.peak]),Array(3).fill(['skip',3.2,80]))
 a.equal(rows[0].bars[0].from,now+h)
 a.deepEqual(report('13:01').map(r=>r.decision),['skip','skip','clear'])
})
test('off by default, no intervention for manual, phone or stored programs',()=>{
 for(const patch of [{enabled:undefined},{enabled:'true'},{enabled:false},{kind:'native'},{kind:'manual'},{kind:undefined}]){
  a.equal(assess({...sample(),...patch}).decision,'off')
 }
})
test('rain and showers count only in hours that reach the probability requirement',()=>{
 const x=sample()
 a.deepEqual(assess(x),{decision:'skip',mm:3.2,peak:80})
 a.equal(assess({...x,chance:81}).decision,'clear')
 a.equal(assess({...x,minimum:3.2,chance:80}).decision,'skip')
 a.equal(assess({...x,minimum:3.21}).decision,'clear')
 const dry=sample('dry')
 a.equal(assess(dry).decision,'clear')
 dry.payload.hourly.precipitation_probability.fill(100)
 a.equal(assess(dry).decision,'clear')
 dry.payload.hourly.rain[0]=1.8
 a.equal(assess(dry).decision,'skip')
})
test('preceding-hour totals exclude the current partial hour, even across midnight',()=>{
 for(const time of [at,at+h/2]){
  const x=sample('dry',time),f=x.payload.hourly
  const start=Math.ceil(time/h)*3600
  a.equal(f.time[0],start+3600)
  f.time.unshift(start); f.rain.unshift(15); f.showers.unshift(0); f.precipitation_probability.unshift(90)
  a.equal(assess(x).decision,'clear')
  f.rain[12]=2; f.precipitation_probability[12]=60
  a.equal(assess(x).decision,'skip')
 }
})
test('a simulated due check ages data at decision time but keeps the scheduled hourly window',()=>{
 const utc=at+h/2,row={utc,zone:'UTC'}
 const state=ms=>({enabled:true,synced:true,zone:row.zone,at:utc+ms,observed:utc+ms,
   seen:false,conflicts:false,rainHold:false,ready:true,mode:'idle',seconds:0})
 const wet=sample('rain',utc),dry=sample('dry',utc)
 for(const ms of [0,1200,14999]){
  a.equal(atStart(Plan,row,state(ms),wet).decision,'skip')
  a.equal(atStart(Plan,row,state(ms),dry).decision,'clear')
 }
 a.equal(assess({...wet,asOf:utc+1200}).reason,'stale')
 const oldest=utc+1200-2*h
 a.equal(atStart(Plan,row,state(1200),{...wet,received:oldest}).decision,'skip')
 a.equal(atStart(Plan,row,state(1200),{...wet,received:oldest-1}).reason,'stale')
 a.equal(atStart(Plan,row,state(1200),{...wet,received:utc+1201}).reason,'stale')
 a.equal(atStart(Plan,row,state(1200),{...wet,payload:null}).decision,'review')
 for(const ctx of [state(-1),state(15000),{...state(0),rainHold:true},{...state(0),conflicts:true},
   {...state(0),ready:false},{...state(0),seen:true},{...state(0),mode:'manual'}]){
  a.deepEqual(atStart(Plan,row,ctx,wet),{decision:'review',reason:Plan.assess(row,ctx)})
 }
 for(const change of [{enabled:false},{kind:'native'},{kind:'manual'}])
  a.deepEqual(atStart(Plan,row,state(1200),{...wet,...change}),{decision:'off'})
})
test('unavailable, future or stale data and invalid thresholds require review',()=>{
 for(const patch of [{received:at-2*h-1},{received:at+1},{at:NaN},{payload:null},{minimum:0},{chance:101},{chance:'75'}]){
   a.equal(assess({...sample(),...patch}).decision,'review')
 }
 a.equal(assess(sample('stale')).reason,'stale')
 a.equal(assess({...sample(),received:at-2*h}).decision,'skip')
})
test('mismatched units, gaps, duplicates and unknown samples never silently clear a slot',()=>{
 for(const mutate of [d=>d.utc_offset_seconds=3600,d=>d.hourly_units.rain='in',d=>d.hourly.time.pop(),
   d=>d.hourly.rain[0]=null,d=>d.hourly.showers[8]=-1,d=>d.hourly.precipitation_probability[4]=101,
   d=>d.hourly.time[1]=d.hourly.time[0],d=>d.hourly.time[11]+=3600,
   d=>delete d.hourly.showers[3],d=>d.hourly.time[1]++,d=>d.hourly.time.reverse()]){
   const x=sample();mutate(x.payload);a.equal(assess(x).decision,'review')
 }
})
function week(count=168){
  const time=Array.from({length:count},(_,i)=>(Math.ceil(at/h)+i)*3600)
  return {received:at,payload:{...example(at,'dry').payload,
    hourly:{time,rain:time.map((_,i)=>i===1?2:0),showers:time.map(()=>0),precipitation_probability:time.map(()=>75)}}}
}
test('forecast export keeps only the four hourly arrays, format and receipt',()=>{
 const x=week()
 x.payload.latitude=12.34
 x.payload.longitude=-56.78
 x.payload.timezone='private'
 x.payload.hourly.unused=['private']
 x.payload.hourly.rain.toJSON=()=>['private']
 x.payload.hourly_units.secret='private'
 const text=encodeForecast({...x,draft:{name:'private'}})
 const flat=JSON.parse(text)
 a.deepEqual(Object.keys(flat),['version','received','time','rain','showers','precipitation_probability'])
 a.equal(text.includes('private'),false)
 a.equal(flat.version,1)
 a.equal(flat.received,at)
 const saved=decodeForecast(text,at)
 const clean=week()
 a.deepEqual(saved,clean)
 x.payload.hourly.rain[1]=0
 a.equal(saved.payload.hourly.rain[1],2)
 a.deepEqual(assess({kind:'garden',enabled:true,at,asOf:at,...saved}),{decision:'skip',peak:75,mm:2})
 a.equal(assess({kind:'garden',enabled:true,at:at+24*h,asOf:at,...saved}).decision,'clear')
 a.equal(assess({kind:'garden',enabled:true,at:at+7*24*h,asOf:at,...saved}).reason,'coverage')
})
test('reopening a forecast cannot renew it and the final age check uses the evaluation clock',()=>{
 const text=encodeForecast(week())
 const saved=decodeForecast(text,at+2*h)
 a.equal(saved.received,at)
 for(const now of [at-1,at+2*h+1,undefined,null,NaN,Infinity,at+0.5]){
  a.throws(()=>decodeForecast(text,now),/^Error: stale$/)
 }
 const tomorrow={kind:'garden',enabled:true,at:at+24*h,...saved}
 a.equal(assess({...tomorrow,asOf:at+2*h}).decision,'clear')
 a.equal(assess({...tomorrow,asOf:at+2*h+1}).reason,'stale')
})
test('review and current advice differ from a forecast that will expire before the start',()=>{
 const x=week()
 const check=time=>assess({kind:'garden',enabled:true,at:time,asOf:at,...x})
 for(const time of [at,at+2*h])a.equal(Object.hasOwn(check(time),'refreshBeforeStart'),false)
 for(const time of [at+2*h+1,at+48*h])a.equal(check(time).refreshBeforeStart,true)
 const outside=check(at+7*24*h)
 a.deepEqual(outside,{decision:'review',reason:'coverage'})
 a.deepEqual(assess({...sample('dry',50),received:-1}),{decision:'review',reason:'stale'})
})
test('elapsed time can shorten forecast validity but a slow clock cannot extend it',()=>{
 const target={kind:'garden',enabled:true,asOf:at+h,at:at+2*h,...week()}
 for(const ageNow of [0,h-1500,h])
   a.equal(assess({...target,ageNow}).refreshBeforeStart,undefined)
 a.equal(assess({...target,ageNow:h+1}).refreshBeforeStart,true)
 a.equal(assess({...target,at:target.at+1,ageNow:0}).refreshBeforeStart,true)
 for(const ageNow of [2*h+1,-1,null,NaN,Infinity,'0',true,0.5])
   a.deepEqual(assess({...target,ageNow}),{decision:'review',reason:'stale'})
})
test('future weather advice stops when elapsed time reaches the start, even on a dry day',()=>{
 const slot=at+h
 for(const weather of ['rain','dry']){
   const options={...sample(weather,slot),received:at,asOf:slot-500}
   a.equal(assess({...options,ageNow:h-1}).decision,weather==='rain'?'skip':'clear')
   for(const ageNow of [h,h+1,h+1000])
     a.deepEqual(assess({...options,ageNow}),{decision:'review',reason:'started'})
 }
})
test('malformed or ambiguous forecast files disclose no content in errors',()=>{
 const good=encodeForecast(week())
 for(const raw of [null,{},'','[]','null','{"private":','"private"',good+good,
   good.padEnd(65537),good.replace('1,','2,'),good.replace('{"version":','{"version":1,"version":'),
   good.replace('"rain":','"ra\\u0069n":[],"rain":'),good.replace('rain','private'),
   good.replace('{','{"location":"private",'),good.replace('{"version":1','{"version":true'),
   good.replace('{"version":1','{"version":1,"__proto__":{}'),good.replace('75,75','null,75'),
   good.replace('75,75','1e400,75'),good.replace('75,75','"75",75')]){
    a.throws(()=>decodeForecast(raw,at),/^Error: forecast$/)
 }
 a.deepEqual(decodeForecast(good.padEnd(65536),at),week())
})
test('incomplete, gapped and invalid data anywhere in a forecast block export and import',()=>{
 for(const change of [x=>x.received=0,x=>x.received=NaN,x=>x.received=at+170*h,
     x=>x.payload.hourly.time.pop(),x=>x.payload.hourly.rain[137]=null,
     x=>x.payload.hourly.time[167]+=3600,x=>x.payload.hourly.time[25]-=3600,
     x=>x.payload.hourly.showers[100]=-1,x=>x.payload.hourly.precipitation_probability[150]=101,
     x=>x.payload.hourly.time[120]++,x=>delete x.payload.hourly.rain[150]]){
    const x=week()
    change(x)
    a.throws(()=>encodeForecast(x),/^Error: forecast$/)
    a.throws(()=>decodeForecast(JSON.stringify({version:1,received:x.received,...x.payload.hourly}),at),/^Error: forecast$/)
 }
 for(const change of [x=>x.utc_offset_seconds=3600,x=>x.hourly_units.rain='in',
   x=>x.hourly_units.precipitation_probability='fraction',x=>delete x.hourly_units]){
    const x=week();change(x.payload);a.throws(()=>encodeForecast(x),/^Error: forecast$/)
 }
 for(const n of [0,11,12,501])a.throws(()=>encodeForecast(week(n)),/^Error: forecast$/)
 for(const n of [13,500])a.deepEqual(decodeForecast(encodeForecast(week(n)),at),week(n))
})

// Run the page's real handlers with a controllable clock and delayed local file.
function rainPanel(now=at){
 const fields={},events={}
 const element=()=>({value:'',options:[],dataset:{},style:{},text:'',children:[],
   get textContent(){return this.text+this.children.map(child=>child.textContent).join('')},
   set textContent(value){this.text=value;this.children=[]},
   append(...items){this.children.push(...items)},replaceChildren(...items){this.children=items},setAttribute(){}})
 const $=id=>fields[id]??=element()
 Object.defineProperty($('chartStart'),'options',{get(){return this.children}})
 const document={getElementById:$,createElement:element,addEventListener(){}}
 let calls=0,refresh,wake,reply,skew=0,wait
 const alarms=[]
 const unexpected=()=>{calls++;throw Error('unexpected weather request')}
 const window={addEventListener:(name,fn)=>{events[name]=fn},fetch:unexpected,
   setTimeout(fn,delay){refresh=fn;wait=delay;return 42},clearTimeout(id){if(id===42)wait=null}}
 const provider={forecastUrl:require('../tools/forecast-client').forecastUrl,download(){
  calls++
  return new Promise(resolve=>{reply=()=>{
   const {payload}=week()
   payload.hourly.rain[10]=4
   resolve(payload)
  }})
 }}
 const Draft=require('./draft'),Rain=require('./rain')
 const source=['pause-ui','rain-page'].map(name=>require('node:fs').readFileSync(require.resolve('./'+name),'utf8')).join('\n')
 const page=require('node:vm').compileFunction(source+'\nreturn rainPage',
   ['document','window','Date','setTimeout','performance','URL'])(
     document,window,class extends Date{static now(){return now}},
     (fn,delay)=>{alarms.push(delay);if(delay>8000)wake=fn},{now:()=>now-at+skew},{createObjectURL:unexpected})
 const draft={version:1,mode:'weekly',minutes:10,zone:'UTC',
   plan:{days:[0,1,2,3,4,5,6],starts:['07:30',null,null,null]},rain:{enabled:true,chance:60,minimum:2}}
 const Window=require('./rain-window')(Plan,Draft,Rain,provider)
 page({label:'Original',draft},Plan,Draft,Rain,provider,Window)
 $('area').value='52.52, 13.41'
 $('area').oninput()
 function open(minutes){
  const text=JSON.stringify({...draft,minutes,rain:{...draft.rain,enabled:false}})
  let finish
  const read=new Promise(resolve=>{finish=resolve})
  $('file').files=[{size:text.length,text:()=>read}]
  const done=$('file').onchange()
  return ()=>{finish(text);return done}
 }
 return {$,open,events,calls:()=>calls,alarms,refresh,wait:()=>wait,setNow:(t,offset=0)=>{now=t;skew=offset},
   wake:()=>wake(),reply:()=>reply(),pendingReply:()=>reply,draft,Window}
}
test('Rain check updates at a planned minute even if the page opened five seconds earlier',()=>{
 const start=Date.UTC(2027,3,17,7,30),{$,events,wait,refresh,calls,setNow}=rainPanel(start-5000)
 $('pauseHours').value='6'
 $('pauseCheck').open=true
 $('pauseCheck').ontoggle()
 a.equal($('pauseSummary').textContent,'1 start · 10 min')
 a.equal(wait(),5000)
 setNow(start+43)
 refresh()
 a.equal(wait(),29957)
 a.match($('pauseSummary').textContent,/Review/)
 a.match($('pauseNote').textContent,/progress/)
 a.equal($('pauseDays').children.length,0)
 events.pagehide()
 a.equal(wait(),null)
 setNow(start+10*60000)
 events.pageshow({persisted:true})
 a.equal(wait(),30000)
 a.equal($('pauseSummary').textContent,'0 starts · 0 min')
 a.equal(calls(),0)
})
test('first-only comparison narrows the draft without a weather request or a new rolling end',async()=>{
  const start=Date.UTC(2027,3,17,7,30)
  const panel=rainPanel(start-90*60000),{$,setNow,refresh,calls}=panel
  const plan={...panel.draft.plan,starts:['10:00',null,null,'07:30']}
  await openPlan(panel,'weekly',plan)
  $('pauseHours').value='6'
  $('pauseCheck').open=true
  $('pauseCheck').ontoggle()
  a.equal($('pauseCompare').hidden,false)
  a.match($('pauseOffer').textContent,/07:41.*10:00/)
  a.match($('pauseTiming').textContent,/One forecast cannot cover/)
  $('pauseFirst').onclick()
  a.equal($('pauseHours').value,'until')
  a.equal($('pauseUntil').value,'2027-04-17T07:41')
  a.equal($('pauseCompare').hidden,true)
  a.equal($('pauseSummary').textContent,'1 start · 10 min')
  a.match($('pauseNext').textContent,/10:00/)
  a.match($('pauseTiming').textContent,/window is open/)
  setNow(start+12*60000)
  refresh()
  a.equal($('pauseUntil').value,'2027-04-17T07:41')
  a.match($('pauseNote').textContent,/72 hours/)
  a.equal($('pauseNext').textContent,'')
  await openPlan(panel,'weekly',{...plan,starts:['11:00',null,null,'08:30']})
  a.equal($('pauseUntil').value,'')
  a.equal(calls(),0)
})
test('a day count or an Until date without a time shows draft starts without a pause estimate or weather request',async()=>{
  const start=Date.UTC(2027,3,17,7,30)
  const panel=rainPanel(start-60000),{$,calls,setNow,refresh}=panel
  await openPlan(panel,'cyclic',{first:'2027-04-17',unit:'hours',at:'07:30',every:1})
  const choose=value=>{$('pauseHours').value=value;$('pauseHours').onchange()}
  $('pauseCheck').open=true
  a.match($('pauseCheck').innerHTML,/<option value="days">Days or date · no time<\/option>/)
  choose('6')
  const oldOffer=$('pauseFirst').onclick
  oldOffer()
  a.equal($('pauseUntil').value,'2027-04-17T07:41')
  a.ok($('pauseTiming').textContent)
  a.match($('pauseHelp').textContent,/time zone.*day count.*Until.*without a time.*Days or date · no time/)
  choose('days')
  oldOffer()
  a.equal($('pauseHours').value,'days')
  a.equal($('pauseUntil').value,'')
  a.ok($('pauseExact').hidden&&$('pauseCompare').hidden)
  for(const id of ['pauseWindow','pauseTiming','pauseWhen','pauseRain','pauseOffer','pauseDays'])
    a.equal($(id).textContent,'',id)
  a.match($('pauseSummary').textContent,/end unknown/i)
  a.match($('pauseNote').textContent,/day count.*Until.*without a time.*draft starts.*Rain off.*skip/)
  a.match($('pauseNext').textContent,/draft.*07:30.*08:30.*UTC/i)
  a.equal($('pauseCalendar').hidden,false)
  a.match($('pauseCalendar').textContent,/Today.*17 starts.*07:30.*23:30.*Tomorrow.*24 starts.*00:30.*23:30/)
  a.doesNotMatch($('pauseCalendar').textContent,/skipped|resumes|will water/i)
  a.match($('pauseHelp').textContent,/Galcon BT.*Status.*Next irrigation.*Cancel Rain Off.*check Status again/)
  a.doesNotMatch($('pauseHelp').textContent+' '+$('pauseNote').textContent,/\b(?:zero|0|midnight)\b|\d{1,2}:\d{2}/i)
  setNow(start-500,1500)
  refresh()
  a.equal($('pauseNext').textContent,'')
  a.equal($('pauseCalendar').hidden,true)
  a.equal($('pauseCalendar').textContent,'')
  a.match($('pauseNote').textContent,/progress|passed/)
  a.equal(calls(),0)
})
test('the first-only shortcut preserves an exact end already entered by hand',async()=>{
  const start=Date.UTC(2027,3,17,7,30)
  for(const manual of ['07:41','07:55']){
    const panel=rainPanel(start-90*60000),{$,calls}=panel
    const plan={...panel.draft.plan,starts:['07:30','10:00',null,null]}
    await openPlan(panel,'weekly',plan)
    const type=hours=>{$('pauseHours').value=hours;$('pauseHours').onchange()}
    const end=$('pauseUntil'),typed='2027-04-17T'+manual
    $('pauseCheck').open=true
    type('until')
    end.value=typed
    end.oninput()
    type('6')
    $('pauseFirst').onclick()
    a.equal(end.value,'2027-04-17T07:41')
    type('6')
    type('until')
    a.equal(end.value,typed)
    a.equal(calls(),0)
  }
})
test('a stale first-only click cannot jump to another occurrence or overrule the picker',async()=>{
  const start=Date.UTC(2027,3,17,7,30)
  for(const reason of ['wake','elapsed','closed','picker','replacement']){
    const panel=rainPanel(start-60000),{$,setNow,calls}=panel
    await openPlan(panel,'cyclic',{first:'2027-04-17',unit:'hours',at:'07:30',every:1})
    $('pauseHours').value='6'
    $('pauseCheck').open=true
    $('pauseCheck').ontoggle()
    a.equal($('pauseCompare').hidden,false)
    const click=$('pauseFirst').onclick
    if(reason==='wake')setNow(start+15*60000)
    if(reason==='elapsed'){
      $('consent').checked=true
      $('consent').onchange()
      setNow(start-500,1500)
    }
    if(reason==='closed')$('pauseCheck').open=false
    if(reason==='picker')$('pauseHours').value='12'
    if(reason==='replacement')await openPlan(panel,'cyclic',{first:'2027-04-17',unit:'hours',at:'07:31',every:1})
    click()
    a.equal($('pauseHours').value,reason==='picker'?'12':'6',reason)
    a.equal($('pauseUntil').value,'',reason)
    a.equal(calls(),0)
  }
})
async function openPlan({$,draft},mode,plan){
 const text=JSON.stringify({...draft,mode,plan})
 $('file').files=[{size:text.length,text:async()=>text}]
 await $('file').onchange()
}
test('editing the area twice cannot replace a below-threshold check with a fictional skip',async()=>{
 const panel=rainPanel(Date.UTC(2026,0,2,6,30)),{$,calls,reply}=panel
 $('pauseHours').value='6'
 $('pauseCheck').open=true
 $('pauseCheck').ontoggle()
 // The sample peaks at 80%, the provider fixture at 75%.
 $('chance').value='80'
 $('chance').onchange()
 a.match($('starts').textContent,/Example skip/)
 a.equal(calls(),0)
 async function check(){
   $('consent').checked=true
   $('consent').onchange()
   const pending=$('now').onclick()
   reply()
   await pending
   a.equal($('source').textContent,'Open-Meteo')
   a.match($('pauseDays').textContent,/07:30 · Below threshold/)
 }
 await check()
 for(const area of ['','52.5, 13.4']){
   $('area').value=area
   $('area').oninput()
   a.equal($('source').textContent,'Off')
   a.equal($('pauseRain').textContent,'')
   a.doesNotMatch($('pauseDays').textContent,/Threshold met|Below threshold/)
   a.doesNotMatch($('starts').textContent,/Example skip|qualifying rain/)
   a.ok($('chart').hidden&&$('export').hidden)
   a.ok(!$('consent').checked&&$('now').disabled)
 }
 a.equal(calls(),1)
 await check()
 a.equal(calls(),2)
 $('chance').value='60'
 $('chance').onchange()
 a.match($('pauseDays').textContent,/07:30 · Threshold met/)
 a.equal(calls(),2)
})
test('settings edits after clearing or cancelling a check keep examples off until a draft opens',async()=>{
 for(const action of ['clear','cancel']){
   const panel=rainPanel(),{$,calls,reply}=panel
   $('consent').checked=true
   $('consent').onchange()
   const pending=$('now').onclick()
   if(action==='cancel')$('cancel').onclick()
   reply()
   await pending
   if(action==='clear')$('clear').onclick()
   $('amount').value='3'
   $('amount').onchange()
   a.equal($('source').textContent,'Off',action)
   for(const enabled of [false,true]){
     $('rule').checked=enabled
     $('rule').onchange()
     a.ok($('chart').hidden&&$('export').hidden,action)
   }
   await openPlan(panel,'weekly',panel.draft.plan)
   a.equal($('source').textContent,'Sample weather')
   a.match($('status').textContent,/Fictional weather\. Opening a draft sends no request\./)
   a.equal(calls(),1)
 }
})
test('a pause ending during the last run requires review even with fresh qualifying rain',async()=>{
 const six=Date.UTC(2026,0,2,6)
 const panel=rainPanel(six),{$,setNow,refresh,reply,calls}=panel
 panel.draft.minutes=330
 await openPlan(panel,'cyclic',{first:'2026-01-02',at:'07:00',every:8,unit:'hours'})
 $('pauseHours').value='6'
 $('pauseCheck').open=true
 $('pauseCheck').ontoggle()
 $('consent').checked=true
 $('consent').onchange()
 const pending=$('now').onclick()
 reply()
 await pending
 const partial=(times)=>{
   a.match($('pauseSummary').textContent,/Review/)
   a.match($('pauseNote').textContent,times)
   a.equal($('pauseRain').textContent,'Open-Meteo')
   a.match($('pauseDays').textContent,/07:00 · Threshold met/)
   for(const id of ['pauseTiming','pauseWhen','pauseNext'])a.equal($(id).textContent,'',id)
 }
 partial(/2 Jan,? 12:00.*before.*2 Jan,? 12:30.*UTC/)
 a.match($('starts').children[0].textContent,/Consider skipping/)
 $('pauseHours').value='12'
 $('pauseHours').onchange()
 partial(/2 Jan,? 18:00.*before.*2 Jan,? 20:30.*UTC/)
 a.match($('pauseDays').textContent,/15:00 · Review/)
 $('pauseHours').value='6'
 $('pauseHours').onchange()
 // The elapsed clock alone has reached the finish. The wall time still
 // leaves a 1 ms gap. Once both agree, exact equality covers the run.
 const halfPast=six+30*60000
 setNow(halfPast-1,1)
 refresh()
 partial(/12:29.*before.*12:30/)
 for(const now of [halfPast,halfPast+1]){
   setNow(now,1)
   refresh()
   a.equal($('pauseSummary').textContent,'1 start · 330 min')
   a.match($('pauseTiming').textContent,/received in time/)
   a.match($('pauseNext').textContent,/15:00/)
 }
 a.equal(calls(),1)
 a.equal($('consent').checked,false)
})
test('a six-hour pause stops claiming coverage when either clock reaches the following dry start',async()=>{
 const seven=Date.UTC(2026,0,2,7)
 const panel=rainPanel(seven-5000),{$,setNow,refresh,reply,calls}=panel
 await openPlan(panel,'weekly',{days:[5],starts:['07:30','13:00',null,null]})
 $('pauseHours').value='6'
 $('pauseCheck').open=true
 $('pauseCheck').ontoggle()
 $('consent').checked=true
 $('consent').onchange()
 const pending=$('now').onclick()
 reply()
 await pending
 setNow(seven-500,499)
 refresh()
 a.equal($('pauseSummary').textContent,'1 start · 10 min')
 a.match($('pauseTiming').textContent,/received in time/)
 a.match($('pauseNext').textContent,/13:00/)
 for(const [ms,skew] of [[-500,500],[-500,600],[0,600],[59999,600]]){
   setNow(seven+ms,skew)
   refresh()
   a.match($('pauseSummary').textContent,/Review/)
   a.match($('pauseNote').textContent,/minute the pause ends/)
   if(ms<0||ms===59999)a.equal($('pauseWindow').textContent,'')
   for(const id of ['pauseDays','pauseRain','pauseNext','pauseTiming','pauseWhen'])a.equal($(id).textContent,'',id)
   a.match($('starts').textContent,/07:30.*Consider skipping.*13:00.*Recheck.*0 mm/)
 }
 setNow(seven+60000,600)
 refresh()
 a.match($('pauseSummary').textContent,/Review/)
 a.match($('pauseNote').textContent,/13:01.*before.*13:10/)
 a.match($('pauseDays').textContent,/07:30 · Threshold met.*13:00 · Review/)
 a.equal($('pauseTiming').textContent,'')
 setNow(seven+10*60000,600)
 refresh()
 a.equal($('pauseSummary').textContent,'2 starts · 20 min')
 a.match($('pauseDays').textContent,/07:30 · Threshold met.*13:00 · Review/)
 a.match($('pauseTiming').textContent,/One forecast cannot cover/)
 a.equal(calls(),1)
})
test('the elapsed pause end matters even with no current starts or a simultaneous first start',async()=>{
 const seven=Date.UTC(2026,0,2,7)
 for(const at of ['13:00','07:00']){
   const panel=rainPanel(seven-5000),{$,setNow,refresh,calls}=panel
   await openPlan(panel,'cyclic',{first:'2026-01-02',at,every:6,unit:'hours'})
   $('pauseHours').value='6'
   $('pauseCheck').open=true
   $('pauseCheck').ontoggle()
   a.match($('pauseSummary').textContent,at==='13:00'?/^0 starts/:/^1 start/)
   setNow(seven-500,500)
   refresh()
   a.match($('pauseSummary').textContent,/Review/)
   a.match($('pauseNote').textContent,/minute the pause ends/)
   if(at==='07:00'){
     a.match($('pauseNote').textContent,/already/)
     a.match($('pauseDays').textContent,/07:00 · Review/)
     a.equal($('pauseRain').textContent,'Sample weather')
   }else a.equal($('pauseDays').textContent,'')
   a.equal($('pauseTiming').textContent,'')
   a.equal($('pauseNext').textContent,'')
   a.equal(calls(),0)
 }
})
test('an existing expiry warning cannot hide a first start reached on elapsed time',async()=>{
 const seven=Date.UTC(2026,0,2,7)
 const panel=rainPanel(seven+55000),{$,setNow,refresh,calls}=panel
 await openPlan(panel,'weekly',{days:[5],starts:['07:01','13:00',null,null]})
 $('pauseHours').value='6'
 $('pauseCheck').open=true
 $('pauseCheck').ontoggle()
 a.match($('pauseNote').textContent,/minute the pause ends/)
 a.doesNotMatch($('pauseNote').textContent,/already/)
 setNow(seven+59500,500)
 refresh()
 a.match($('pauseNote').textContent,/already.*minute the pause ends/)
 a.match($('pauseSummary').textContent,/Review/)
 for(const id of ['pauseWindow','pauseNext','pauseDays','pauseTiming','pauseWhen','pauseRain'])a.equal($(id).textContent,'',id)
 a.equal(calls(),0)
})
test('a clock change reached only by the elapsed pause end also needs review',async()=>{
 const edge=Date.UTC(2026,2,29,1)-6*h
 const panel=rainPanel(edge-5000),{$,setNow,refresh,calls}=panel
 panel.draft.zone='Europe/Berlin'
 await openPlan(panel,'weekly',{days:[6],starts:['21:00',null,null,null]})
 $('pauseHours').value='6'
 $('pauseCheck').open=true
 $('pauseCheck').ontoggle()
 a.equal($('pauseSummary').textContent,'1 start · 10 min')
 setNow(edge-500,500)
 refresh()
 a.match($('pauseNote').textContent,/clock changes/)
 a.equal($('pauseTiming').textContent,'')
 a.equal(calls(),0)
})
test('a pause panel repaint across the minute boundary cannot lose the next refresh',()=>{
 const start=Date.UTC(2027,3,17,7,30),{$,events,wait,refresh,calls,setNow}=rainPanel(start-30000)
 $('pauseHours').value='6'
 $('pauseCheck').open=true
 $('pauseCheck').ontoggle()
 setNow(start-2)
 Object.defineProperty($('pauseNext'),'textContent',{set(){setNow(start+3)}})
 events.pageshow({persisted:true})
 a.equal(wait(),2)
 refresh()
 a.match($('pauseSummary').textContent,/Review/)
 a.equal(calls(),0)
})
test('the final render cannot carry a request past approval, even by milliseconds',async()=>{
 const start=Date.UTC(2026,0,2,7,30)
 for(const later of [false,true]){
   const deadline=later?start-29*60000:start
   const {$,calls,setNow,wake}=rainPanel(later?at:start-2)
   $('consent').checked=true
   $('consent').onchange()
   Object.defineProperty($('status'),'textContent',{set(value){
     if(value.includes('Checking the next three'))setNow(deadline+3)
   }})
   if(later){
     $('later').onclick()
     setNow(deadline-2)
     wake()
   }else $('now').onclick()
   a.equal(calls(),0)
   a.equal($('source').textContent,'Review')
   a.equal($('consent').checked,false)
 }
})
test('pause preview checks all 72 hourly starts and clears classifications when the rule is off',async()=>{
 const panel=rainPanel(),{$,calls}=panel
 await openPlan(panel,'cyclic',{first:'2026-01-02',at:'00:00',every:1,unit:'hours'})
 $('pauseHours').value='72'
 $('pauseCheck').open=true
 $('pauseCheck').ontoggle()
 a.equal($('pauseSummary').textContent,'72 starts · 720 min')
 a.match($('pauseRain').textContent,/Sample weather · 1 at threshold · 71 below · 0 to review/)
 a.equal($('pauseDays').children.reduce((count,day)=>count+day.children[1].children.length,0),72)
 a.match($('pauseDays').textContent,/00:00 · Threshold met.*01:00 · Below threshold/)
 $('rule').checked=false
 $('rule').onchange()
 a.equal($('pauseRain').textContent,'')
 a.doesNotMatch($('pauseDays').textContent,/Threshold|Below|Review/)
 a.equal(calls(),0)
})
test('a pause uses only the existing forecast, retains no stale labels and never grants consent',async()=>{
 const start=Date.UTC(2026,0,2,7,30)
 const {$,reply,calls,setNow,refresh}=rainPanel(start-h)
 $('pauseCheck').open=true
 $('pauseHours').value='72'
 $('pauseCheck').ontoggle()
 a.equal($('pauseRain').textContent,'Sample weather · 1 at threshold · 2 below · 0 to review')
 a.equal(calls(),0)
 a.equal($('now').disabled,true)
 $('consent').checked=true
 $('consent').onchange()
 const result=$('now').onclick()
 a.equal($('pauseRain').textContent,'')
 reply()
 await result
 a.equal($('pauseRain').textContent,'Open-Meteo · 1 at threshold · 0 below · 2 to review')
 a.match($('pauseTiming').textContent,/One forecast cannot cover/)
 a.match($('pauseDays').textContent,/07:30 · Threshold met.*07:30 · Review/)
 $('pauseHours').value='6'
 $('pauseHours').onchange()
 a.equal($('pauseRain').textContent,'Open-Meteo · 1 at threshold · 0 below · 0 to review')
 a.match($('pauseTiming').textContent,/received in time/i)
 $('pauseCheck').open=false
 $('pauseCheck').ontoggle()
 for(const id of ['pauseSummary','pauseWindow','pauseDays','pauseRain','pauseNote','pauseNext','pauseTiming','pauseWhen']){
   a.equal($(id).textContent,'')
 }
 setNow(start+h+2)
 refresh()
 $('pauseCheck').open=true
 $('pauseCheck').ontoggle()
 a.equal($('pauseRain').textContent,'')
 a.doesNotMatch($('pauseDays').textContent,/Threshold met/)
 a.equal(calls(),1)
})
test('a delayed check exactly 30 minutes before the first start can cover a 90-minute spread',async()=>{
 const panel=rainPanel(Date.UTC(2026,0,2,6)),{$,calls}=panel
 $('pauseCheck').open=true
 $('pauseHours').value='6'
 const load=last=>openPlan(panel,'weekly',{days:[5],starts:['07:00',last,null,null]})
 await load('08:30')
 a.match($('pauseTiming').textContent,/from 2 Jan,? 06:30/)
 a.match($('pauseWhen').textContent,/before 2 Jan,? 07:00.*UTC/)
 a.doesNotMatch($('pauseWhen').textContent,/too early/)
 await load('08:31')
 a.match($('pauseWhen').textContent,/30 minutes.*too early/)
 await openPlan(panel,'cyclic',{first:'2026-01-02',at:'07:00',every:3,unit:'hours'})
 a.equal($('pauseSummary').textContent,'2 starts · 20 min')
 a.match($('pauseTiming').textContent,/One forecast cannot cover/)
 a.equal(calls(),0)
 a.equal($('consent').checked,false)
})
test('two Weekly starts get one on-time forecast after choosing a shorter lead',async()=>{
 const panel=rainPanel(Date.UTC(2026,0,2,6)),{$,calls,wake,setNow,reply}=panel
 $('pauseCheck').open=true
 $('pauseHours').value='6'
 const plan={days:[5],starts:['07:00','08:45',null,null]}
 await openPlan(panel,'weekly',plan)
 a.match($('pauseWhen').textContent,/30 minutes.*too early.*Try 15 minutes.*06:45/)
 a.equal($('lead').value,'30')
 $('consent').checked=true
 $('consent').onchange()
 $('lead').value='15'
 $('lead').onchange()
 a.equal($('consent').checked,false)
 a.doesNotMatch($('pauseWhen').textContent,/too early|too late|Try /)
 a.match($('when').textContent,/06:45/)
 a.equal(calls(),0)
 $('consent').checked=true
 $('consent').onchange()
 $('later').onclick()
 setNow(Date.UTC(2026,0,2,6,45))
 const pending=wake()
 reply()
 await pending
 a.equal(calls(),1)
 a.match($('pauseTiming').textContent,/received in time/)
 a.match($('pauseWhen').textContent,/08:45/)
 a.match($('pauseRain').textContent,/0 to review/)
 $('lead').value='60'
 $('lead').onchange()
 a.match($('pauseTiming').textContent,/received in time/)
 a.equal(calls(),1)
})
test('a moving pause can require an earlier check and an exact deadline never qualifies',async()=>{
 const panel=rainPanel(Date.UTC(2026,0,2,6)),{$,calls}=panel
 $('pauseCheck').open=true
 $('pauseHours').value='6'
 await openPlan(panel,'weekly',{days:[5],starts:['07:00','12:30',null,null]})
 a.match($('pauseWhen').textContent,/30 minutes.*too late.*Try 45 minutes.*06:15/)
 $('lead').value='45'
 $('lead').onchange()
 a.doesNotMatch($('pauseWhen').textContent,/too early|too late|Try /)
 $('lead').value='10'
 $('lead').onchange()
 a.match($('pauseWhen').textContent,/10 minutes.*too late.*Try 45 minutes/)
 $('lead').value=''
 $('lead').onchange()
 a.doesNotMatch($('pauseWhen').textContent,/too early|too late|Try |null/)
 a.ok($('consent').disabled)
 a.equal(calls(),0)
})
test('Rain check bounds the forecast window by the next cycle across local midnight',async()=>{
 const panel=rainPanel(Date.UTC(2026,0,1,16,45)),{$,calls,setNow,refresh}=panel
 panel.draft.zone='Asia/Kathmandu'
 $('pauseCheck').open=true
 $('pauseHours').value='6'
 const load=every=>openPlan(panel,'cyclic',{first:'2026-01-02',at:'01:45',every,unit:'hours'})
 await load(4)
 a.match($('pauseTiming').textContent,/No forecast window/)
 a.match($('pauseWhen').textContent,/1 Jan,? 23:45.*2 Jan,? 05:45/)
 await load(5)
 a.match($('pauseTiming').textContent,/from 1 Jan,? 23:45/)
 a.match($('pauseWhen').textContent,/before 2 Jan,? 00:45.*Asia\/Kathmandu.*06:45.*30 minutes.*too late/)
 // At the cutoff a six-hour pause touches the next run. Apply the
 // same exclusive bound when only the elapsed clock has reached it.
 setNow(Date.UTC(2026,0,1,19)-1,1)
 refresh()
 a.match($('pauseNote').textContent,/minute the pause ends/)
 a.equal($('pauseTiming').textContent,'')
 a.equal($('pauseWhen').textContent,'')
 a.equal($('consent').checked,false)
 a.equal(calls(),0)
})
test('only a live forecast fresh through a start can suggest skipping in Rain check',async()=>{
 const start=Date.UTC(2026,0,2,7,30)
 for(const ahead of [h,2*h+1]){
   const {$,reply,calls}=rainPanel(start-ahead)
   a.match($('starts').textContent,/Example skip/)
   a.doesNotMatch($('starts').textContent,/Consider skipping/)
   $('consent').checked=true
   $('consent').onchange()
   const result=$('now').onclick()
   reply()
   await result
   const [first,next]=$('starts').children
   a.match(first.textContent,ahead===h?/Consider skipping/:/Recheck/)
   a.match(next.textContent,/Recheck/)
   a.doesNotMatch(next.textContent,/Consider skipping/)
   a.equal(calls(),1)
 }
})
test('Rain check withholds reached starts from live advice, pause thresholds and the chart',async()=>{
 const start=Date.UTC(2026,0,2,7,30)
 const panel=rainPanel(start-h/2),{$,reply,calls,setNow,refresh,wait}=panel
 await openPlan(panel,'weekly',{days:[5],starts:['07:30','07:45',null,null]})
 $('pauseCheck').open=true
 $('pauseHours').value='6'
 $('pauseCheck').ontoggle()
 $('consent').checked=true
 $('consent').onchange()
 const pending=$('now').onclick()
 reply()
 await pending
 setNow(start-500,499)
 refresh()
 a.equal(wait(),1)
 a.match($('starts').children[0].textContent,/Consider skipping/)
 for(const drift of [500,1500]){
   setNow(start-500,drift)
   refresh()
   a.match($('starts').children[0].textContent,/Review.*already/)
   a.match($('starts').children[1].textContent,/Consider skipping/)
   a.equal($('chartStart').value,String(start+15*60000))
   a.match($('pauseDays').textContent,/07:30 · Review.*07:45 · Threshold met/)
   a.match($('pauseSummary').textContent,/Review/)
   a.doesNotMatch($('pauseRain').textContent,/at threshold|below|to review/)
   for(const id of ['pauseNext','pauseWindow','pauseWhen'])a.equal($(id).textContent,'',id)
   a.match($('pauseNote').textContent,/already/)
   a.equal($('pauseTiming').textContent,'')
   a.equal($('consent').disabled,true)
 }
 a.equal(calls(),1)
})
test('Rain check never accepts a response that crosses the start on either clock',async()=>{
 const start=Date.UTC(2026,0,2,7,30)
 for(const [wall,elapsed,valid] of [[500,999,true],[500,999.5,false],[500,1000,false],[500,1500,false],[1000,500,false]]){
   const {$,reply,calls,setNow}=rainPanel(start-1000)
   $('consent').checked=true
   $('consent').onchange()
   const pending=$('now').onclick()
   setNow(start-1000+wall,elapsed-wall)
   reply()
   await pending
   a.equal(calls(),1)
   a.equal($('source').textContent,valid?'Open-Meteo':'Review')
   a.equal($('export').hidden,!valid)
   if(!valid)a.doesNotMatch($('starts').textContent,/Consider skipping/)
 }
})
test('a new receipt retains elapsed time from the original request',async()=>{
 const start=Date.UTC(2026,0,2,7,30)
 const {$,reply,setNow,refresh,wait}=rainPanel(start-1000)
 $('consent').checked=true
 $('consent').onchange()
 const pending=$('now').onclick()
 setNow(start-800,500)
 reply()
 await pending
 a.match($('starts').children[0].textContent,/Consider skipping/)
 a.equal(wait(),300)
 setNow(start-500,500)
 refresh()
 a.match($('starts').children[0].textContent,/Review.*already/)
 a.doesNotMatch($('starts').textContent,/Consider skipping/)
})
test('a rejected or cleared request cannot be retried for a start reached on elapsed time',async()=>{
 const start=Date.UTC(2026,0,2,7,30)
 for(const action of ['late','clear','cancel','change','reload']){
   const panel=rainPanel(start-1000),{$,setNow,calls,reply,refresh}=panel
   $('pauseCheck').open=true
   $('pauseHours').value='6'
   $('pauseCheck').ontoggle()
   const request=()=>{
     $('consent').checked=true
     $('consent').onchange()
     return $('now').onclick()
   }
   const pending=request()
   if(action==='clear'){
     reply()
     await pending
   }
   setNow(start-500,500)
   if(action==='clear')$('clear').onclick()
   if(action==='cancel')$('cancel').onclick()
   if(action==='change')$('area').oninput()
   if(action==='reload')await openPlan(panel,'weekly',panel.draft.plan)
   if(action!=='clear')reply()
   await pending
   const blocked=()=>{
     a.equal($('consent').disabled,true,action)
     a.equal($('now').disabled,true,action)
     a.equal($('pauseTiming').textContent,'',action)
     a.equal($('pauseWhen').textContent,'',action)
     a.match($('pauseNote').textContent,/already/,action)
     a.doesNotMatch($('starts').children[0].textContent,/Consider skipping|Example skip/,action)
   }
   blocked()
   request()
   a.equal(calls(),1)
   refresh()
   blocked()
   setNow(start+1,500)
   refresh()
   a.equal($('consent').disabled,false)
   a.match($('zone').textContent,/2026-01-03/)
   a.match($('pauseNote').textContent,/in progress/)
 }
})
test('correcting a large wall clock jump permits a fresh check on the same page',async()=>{
 const start=Date.UTC(2026,0,2,7,30)
 const {$,setNow,refresh,reply,calls}=rainPanel(start-h/2)
 $('consent').checked=true
 $('consent').onchange()
 const pending=$('now').onclick()
 setNow(start+h,-h*1.5+10)
 reply()
 await pending
 a.equal($('source').textContent,'Review')
 setNow(start-h/2+20)
 refresh()
 a.equal($('consent').disabled,false)
 $('consent').checked=true
 $('consent').onchange()
 const next=$('now').onclick()
 reply()
 await next
 a.equal(calls(),2)
 a.match($('starts').children[0].textContent,/Consider skipping/)
})
test('an older page clock cannot hide elapsed time measured by a later request',async()=>{
 const start=Date.UTC(2026,0,2,7,30)
 const {$,setNow,refresh,reply,calls}=rainPanel(start-6000)
 setNow(start-2200,1500)
 refresh()
 $('consent').checked=true
 $('consent').onchange()
 const pending=$('now').onclick()
 a.equal(calls(),1)
 // The old page projection is now over two seconds out. The separate
 // request took 2300 ms, so this start can no longer receive advice.
 setNow(start-500,2100)
 reply()
 await pending
 a.equal($('source').textContent,'Review')
 a.equal($('consent').disabled,true)
 a.equal($('export').hidden,true)
})
test('approval cannot cross a start or delayed check on the elapsed clock before clicking',()=>{
 const start=Date.UTC(2026,0,2,7,30)
 for(const later of [true,false]){
   const deadline=start-(later?1800000:0)
   const {$,setNow,calls,alarms}=rainPanel(deadline-1000)
   $('consent').checked=true
   $('consent').onchange()
   setNow(deadline-500,500)
   $(later?'later':'now').onclick()
   a.equal(calls(),0)
   a.deepEqual(alarms,[])
   a.equal($('consent').checked,false)
 }
})
test('expired delayed consent can be replaced only by a new immediate request for that start',async()=>{
 const alarm=Date.UTC(2026,0,2,7)
 const {$,setNow,refresh,calls,reply}=rainPanel(alarm-1000)
 $('consent').checked=true
 $('consent').onchange()
 a.equal($('later').disabled,false)
 setNow(alarm-500,500)
 refresh()
 a.equal(calls(),0)
 a.equal($('consent').checked,false)
 a.equal($('now').disabled,true)
 a.doesNotMatch($('when').textContent,/Optional one-time check/)
 $('consent').checked=true
 $('consent').onchange()
 a.equal($('later').disabled,true)
 a.equal($('now').disabled,false)
 const task=$('now').onclick()
 a.equal(calls(),1)
 reply()
 await task
 a.equal($('source').textContent,'Open-Meteo')
})
test('a resumed rain page retires an expired alarm before the callback can run',async()=>{
 const alarm=Date.UTC(2026,0,2,7)
 for(const [offset,skew] of [[60000,0],[59999,1],[1800001,0]]){
   const {$,wake,refresh,calls,setNow}=rainPanel(alarm-h/2)
   $('consent').checked=true
   $('consent').onchange()
   $('later').onclick()
   setNow(alarm+offset,skew)
   refresh()
   a.equal($('source').textContent,'Review')
   a.equal($('cancel').hidden,true)
   a.equal($('consent').disabled,false)
   a.ok(!$('consent').checked&&$('now').disabled)
   await wake()
   a.equal(calls(),0)
 }
})
for(const redraw of [false,true]){
 test('a late response cannot outlive the requested minute'+(redraw?' across a refresh':''),async()=>{
   const alarm=Date.UTC(2026,0,2,7)
   for(const [offset,skew] of [[59999,0],[60000,0],[59999,1],[66000,0]]){
     const {$,wake,reply,refresh,calls,setNow}=rainPanel(alarm-h/2)
     $('consent').checked=true
     $('consent').onchange()
     $('later').onclick()
     setNow(alarm+59000)
     const pending=wake()
     a.equal(calls(),1)
     setNow(alarm+offset,skew)
     if(redraw)refresh()
     reply()
     await pending
     const expired=offset+skew>=60000
     a.equal($('source').textContent,expired?'Review':'Open-Meteo')
     a.equal($('export').hidden,expired)
     a.equal($('chart').hidden,expired)
     a.equal($('consent').disabled,false)
     a.equal(calls(),1)
   }
 })
}
test('a reply from an expired alarm cannot replace or cancel a newer check',async()=>{
 const alarm=Date.UTC(2026,0,2,7)
 for(const first of [true,false]){
   const {$,setNow,wake,calls,refresh,pendingReply,reply}=rainPanel(alarm-h/2)
   $('consent').checked=true
   $('consent').onchange()
   $('later').onclick()
   setNow(alarm+58000)
   const pending=wake(),oldReply=pendingReply()
   setNow(alarm+60000)
   refresh()
   a.equal($('source').textContent,'Review')
   $('consent').checked=true
   $('consent').onchange()
   $('now').onclick()
   const old=async()=>{oldReply();await pending}
   if(first)await old()
   reply()
   await Promise.resolve()
   if(!first)await old()
   a.equal(calls(),2)
   a.equal($('source').textContent,'Open-Meteo')
   a.equal($('export').hidden,false)
 }
})
test('elapsed time at dispatch cannot overrun the start or the delayed request minute',()=>{
 const start=Date.UTC(2026,0,2,7,30)
 for(const later of [true,false]){
   const {$,setNow,calls,wake}=rainPanel(later?at:start-1000)
   $('consent').checked=true
   $('consent').onchange()
   if(later){
     $('later').onclick()
     setNow(start-29*60000-500,500)
     wake()
   }else{
     Object.defineProperty($('status'),'textContent',{set(text){
       if(text.includes('Checking the next three'))setNow(start-500,500)
     }})
     $('now').onclick()
   }
   a.equal(calls(),0)
   a.equal($('source').textContent,'Review')
 }
})
for(const drift of [0,1500])test('Rain check projects forecast age through each start with '+drift+' ms elapsed drift',async()=>{
 const start=Date.UTC(2026,0,2,7,30)
 const panel=rainPanel(start-2*h),{$,reply,calls,setNow,refresh}=panel
 await openPlan(panel,'weekly',{days:[5],starts:['07:20','07:30',null,null]})
 $('pauseCheck').open=true
 $('pauseHours').value='6'
 $('pauseCheck').ontoggle()
 $('consent').checked=true
 $('consent').onchange()
 const pending=$('now').onclick()
 reply()
 await pending
 // Both starts share the rain window, but only the second reaches two hours.
 setNow(start-h,drift)
 refresh()
 const starts=$('starts').children.slice(0,2).map(row=>row.children[0].children[1].textContent)
 const paused=$('pauseDays').children[0].children[1].children.map(t=>t.textContent)
 a.equal(calls(),1)
 a.equal($('starts').textContent.match(/4 mm qualifying rain/g)?.length,2)
 a.deepEqual({starts,paused},{
   starts:['Consider skipping',drift?'Recheck':'Consider skipping'],
   paused:['07:20 · Threshold met',drift?'07:30 · Review':'07:30 · Threshold met']
 })
})
test('Rain check shows every enabled weekly draft row and keeps its number in time order',async()=>{
 const panel=rainPanel(),{$,calls}=panel
 for(const [starts,numbers] of [
   [['18:00','14:00','16:00','21:00'],[2,3,1]],
   [['14:00','16:00','18:00','23:00'],[1,2,3]],
   [[null,'16:00',null,'14:00'],[4,2,4]]]){
  await openPlan(panel,'weekly',{days:[6,5],starts})
  a.match($('plan').textContent,/Fri, Sat/)
  for(const [i,time] of starts.entries()){
   const name='Start '+(i+1)
   if(time)a.ok($('plan').textContent.includes(name+' at '+time))
   else a.ok(!$('plan').textContent.includes(name))
  }
  a.deepEqual($('starts').children.map(row=>Number(/Draft start (\d)/.exec(row.textContent)?.[1])),numbers)
  a.ok(!$('consent').checked&&$('now').disabled)
 }
 a.equal(calls(),0)
})
test('Rain check distinguishes cyclic units and the saved first date from the next start',async()=>{
 const panel=rainPanel(),{$,calls}=panel
 for(const [every,unit,display] of [[3,'days','3 days'],[3,'hours','3 hours'],[1,'days','1 day'],[1,'hours','1 hour']]){
  await openPlan(panel,'cyclic',{first:'2025-12-30',at:'07:30',every,unit})
  a.ok($('plan').textContent.includes('Every '+display+' · First start 2025-12-30 at 07:30'))
  a.match($('zone').textContent,/Next start 2026-01-/)
  a.doesNotMatch($('starts').textContent,/Draft start/)
 }
 a.equal(calls(),0)
})
test('Rain check distinguishes advice for one start from a wider Rain Off pause',()=>{
 const {$}=rainPanel()
 a.match($('logic').textContent,/one start.*Rain Off.*several starts/)
})
test('a small backward step cannot restore a passed start in Rain check',async()=>{
 const {$,wake,reply,setNow,refresh,calls}=rainPanel()
 $('consent').checked=true
 $('consent').onchange()
 $('later').onclick()
 const start=Date.UTC(2026,0,2,7,30)
 setNow(start-1800000)
 const pending=wake()
 reply()
 await pending
 a.equal($('source').textContent,'Open-Meteo')
 setNow(start+500)
 refresh()
 a.match($('zone').textContent,/2026-01-03/)
 a.equal($('source').textContent,'Open-Meteo')
 setNow(start-900,1500)
 refresh()
 a.equal($('source').textContent,'Review')
 a.ok($('export').hidden)
 setNow(start+2500)
 refresh()
 a.equal($('source').textContent,'Review')
 a.equal(calls(),1)
})
test('a weather check stays bound to the full draft even if the next UTC instant matches',()=>{
 const {Window,draft}=rainPanel()
 const job=Window.start({draft,area:'52.5, 13.4',consent:true,later:true,now:at})
 a.equal(Window.permitted(job,structuredClone(draft),job.at),true)
 for(const patch of [{minutes:20},{zone:'Etc/UTC'},
   {plan:{...draft.plan,days:[5]}},{plan:{...draft.plan,starts:[null,'07:30',null,null]}},
   {rain:{...draft.rain,chance:90}},{rain:{...draft.rain,minimum:5}},
   {mode:'cyclic',plan:{first:'2026-01-02',at:'07:30',every:30,unit:'days'}}]){
  const changed={...draft,...patch}
  a.equal(Window.slots(changed,job.at)[0].utc,job.slot)
  a.equal(Window.permitted(job,changed,job.at),false)
 }
 draft.plan.starts[1]='18:00'
 a.equal(Window.permitted(job,draft,job.at),false)
 a.doesNotMatch(JSON.stringify(job),/minutes|starts|minimum|chance|weekly/)
})
test('a reply for a changed draft is discarded even if the first start stays the same',async()=>{
 const {$,wake,reply,setNow,draft}=rainPanel()
 $('consent').checked=true
 $('consent').onchange()
 $('later').onclick()
 setNow(Date.UTC(2026,0,2,7))
 const pending=wake()
 draft.plan.starts[1]='18:00'
 reply()
 await pending
 a.ok($('export').hidden&&$('chart').hidden)
 a.equal($('source').textContent,'Review')
})
for(const phase of ['before sending','during the request','on refresh','on download']){
 test('silent rule or threshold changes cancel stale advice '+phase,async()=>{
  for(const field of ['rule','chance','amount']){
   const {$,wake,reply,setNow,calls,refresh}=rainPanel()
   $('consent').checked=true
   $('consent').onchange()
   $('later').onclick()
   setNow(Date.UTC(2026,0,2,7))
   const change=()=>{
    if(field==='rule')$('rule').checked=false
    else $(field).value=field==='chance'?'90':'5'
   }
   if(phase==='before sending')change()
   const pending=wake()
   if(phase==='before sending')a.equal(calls(),0,field)
   else{
    a.equal(calls(),1,field)
    if(phase==='during the request')change()
    reply()
   }
   await pending
   if(phase==='on refresh'||phase==='on download'){
    a.equal($('source').textContent,'Open-Meteo')
    change()
    if(phase==='on refresh')refresh()
    else $('download').onclick()
   }
   a.ok($('export').hidden&&$('chart').hidden,field)
   a.ok(!$('consent').checked&&$('now').disabled&&$('later').disabled,field)
   a.equal($('consent').disabled,field==='rule',field)
   if(field!=='rule')a.match($('logic').textContent,field==='chance'?/90%/:/5 mm/)
  }
 })
}
test('consent cannot roll into the next occurrence or outlive the displayed check time',()=>{
 const start=Date.UTC(2026,0,2,7,30),alarm=start-h/2
 for(const action of ['now','later','refresh','consent','area']){
  const {$,setNow,calls,alarms,refresh}=rainPanel(alarm-1000)
  const consent=()=>{$('consent').checked=true;$('consent').onchange()}
  if(action!=='consent')consent()
  if(action==='area')$('area').value='37.8, -122.4'
  else setNow(action==='refresh'?alarm:start+1000)
  if(action==='refresh')refresh()
  else if(action==='consent')consent()
  else $(action==='area'?'now':action).onclick()
  a.equal(calls(),0,action)
  a.deepEqual(alarms,[],action)
  a.equal($('consent').checked,false,action)
  a.ok($('now').disabled&&$('later').disabled,action)
  if(!['area','refresh'].includes(action))a.match($('zone').textContent,/2026-01-03/)
  consent()
  a.equal($('now').disabled,false,action)
  a.equal($('later').disabled,action==='refresh',action)
 }
})
test('a pending draft blocks consent and weather actions until the selected file opens',async()=>{
 const {$,open,calls}=rainPanel()
 a.equal($('consent').disabled,false)
 $('consent').checked=true
 $('consent').onchange()
 for(const id of ['now','later'])a.equal($(id).disabled,false,id)
 const finish=open(12)
 for(const id of ['consent','now','later'])a.equal($(id).disabled,true,id)
 $('consent').checked=true
 $('consent').onchange()
 a.equal($('consent').checked,false)
 for(const id of ['now','later']){
  a.equal($(id).disabled,true,id)
  $(id).onclick()
 }
 await finish()
 a.match($('plan').textContent,/Opened draft .*12 min/)
 a.equal($('rule').checked,false)
 a.equal($('consent').disabled,true)
 a.equal(calls(),0)
})
test('a superseded draft cannot override another selection, a setting change or page exit',async()=>{
 for(const why of ['new file','revision','exit']){
  const {$,open,events,calls}=rainPanel()
  const finish=open(12)
  if(why==='new file')await open(15)()
  if(why==='revision'){$('chance').value='90';$('chance').onchange()}
  if(why==='exit'){events.pagehide();events.pageshow({persisted:true})}
  await finish()
  a.match($('plan').textContent,why==='new file'?/Opened draft .*15 min/:/Original .*10 min/,why)
  a.equal(calls(),0)
 }
})

test('an exact local end stays put while Rain check waits and never authorizes a download',async()=>{
 const date='2027-04-17T',start=Date.UTC(2027,3,17,7,30)
 const panel=rainPanel(start-90*60000),{$,setNow,refresh,calls}=panel
 await openPlan(panel,'weekly',{...panel.draft.plan,starts:['07:30','10:00',null,null]})
 $('pauseHours').value='until'
 $('pauseCheck').open=true
 $('pauseCheck').ontoggle()
 const end=$('pauseUntil')
 a.equal($('pauseExact').hidden,false)
 a.match($('pauseZone').textContent,/UTC/)
 a.match($('pauseNote').textContent,/72 hours/)
 end.value=date+'08:00'
 end.oninput()
 a.equal($('pauseSummary').textContent,'1 start · 10 min')
 a.match($('pauseNext').textContent,/10:00/)
 a.ok($('pauseDays').textContent.includes('07:30'))
 a.match($('pauseWhen').textContent,/07:30/)
 setNow(start-1000)
 refresh()
 a.match($('pauseWindow').textContent,/08:00/)
 a.match($('pauseNext').textContent,/10:00/)
 for(const [value,reason] of [['07:35',/before the last/],['10:00',/minute/],['',/72 hours/]]){
   end.value=value?date+value:''
   end.oninput()
   a.equal($('pauseSummary').textContent,'Review the timing')
   a.match($('pauseNote').textContent,reason)
   for(const key of ['pauseNext','pauseTiming','pauseWhen'])a.equal($(key).textContent,'')
 }
 end.value=date+'08:00'
 end.onchange()
 setNow(start+30*60000)
 refresh()
 a.equal(end.value,date+'08:00')
 a.match($('pauseNote').textContent,/72 hours/)
 for(const key of ['pauseNext','pauseRain','pauseDays','pauseWindow'])a.equal($(key).textContent,'')
 $('pauseHours').value='6'
 $('pauseHours').onchange()
 a.equal($('pauseExact').hidden,true)
 a.match($('pauseDays').textContent,/10:00/)
 a.equal(calls(),0)
})
