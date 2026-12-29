'use strict'
const test=require('node:test')
const {Script}=require('node:vm')
const a=require('node:assert/strict')
const {encode,decode}=require('./draft')
const Plan=require('./planner')
const Rain=require('./rain')
const now=Date.UTC(2026,11,18,7)
const weekly={version:1,mode:'weekly',zone:'Europe/Athens',minutes:18,
  plan:{days:[6,0,2],starts:[null,'19:16','08:15',null]},
  rain:{enabled:false,chance:60,minimum:2}}
const cyclic={...weekly,mode:'cyclic',zone:'America/New_York',minutes:59,
  plan:{first:'2028-02-29',at:'23:35',every:1,unit:'hours'},
  rain:{enabled:true,chance:90,minimum:5}}
const read=text=>decode(text,Plan,now)
function reject(value){
  a.throws(()=>encode(value,Plan,now))
  a.throws(()=>read(JSON.stringify(value)))
}
test('both modes preserve exact settings and start positions without adding runtime state',()=>{
  for(const draft of [weekly,cyclic,{...weekly,minutes:180},
    {...cyclic,minutes:1,plan:{...cyclic.plan,unit:'days',every:30}}]){
    const expected=structuredClone(draft)
    const text=encode(draft,Plan,now)
    a.equal(typeof text,'string')
    a.deepEqual(JSON.parse(text),expected)
    a.deepEqual(read(JSON.stringify(expected,null,2)),expected)
    const copy=read(text)
    a.deepEqual(copy,expected)
    a.notEqual(copy.plan,draft.plan)
    a.deepEqual(draft,expected)
  }
})
test('reject unknown, missing and mixed fields, including device and command data',()=>{
  for(const patch of [{version:2},{version:'1'},{mode:'manual'},{mode:'cyclic'},{plan:cyclic.plan},
    {device:'sample'},{action:'start'},{now},{plan:{...weekly.plan,first:'2027-01-01'}},
    {plan:{...weekly.plan,count:2}},{rain:{...weekly.rain,location:'sample'}},
    {plan:{days:[0]}},{rain:{enabled:false}},{rain:null},{zone:null}])reject({...weekly,...patch})
  reject({...cyclic,plan:{...cyclic.plan,days:[1]}})
  for(const patch of [{enabled:0},{enabled:'true'},{chance:70},{chance:'60'},{minimum:4},{minimum:'2'}])
    reject({...weekly,rain:{...weekly.rain,...patch}})
})
test('the planner validates ranges, dates, clocks and conflicts in both directions',()=>{
  for(const patch of [{minutes:0},{minutes:181},{minutes:1.5},{minutes:'1'},{zone:'Bad/Zone'}])
    reject({...weekly,...patch})
  for(const patch of [{days:[]},{days:[7]},{days:[1,1]},{days:['1']},{starts:['07:00']},
    {starts:Array(4).fill(null)},{starts:['24:00',null,null,null]},{starts:['23:59','00:05',null,null]}])
    reject({...weekly,plan:{...weekly.plan,...patch}})
  for(const patch of [{first:'2027-02-29'},{at:'8:00'},{every:0},{every:25},{every:'1'},
    {every:31,unit:'days'},{unit:'weeks'}])reject({...cyclic,plan:{...cyclic.plan,...patch}})
  for(const minutes of [60,61])reject({...cyclic,minutes})
  a.throws(()=>encode(weekly,Plan,NaN))
  a.throws(()=>decode(JSON.stringify(cyclic),Plan,NaN))
})
test('no implicit JSON coercion, hidden fields, sparse arrays or accessor evaluation',()=>{
  let called=false
  for(const value of [Object.assign(Object.create({device:'sample'}),weekly),
    Object.defineProperty({...weekly},'extra',{value:1}),{...weekly,[Symbol()]:1},
    {...weekly,get plan(){called=true;return weekly.plan}},
    {...weekly,plan:{...weekly.plan,days:Array(1)}},
    {...weekly,plan:{...weekly.plan,starts:[,'08:00',null,null]}},
    {...weekly,plan:{...weekly.plan,days:Object.assign([1],{extra:true})}}])
    a.throws(()=>encode(value,Plan,now))
  a.equal(called,false)
})
test('reject malformed, oversized, repeated or extraneous JSON keys',()=>{
  const text=JSON.stringify(weekly)
  for(const invalid of [null,{},'','null','[]','{',text+text,' '.repeat(2048)+text,
    text.replace('{','{"__proto__":{},'),text.replace('{','{"version":2,'),
    text.replace('"enabled":','"enab\\u006ced":true,"enabled":')])a.throws(()=>read(invalid))
})

// Exercise the same panel entry point as the editor, without a browser or real timers.
const noon=Date.UTC(2027,0,1,12)
// Compile the editor once. Each preview still gets a fresh JS context, form,
// mock clock and file reader, including when two imports overlap.
const panelSource=['common','../homebridge-ui/rain/draft','draft-ui','pause-ui','weekly-ui'].map(name=>
  require('node:fs').readFileSync(require.resolve('./'+name),'utf8')).join('\n')
const previewScript=new Script(panelSource+'\nweekly({source:"editor"})',{filename:'draft-preview.js'})

function preview(withTimers=true){
  const fields=new Map()
  class Field{
    value='';checked=false;disabled=false;style={};options=[];children=[]
    after(child){fields.set(child.id,child)}
    append(child){this.children.push(child);this.options.push(child)}
    replaceChildren(){this.children=[]}
    setAttribute(key,value){this[key]=value}
    set textContent(text){this.innerHTML=text}
    get textContent(){return this.innerHTML}
    click(){if(!this.disabled)this.onclick()}
    querySelector(key){return $(key)}
    querySelectorAll(){return fields.values()}
    insertAdjacentHTML(){}
  }
  function $(id){
    if(!fields.has(id))fields.set(id,Object.assign(new Field(),{id}))
    return fields.get(id)
  }
  for(const [id,value] of Object.entries({planZone:'UTC',planMinutes:'1',planScenario:'good',
    startIn:'0',anchor:'',cycleDuration:'',cycleRepeats:'',startAtEnabled:'',interval:'3',unit:'days',
    cycleTime:'07:00',planTime:'07:00',time2:'11:30',chance:'60%',amount:'2 mm',sky:'mixed'}))$(id).value=value
  $('enable0').checked=true
  $('enable1')
  $('enable2')
  $('rainOpt')
  let running=false,at=noon,elapsed=0
  const alarms=new Map(),visibility=new Set(),pages=new Set()
  const document={createElement:()=>new Field()}
  const timers={
    setTimeout(fn,delay){alarms.set(fn,at+delay);return fn},
    clearTimeout(fn){alarms.delete(fn)}
  }
  if(withTimers){
    document.addEventListener=(name,fn)=>{if(name==='visibilitychange')visibility.add(fn)}
    document.removeEventListener=(name,fn)=>{if(name==='visibilitychange')visibility.delete(fn)}
    document.defaultView={
      addEventListener(name,fn){if(name==='pageshow')pages.add(fn)},
      removeEventListener(name,fn){if(name==='pageshow')pages.delete(fn)}
    }
  }
  const panel=previewScript.runInNewContext({
    Plan,Rain,duration:60,renderTimer:0,performance:{now:()=>elapsed},
    Date:class extends Date{static now(){return at}},
    nodes:{getElementById:$},document,...(withTimers?timers:{}),
    Option:class{constructor(label,value){this.value=value}},showStep(){},clearTimer(){},
    setInterval(){running=true;return 1},clearInterval(){running=false}
  })
  return {$,running:()=>running,load:value=>panel.load(JSON.stringify(value)),current:()=>JSON.parse(panel.encode()),encode:panel.encode,
    pending:()=>panel.pending(),
    setNow:value=>{at=value},
    setElapsed:value=>{elapsed=value},
    advance(value){
      elapsed+=value-at
      at=value
      for(const [fn,due] of [...alarms])if(due<=at&&alarms.delete(fn))fn()
    },
    visible(show){document.hidden=!show;for(const fn of [...visibility])fn()},
    pageshow(){for(const fn of [...pages])fn()},
    watchers(){a.equal(pages.size,visibility.size);return [alarms.size,visibility.size]},
    openDraft(file){
      const input=$('draftFile')
      input.files=[file]
      return input.onchange({currentTarget:input})
    },
    openForecast(file){
      const input=$('forecastFile')
      input.files=[file]
      return input.onchange({currentTarget:input})
    },
    set(id,value){$(id)[typeof value==='boolean'?'checked':'value']=value;$(id).oninput()}}
}
const estimateText='Garden Weekly estimate | Mon Wed Fri | Start 4 | 06:37 | 24 min'
test('two previews keep independent drafts and pending imports under a shared script',async()=>{
  const left=preview(),right=preview()
  left.load(weekly)
  right.load(cyclic)
  const before=right.encode()
  const text=JSON.stringify({...weekly,minutes:25})
  let finish
  const importing=left.openDraft({size:text.length,text:()=>new Promise(resolve=>{finish=resolve})})
  a.equal(left.pending(),true)
  a.equal(right.pending(),false)
  right.advance(noon+60000)
  a.equal(right.encode(),before)
  finish(text)
  await importing
  a.equal(left.pending(),false)
  a.equal(left.current().minutes,25)
  a.equal(right.encode(),before)
  a.equal(right.current().mode,'cyclic')
})
test('Store requires the preview to match the current Weekly or Cyclic form',()=>{
  const editor=require('../homebridge-ui/public/editor')
  for(const mode of ['weekly','cyclic']){
    const view=preview(),{$}=view
    reviewing(view)
    $('useEstimate').click()
    if(mode==='cyclic')$('cyclicMode').click()
    const store=()=>editor.stageDraft([{platform:'GalconGarden'}],'store',view)[0].programDraft
    const before=store()
    const field=mode==='weekly'?'time4':'cycleTime'
    $(field).value='13:40'
    a.throws(store,/preview-changed/)
    $('recalculate').click()
    a.notEqual(store(),before)
    a.match(store(),/13:40/)
    view.set('planZone','Europe/Paris')
    a.match(store(),/Europe\/Paris/)
    $('rainOpt').checked=true
    a.throws(store,/preview-changed/)
  }
})
test('a passive repaint cannot approve the changed controls or their silent reversal',()=>{
  for(const mode of ['weekly','cyclic']){
    const view=preview(),{$}=view
    view.load({...weekly,zone:'UTC',mode,plan:mode==='weekly'?
      {days:[5],starts:['12:05',null,null,null]}:
      {first:'2027-01-01',at:'12:05',every:3,unit:'days'}})
    const field=mode==='weekly'?'planTime':'cycleTime'
    const before=view.encode()
    $(field).value='13:40'
    view.advance(noon+45*60000)
    a.match($('occurrences').innerHTML,/13:40/)
    a.throws(view.encode,/preview-changed/)
    $(field).value='12:05'
    a.throws(view.encode,/preview-changed/)
    $('recalculate').click()
    a.equal(view.encode(),before)
  }
})
for(const [mode,field,value,minutes,clock,finish] of [
  ['Weekly','planMinutes','37',37,'37:00','07:37'],
  ['Cyclic','cycleDuration','01:37',97,'1:37:00','08:37']
])test(mode+' refreshes a silently restored sample countdown without approving Store',()=>{
  const editor=require('../homebridge-ui/public/editor')
  for(const action of ['advance','visible','pageshow']){
    const view=preview(),{$}=view
    if(mode==='Cyclic')$('cyclicMode').click()
    const store=()=>JSON.parse(editor.stageDraft([{platform:'GalconGarden'}],'store',view)[0].programDraft)
    a.equal(store().minutes,1)
    a.equal($('exampleClock').textContent,'01:00')
    $(field).value=value
    if(action==='advance')view.advance(noon+60000)
    else view[action](true)
    a.ok($('occurrences').innerHTML.includes('07:00 – '+finish),action)
    a.equal($('clockCaption').textContent,'Sample countdown')
    a.equal($('exampleClock').textContent,clock,action)
    a.equal($('lcd').textContent,clock)
    a.equal(view.running(),false)
    a.throws(store,/preview-changed/)
    $('recalculate').click()
    a.equal(store().minutes,minutes)
  }
})
test('a silently restored duration leaves a finished sample countdown alone',()=>{
  const view=preview(),{$}=view
  $('examplePlay').click()
  $('exampleJump').click()
  a.equal($('clockCaption').textContent,'Finished · sample')
  $('planMinutes').value='37'
  view.pageshow()
  a.match($('occurrences').innerHTML,/07:00 – 07:37/)
  a.equal($('clockCaption').textContent,'Finished · sample')
  a.equal($('exampleClock').textContent,'00:00')
  a.equal(view.running(),false)
  a.throws(view.encode,/preview-changed/)
})
test('Try run cannot start a sample countdown with a silently cleared duration',()=>{
  const view=preview(),{$}=view
  $('cyclicMode').click()
  a.equal($('examplePlay').disabled,false)
  $('cycleDuration').value=''
  $('examplePlay').click()
  a.equal(view.running(),false)
  a.notEqual($('clockCaption').textContent,'Finished · sample')
  a.throws(view.encode,/minutes/)
})
test('a Weekly estimate rolls forward while open and when the browser resumes',()=>{
  for(const action of ['advance','visible','pageshow']){
    const view=preview(),{$}=view
    view.set('estimateText','Garden Weekly estimate | Fri | Start 4 | 12:05 | 24 min')
    $('reviewEstimate').click()
    view.set('confirmEstimate',true)
    $('useEstimate').click()
    const original=view.encode()
    const first=$('.draftLine').children[0]
    view.advance(noon+60000)
    a.equal($('.draftLine').children[0],first)
    a.match($('occurrences').textContent,/Fri,? 1 Jan/)
    const later=noon+5*60000
    if(action==='advance')view.advance(later)
    else{view.setNow(later);view[action](true)}
    a.doesNotMatch($('occurrences').textContent,/Fri,? 1 Jan/)
    a.match($('occurrences').textContent,/Fri,? 8 Jan/)
    a.equal(view.encode(),original)
    a.deepEqual(view.watchers(),[1,1])
    $('weekPane').isConnected=false
    view.advance(later+60000)
    a.deepEqual(view.watchers(),[0,0])
  }
})
test('days-only review clears forecast advice and withholds an ambiguous following start',async()=>{
  const view=preview(),{$}=view
  const now=Date.UTC(2027,2,13,6,45)
  view.setNow(now)
  view.load({...rainyWeek,zone:'America/New_York',minutes:10,plan:{days:[6,0],starts:['02:15',null,null,null]}})
  await view.openForecast(forecastFile(now))
  const before=view.encode()
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  $('pauseCheck').ontoggle()
  a.match($('pauseRain').textContent,/Forecast file/)
  $('pauseHours').value='days'
  $('pauseHours').onchange()
  a.equal($('pauseRain').textContent,'')
  a.match($('pauseNext').textContent,/draft.*2027-03-13.*02:15.*America\/New_York/i)
  a.doesNotMatch($('pauseNext').textContent,/2027-03-14|after the pause/)
  a.equal(view.encode(),before)
  $('planTime').value='05:00'
  view.pageshow()
  a.equal($('pauseNext').textContent,'')
  a.match($('pauseNote').textContent,/Refresh/)
})
test('a later missing hour cannot be described as a confirmed following start',()=>{
  const view=preview(),{$}=view
  view.setNow(Date.UTC(2027,2,13,12))
  view.load({...weekly,zone:'America/New_York',plan:{days:[0],starts:['02:15',null,null,null]}})
  $('pauseHours').value='6'
  $('pauseCheck').open=true
  $('pauseCheck').ontoggle()
  a.equal($('pauseSummary').textContent,'0 starts · 0 min')
  a.match($('pauseNext').textContent,/Review.*02:15.*missing/i)
  a.doesNotMatch($('pauseNext').textContent,/First start/)
})
test('a wet pause still needs review when a clock change affects the first following run',async()=>{
  const {advice}=require('../tools/advice.cjs')
  for(const [day,utc,start,warning] of [
    ['2027-03-13','06:45','02:15','missing local time'],
    ['2027-11-06','04:45','01:15','repeated local time'],
    ['2027-03-13','06:45','01:55','clock change during this run']
  ])for(const mode of ['weekly','cyclic']){
    const view=preview(),{$}=view,now=Date.parse(day+'T'+utc+'Z')
    const plan=mode==='weekly'?{days:[6,0],starts:[start,null,null,null]}:
      {first:day,at:start,every:1,unit:'days'}
    const draft={...rainyWeek,mode,zone:'America/New_York',minutes:10,plan}
    const file=forecastFile(now),forecast=Rain.decodeForecast(await file.text(),now)
    view.setNow(now)
    view.load(draft)
    $('pauseHours').value='6'
    $('pauseCheck').open=true
    $('pauseCheck').ontoggle()
    await view.openForecast(file)
    const compare=()=>advice({draft:view.encode(),now,pauseHours:6,consent:true,...forecast})
    a.equal(compare().reason,'clock')
    a.match($('pauseSummary').textContent,/Review/)
    a.match($('pauseNote').textContent,/clock change.*next run/i)
    a.equal($('pauseRain').textContent,'Forecast file')
    a.equal($('pauseTiming').textContent,'')
    a.ok($('pauseNext').textContent.includes(warning))
    a.equal($('pauseDays').children[0].children[1].children[0].textContent,start+' · Threshold met')
    view.set('planZone','America/Panama')
    a.equal(compare().decision,'preview')
    a.equal($('pauseSummary').textContent,'1 start · 10 min')
    a.match($('pauseTiming').textContent,/received in time/)
    a.match($('pauseNext').textContent,/First start after/)
  }
})
test('pause coverage tracks the draft clock without persisting a pause or touching a forecast',()=>{
  const view=preview(),{$}=view
  view.load({...weekly,zone:'UTC',minutes:10,plan:{days:[5],starts:['13:00','16:00','19:00',null]}})
  const before=view.encode()
  $('pauseHours').value='6'
  $('pauseCheck').open=true
  $('pauseCheck').ontoggle()
  a.match($('pauseSummary').textContent,/2 starts · 20 min/)
  a.match($('pauseNext').textContent,/19:00/)
  a.equal($('pauseDays').children.length,1)
  a.deepEqual(view.watchers(),[1,1])
  view.advance(noon+3600000)
  a.match($('pauseSummary').textContent,/Review/)
  a.equal($('pauseDays').children.length,0)
  view.advance(noon+3600000+10*60000)
  a.match($('pauseSummary').textContent,/2 starts · 20 min/)
  a.equal(view.encode(),before)
  view.set('enable0',false)
  view.set('enable1',false)
  view.set('enable2',false)
  a.match($('pauseSummary').textContent,/Review/)
  a.equal($('pauseNext').textContent,'')
  $('pauseCheck').open=false
  $('pauseCheck').ontoggle()
  a.deepEqual(view.watchers(),[0,0])
})
const estimate=(text,zone='UTC')=>require('./draft').estimate(text,zone,Plan,now)
test('the standalone reader result makes a location-free draft with the chosen zone and original position',()=>{
  const {execFileSync}=require('node:child_process')
  const sample=execFileSync(process.env.PYTHON||'python3',['-ISB','-c',[
    'import sys','sys.path.insert(0,"test")',
    'from test_weekly_import import WeeklyImport',
    'case=WeeklyImport(); case.setUp()',
    'try: print(case.check())','finally: case.doCleanups()'
  ].join('\n')],{cwd:require('node:path').join(__dirname,'..'),encoding:'utf8'}).trim()
  a.equal(sample,estimateText)
  a.deepEqual(read(estimate(sample,'Europe/Amsterdam')),{version:1,zone:'Europe/Amsterdam',mode:'weekly',minutes:24,
    plan:{days:[1,3,5],starts:[null,null,null,'06:37']},rain:{enabled:false,chance:60,minimum:2}})
  const names=['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
  for(let slot=1;slot<=4;slot++){
    const dayText=names.slice(0,slot+3).join(' ')
    const sample=read(estimate('Garden Weekly estimate | '+dayText+' | Start '+slot+' | 00:00 | 59 min'))
    a.deepEqual(sample.plan.days,Array.from({length:slot+3},(_,i)=>i))
    a.deepEqual(sample.plan.starts,Array.from({length:4},(_,i)=>i===slot-1?'00:00':null))
  }
})
test('an estimate cannot carry extra fields, a zone, a cycle, hidden text or an ambiguous time',()=>{
  for(const text of ['',null,weekly,JSON.stringify(weekly),estimateText+'\n'+estimateText,
    estimateText+' | UTC',estimateText+' | enableControl',estimateText.replace('Weekly','Cyclic'),
    ...['','Tue Tue','Fri Mon','Sun Mon Fr','Sunday'].map(days=>estimateText.replace('Mon Wed Fri',days)),
    ...['0','5','12'].map(row=>estimateText.replace('Start 4','Start '+row)),
    ...['24:00','10:60','6:30','12:34:00'].map(at=>estimateText.replace('06:37',at)),
    ...['00','0','01','60','-1','120','1e2'].map(minutes=>estimateText.replace('24 min',minutes+' min'))])
    a.throws(()=>estimate(text))
  a.throws(()=>estimate(estimateText,'Unknown/Place'))
})
function reviewing(panel){
  const {$,set}=panel
  set('estimateText',estimateText)
  $('reviewEstimate').click()
  a.equal($('estimateReview').hidden,false)
  a.equal($('useEstimate').disabled,true)
  set('confirmEstimate',true)
  a.equal($('useEstimate').disabled,false)
}
test('a remote garden can use a different local zone from the browser',()=>{
  const panel=preview(),{$,set,current}=panel
  const zones=Array.from($('planZone').options,opt=>opt.value)
  a.ok(zones.includes('Pacific/Chatham'))
  a.equal(new Set(zones).size,zones.length)
  set('planZone','Pacific/Chatham')
  reviewing(panel)
  $('useEstimate').click()
  a.equal(current().zone,'Pacific/Chatham')
  a.equal(current().plan.starts[3],'06:37')
})
test('review alone keeps existing settings, import replaces preview and invalidates an outstanding forecast',async()=>{
  const panel=preview(),{$,current,load,openForecast}=panel
  load(cyclic)
  let finish
  const slow=new Promise(resolve=>{finish=resolve})
  const pending=openForecast({size:123,text:()=>slow})
  reviewing(panel)
  a.deepEqual(current(),cyclic)
  a.match($('estimateWhen').textContent,/America\/New_York/)
  $('useEstimate').click()
  finish('invalid')
  await pending
  a.deepEqual(current(),read(estimate(estimateText,cyclic.zone)))
  a.equal($('forecastMessage').textContent,'')
  a.equal($('rainOpt').checked,false)
  a.equal($('estimateText').value,'')
  a.equal($('confirmEstimate').checked,false)
  a.equal($('estimateReview').hidden,true)
})
test('edits invalidate the estimate review, even if a browser changes values silently',()=>{
  for(const [id,value] of [['planZone','America/New_York'],['estimateText',estimateText.replace('24 min','25 min')],
    ['planMinutes','5'],['confirmEstimate',false],['estimateText','bad']]){
    const panel=preview(),{$,current}=panel
    reviewing(panel)
    $(id)[typeof value==='boolean'?'checked':'value']=value
    const before=[$('planZone').value,$('planMinutes').value,$('planTime').value]
    $('useEstimate').click()
    a.deepEqual([$('planZone').value,$('planMinutes').value,$('planTime').value],before)
    if(id==='planZone'||id==='planMinutes')a.throws(current,/preview-changed/)
    else a.equal(current().plan.starts[0],'07:00')
    a.equal($('confirmEstimate').checked,false)
  }
  const panel=preview(),{$,current,load}=panel
  reviewing(panel)
  load(cyclic)
  a.equal($('estimateReview').hidden,true)
  a.deepEqual(current(),cyclic)
})
test('tab switches retain local edits and show the actual next cyclic times',()=>{
  const {$,set,current}=preview()
  $('cyclicMode').click()
  set('anchor','2026-12-30')
  set('cycleTime','03:00')
  set('unit','hours')
  set('interval','5')
  a.deepEqual($('.draftLine').children.map(mark=>mark.title),['15:00','20:00','01:00'])
  $('weeklyMode').click()
  set('planMinutes','25')
  a.equal(current().mode,'weekly')
  $('cyclicMode').click()
  a.equal(current().minutes,1)
  a.deepEqual(current().plan,{first:'2026-12-30',at:'03:00',every:5,unit:'hours'})
})
test('first cyclic view takes today and the weekly duration once, even after midnight',()=>{
  const {$,set,current,setNow,load}=preview()
  set('planMinutes','15')
  setNow(Date.UTC(2027,0,2,1))
  $('cyclicMode').click()
  a.equal(current().plan.first,'2027-01-02')
  a.equal($('startIn').value,'0')
  a.equal(current().minutes,15)
  set('unit','hours')
  set('interval','3')
  const initial=current()
  $('weeklyMode').click()
  set('planMinutes','180')
  setNow(Date.UTC(2027,0,3,1))
  $('cyclicMode').click()
  a.deepEqual(current(),initial)
  a.equal($('startIn').value,'calendar')
  load({...weekly,zone:'UTC',minutes:8})
  setNow(Date.UTC(2027,0,4,1))
  $('cyclicMode').click()
  a.equal(current().plan.first,'2027-01-04')
  a.equal(current().minutes,8)
})
test('a resumed cycle keeps its first day, updates Start in and drops past starts without a forecast',()=>{
  const {$,set,setNow,visible,pageshow,encode,running,watchers}=preview()
  setNow(Date.UTC(2027,0,1,23,58))
  $('cyclicMode').click()
  set('startIn','1')
  set('cycleTime','00:00')
  set('cycleDuration','00:30')
  const stored=encode()
  // The en-GB weekday separator differs across the supported ICU versions.
  a.match($('occurrences').textContent,/Sat,? 2 Jan/)
  $('examplePlay').click()
  $('exampleJump').click()
  visible(false)
  setNow(Date.UTC(2027,0,2,0,5))
  visible(true)
  a.equal($('startIn').value,'0')
  a.doesNotMatch($('occurrences').textContent,/Sat,? 2 Jan/)
  a.match($('occurrences').textContent,/Tue,? 5 Jan/)
  a.equal(running(),true)
  a.equal($('exampleClock').textContent,'20:00')
  $('examplePlay').click()
  setNow(Date.UTC(2027,0,3,0,5))
  pageshow()
  a.equal($('startIn').value,'calendar')
  a.equal($('clockCaption').textContent,'Stopped · sample')
  a.equal(encode(),stored)
  a.deepEqual(watchers(),[1,1])
  $('weeklyMode').click()
  // Replacing the cycle keeps one shared clock for the Weekly preview.
  a.deepEqual(watchers(),[1,1])
})
test('cyclic clock refreshes at local midnight and the next start, leaves unchanged cards alone and detaches',()=>{
  const {$,set,setNow,advance,current,watchers,load}=preview()
  setNow(Date.UTC(2027,0,1,18,13))
  load({...weekly,zone:'Asia/Kathmandu'})
  $('cyclicMode').click()
  set('startIn','1')
  set('cycleTime','00:03')
  const original=$('.draftLine').children[0]
  advance(Date.UTC(2027,0,1,18,14))
  a.equal($('.draftLine').children[0],original)
  advance(Date.UTC(2027,0,1,18,15))
  a.equal($('startIn').value,'0')
  a.equal(current().plan.first,'2027-01-02')
  a.match($('occurrences').textContent,/Sat,? 2 Jan/)
  advance(Date.UTC(2027,0,1,18,18))
  a.doesNotMatch($('occurrences').textContent,/Sat,? 2 Jan/)
  $('cyclePane').isConnected=false
  advance(Date.UTC(2027,0,1,18,19))
  a.deepEqual(watchers(),[0,0])
})
test('Start in is a 0–6 day shortcut and stored plans keep their calendar date',()=>{
  const {$,set,current,load,setNow}=preview()
  $('cyclicMode').click()
  a.equal($('startIn').value,'0')
  set('startIn','6')
  a.equal(current().plan.first,'2027-01-07')
  const stored=current()
  setNow(noon+86400000)
  load(stored)
  a.equal($('startIn').value,'5')
  a.deepEqual(current(),stored)
  set('planZone','Pacific/Kiritimati')
  a.equal($('startIn').value,'4')
  a.equal(current().plan.first,stored.plan.first)
  set('startIn','0')
  a.equal(current().plan.first,'2027-01-03')
  set('anchor','2026-12-31')
  a.equal($('startIn').value,'calendar')
  a.equal(current().plan.first,'2026-12-31')
  set('startIn','7')
  a.throws(current,/anchor/)
  a.equal($('examplePlay').disabled,true)
})
test('a disabled repeat or start time cannot generate times, advice or a storable draft',()=>{
  const {$,set,current,load,running}=preview()
  $('cyclicMode').click()
  for(const id of ['cycleRepeats','startAtEnabled']){
    $('examplePlay').click()
    a.equal(running(),true)
    set(id,false)
    a.equal(running(),false)
    a.equal($('examplePlay').disabled,true)
    a.match($('occurrences').textContent,/off/i)
    a.throws(current)
    $('weeklyMode').click()
    a.equal(current().mode,'weekly')
    $('cyclicMode').click()
    a.throws(current)
    load(cyclic)
    a.deepEqual(current(),cyclic)
    a.equal($(id).checked,true)
  }
})
test('cyclic duration and Start at accept 23:59 without extending weekly or manual controls',()=>{
  const {$,set,load,current}=preview()
  set('planMinutes','15')
  $('cyclicMode').click()
  a.equal($('cycleDuration').value,'00:15')
  set('cycleDuration','23:59')
  set('cycleTime','23:59')
  const sample=current()
  a.equal(sample.minutes,1439)
  a.equal(sample.plan.at,'23:59')
  a.match($('occurrences').textContent,/23:58/)
  a.match($('exampleClock').textContent,/23:59:00/)
  $('weeklyMode').click()
  a.equal(current().minutes,15)
  set('planMinutes','20')
  $('cyclicMode').click()
  a.equal(current().minutes,1439)
  set('unit','hours')
  a.throws(current,/overlap/)
  for(const invalid of ['00:00','24:00','12:60','10','3.2','-1:59','12:5','']){
    set('cycleDuration',invalid)
    a.throws(current,/minutes/)
    a.equal($('examplePlay').disabled,true)
  }
  load(sample)
  a.deepEqual(current(),sample)
  a.equal($('cycleDuration').value,'23:59')
  $('weeklyMode').click()
  a.ok(current().minutes>0&&current().minutes<=180)
  reject({...sample,minutes:1440})
  reject({...weekly,minutes:1439})
})
test('an imported hypothetical interval is marked without rewriting the original',()=>{
  const {$,load,current,set}=preview()
  load(cyclic)
  a.match($('cycleNote').textContent,/outside/)
  a.deepEqual(current(),cyclic)
  set('interval','3')
  a.doesNotMatch($('cycleNote').textContent,/outside/)
  set('interval','13')
  a.match($('cycleNote').textContent,/outside/)
})
test('opening a draft clears old times in both modes and uses the imported time zone',()=>{
  const {$,load,current}=preview()
  load(cyclic)
  const imported={...weekly,zone:'Pacific/Kiritimati',minutes:140}
  load(imported)
  $('cyclicMode').click()
  a.deepEqual(current(),{...imported,mode:'cyclic',plan:{first:'2027-01-02',at:'07:00',every:3,unit:'days'}})
  load(cyclic)
  a.deepEqual(current(),cyclic)
  $('weeklyMode').click()
  a.deepEqual(current(),{...cyclic,mode:'weekly',plan:{days:[1,3,5],starts:['07:00',null,null,null]}})
  a.equal($('time2').value,'11:30')
})
test('invalid visible plans block Try run and cancel an active countdown until corrected',()=>{
  const {$,set,current,running}=preview()
  const play=$('examplePlay')
  play.click()
  a.equal(running(),true)
  set('enable1',true)
  set('time2','07:00')
  a.equal(running(),false)
  a.equal(play.disabled,true)
  a.equal($('exampleJump').hidden,true)
  a.throws(current,/overlap/)
  $('cyclicMode').click()
  a.equal(play.disabled,false)
  set('unit','hours')
  set('cycleDuration','03:00')
  a.throws(current,/overlap/)
  a.equal(play.disabled,true)
  play.click()
  a.equal(running(),false)
  set('cycleDuration','02:59')
  play.click()
  a.equal(running(),true)
  $('weeklyMode').click()
  a.equal(running(),false)
  a.equal(play.disabled,true)
  set('enable1',false)
  a.equal(play.disabled,false)
})
test('a weekly reference is local to one panel and independent of edits or draft storage',()=>{
  const {$,set,encode}=preview()
  const table=$('weekDiffTable'),status=$('weekDiffStatus')
  const before=encode()
  a.equal($('clearWeek').disabled,true)
  a.equal(table.hidden,true)
  $('pinWeek').click()
  a.equal(encode(),before)
  a.equal(table.hidden,false)
  a.match(status.textContent,/match/i)
  $('day0').click()
  set('enable1',true)
  set('planMinutes','15')
  a.match(status.textContent,/3 settings differ/)
  const text=table.innerHTML.replace(/<[^>]+>/g,' ')
  a.match(text,/Mon, Wed, Fri\s+Sun, Mon, Wed, Fri/)
  a.match(text,/07:00\s+07:00, 11:30/)
  a.match(text,/1 min\s+15 min/)
  a.match(text,/3 min\s+120 min/)
  const edited=encode()
  a.equal(preview().$('weekDiffTable').hidden,true)
  $('clearWeek').click()
  a.equal(encode(),edited)
  a.equal(table.hidden,true)
  a.equal(table.innerHTML,'')
  a.equal($('clearWeek').disabled,true)
})
test('Weekly review checks actual form values on pin, copy and the start of an import',async()=>{
  const view=preview(),{$,set}=view
  reviewing(view)
  $('useEstimate').click()
  $('planMinutes').value='19'
  $('pinWeek').click()
  set('planMinutes','11')
  $('prepareWeek').click()
  const line=$('weekLine')
  a.match(line.value,/06:37 19 min .*06:37 11 min/)
  let blocked=false
  const event={preventDefault(){blocked=true}}
  line.oncopy(event)
  a.equal(blocked,false)
  $('planMinutes').value='13'
  line.oncopy(event)
  a.equal(blocked,true)
  a.equal(line.value,'')
  set('planMinutes','11')
  $('prepareWeek').click()
  a.ok(line.value)
  const draft=delayedImport(view.openDraft,JSON.stringify(cyclic))
  a.equal(line.value,'')
  $('prepareWeek').click()
  a.equal(line.value,'')
  await draft.finish()
  a.equal($('weekCheck').hidden,true)
})
function pairedWeeks(){
  const reference={...weekly,zone:'UTC',minutes:24,plan:{days:[1,3,5],starts:[null,null,null,'06:37']}}
  const proposed={...reference,minutes:23}
  const text=require('./draft').encodeWeeklyPair(reference,proposed,Plan,noon)
  const view=preview(),input=view.$('weekPairFile')
  const open=file=>{
    input.files=[file]
    return input.onchange({currentTarget:input})
  }
  return {view,open,reference,proposed,text}
}
test('opening both plans restores the original rows and asks for a new review',async()=>{
  const {view,open,reference,proposed,text}=pairedWeeks()
  const {$}=view
  view.load(weekly)
  $('pinWeek').click()
  await open({size:text.length,text:async()=>text})
  a.deepEqual(view.current(),proposed)
  a.equal($('weekProposal').hidden,true)
  a.match($('weekDiffStatus').textContent,/1 setting differs/)
  a.match($('weekDiffTable').innerHTML,/24 min/)
  $('prepareWeek').click()
  a.match($('weekLine').value,/06:37 24 min .*06:37 23 min/)
  // Neither file input can silently treat the other format as a proposal.
  for(const bad of [JSON.stringify(reference),text.replace('UTC','GMT'),'['+text+']']){
    await open({size:bad.length,text:async()=>bad})
    a.match($('weekPairMessage').textContent,/unmodified/)
    a.deepEqual(view.current(),proposed)
    $('prepareWeek').click()
    a.match($('weekLine').value,/06:37 24 min/)
  }
  await view.openDraft({size:text.length,text:async()=>text})
  a.match($('draftMessage').textContent,/Could not open/)
  a.deepEqual(view.current(),proposed)
  view.load(weekly)
  await open(new Blob(['\uFEFF'+text]))
  a.match($('weekPairMessage').textContent,/unmodified/)
  a.equal(view.current().minutes,weekly.minutes)
})
test('a pending comparison cannot override a newly cleared pin, a restored field or a later file',async()=>{
  for(const reason of ['clear','silent','edit-back','mode','forecast','newer','hidden']){
    const {view,open,text}=pairedWeeks(),{$,set}=view
    view.load(weekly)
    $('pinWeek').click()
    const file=delayedImport(open,text)
    a.equal(view.pending(),true)
    if(reason==='clear')$('clearWeek').click()
    if(reason==='silent')$('planMinutes').value='28'
    if(reason==='edit-back'){set('planMinutes','24');set('planMinutes','18')}
    if(reason==='mode'){$('cyclicMode').click();$('weeklyMode').click()}
    if(reason==='forecast')set('rainOpt',true)
    if(reason==='hidden')$('weekPairFile').getRootNode=()=>({host:{inert:true}})
    if(reason==='newer')await view.openDraft({size:99,text:async()=>JSON.stringify(cyclic)})
    await file.finish()
    a.equal(view.pending(),false)
    if(reason==='silent')a.equal($('planMinutes').value,'28')
    else a.equal(view.current().minutes,reason==='newer'?59:18)
    if(reason==='clear')a.equal($('weekDiffTable').hidden,true)
  }
})
test('newer comparisons replace earlier forecast imports in either completion order',async()=>{
  for(const weatherFirst of [false,true])for(const success of [true,false]){
    const {view,open,text,proposed}=pairedWeeks()
    view.load(rainyWeek)
    const forecast=delayedImport(view.openForecast,await forecastFile().text())
    const file=delayedImport(open,text)
    const settle=()=>success?forecast.finish():forecast.fail()
    if(weatherFirst)await settle()
    a.equal(view.pending(),true)
    await file.finish()
    if(!weatherFirst)await settle()
    a.equal(view.pending(),false)
    a.deepEqual(view.current(),proposed)
    a.equal(view.$('weekCredit').hidden,true)
  }
})
test('a newer forecast displaces the comparison even if the plan is otherwise unchanged',async()=>{
  const {view,open,text}=pairedWeeks()
  view.load(rainyWeek)
  const original=view.current()
  const file=delayedImport(open,text)
  await view.openForecast(forecastFile())
  await file.finish()
  a.deepEqual(view.current(),original)
  a.equal(view.$('weekCredit').hidden,false)
  a.match(view.$('weekPairMessage').textContent,/forecast changed/i)
})
test('importing a comparison rechecks clock transitions and the selected zone after the file opens',async()=>{
  const {view,open,reference}=pairedWeeks()
  const from={...reference,zone:'America/New_York',plan:{days:[0],starts:[null,null,null,'02:00']}}
  const saved=Date.UTC(2027,1,15,12)
  view.setNow(saved)
  const text=require('./draft').encodeWeeklyPair(from,{...from,minutes:23},Plan,saved)
  const prior=view.current()
  const file=delayedImport(open,text)
  view.setNow(Date.UTC(2027,1,22,12))
  await file.finish()
  a.deepEqual(view.current(),prior)
  a.match(view.$('weekPairMessage').textContent,/clock changes/)
})
test('Weekly review survives pause coverage ticks and stays guarded after closing coverage',()=>{
  const view=preview(),{$,set}=view
  const when=Date.UTC(2026,11,18,12,0,59,875)
  view.setNow(when)
  reviewing(view)
  $('useEstimate').click()
  $('pauseHours').value='6'
  $('pauseCheck').open=true
  $('pauseCheck').ontoggle()
  $('pinWeek').click()
  set('planMinutes','23')
  $('prepareWeek').click()
  const proposal=$('weekLine').value
  a.ok(proposal)
  view.advance(when+135)
  view.pageshow()
  a.equal($('weekLine').value,proposal)
  $('pauseCheck').open=false
  $('pauseCheck').ontoggle()
  a.equal($('weekLine').value,proposal)
  a.deepEqual(view.watchers(),[1,1])
  $('planMinutes').value='22'
  view.pageshow()
  a.equal($('weekLine').value,'')
  a.deepEqual(view.watchers(),[1,1])
})
test('Weekly review revisits both calendars after resume and shares the preview clock',()=>{
  for(const action of ['pageshow','advance','visible']){
    const view=preview(),{$,set}=view
    view.setNow(Date.UTC(2027,2,7,7,14))
    view.load({...weekly,zone:'America/New_York',minutes:10,
      plan:{days:[0,1,2,3,4,5,6],starts:[null,null,null,'02:15']}})
    $('pinWeek').click()
    set('planMinutes','11')
    $('prepareWeek').click()
    a.ok($('weekLine').value)
    a.deepEqual(view.watchers(),[1,1])
    // Once today's start passes, next Sunday's skipped hour enters the review.
    const later=Date.UTC(2027,2,7,7,15)
    if(action==='advance')view.advance(later)
    else{view.setNow(later);view[action](true)}
    a.equal($('weekLine').value,'')
    a.equal($('weekProposal').hidden,true)
    a.deepEqual(view.watchers(),[1,1])
    $('prepareWeek').click()
    a.match($('weekCheckStatus').textContent,/clock change/i)
    a.equal($('occurrences').innerHTML.match(/>Preview</g)?.length,3)
  }
})
test('weekly comparison counts local changes across drafts regardless of row order or rain policy',()=>{
  const {$,load,set}=preview()
  load(weekly)
  $('pinWeek').click()
  load({...weekly,zone:'UTC',rain:cyclic.rain,plan:{days:[2,6,0],starts:['08:15',null,null,'19:16']}})
  const status=$('weekDiffStatus')
  a.match(status.textContent,/match/i)
  a.match(status.textContent,/time zones differ/i)
  set('planMinutes','19')
  a.match(status.textContent,/1 setting differs.*time zones differ/i)
  $('pinWeek').click()
  a.match(status.textContent,/match/i)
  a.doesNotMatch(status.textContent,/time zones differ/i)
  load(weekly)
  a.match(status.textContent,/1 setting differs/)
})
test('invalid and cyclic previews clear old comparison results without replacing the reference',()=>{
  const {$,set,load}=preview()
  const table=$('weekDiffTable'),status=$('weekDiffStatus')
  $('pinWeek').click()
  set('planMinutes','20')
  set('enable1',true)
  set('time2','07:10')
  a.equal($('pinWeek').disabled,true)
  a.match(status.textContent,/correct/i)
  a.equal(table.hidden,true)
  a.equal(table.innerHTML,'')
  set('enable1',false)
  a.match(status.textContent,/1 setting differs/)
  load(cyclic)
  a.equal($('pinWeek').disabled,true)
  a.equal(table.hidden,true)
  a.equal(table.innerHTML,'')
  a.match(status.textContent,/weekly/i)
  $('weeklyMode').click()
  a.match(table.innerHTML,/1 min<\/td><td>59 min/)
  $('cyclicMode').click()
  $('clearWeek').click()
  $('weeklyMode').click()
  a.equal(table.hidden,true)
})

const cycleSample={...cyclic,zone:'UTC',minutes:20,rain:weekly.rain,
  plan:{first:'2027-01-01',at:'23:15',every:3,unit:'days'}}
const nextCycle={...cycleSample,plan:{...cycleSample.plan,first:'2027-01-02',at:'07:00'}}
test('Cyclic review projects only the three observed day intervals from one fixed date',()=>{
  const {cyclicReview}=require('./draft')
  const dates={3:'2027-01-05',4:'2027-01-06',6:'2027-01-08'}
  for(const every of [3,4,6])for(const other of [3,4,6]){
    const left={...nextCycle,plan:{...nextCycle.plan,every}}
    const right={...nextCycle,plan:{...nextCycle.plan,every:other}}
    if(every===other)a.throws(()=>cyclicReview(left,right,Plan,noon),/single/)
    else a.deepEqual(cyclicReview(left,right,Plan,noon),{
      zone:'UTC',delay:1,first:'2027-01-02',at:'07:00',minutes:20,
      reference:{every,following:dates[every]},preview:{every:other,following:dates[other]}
    })
  }
})
test('Cyclic review rejects extra changes and untested controls without narrowing ordinary drafts',()=>{
  const {cyclicReview}=require('./draft')
  const four={...nextCycle,plan:{...nextCycle.plan,every:4}}
  for(const changed of [
    {...four,zone:'Europe/Paris'}, {...four,rain:cyclic.rain}, {...four,minutes:21},
    ...[{first:'2027-01-03'},{at:'08:00'},{unit:'hours'},{every:5}].map(extra=>({...four,plan:{...four.plan,...extra}}))
  ]){
    a.deepEqual(read(JSON.stringify(changed)),changed)
    a.throws(()=>cyclicReview(nextCycle,changed,Plan,noon),/zone|rain|single|interval/)
    a.throws(()=>cyclicReview(changed,nextCycle,Plan,noon),/zone|rain|single|interval/)
  }
  for(const left of [{...nextCycle,minutes:60},{...nextCycle,rain:cyclic.rain},
      ...[{first:'2027-01-01'},{first:'2027-01-03'},{at:'07:01'},{unit:'hours'}]
        .map(extra=>({...nextCycle,plan:{...nextCycle.plan,...extra}}))]){
    const right={...left,plan:{...left.plan,every:4}}
    a.throws(()=>cyclicReview(left,right,Plan,noon),/length|rain|delay|hour|interval/)
  }
})
test('Cyclic review refuses a skipped or repeated time and a clock change between starts',()=>{
  const {cyclicReview}=require('./draft')
  for(const [first,at] of [['2027-03-14','02:00'],['2027-11-07','01:00'],
                           ['2027-03-11','02:00'],['2027-03-10','07:00']]){
    const start=Date.parse(first+'T12:00:00Z')-86400000
    const build=every=>({...nextCycle,zone:'America/New_York',plan:{first,at,every,unit:'days'}})
    a.throws(()=>cyclicReview(build(3),build(4),Plan,start),/clock/)
    a.throws(()=>cyclicReview(build(4),build(3),Plan,start),/clock/)
  }
})
test('Cyclic review rejects a change in UTC offset before the first start, including half-hour shifts',()=>{
  const {cyclicReview}=require('./draft')
  for(const [zone,from,first] of [
    ['America/New_York','2027-03-13T12:00:00Z','2027-03-14'],
    ['Australia/Lord_Howe','2027-04-03T01:00:00Z','2027-04-04'],
    ['Europe/Berlin','2027-03-27T10:00:00Z','2027-03-28']
  ]){
    const now=Date.parse(from)
    const left={...nextCycle,zone,plan:{...nextCycle.plan,first}}
    const right={...left,plan:{...left.plan,every:4}}
    const slots=Plan.cyclic({...left.plan,minutes:left.minutes,zone,now,count:2})
    a.deepEqual(slots.map(row=>row.at),['07:00','07:00'])
    a.equal(slots[1].utc-slots[0].utc,3*86400000)
    a.throws(()=>cyclicReview(left,right,Plan,now),/clock/,zone)
  }
})
function cycleComparison(zone='UTC',withTimers=true){
  const view=preview(withTimers)
  view.load({...nextCycle,zone})
  view.$('pinCycle').click()
  view.set('interval','4')
  return view
}
function cycleFile(view){
  const preview={...nextCycle,plan:{...nextCycle.plan,every:6}}
  const text=require('./draft').encodeCyclicPair(nextCycle,preview,Plan,noon)
  const input=view.$('cyclePairFile')
  const open=file=>{
    input.files=[file]
    return input.onchange({currentTarget:input})
  }
  return {text,open,preview}
}
test('Cyclic pair import replaces both dates, drops weather and keeps the Weekly reference separate',async()=>{
  const view=preview(),{$}=view
  const {open,text,preview:after}=cycleFile(view)
  view.load(rainyWeek)
  $('pinWeek').click()
  $('cyclicMode').click()
  await view.openForecast(forecastFile())
  a.equal($('weekCredit').hidden,false)
  await open(new Blob([text]))
  a.deepEqual(view.current(),after)
  a.equal($('weekCredit').hidden,true)
  a.equal($('cycleProposal').hidden,true)
  a.match($('cycleDiffTable').innerHTML,/3 days.*6 days/)
  $('prepareCycle').click()
  a.match($('cycleEvery').textContent,/Every 3 days.*6 days/)
  $('weeklyMode').click()
  a.match($('weekDiffTable').innerHTML,/16:00/)
})
test('Cyclic pair opens as fixed drafts after garden midnight and never reuses a past review',async()=>{
  const view=cycleComparison(),{$}=view
  const {open,text,preview:after}=cycleFile(view)
  $('prepareCycle').click()
  const request=delayedImport(open,text)
  a.equal($('cycleProposal').hidden,true)
  view.advance(noon+86400000)
  await request.finish()
  a.deepEqual(view.current(),after)
  a.equal($('startIn').value,'0')
  a.match($('cyclePairMessage').textContent,/original first date/)
  a.match($('cycleDiffTable').innerHTML,/2027-01-05.*2027-01-08/)
  $('prepareCycle').click()
  a.match($('cycleCheckStatus').textContent,/tomorrow/)
  a.equal($('cycleProposal').hidden,true)
})
test('a pending file never wins over a silent date change and reversal seen by the panel',async()=>{
  for(const both of [true,false]){
    const view=cycleComparison(),{$}=view
    const {open,text,preview:after}=cycleFile(view)
    const original=view.current()
    const file=both?delayedImport(open,text):delayedImport(view.openDraft,JSON.stringify(after))
    for(const day of ['2027-01-03','2027-01-02']){
      $('anchor').value=day
      view.pageshow()
    }
    a.throws(view.encode,/preview-changed/)
    await file.finish()
    a.throws(view.encode,/preview-changed/)
    a.match($(both?'cyclePairMessage':'draftMessage').textContent,/changed during import/)
    $('recalculate').click()
    a.deepEqual(view.current(),original)
  }
})
test('Cyclic comparison refuses the wrong file and never overwrites changes made during a read',async()=>{
  const view=cycleComparison(),{$}=view
  const {open,text}=cycleFile(view)
  const before=view.current()
  for(const bad of [pairedWeeks().text,JSON.stringify(nextCycle),'\uFEFF'+text]){
    await open(new Blob([bad]))
    a.match($('cyclePairMessage').textContent,/unmodified Garden cyclic/)
    a.deepEqual(view.current(),before)
  }
  for(const action of ['delay','silent-resume','edit','switch','clear']){
    const file=delayedImport(open,text)
    if(action==='delay')$('startIn').value='0'
    if(action==='silent-resume'){$('startIn').value='0';view.pageshow()}
    if(action==='edit'){view.set('interval','6');view.set('interval','4')}
    if(action==='switch'){$('weeklyMode').click();$('cyclicMode').click()}
    if(action==='clear')$('clearCycle').click()
    await file.finish()
    a.equal(view.pending(),false)
    if(action==='delay'||action==='silent-resume')a.throws(view.encode,/preview-changed/)
    a.match($('cyclePairMessage').textContent,/changed during import/)
    $('recalculate').click()
    a.deepEqual(view.current(),before)
  }
  a.equal($('cycleDiffTable').hidden,true)
})
test('a silent first-date change after midnight refreshes the comparison without accepting the restored draft',()=>{
  const view=preview(),{$}=view
  const midnight=Date.parse('2027-01-01T18:15Z')
  view.setNow(midnight-60000)
  view.load({...nextCycle,zone:'Asia/Kathmandu',rain:rainyWeek.rain,
    plan:{...nextCycle.plan,first:'2027-01-03',at:'00:30'}})
  $('pinCycle').click()
  view.advance(midnight)
  a.equal($('startIn').value,'1')
  $('anchor').value='2027-01-02'
  view.pageshow()
  view.advance(midnight+60000)
  a.match($('cycleDiffStatus').textContent,/differ/i)
  a.match($('cycleDiffTable').innerHTML,/2027-01-02 00:30/)
  a.equal($('startIn').value,'0')
  a.throws(view.encode,/preview-changed/)
})
test('neither a good nor a failed forecast read can approve a silently restored first date for Store',async()=>{
  const {stageDraft}=require('../homebridge-ui/public/editor')
  for(const valid of [true,false]){
    const view=preview(),{$}=view
    view.load({...nextCycle,rain:rainyWeek.rain})
    const store=()=>JSON.parse(stageDraft([{platform:'GalconGarden'}],'store',view)[0].programDraft)
    const file=delayedImport(view.openForecast,valid?await forecastFile().text():'{}')
    $('anchor').value='2027-01-03'
    view.advance(noon+60000)
    await file.finish()
    a.equal(view.pending(),false)
    a.throws(store,/preview-changed/)
    $('useSample').click()
    a.throws(store,/preview-changed/)
    $('recalculate').click()
    a.equal(store().plan.first,'2027-01-03')
  }
})
test('Cyclic review shows Galcon BT controls and both local projections without changing the draft',()=>{
  const view=cycleComparison(),{$}=view
  const before=view.encode()
  a.equal($('cycleCheck').hidden,false)
  $('prepareCycle').click()
  a.equal($('cycleProposal').hidden,false)
  a.match($('cycleEvery').textContent,/Every 3 days.*4 days/)
  a.match($('cycleControls').textContent,/Start in 1 day.*Start at 07:00.*Duration 00:20/)
  a.match($('cycleFirst').textContent,/2027-01-02.*07:00.*UTC/)
  a.match($('cycleFollowing').textContent,/2027-01-05.*07:00.*2027-01-06.*07:00/)
  a.equal(view.encode(),before)
  view.set('interval','6')
  a.equal($('cycleProposal').hidden,true)
  a.equal($('cycleFollowing').textContent,'')
  $('prepareCycle').click()
  a.match($('cycleFollowing').textContent,/2027-01-08/)
  $('clearCycle').click()
  a.equal($('cycleCheck').hidden,true)
  a.equal($('cycleProposal').hidden,true)
})
test('Cyclic review keeps unsupported comparisons available and clears on edits or mode changes',()=>{
  const view=cycleComparison(),{$,set}=view
  for(const [field,value,revert,issue] of [
    ['unit','hours','days',/3, 4 or 6 days/],['cycleDuration','00:25','00:20',/only Every/],
    ['planZone','Asia/Tokyo','UTC',/time zone/],['rainOpt',true,false,/rain advice/]]){
    $('prepareCycle').click()
    a.equal($('cycleProposal').hidden,false)
    set(field,value)
    a.equal($('cycleProposal').hidden,true)
    $('prepareCycle').click()
    a.match($('cycleCheckStatus').textContent,issue)
    a.equal($('cycleDiffTable').hidden,false)
    set(field,revert)
  }
  $('prepareCycle').click()
  $('weeklyMode').click()
  $('cyclicMode').click()
  a.equal($('cycleProposal').hidden,true)
  set('startAtEnabled',false)
  a.equal($('cycleCheck').hidden,true)
})
test('Cyclic review expires at garden midnight on tick or wake and leaves the fixed first date alone',()=>{
  for(const action of ['advance','visible','pageshow']){
    const view=cycleComparison('Asia/Kathmandu'),{$}=view
    $('prepareCycle').click()
    const midnight=Date.UTC(2027,0,1,18,15)
    view.advance(midnight-60000)
    a.equal($('cycleProposal').hidden,false)
    if(action==='advance')view.advance(midnight)
    else{view.setNow(midnight);view[action](true)}
    a.equal($('cycleProposal').hidden,true)
    a.match($('cycleCheckStatus').textContent,/tomorrow/)
    a.equal($('startIn').value,'0')
    a.equal(view.current().plan.first,'2027-01-02')
    a.deepEqual(view.watchers(),[1,1])
  }
})
test('Cyclic review recalculates overdue controls and comparison on reopen or an explicit review',()=>{
  for(const timers of [true,false])for(const action of ['reopen','review']){
    const view=cycleComparison('UTC',timers),{$}=view
    $('cycleCompare').open=true
    $('prepareCycle').click()
    a.equal($('cycleProposal').hidden,false)
    $('cycleCompare').open=false
    view.setNow(Date.UTC(2027,0,2,12))
    $('cycleCompare').open=true
    if(action==='reopen')$('cycleCompare').ontoggle?.()
    else $('prepareCycle').click()
    a.equal($('cycleProposal').hidden,true)
    a.equal($('startIn').value,'0')
    a.equal($('anchor').value,'2027-01-02')
    const following=$('cycleDiffTable').innerHTML.split('Following start').pop()
    a.match(following,/2027-01-08 07:00.*2027-01-10 07:00/)
    a.match($('cycleCheckStatus').textContent,/tomorrow/)
  }
})
test('Cyclic review notices a silently restored delay before pause coverage refreshes the controls',()=>{
  const view=cycleComparison(),{$}=view
  $('prepareCycle').click()
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  $('pauseCheck').ontoggle()
  a.equal($('cycleProposal').hidden,false)
  $('startIn').value='0'
  view.pageshow()
  a.equal($('cycleProposal').hidden,true)
  a.match($('cycleCheckStatus').textContent,/Refresh/)
  $('recalculate').click()
  $('prepareCycle').click()
  a.equal($('cycleProposal').hidden,false)
})
test('Cyclic review checks silently restored fields and discards the old result as a file opens',async()=>{
  const view=cycleComparison(),{$}=view
  $('interval').value='6'
  $('prepareCycle').click()
  a.match($('cycleCheckStatus').textContent,/Refresh/)
  $('recalculate').click()
  $('prepareCycle').click()
  a.equal($('cycleProposal').hidden,false)
  $('startIn').value='0'
  view.pageshow()
  a.equal($('cycleProposal').hidden,true)
  $('recalculate').click()
  $('prepareCycle').click()
  a.equal($('cycleProposal').hidden,false)
  const file=delayedImport(view.openDraft,JSON.stringify(nextCycle))
  a.equal($('cycleProposal').hidden,true)
  $('prepareCycle').click()
  a.match($('cycleCheckStatus').textContent,/Wait/)
  await file.finish()
  a.equal($('cycleProposal').hidden,true)
})
test('a cyclic unit change warns when the first start matches but the following one differs',()=>{
  const {$,load,set,encode}=preview()
  load(cycleSample)
  const status=$('cycleDiffStatus'),table=$('cycleDiffTable'),draft=encode()
  a.equal($('weekCompare').hidden,true)
  a.equal($('cycleCompare').hidden,false)
  a.equal(table.hidden,true)
  $('pinCycle').click()
  a.equal(encode(),draft)
  set('rainOpt',true)
  a.match(status.textContent,/match/i)
  set('unit','hours')
  a.match(status.textContent,/Units differ.*next start matches.*following/i)
  const text=table.innerHTML.replace(/<[^>]+>/g,' ')
  a.match(text,/3 days\s+3 hours/)
  a.match(text,/2027-01-01 23:15\s+2027-01-01 23:15/)
  a.match(text,/2027-01-04 23:15\s+2027-01-02 02:15/)
  const edited=encode()
  a.equal(preview().$('cycleDiffTable').hidden,true)
  $('clearCycle').click()
  a.equal(encode(),edited)
  a.equal(table.innerHTML,'')
  a.equal($('clearCycle').disabled,true)
})
test('cyclic references survive invalid previews and mode switches but do not leak into weekly plans',()=>{
  const {$,load,set}=preview()
  $('pinWeek').click()
  load(cycleSample)
  const table=$('cycleDiffTable')
  $('pinCycle').click()
  for(const [field,bad,valid] of [['startAtEnabled',false,true],['cycleDuration','24:59','00:15'],
    ['interval','0','4'],['cycleRepeats',false,true]]){
    set(field,bad)
    a.equal($('pinCycle').disabled,true)
    a.equal(table.hidden,true)
    a.equal(table.innerHTML,'')
    set(field,valid)
    a.equal(table.hidden,false)
  }
  $('weeklyMode').click()
  a.equal($('cycleCompare').hidden,true)
  a.equal($('weekDiffTable').hidden,false)
  a.equal(table.innerHTML,'')
  load({...cycleSample,zone:'America/New_York'})
  a.match($('cycleDiffStatus').textContent,/time zones differ/i)
  a.doesNotMatch($('cycleDiffStatus').textContent,/next start matches/i)
  a.match(table.innerHTML,/America\/New York/)
  a.equal((table.innerHTML.match(/class="different">Review/g)||[]).length,3)
  set('cycleTime','18:15')
  a.match(table.innerHTML,/Next start<span class="different">Review/)
  a.match(table.innerHTML,/Following start<span class="different">Review/)
  set('cycleTime','23:15')
  set('startIn','2')
  a.match(table.innerHTML,/2027-01-01 23:15<\/td><td>2027-01-03 23:15/)
})
test('the comparison advances when only the reference has passed its first start',()=>{
  const {$,load,set,advance,watchers,current}=preview()
  load(cycleSample)
  $('pinCycle').click()
  set('startIn','1')
  const text=()=>$('cycleDiffTable').innerHTML.replace(/<[^>]+>/g,' ')
  a.match(text(),/2027-01-04 23:15\s+2027-01-05 23:15/)
  advance(Date.UTC(2027,0,1,23,15))
  a.match(text(),/2027-01-07 23:15\s+2027-01-05 23:15/)
  a.equal(current().plan.first,'2027-01-02')
  a.deepEqual(watchers(),[1,1])
})
test('a clock change in either cyclic projection requires review even when local dates match',()=>{
  const {$,load,set}=preview()
  load({...cycleSample,zone:'America/New_York',plan:{...cycleSample.plan,first:'2027-03-11',at:'02:15'}})
  $('pinCycle').click()
  a.match($('cycleDiffStatus').textContent,/clock change/i)
  a.match($('cycleDiffTable').innerHTML,/2027-03-14 02:15.*Review/)
  a.match($('cycleDiffTable').innerHTML,/Following start<span class="different">Review/)
  set('cycleTime','04:00')
  a.match($('cycleDiffStatus').textContent,/clock change/i)
  $('pinCycle').click()
  a.doesNotMatch($('cycleDiffStatus').textContent,/clock change/i)
})

const rainyWeek={...weekly,zone:'UTC',rain:{...weekly.rain,enabled:true},
  plan:{days:[0,1,2,3,4,5,6],starts:['16:00',null,null,null]}}
const hour=3600000
test('Mixed week keeps the third distinct window on its original start across shared hours and resume',()=>{
  const view=preview(),{$}=view
  view.load({...rainyWeek,minutes:10,plan:{days:[5],starts:['12:15','12:35','13:01','14:10']}})
  $('useSample').click()
  const before=view.encode()
  $('pauseHours').value='6'
  $('pauseCheck').open=true
  $('pauseCheck').ontoggle()
  a.equal($('pauseRain').textContent,'Sample weather · 2 at threshold · 1 below · 1 to review')
  $('pauseCheck').open=false
  $('pauseCheck').ontoggle()
  view.setNow(noon+26*60000)
  view.pageshow()
  const html=$('occurrences').innerHTML
  a.doesNotMatch(html,/12:15/)
  a.match(html,/12:35.*Threshold met.*13:01.*Preview.*14:10.*Review/)
  a.equal(html.match(/class="planRow"/g).length,3)
  a.equal(view.encode(),before)
})
test('clock warnings do not count as Mixed week windows when four starts share an hour',()=>{
  for(const [opening,later] of [['2027-03-27T23:30Z','2027-03-30T02:00Z'],['2027-10-30T22:30Z','2027-11-02T02:00Z']]){
    const view=preview(),{$}=view
    view.setNow(Date.parse(opening))
    view.load({...rainyWeek,zone:'Europe/Berlin',minutes:10,
      plan:{days:[0,1,2,3,4,5,6],starts:['02:01','02:11','02:21','02:31']}})
    $('useSample').click()
    a.match($('occurrences').innerHTML,/Clock jumps forward|Clock repeats/)
    view.setNow(Date.parse(later))
    view.pageshow()
    a.equal($('occurrences').innerHTML.match(/>Review</g)?.length,3)
    $('pauseCheck').open=true
    $('pauseHours').value='72'
    $('pauseCheck').ontoggle()
    a.match($('pauseRain').textContent,/8 below · 4 to review/)
  }
})
test('the Weekly clock keeps advancing after an imported forecast expires',async()=>{
  const view=preview(),{$}=view
  view.load({...rainyWeek,minutes:10,plan:{days:[5],starts:['12:15','12:35','13:01','14:10']}})
  await view.openForecast(forecastFile(noon-105*60000+1000))
  view.advance(noon+15*60000+1001)
  a.match($('forecastMessage').textContent,/out of date/i)
  a.match($('occurrences').textContent,/12:35/)
  view.setNow(noon+40*60000)
  view.visible(true)
  a.doesNotMatch($('occurrences').textContent,/12:35/)
  a.equal($('occurrences').innerHTML.match(/>Review</g)?.length,3)
})
test('a hypothetical pause distinguishes wet, below-threshold and unconfirmed starts without saving',()=>{
  const view=preview(),{$,load,set}=view
  load({...rainyWeek,plan:{days:[5],starts:['13:00','16:00','19:00','21:00']}})
  $('useSample').click()
  const before=view.encode()
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  $('pauseCheck').ontoggle()
  a.equal($('pauseRain').textContent,'Sample weather · 1 at threshold · 1 below · 0 to review')
  a.match($('pauseNote').textContent,/also cover starts below/)
  const labels=()=>$('pauseDays').children.flatMap(group=>group.children[1].children.map(time=>time.textContent))
  a.deepEqual(labels(),['13:00 · Threshold met','16:00 · Below threshold'])
  $('pauseHours').value='12'
  $('pauseHours').onchange()
  a.equal(view.encode(),before)
  a.match($('pauseRain').textContent,/1 at threshold · 2 below · 1 to review/)
  a.deepEqual(labels().slice(2),['19:00 · Review','21:00 · Below threshold'])
  set('sky','rain')
  a.match($('pauseRain').textContent,/4 at threshold/)
  set('amount','5 mm')
  a.match($('pauseRain').textContent,/0 at threshold · 4 below/)
  set('sky','stale')
  a.match($('pauseRain').textContent,/4 to review/)
  set('planScenario','busy')
  a.equal($('pauseRain').textContent,'')
  set('planScenario','good')
  set('rainOpt',false)
  a.equal($('pauseRain').textContent,'')
  a.deepEqual(labels(),[])
  a.equal($('pauseSummary').textContent,'4 starts · 72 min')
})
test('a pause ending during the last run shows both local dates across midnight in the editor',async()=>{
  const view=preview(),{$}=view
  view.load({...rainyWeek,zone:'Asia/Kathmandu',minutes:60,
    plan:{days:[5],starts:['23:30',null,'19:00',null]}})
  const before=view.encode()
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  $('pauseCheck').ontoggle()
  await view.openForecast(forecastFile())
  const warning=()=>{
    a.match($('pauseSummary').textContent,/Review/)
    a.match($('pauseNote').textContent,/1 Jan,? 23:45.*before.*2 Jan,? 00:30.*Asia\/Kathmandu/)
    for(const id of ['pauseTiming','pauseWhen','pauseNext'])a.equal($(id).textContent,'')
  }
  warning()
  a.equal($('pauseRain').textContent,'Forecast file')
  a.deepEqual($('pauseDays').children[0].children[1].children.map(t=>t.textContent),
    ['19:00 · Threshold met','23:30 · Review'])
  $('pauseHours').value='12'
  $('pauseHours').onchange()
  a.equal($('pauseSummary').textContent,'2 starts · 120 min')
  a.match($('pauseTiming').textContent,/One forecast cannot cover/)
  a.equal(view.encode(),before)
  view.set('rainOpt',false)
  $('pauseHours').value='6'
  $('pauseHours').onchange()
  warning()
  a.equal($('pauseRain').textContent,'')
})
test('pause timing uses every row with an inclusive two-hour age and a strict first-start deadline',()=>{
  const view=preview(),{$}=view
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  const load=last=>view.load({...rainyWeek,minutes:5,plan:{days:[5],starts:['13:00','13:15','13:35',last]}})
  for(const last of ['15:00','15:01']){
    load(last)
    a.match($('pauseTiming').textContent,/One forecast cannot cover/)
    a.match($('pauseWhen').textContent,/first and last.*two hours/)
    a.doesNotMatch($('pauseNote').textContent,/closer to watering/)
  }
  load('14:59')
  const before=view.encode()
  a.match($('pauseTiming').textContent,/from 1 Jan,? 12:59/)
  a.match($('pauseWhen').textContent,/before 1 Jan,? 13:00.*UTC.*30 minutes.*too early/)
  view.advance(noon+59*60000)
  a.match($('pauseTiming').textContent,/now/)
  a.match($('pauseWhen').textContent,/before 1 Jan,? 13:00/)
  a.equal(view.encode(),before)
  view.advance(noon+hour)
  a.equal($('pauseTiming').textContent,'')
  a.equal($('pauseWhen').textContent,'')
  a.match($('pauseNote').textContent,/progress/)
})
test('waiting for fresh weather cannot silently extend a pause to another start',async()=>{
  const view=preview(),{$}=view
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  const load=next=>view.load({...rainyWeek,minutes:10,plan:{days:[5],starts:['15:00',next,null,null]}})
  // At noon only 15:00 falls inside. A forecast needs to arrive at
  // 13:00 or later, when a six-hour pause will already reach 19:00.
  for(const next of ['18:30','19:00']){
    load(next)
    a.equal($('pauseSummary').textContent,'1 start · 10 min')
    a.match($('pauseTiming').textContent,/No forecast window/)
    a.match($('pauseWhen').textContent,/13:00.*UTC/)
    a.ok($('pauseWhen').textContent.includes(next))
  }
  load('19:30')
  const draft=view.encode()
  a.match($('pauseTiming').textContent,/from 1 Jan,? 13:00/)
  a.match($('pauseWhen').textContent,/before 1 Jan,? 13:30.*UTC.*19:30.*30 minutes.*too late/)
  view.advance(noon+hour)
  a.match($('pauseTiming').textContent,/open now/)
  await view.openForecast(forecastFile(noon+hour))
  a.match($('pauseTiming').textContent,/received in time/)
  a.match($('pauseWhen').textContent,/13:30.*19:30/)
  view.advance(noon+90*60000)
  a.match($('pauseNote').textContent,/minute the pause ends/)
  a.equal($('pauseTiming').textContent,'')
  view.advance(noon+100*60000)
  a.equal($('pauseSummary').textContent,'2 starts · 20 min')
  a.match($('pauseTiming').textContent,/One forecast cannot cover/)
  a.equal(view.encode(),draft)
})
test('waiting to start a pause can move its end across a clock change',()=>{
  for(const [day,at,later,cutoff] of [['2027-03-27','21:30','22:15','20:00'],['2027-10-30','22:30','23:15','21:00']]){
    const view=preview(),{$}=view
    $('pauseCheck').open=true
    $('pauseHours').value='6'
    view.setNow(Date.parse(day+'T16:00Z'))
    const load=(start,next=null)=>view.load({...rainyWeek,zone:'Europe/Berlin',minutes:10,
      plan:{days:[6,0],starts:[start,next,null,null]}})
    load(at)
    a.match($('pauseTiming').textContent,/Request a forecast/)
    a.ok($('pauseWhen').textContent.includes(cutoff))
    a.match($('pauseWhen').textContent,/Europe\/Berlin.*clock change/)
    load(later)
    a.match($('pauseTiming').textContent,/No forecast window/)
    a.match($('pauseWhen').textContent,/clock change/)
    load(at,'02:30')
    a.match($('pauseNext').textContent,/missing|repeated/)
    a.doesNotMatch($('pauseTiming').textContent,/forecast from|open now/)
    load(at)
    view.setNow(Date.parse(day+'T19:00Z'))
    view.pageshow()
    a.equal($('pauseTiming').textContent,'')
    a.match($('pauseNote').textContent,/clock changes/)
  }
})
test('the 30-minute preset needs time before a pause reaches a third run',()=>{
  const view=preview(),{$}=view
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  for(const next of ['20:00','20:01']){
    view.load({...rainyWeek,plan:{days:[5],starts:['14:30','15:00',next,null]}})
    a.match($('pauseTiming').textContent,/from 1 Jan,? 13:00/)
    a.equal($('pauseWhen').textContent.includes('too late'),next==='20:00')
  }
})
test('forecast receipt times use local dates across midnight and withhold ambiguous DST windows',()=>{
  const view=preview(),{$}=view
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  function load(now,zone,days,starts){
    view.setNow(Date.parse(now))
    view.load({...rainyWeek,zone,minutes:5,plan:{days,starts:[...starts,null,null]}})
  }
  load('2026-12-31T15:20Z','Asia/Kathmandu',[5],['00:15','01:00'])
  a.match($('pauseTiming').textContent,/from 31 Dec,? 23:00/)
  a.match($('pauseWhen').textContent,/before 1 Jan,? 00:15.*Asia\/Kathmandu/)
  load('2027-01-01T15:20Z','Asia/Kathmandu',[5,6],['23:55','00:20'])
  a.equal($('pauseDays').children.length,2)
  a.match($('pauseTiming').textContent,/from 1 Jan,? 22:20/)
  a.match($('pauseWhen').textContent,/before 1 Jan,? 23:55/)
  for(const day of ['2027-03-28','2027-10-31']){
    load(day+'T00:00Z','Europe/Berlin',[0],['02:30','04:00'])
    a.match($('pauseSummary').textContent,/Review/)
    a.equal($('pauseTiming').textContent,'')
    a.equal($('pauseWhen').textContent,'')
  }
  load('2027-10-31T03:00Z','Europe/Berlin',[0],['07:00','08:00'])
  a.match($('pauseTiming').textContent,/from 31 Oct,? 06:00/)
  a.match($('pauseWhen').textContent,/before 31 Oct,? 07:00.*Europe\/Berlin/)
  view.set('rainOpt',false)
  a.equal($('pauseTiming').textContent,'')
  a.equal($('pauseWhen').textContent,'')
})
test('the same imported forecast covers all paused starts without extending its freshness',async()=>{
  const view=preview(),{$,load,set,openForecast}=view
  load({...rainyWeek,plan:{days:[5],starts:['13:00','14:00','16:00','17:00']}})
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  $('pauseCheck').ontoggle()
  await openForecast(forecastFile())
  a.match($('pauseTiming').textContent,/One forecast cannot cover/)
  a.equal($('pauseRain').textContent,'Forecast file · 2 at threshold · 0 below · 2 to review')
  a.match($('pauseNote').textContent,/expire before a start/)
  a.deepEqual($('pauseDays').children[0].children[1].children.map(t=>t.textContent),
    ['13:00 · Threshold met','14:00 · Threshold met','16:00 · Review','17:00 · Review'])
  set('chance','90%')
  a.equal($('pauseRain').textContent,'Forecast file · 0 at threshold · 2 below · 2 to review')
  const pending=openForecast({size:20,text:async()=>'invalid'})
  a.equal($('pauseRain').textContent,'')
  await pending
  a.equal($('pauseRain').textContent,'')
  await openForecast(forecastFile())
  view.advance(noon+hour)
  a.equal($('pauseRain').textContent,'')
  a.match($('pauseNote').textContent,/progress/)
  view.advance(noon+2*hour+30*60000)
  a.equal($('pauseRain').textContent,'')
  a.equal($('pauseSummary').textContent,'2 starts · 36 min')
})
function forecastFile(received=noon){
  const {payload}=Rain.example(received,'dry')
  const time=Array.from({length:48},(_,i)=>(Math.ceil(received/hour)+i+1)*3600)
  payload.hourly={time,rain:time.map((_,i)=>i===5?4:0),showers:time.map(()=>0),
    precipitation_probability:time.map((_,i)=>i===5?75:10)}
  const text=Rain.encodeForecast({received,payload})
  return {size:Buffer.byteLength(text),text:async()=>text}
}
for(const mode of ['weekly','cyclic'])test(mode+' keeps cleared weather separate from examples until a source is chosen',async()=>{
  const {$,set,load,encode,advance,openForecast,openDraft,pageshow}=preview()
  const plan=mode==='weekly'?{...rainyWeek.plan,starts:['12:30',null,null,null]}:
    {first:'2027-01-01',at:'12:30',unit:'days',every:3}
  load({...rainyWeek,mode,plan,rain:{...rainyWeek.rain,chance:80}})
  const draft=encode()
  $('pauseHours').value='6'
  $('pauseCheck').open=true
  $('pauseCheck').ontoggle()
  function choose(){
    a.equal($('sky').disabled,true)
    a.equal($('useSample').hidden,false)
    a.match($('forecastMessage').textContent,/Open forecast.*Use sample/)
    a.doesNotMatch($('forecastMessage').textContent,/Open-Meteo|Imported/)
    a.equal($('occurrences').innerHTML.match(/>Review</g)?.length,3)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met|peak|mm counted|Sample weather/)
    a.equal($('pauseRain').textContent,'')
    a.ok($('weekCredit').hidden&&$('pauseCredit').hidden)
    a.equal(encode(),draft)
  }
  choose()
  $('useSample').click()
  set('sky','rain')
  const example=()=>a.match($('occurrences').innerHTML,/Threshold met.*Sample weather/)
  example()
  for(const reset of [
    ()=>{set('rainOpt',false);set('rainOpt',true)},
    ()=>load(JSON.parse(draft)),
    ()=>openDraft({size:draft.length,text:async()=>draft})
  ]){
    await openForecast(forecastFile())
    a.match($('occurrences').innerHTML,/12:30.*Preview.*75% peak · 0 mm counted/)
    a.doesNotMatch($('occurrences').innerHTML,/Sample weather/)
    await reset()
    choose()
    set('amount','1 mm')
    set('amount','2 mm')
    pageshow()
    $('recalculate').click()
    choose()
  }
  let finish
  const file=forecastFile()
  const late=openForecast({...file,text:()=>new Promise(resolve=>{finish=resolve})})
  set('rainOpt',false)
  advance(noon+60000)
  set('rainOpt',true)
  finish(await file.text())
  await late
  choose()
  $('useSample').click()
  example()
  a.equal(encode(),draft)
})
test('a zone-only change warns about actual starts and rain even when all local settings match',async()=>{
  const {$,load,set,openForecast,current}=preview()
  load(rainyWeek)
  await openForecast(forecastFile())
  $('pinWeek').click()
  const status=$('weekDiffStatus'),table=$('weekDiffTable')
  const first=()=>Plan.weekly({...current().plan,minutes:current().minutes,zone:current().zone,now:noon})[0].utc
  const utc=first()
  a.match($('occurrences').innerHTML,/16:00.*?Recheck.*?75% peak · 4 mm counted/)
  set('planZone','America/New_York')
  a.equal(first()-utc,5*hour)
  a.doesNotMatch($('occurrences').innerHTML,/Threshold met|4 mm counted/)
  a.match($('occurrences').innerHTML,/16:00.*?Recheck.*?10% peak · 0 mm counted/)
  a.match(status.textContent,/local settings match.*time zones differ.*start times.*rain advice/i)
  a.doesNotMatch(status.textContent,/All three settings match/)
  a.match(table.innerHTML,/Time zone.*UTC.*America\/New York/)
  set('planZone','UTC')
  a.equal(status.textContent,'All three settings match.')
  a.doesNotMatch(table.innerHTML,/Time zone/)
  a.deepEqual(current(),rainyWeek)
})
test('mixed examples keep the same weather for starts sharing twelve complete hours',()=>{
  const {$,load}=preview()
  const show=starts=>{
    load({...rainyWeek,minutes:10,plan:{...rainyWeek.plan,starts:[...starts,null]}})
    $('useSample').click()
    return Array.from($('occurrences').innerHTML.matchAll(/<small class="[^"]*">([^<]+)<\/small>/g),m=>m[1])
  }
  a.deepEqual(show(['12:15','12:35','13:00']),['Threshold met','Threshold met','Threshold met'])
  a.match($('page').innerHTML,/id="rainOpt"><span><b>Rain advice<\/b>/)
  a.equal($('occurrences').innerHTML.match(/Sample weather · 80% peak · 3\.2 mm counted\. Garden sent no pause\./g).length,3)
  a.deepEqual(show(['12:15','12:35','13:01']),['Threshold met','Threshold met','Preview'])
  a.match($('occurrences').innerHTML,/80% peak · 1\.4 mm counted/)
  a.deepEqual(show(['12:15','13:01','13:35']),['Threshold met','Preview','Preview'])
})
test('the second mixed start retains its shared hour after the first start passes',()=>{
  const {$,load,setNow}=preview()
  load({...rainyWeek,minutes:10,plan:{...rainyWeek.plan,starts:['12:15','13:01',null,null]}})
  $('useSample').click()
  const second=()=>a.match($('occurrences').innerHTML,/13:01[^<]*<\/span><small class="">Preview<\/small><\/div><div class="hint">Sample weather · 80% peak · 1\.4 mm counted/)
  second()
  setNow(noon+30*60000)
  $('recalculate').click()
  second()
})
test('the mixed example keeps the expiry on the original third window',()=>{
  const {$,load,setNow}=preview()
  load({...rainyWeek,minutes:10,plan:{...rainyWeek.plan,starts:['12:15','13:01','14:10',null]}})
  $('useSample').click()
  const stale=()=>{
    const rows=$('occurrences').innerHTML
    a.match(rows,/14:10<\/span><small class="skip">Review<\/small><\/div><div class="hint">Sample weather · Forecast out of date/)
    a.equal(rows.match(/Forecast out of date/g).length,1)
  }
  stale()
  for(const minute of [30,70]){
    setNow(noon+minute*60000)
    $('recalculate').click()
    stale()
  }
})
test('mixed samples show separate decisions and never overrule a blocked start',()=>{
  const {$,load,set}=preview()
  load(rainyWeek)
  $('useSample').click()
  set('sky','mixed')
  const results=()=>Array.from($('occurrences').innerHTML.matchAll(/<small class="[^"]*">([^<]+)<\/small>/g),m=>m[1])
  a.deepEqual(results(),['Threshold met','Preview','Review'])
  a.equal($('occurrences').innerHTML.match(/Garden sent no pause\./g).length,1)
  for(const reason of ['conflict','rain','offline','busy','late','duplicate','clock','stale']){
    set('planScenario',reason)
    a.deepEqual(results(),['Skip','Skip','Skip'],reason)
    a.doesNotMatch($('occurrences').innerHTML,/mm counted|peak|Forecast expires|Garden sent no pause/)
  }
  set('planScenario','good')
  set('rainOpt',false)
  a.deepEqual(results(),['Preview','Preview','Preview'])
})
test('fresh advice warns only on covered starts after the imported forecast expires',async()=>{
  const {$,load,openForecast,set,setNow}=preview()
  load({...rainyWeek,plan:{...rainyWeek.plan,starts:['14:00','14:01',null,null]},minutes:1})
  const rows=()=>$('occurrences').innerHTML
  const warnings=()=>rows().match(/Forecast expires before this start/g)?.length||0
  a.equal(warnings(),0)
  await openForecast(forecastFile())
  // File received at noon. Starts at 14:01 and tomorrow need fresh advice.
  a.equal(warnings(),2)
  a.match(rows(),/14:00.*Threshold met.*14:01.*Recheck.*Forecast expires/)
  a.equal(rows().match(/>Threshold met</g)?.length,1)
  a.match(rows(),/Forecast file · 75% peak · 4 mm counted\. Garden sent no pause\./)
  a.doesNotMatch(rows(),/Sample weather|One-time forecast/)
  a.equal(rows().match(/Garden sent no pause\./g).length,1)
  a.equal(rows().match(/>Recheck</g)?.length,2)
  set('chance','90%')
  a.match(rows(),/14:00.*Preview.*14:01.*Recheck.*Forecast expires/)
  a.doesNotMatch(rows(),/Threshold met|Garden sent no pause/)
  set('chance','60%')
  set('planScenario','rain')
  a.equal(warnings(),0)
  set('planScenario','good')
  a.equal(warnings(),2)
  $('cyclicMode').click()
  set('cycleTime','14:01')
  set('unit','days')
  set('interval','3')
  a.equal(warnings(),1)
  a.equal(rows().match(/>Recheck</g)?.length,1)
  a.equal(rows().match(/>Review</g)?.length,2)
  setNow(noon+2*hour+1)
  $('recalculate').click()
  a.equal(warnings(),0)
  a.equal(rows().match(/>Review</g)?.length,3)
  a.doesNotMatch(rows(),/Threshold met|Garden sent no pause/)
  a.equal($('weekCredit').innerHTML,'')
})
for(const drift of [0,1500])test('Plugin Config projects forecast age through each start with '+drift+' ms elapsed drift',async()=>{
  const {$,load,openForecast,setNow,setElapsed,visible}=preview()
  load({...rainyWeek,minutes:10,plan:{days:[5],starts:['13:20','13:30',null,null]}})
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  $('pauseCheck').ontoggle()
  // Received at 11:30, imported at noon and checked again at 12:30.
  await openForecast(forecastFile(noon-hour/2))
  setNow(noon+hour/2)
  setElapsed(hour/2+drift)
  visible(true)
  const rows=$('occurrences').innerHTML
  const labels=Array.from(rows.matchAll(/<small class="[^"]*">([^<]+)<\/small>/g),m=>m[1])
  const paused=$('pauseDays').children[0].children[1].children.map(t=>t.textContent)
  a.equal(rows.match(/4 mm counted/g)?.length,2)
  a.deepEqual({starts:labels.slice(0,2),paused},{
    starts:['Threshold met',drift?'Recheck':'Threshold met'],
    paused:['13:20 · Threshold met',drift?'13:30 · Review':'13:30 · Threshold met']
  })
})
test('the offline weather credit follows an imported file and clears with sample weather',async()=>{
  const {$,load,openForecast,encode}=preview()
  load(rainyWeek)
  const credit=()=>$('forecastMessage').textContent
  const links=id=>{
    a.equal($(id).hidden,false)
    a.deepEqual(Array.from($(id).innerHTML.matchAll(/href="([^"]+)" rel="noopener noreferrer" target="_blank" referrerpolicy="no-referrer"/g),m=>m[1]),
      ['https://open-meteo.com/','https://creativecommons.org/licenses/by/4.0/'])
  }
  const before=encode()
  a.doesNotMatch(credit(),/Open-Meteo|https:/)
  a.equal($('weekCredit').innerHTML,'')
  await openForecast(forecastFile())
  for(const mode of ['weeklyMode','cyclicMode']){
    $(mode).click()
    a.ok(credit().includes('https://open-meteo.com/'))
    a.ok(credit().includes('https://creativecommons.org/licenses/by/4.0/'))
    a.match(credit(),/Garden calculates/)
    links('weekCredit')
  }
  $('weeklyMode').click()
  a.equal(encode(),before)
  a.equal($('pauseCredit').innerHTML,'')
  $('pauseCheck').open=true
  $('pauseHours').value='24'
  $('pauseCheck').ontoggle()
  links('pauseCredit')
  $('pauseCheck').open=false
  $('pauseCheck').ontoggle()
  a.equal($('pauseCredit').innerHTML,'')
  $('useSample').click()
  a.equal($('weekCredit').innerHTML,'')
  a.doesNotMatch(credit(),/Open-Meteo|https:/)
})
test('a supplied forecast evaluates each weekly or cyclic start at the current receipt age',async()=>{
  const {$,load,set,openForecast,encode}=preview()
  load(rainyWeek)
  set('sky','dry')
  const before=encode()
  await openForecast(forecastFile())
  a.equal(encode(),before)
  a.equal($('sky').disabled,true)
  a.equal($('useSample').hidden,false)
  a.match($('forecastMessage').textContent,/Imported.*Open-Meteo.*CC BY 4.0.*2027-01-01 12:00 UTC/)
  const rows=()=>$('occurrences').innerHTML
  a.match(rows(),/Recheck.*75% peak · 4 mm counted.*Recheck.*10% peak · 0 mm counted.*Review.*coverage/)
  set('chance','80%')
  a.match(rows(),/Recheck.*75% peak · 0 mm counted/)
  a.doesNotMatch(rows(),/Threshold met/)
  set('chance','60%')
  $('cyclicMode').click()
  set('cycleTime','16:00')
  set('unit','hours')
  set('interval','8')
  a.match(rows(),/Recheck.*4 mm counted.*Recheck.*0 mm counted.*Recheck.*0 mm counted/)
  a.doesNotMatch(rows(),/Threshold met|Preview/)
  $('useSample').click()
  a.equal($('sky').disabled,false)
  a.equal($('useSample').hidden,true)
  a.doesNotMatch(rows(),/Threshold met/)
  a.doesNotMatch($('forecastMessage').textContent,/Imported/)
})
test('future and expired files, including a file aging during preview, give review only',async()=>{
  const {$,load,advance,openForecast}=preview()
  load(rainyWeek)
  const review=()=>{
    a.equal($('occurrences').innerHTML.match(/>Review</g)?.length,3)
    a.doesNotMatch($('occurrences').innerHTML,/peak|Threshold met/)
    a.match($('forecastMessage').textContent,/out of date|future/i)
  }
  await openForecast(forecastFile(noon+1))
  review()
  await openForecast(forecastFile())
  advance(noon+2*hour)
  $('recalculate').click()
  a.match($('occurrences').innerHTML,/Recheck.*4 mm counted/)
  advance(noon+2*hour+1)
  $('recalculate').click()
  review()
  await openForecast(forecastFile())
  review()
})
for(const mode of ['weekly','cyclic'])test(mode+' requires a forecast valid at file selection and read completion',async()=>{
  const plan=mode==='weekly'?{days:[5],starts:['14:01',null,null,null]}:
    {first:'2027-01-01',at:'14:01',unit:'days',every:1}
  async function readFile(began,received,finished){
    const view=preview(),{$}=view
    view.advance(began)
    view.load({...rainyWeek,mode,plan})
    $('pauseHours').value='6'
    $('pauseCheck').open=true
    $('pauseCheck').ontoggle()
    const file=delayedImport(view.openForecast,await forecastFile(received).text())
    view.advance(finished)
    await file.finish()
    a.equal(view.pending(),false)
    return $
  }
  const review=$=>{
    a.match($('forecastMessage').textContent,/future/i)
    a.equal($('occurrences').innerHTML.match(/>Review</g)?.length,3)
    a.doesNotMatch($('occurrences').innerHTML,/peak|Threshold met/)
    a.equal($('pauseRain').textContent,'')
    a.doesNotMatch($('pauseTiming').textContent,/received in time/)
  }
  // The 14:01 start needs a receipt at 12:01 or later. Waiting for
  // file.text() must not make a future receipt valid.
  const earliest=noon+60000
  const exact=await readFile(earliest,earliest,earliest+1)
  a.match(exact('occurrences').innerHTML,/14:01.*Threshold met/)
  a.match(exact('pauseTiming').textContent,/received in time/)
  review(await readFile(earliest-1,earliest,earliest))
  const oldest=noon-2*hour+1
  const fresh=await readFile(noon,oldest,noon+1)
  a.match(fresh('occurrences').innerHTML,/14:01.*Recheck/)
  review(await readFile(noon,oldest,noon+2))
})
test('failed forecast imports clear prior advice and never silently replace it with a sample',async()=>{
  const {$,load,openForecast}=preview()
  load(rainyWeek)
  await openForecast(forecastFile())
  let reads=0
  const text=async()=>{reads++;return '<img src=x>'}
  for(const file of [{size:0,text},{size:65537,text},{size:65536,text},{size:3,text:async()=>{throw Error('private')}}]){
    await openForecast(file)
    a.equal($('occurrences').innerHTML.match(/>Review</g)?.length,3)
    a.doesNotMatch($('forecastMessage').textContent+$('occurrences').innerHTML,/private|<img|peak|Threshold met/)
    a.equal($('sky').disabled,true)
    a.equal($('useSample').hidden,false)
  }
  a.equal(reads,1)
  $('useSample').click()
  a.match($('occurrences').innerHTML,/Threshold met/)
})
function delayedImport(open,text){
  let resolve,reject
  const data=new Promise((yes,no)=>{resolve=yes;reject=no})
  const done=open({size:Buffer.byteLength(text),text:()=>data})
  return {finish(){resolve(text);return done},fail(){reject(Error('read'));return done}}
}
test('only the current draft read keeps Apply waiting, in either completion order',async()=>{
  for(const olderFirst of [true,false]){
    const view=preview()
    view.load(rainyWeek)
    a.equal(view.pending(),false)
    const older=delayedImport(view.openDraft,JSON.stringify({...rainyWeek,minutes:21}))
    a.equal(view.pending(),true)
    const newer=delayedImport(view.openDraft,JSON.stringify({...rainyWeek,minutes:34}))
    a.equal(view.pending(),true)
    if(olderFirst){
      await older.finish()
      a.equal(view.pending(),true)
      a.deepEqual(view.current(),rainyWeek)
    }
    await newer.finish()
    a.equal(view.pending(),false)
    a.equal(view.current().minutes,34)
    if(!olderFirst)await older.finish()
    a.equal(view.pending(),false)
    a.equal(view.current().minutes,34)
  }
})
test('a draft being opened must settle before reviewing or using an estimate',async()=>{
  for(const action of ['reviewEstimate','useEstimate']){
    const view=preview()
    view.load(rainyWeek)
    reviewing(view)
    const draft=delayedImport(view.openDraft,JSON.stringify(cyclic))
    view.$(action).click()
    a.equal(view.$('estimateReview').hidden,true)
    a.match(view.$('estimateMessage').textContent,/Wait for the draft/)
    a.deepEqual(view.current(),rainyWeek)
    await draft.finish()
    a.deepEqual(view.current(),cyclic)
    reviewing(view)
  }
})
test('a failed draft or forecast read clears only its own pending state',async()=>{
  for(const draftFirst of [true,false]){
    const view=preview()
    view.load(rainyWeek)
    const text=await forecastFile().text()
    const older=delayedImport(view.openForecast,text)
    const weather=delayedImport(view.openForecast,text)
    await older.finish()
    a.equal(view.pending(),true)
    const draft=delayedImport(view.openDraft,JSON.stringify(cyclic))
    const [first,last]=draftFirst?[draft,weather]:[weather,draft]
    await first.fail()
    a.equal(view.pending(),true)
    await last.fail()
    a.equal(view.pending(),false)
    a.deepEqual(view.current(),rainyWeek)
  }
})
test('a late file read cannot override a replacement, switched source, disabled rain or reopened draft',async()=>{
  const {$,load,set,openForecast,pending:waiting}=preview()
  load(rainyWeek)
  const late=await forecastFile(noon-hour).text()
  for(const action of [()=>openForecast(forecastFile()),()=>$('useSample').click(),()=>set('rainOpt',false),()=>load(rainyWeek)]){
    let finish
    const pending=openForecast({size:late.length,text:()=>new Promise(resolve=>{finish=resolve})})
    a.equal(waiting(),true)
    a.equal($('occurrences').innerHTML.match(/>Review</g)?.length,3)
    await action()
    a.equal(waiting(),false)
    const before=$('forecastMessage').textContent
    finish(late)
    await pending
    a.equal(waiting(),false)
    a.equal($('forecastMessage').textContent,before)
    if(!$('rainOpt').checked)set('rainOpt',true)
  }
  await openForecast(forecastFile())
  set('rainOpt',false)
  set('rainOpt',true)
  a.equal($('sky').disabled,true)
  a.match($('forecastMessage').textContent,/No forecast selected/)
  await openForecast(forecastFile())
  load(rainyWeek)
  a.equal($('sky').disabled,true)
  a.equal($('useSample').hidden,false)
  a.match($('forecastMessage').textContent,/No forecast selected/)
})
test('a silently disabled forecast finishes without reviving an import or leaving the loader visible',async()=>{
  for(const fail of [false,true]){
    const {$,load,openForecast,pending,set}=preview()
    load(rainyWeek)
    const file=forecastFile()
    let finish
    const reading=openForecast({...file,text:()=>new Promise((resolve,reject)=>{finish=fail?reject:resolve})})
    a.equal(pending(),true)
    $('rainOpt').checked=false
    finish(fail?Error('read'):await file.text())
    await reading
    a.equal(pending(),false)
    a.equal($('rainSettings').hidden,true)
    set('rainOpt',true)
    $('recalculate').click()
    a.match($('forecastMessage').textContent,/No forecast selected/)
    a.doesNotMatch($('occurrences').innerHTML,/Opening forecast|peak|Threshold met/)
    await openForecast(file)
    a.match($('forecastMessage').textContent,/Imported forecast/)
  }
})
test('a pending forecast read is discarded after the editor is detached',async()=>{
  const {$,load,openForecast,pending:waiting}=preview()
  load(rainyWeek)
  const pending=openForecast(forecastFile())
  $('forecastFile').isConnected=false
  await pending
  a.equal(waiting(),false)
  a.doesNotMatch($('forecastMessage').textContent,/Imported/)
  a.doesNotMatch($('occurrences').innerHTML,/peak|Threshold met/)
})
test('idle forecasts advance starts and expire after two hours without restarting a finished countdown',async()=>{
  const {$,load,advance,openForecast,watchers}=preview()
  load({...rainyWeek,plan:{...rainyWeek.plan,starts:['12:01',null,null,null]}})
  a.deepEqual(watchers(),[1,1])
  await openForecast(forecastFile())
  a.match($('occurrences').innerHTML,/Fri,? 1 Jan/)
  $('examplePlay').click()
  $('exampleJump').click()
  $('exampleJump').click()
  a.equal($('clockCaption').textContent,'Finished · sample')
  advance(noon+60000)
  a.doesNotMatch($('occurrences').innerHTML,/Fri,? 1 Jan/)
  a.match($('forecastMessage').textContent,/1 min ago/)
  a.deepEqual(watchers(),[1,1])
  advance(noon+2*hour)
  a.match($('occurrences').innerHTML,/peak/)
  advance(noon+2*hour+1)
  a.equal($('occurrences').innerHTML.match(/>Review</g)?.length,3)
  a.match($('forecastMessage').textContent,/out of date/i)
  a.equal($('clockCaption').textContent,'Finished · sample')
  a.equal($('exampleClock').textContent,'00:00')
  a.deepEqual(watchers(),[1,1])
})
test('an expired forecast leaves the cyclic calendar running with review-only advice',async()=>{
  const {$,set,advance,openForecast,watchers}=preview()
  $('cyclicMode').click()
  set('startIn','1')
  set('cycleTime','00:00')
  set('rainOpt',true)
  await openForecast(forecastFile())
  a.deepEqual(watchers(),[1,1])
  advance(noon+2*hour+1)
  a.match($('forecastMessage').textContent,/out of date/i)
  a.deepEqual(watchers(),[1,1])
  advance(Date.UTC(2027,0,2))
  a.equal($('startIn').value,'0')
  a.doesNotMatch($('occurrences').textContent,/Sat,? 2 Jan/)
  a.equal($('occurrences').innerHTML.match(/>Review</g)?.length,3)
  $('weeklyMode').click()
  a.deepEqual(watchers(),[1,1])
})
test('an imported forecast rechecks the wall clock when a suspended panel becomes visible',async()=>{
  const {$,load,setNow,visible,openForecast,watchers}=preview()
  load(rainyWeek)
  await openForecast(forecastFile())
  visible(false)
  setNow(noon+3*hour)
  visible(true)
  a.doesNotMatch($('occurrences').innerHTML,/peak|Threshold met/)
  a.match($('forecastMessage').textContent,/out of date/i)
  a.deepEqual(watchers(),[1,1])
})
test('a clock correction and a plan change cannot revive expired rain advice',async()=>{
  const {$,load,advance,setNow,set,openForecast}=preview()
  load(rainyWeek)
  await openForecast(forecastFile())
  const rows=()=>$('occurrences').innerHTML
  a.match(rows(),/Recheck.*4 mm counted/)
  advance(noon+2*hour+1)
  a.equal(rows().match(/>Review</g)?.length,3)
  setNow(noon+hour)
  $('recalculate').click()
  a.equal(rows().match(/>Review</g)?.length,3)
  $('cyclicMode').click()
  set('cycleTime','16:00')
  a.equal(rows().match(/>Review</g)?.length,3)
  a.match($('forecastMessage').textContent,/out of date/i)
  a.equal($('sky').disabled,true)
  await openForecast(forecastFile(noon+hour))
  a.match(rows(),/Recheck.*4 mm counted/)
})
test('a resumed panel counts the age at import plus elapsed time when the wall clock stalls',async()=>{
  const {$,load,setElapsed,visible,openForecast,watchers}=preview()
  load(rainyWeek)
  await openForecast(forecastFile(noon-hour))
  const rows=()=>$('occurrences').innerHTML
  a.match(rows(),/Recheck.*4 mm counted/)
  visible(false)
  setElapsed(hour+1)
  visible(true)
  a.equal(rows().match(/>Review</g)?.length,3)
  a.doesNotMatch(rows(),/peak|Threshold met/)
  a.match($('forecastMessage').textContent,/out of date/i)
  a.deepEqual(watchers(),[1,1])
})
for(const mode of ['weekly','cyclic'])test(mode+' imported advice stops when elapsed time reaches a start',async()=>{
  const view=preview(),{$}=view
  const plan=mode==='weekly'?{days:[5],starts:['12:30','13:30',null,null]}:
    {first:'2027-01-01',at:'12:30',unit:'hours',every:1}
  view.load({...rainyWeek,mode,plan})
  const original=view.encode()
  $('pauseHours').value='6'
  $('pauseCheck').open=true
  $('pauseCheck').ontoggle()
  // Include time already spent on disk. The receipt is not minute-aligned.
  await view.openForecast(forecastFile(noon-12345))
  view.setNow(noon+1800000-500)
  view.setElapsed(1800000-1)
  view.visible(true)
  a.match($('occurrences').innerHTML,/12:30.*Threshold met/)
  view.advance(noon+1800000-499)
  for(const elapsed of [1800000,1801000]){
    if(elapsed>1800000){
      view.setElapsed(elapsed)
      view.pageshow()
    }
    a.match($('occurrences').innerHTML,/12:30.*Review.*already.*13:30.*Threshold met/)
    const paused=$('pauseDays').children[0].children[1].children
    a.deepEqual(paused.slice(0,2).map(t=>t.textContent),['12:30 · Review','13:30 · Threshold met'])
    a.match($('pauseNote').textContent,/already/)
    a.equal($('pauseTiming').textContent,'')
  }
  a.equal(view.encode(),original)
  a.deepEqual(view.watchers(),[1,1])
})
test('an unchanged sample preview keeps its elapsed deadline when the calendar wakes again',()=>{
  const view=preview(),{$}=view
  view.load({...rainyWeek,minutes:10,plan:{days:[5],starts:['12:02','13:30',null,null]}})
  $('useSample').click()
  view.setNow(noon+1000)
  view.setElapsed(1500)
  view.visible(true)
  view.advance(noon+60000)
  a.match($('occurrences').innerHTML,/12:02.*Threshold met/)
  view.advance(noon+119500)
  a.match($('occurrences').innerHTML,/12:02.*Review.*already/)
  a.deepEqual(view.watchers(),[1,1])
})
test('the editor rechecks the pause end as elapsed time reaches the following start',async()=>{
  const view=preview(),{$}=view
  view.load({...rainyWeek,minutes:10,plan:{days:[5],starts:['12:30','18:01',null,null]}})
  const before=view.encode()
  $('pauseHours').value='6'
  $('pauseCheck').open=true
  $('pauseCheck').ontoggle()
  await view.openForecast(forecastFile(noon-1000))
  view.setNow(noon+59500)
  view.setElapsed(59999)
  view.visible(true)
  a.equal($('pauseSummary').textContent,'1 start · 10 min')
  a.match($('pauseNext').textContent,/18:01/)
  a.match($('pauseTiming').textContent,/received in time/)
  const blocked=()=>{
    a.match($('pauseSummary').textContent,/Review/)
    a.match($('pauseNote').textContent,/minute the pause ends/)
    for(const id of ['pauseRain','pauseNext','pauseTiming','pauseWhen'])a.equal($(id).textContent,'',id)
    a.equal($('pauseDays').children.length,0)
  }
  view.setElapsed(60000)
  view.pageshow()
  blocked()
  $('useSample').click()
  blocked()
  view.setElapsed(60100)
  await view.openForecast(forecastFile(noon+58000))
  blocked()
  a.equal(view.encode(),before)
})
for(const mode of ['weekly','cyclic'])test(mode+' cannot revive a reached start by replacing the forecast',async()=>{
  const view=preview(),{$}=view
  const plan=mode==='weekly'?{days:[5],starts:['12:30','13:30',null,null]}:
    {first:'2027-01-01',at:'12:30',unit:'hours',every:1}
  view.load({...rainyWeek,mode,minutes:10,plan})
  $('pauseCheck').open=true
  $('pauseHours').value='6'
  $('pauseCheck').ontoggle()
  const file=forecastFile(noon-12345)
  await view.openForecast(file)
  view.setNow(noon+1799500)
  view.setElapsed(1800000)
  view.visible(true)
  const blocked=()=>{
    const first=$('occurrences').innerHTML.split('13:30')[0]
    a.match(first,/12:30.*Review.*already/)
    a.doesNotMatch(first,/Threshold met/)
    a.equal($('pauseTiming').textContent,'')
    a.equal($('pauseWhen').textContent,'')
    a.match($('pauseNote').textContent,/already/)
  }
  blocked()
  const pending=view.openForecast(file)
  a.equal($('pauseTiming').textContent,'')
  await pending
  blocked()
  $('useSample').click()
  blocked()
  await view.openForecast(forecastFile(noon+1799000))
  blocked()
  view.setNow(noon+1800001)
  view.setElapsed(1800501)
  view.pageshow()
  a.match($('occurrences').innerHTML,/13:30.*Threshold met/)
  a.match($('pauseNote').textContent,/progress/)
})
test('a corrected wall clock permits fresh file advice without keeping an erroneous future date',async()=>{
  const view=preview(),{$}=view
  view.load({...rainyWeek,plan:{days:[5],starts:['12:30',null,null,null]}})
  await view.openForecast(forecastFile())
  view.setNow(noon+hour)
  view.setElapsed(10)
  view.visible(true)
  a.match($('forecastMessage').textContent,/Clock changed/)
  view.setNow(noon+20)
  view.setElapsed(20)
  await view.openForecast(forecastFile())
  a.match($('occurrences').innerHTML,/12:30.*Threshold met/)
})
for(const mode of ['weekly','cyclic'])test(mode+' clock rollback cannot restore advice for a passed start',async()=>{
  const {$,load,encode,advance,setNow,setElapsed,visible,pageshow,openForecast,watchers}=preview()
  const plan=mode==='weekly'?{...rainyWeek.plan,starts:['12:30',null,null,null]}:
    {first:'2027-01-01',at:'12:30',unit:'days',every:1}
  load({...rainyWeek,mode,plan})
  const original=encode()
  const rows=()=>$('occurrences').innerHTML
  await openForecast(forecastFile())
  a.match(rows(),/Fri,? 1 Jan.*12:30.*Threshold met/)
  advance(noon+31*60000)
  a.doesNotMatch(rows(),/Fri,? 1 Jan/)
  if(mode==='weekly')visible(false)
  setNow(noon+10*60000)
  setElapsed(32*60000)
  if(mode==='weekly')visible(true)
  else pageshow()
  const review=()=>{
    a.equal(rows().match(/>Review</g)?.length,3)
    a.doesNotMatch(rows(),/peak|Threshold met/)
    a.match($('forecastMessage').textContent,/clock/i)
    a.equal($('sky').disabled,true)
  }
  review()
  a.deepEqual(watchers(),[1,1])
  setNow(noon+32*60000)
  $('recalculate').click()
  review()
  a.equal(encode(),original)
  await openForecast(forecastFile(noon+32*60000))
  a.match(rows(),/peak/)
  $('useSample').click()
  a.equal($('sky').disabled,false)
  a.match(rows(),/Threshold met/)
})
for(const mode of ['weekly','cyclic'])test(mode+' cannot revive a passed start with a small backward step',async()=>{
  for(const [past,delta,back] of [[500,500,900],[1950,0,1900]]){
    const {$,load,openForecast,setNow,setElapsed}=preview()
    const plan=mode==='weekly'?{...rainyWeek.plan,starts:['12:30',null,null,null]}:
      {first:'2027-01-01',at:'12:30',unit:'days',every:1}
    load({...rainyWeek,mode,plan})
    await openForecast(forecastFile())
    const check=(wall,tick)=>{
      setNow(noon+1800000+wall)
      setElapsed(1800000+tick)
      $('recalculate').click()
      return $('occurrences').innerHTML
    }
    const after=check(past,delta)
    a.doesNotMatch(after,/Fri,? 1 Jan/)
    a.match(after,/peak/)
    const reversed=check(-back,delta+100)
    a.doesNotMatch(reversed,/Threshold met|peak/)
    a.equal(reversed.match(/>Review</g)?.length,3)
    a.match($('forecastMessage').textContent,/clock/i)
    a.doesNotMatch(check(5000,5000),/Threshold met|peak/)
  }
})
for(const phase of ['reading','displaying'])test('two seconds of clock skew tolerated while '+phase+' a forecast',async()=>{
  for(const drift of [0,2000,-2000,2001,-2001]){
    const {$,load,openForecast,setNow,setElapsed}=preview()
    load(rainyWeek)
    const file=forecastFile(noon-hour)
    let finish
    const pending=openForecast({...file,text:()=>new Promise(resolve=>{finish=resolve})})
    const move=()=>{
      // A slow read or a delayed refresh is fine when both clocks advance.
      setElapsed(90000)
      setNow(noon+90000+drift)
    }
    if(phase==='reading')move()
    finish(await file.text())
    await pending
    if(phase==='displaying')move()
    $('recalculate').click()
    const rows=$('occurrences').innerHTML
    if(Math.abs(drift)<=2000){
      a.match(rows,/Recheck.*4 mm counted/,String(drift))
      a.match($('forecastMessage').textContent,/61 min ago/)
    }else{
      a.equal(rows.match(/>Review</g)?.length,3,String(drift))
      a.match($('forecastMessage').textContent,/clock/i)
    }
  }
})
test('replacing or disabling the forecast keeps one calendar clock and detaching stops it',async()=>{
  const {$,load,set,advance,openForecast,watchers}=preview()
  load(rainyWeek)
  for(const action of [()=>$('useSample').click(),()=>load(rainyWeek),()=>set('rainOpt',false)]){
    await openForecast(forecastFile())
    await openForecast(forecastFile())
    a.deepEqual(watchers(),[1,1])
    action()
    a.deepEqual(watchers(),[1,1])
  }
  set('rainOpt',true)
  await openForecast(forecastFile())
  $('forecastFile').isConnected=false
  advance(noon+60000)
  a.deepEqual(watchers(),[0,0])
  const limited=preview(false)
  limited.load(rainyWeek)
  await limited.openForecast(forecastFile())
  a.match(limited.$('occurrences').innerHTML,/Recheck.*4 mm counted/)
  limited.setNow(noon+3*hour)
  limited.$('recalculate').click()
  a.doesNotMatch(limited.$('occurrences').innerHTML,/peak|Threshold met/)
})
test('a slow draft import cannot erase a newer forecast selection, even after returning to samples',async()=>{
  const {$,load,openForecast,openDraft,current,pending:waiting}=preview()
  load(rainyWeek)
  const text=JSON.stringify({...rainyWeek,minutes:25})
  for(const sample of [false,true]){
    let finish
    const pending=openDraft({size:text.length,text:()=>new Promise(resolve=>{finish=resolve})})
    a.equal(waiting(),true)
    await openForecast(forecastFile())
    a.equal(waiting(),false)
    a.match($('draftMessage').textContent,/forecast/i)
    if(sample)$('useSample').click()
    finish(text)
    await pending
    a.equal(current().minutes,rainyWeek.minutes)
    a.match($('draftMessage').textContent,/forecast/i)
    a.equal($('sky').disabled,!sample)
  }
  await openForecast(forecastFile())
  await openDraft({size:text.length,text:async()=>text})
  a.equal(current().minutes,25)
  a.equal($('sky').disabled,true)
  a.match($('forecastMessage').textContent,/No forecast selected/)
  a.match($('draftMessage').textContent,/Draft opened/)
})
