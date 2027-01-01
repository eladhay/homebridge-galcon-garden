'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {open,saved,estimate,settle,deferred}=require('./weekly-editor-fixture.cjs')
const trusted={isTrusted:true}
function hourly(midnight=Date.UTC(2027,0,1)){
  return {utc_offset_seconds:0,hourly_units:{time:'unixtime',rain:'mm',showers:'mm',precipitation_probability:'%'},
    hourly:{time:Array.from({length:168},(_,i)=>midnight/1000+i*3600),
      rain:Array(168).fill(1),showers:Array(168).fill(0),precipitation_probability:Array(168).fill(90)}}
}

async function editor(options={}){
  const ui=await open({weather:true,...options}),{$,field}=ui
  field('programs').open=true
  $('rainOpt').checked=true
  $('rainOpt').oninput()
  const panel=$('areaPanel')
  panel.open=true
  panel.ontoggle()
  function place(){
    $('areaLat').value='52.543'
    $('areaLon').value='-13.478'
    $('areaLon').oninput()
  }
  function approve(){
    place()
    a.equal($('areaConsent').disabled,false,$('areaStatus').textContent)
    $('areaConsent').checked=true
    $('areaConsent').onchange(trusted)
    a.equal($('areaCheck').disabled,false)
  }
  const sent=[]
  function wired(){
    const frame=panel.children.at(-1)
    a.equal(frame.sandbox,'allow-scripts')
    a.equal(frame.referrerpolicy,'no-referrer')
    frame.contentWindow={postMessage(args,target,[port]){sent.push({args:JSON.parse(JSON.stringify(args)),target,port:port.reply})}}
    return {frame,send:frame.onload}
  }
  function begin(){
    approve()
    $('areaCheck').onclick(trusted)
    a.ok(ui.panel.pending())
    return wired()
  }
  function delay(minutes){
    $('areaLater').checked=true
    $('areaLater').onchange(trusted)
    if(minutes!==undefined){
      $('areaLead').value=String(minutes)
      $('areaLead').onchange(trusted)
    }
  }
  function later(minutes){
    delay(minutes)
    approve()
    $('areaCheck').onclick(trusted)
    a.ok(ui.panel.pending())
    a.equal(panel.children.length,0)
    a.match($('areaStatus').textContent,/Scheduled/)
  }
  return {...ui,place,approve,begin,delay,later,wired,sent}
}

const due=6.5*3600000
const storedWeek={state:'program',pattern:'weekly',line:'Garden Weekly estimate | Mon Wed Fri | Start 1 | 07:00 | 1 min'}
const storedCycle={state:'program',pattern:'cyclic',days:3,delay:0,at:'07:00',minutes:1}
const pausePreview=/Preview only|Pause end|paused until|Next start \d/i
const fridayPreview='\n\nPreview only · Separate example\nOne start covered if paused until 2027-01-01 07:02\nNext start 2027-01-04 07:00 (UTC)'
const cyclicPreview='\n\nPreview only · What if a pause ended at 2027-01-01 07:02?\nOnly the assumed first start would fall within it.\nNext projected start 2027-01-04 07:00 (UTC). Garden sent no pause.'
const wetResult='Threshold met · 12 mm counted at 60% or higher. Target 2 mm.'
async function readSchedule({state,field},reply){
  field('stored').open=true
  state.answer=()=>reply
  await field('read-program').onclick()
}
async function withWeather({cyclic=false,manual=false,when=due,wet=true,pageEvents,integrated=false,missing}={}){
  const ui=await editor({blocks:[{...saved,enableControl:manual}],pageEvents,integrated,missing})
  if(cyclic)ui.$('cyclicMode').onclick()
  await ui.advance(when)
  ui.begin().send()
  const sample=hourly()
  if(!wet)sample.hourly.rain.fill(0)
  ui.sent[0].port.onmessage({data:sample})
  return ui
}
test('a cached display can read the program and guidance but cannot show a forecast without credit',async()=>{
  for(const cyclic of [false,true])for(const measured of [false,true]){
    const ui=measured?await withWeather({cyclic}):await editor()
    if(!measured&&cyclic)ui.$('cyclicMode').onclick()
    const {panel,state,sent}=ui,draft=panel.encode()
    const started=Date.UTC(2027,0,1)+(measured?due:0)
    const summary=panel.observeStored(cyclic?storedCycle:storedWeek,started,()=>true)
    a.equal(summary.pattern,cyclic?'cyclic':'weekly')
    a.equal(summary.at,'07:00')
    a.equal(summary.current(),true)
    if(measured){
      a.equal(summary.rain,undefined)
      a.match(summary.forecast.result,/12 mm counted/)
      a.equal(typeof summary.forecast.credit,'function')
    }else{
      a.match(summary.rain.result,/Sample weather/)
      a.equal(summary.forecast,undefined)
    }
    a.equal(panel.encode(),draft)
    a.equal(state.writes,0)
    a.deepEqual(state.calls,[])
    a.equal(sent.length,Number(measured))
  }
})
test('an older page without the credit still shows the program and review messages',async()=>{
  for(const withData of [false,true]){
    const opts={missing:'stored-credit'}
    const ui=withData?await withWeather(opts):await editor(opts)
    const {field,state,sent}=ui
    await readSchedule(ui,storedWeek)
    a.equal(field('stored-card').hidden,false)
    a.equal(field('stored-time').textContent,'07:00')
    a.equal(field('stored-rain').hidden,withData)
    if(withData)a.equal(field('stored-rain-result').textContent,'')
    else a.match(field('stored-rain-result').textContent,/Sample weather/)
    a.equal(state.writes,0)
    a.deepEqual(state.calls.map(([path])=>path),['/program-status'])
    a.equal(sent.length,Number(withData))
  }
})
test('a stored reading compares the matching first start with the received forecast, preserving access and the draft',async()=>{
  for(const manual of [true,false])for(const cyclic of [true,false])for(const wet of [true,false]){
    const ui=await withWeather({manual,cyclic,wet}),{field,state,panel}=ui
    const draft=panel.encode()
    await readSchedule(ui,cyclic?storedCycle:storedWeek)
    a.equal(field('stored-rain').hidden,false)
    const credit=field('stored-credit')
    a.equal(credit.hidden,false)
    a.deepEqual(Array.from(credit.innerHTML.matchAll(/<a href="([^"]+)" rel="noopener noreferrer" target="_blank" referrerpolicy="no-referrer">([^<]+)<\/a>/g),
      ([,url,label])=>[url,label]),[['https://open-meteo.com/','Open-Meteo'],['https://creativecommons.org/licenses/by/4.0/','CC BY 4.0']])
    a.match(credit.innerHTML,/Garden calculates the advice/)
    a.equal(credit.innerHTML.match(/<a\b/g).length,2)
    a.match(field('stored-when').textContent,/2027-01-01.*07:00.*UTC/)
    a.match(field('stored-when').textContent,cyclic?/Assumed/:/Estimated/)
    a.match(field('stored-rain-result').textContent,wet?/Threshold met.*12 mm/:/Below threshold.*0 mm/)
    a.match(field('stored-rain-result').textContent,/60%.*2 mm/)
    if(wet)a.equal(field('stored-rain-result').textContent,wetResult+(cyclic?cyclicPreview:fridayPreview))
    else a.doesNotMatch(field('stored-rain-result').textContent,pausePreview)
    a.equal(panel.encode(),draft)
    a.equal(state.writes,0)
    a.equal(field('control').checked,manual)
    a.deepEqual(state.calls.map(([path])=>path),[manual?'/view-program':'/program-status'])
    a.equal(ui.sent.length,1)
    field('stored').open=false
    field('stored').ontoggle()
    a.ok(field('stored-rain').hidden)
    a.equal(credit.hidden,true)
    a.equal(credit.innerHTML,'')
    a.equal(field('stored-rain-result').textContent,'')
  }
})
for(const timing of ['before','during','after']){
  test('days without a release time '+timing+' a stored Weekly or Cyclic read keep the forecast but omit exact coverage',async()=>{
    for(const manual of [false,true])for(const cyclic of [false,true]){
      const ui=await withWeather({manual,cyclic}),{$,field,state,panel}=ui
      const preview=cyclic?cyclicPreview:fridayPreview
      const draft=panel.encode(),gate=deferred()
      $('pauseCheck').open=true
      $('pauseUntil').value='2027-01-01T07:02'
      const host=field('planner')
      host.shadowRoot={getElementById:$}
      function select(value){
        const picker=$('pauseHours')
        picker.value=value
        // Browser input crosses the shadow boundary before the change handler.
        field('fields').oninput({type:'input',target:host,composedPath:()=>[picker,host]})
        picker.onchange()
      }
      select(timing==='before'?'days':'until')
      const reading=readSchedule(ui,gate.promise)
      await settle()
      a.equal(state.calls.length,1)
      if(timing==='during')select('days')
      gate.resolve(cyclic?storedCycle:storedWeek)
      await reading
      const shown=()=>field('stored-rain-result').textContent
      if(timing==='after'){
        a.equal(shown(),wetResult+preview)
        select('days')
      }
      a.equal($('pauseSummary').textContent,'Suspension end unknown')
      a.match($('pauseNext').textContent,/Next draft start.*Following draft start/)
      a.equal(field('stored-rain').hidden,false)
      a.equal(shown(),wetResult+'\n\nSuspension end unknown. Check Rain off in Galcon BT.')
      a.doesNotMatch(shown(),pausePreview)
      select('until')
      a.equal(shown(),wetResult+preview)
      a.equal(panel.encode(),draft)
      a.equal(field('control').checked,manual)
      a.equal(state.writes,0)
      a.deepEqual(state.calls.map(([path])=>path),[manual?'/view-program':'/program-status'])
      a.equal(ui.sent.length,1)
    }
  })
}
test('only the mounted pause controls can change without retiring the stored card',async()=>{
  for(const source of ['planMinutes','copy','missing','different target']){
    const ui=await withWeather(),{$,field}=ui
    const host=field('planner')
    host.shadowRoot={getElementById:$}
    await readSchedule(ui,storedWeek)
    a.equal(field('stored-rain').hidden,false)
    const bubble=(target,origin)=>field('fields').oninput({type:'input',target,composedPath:()=>[origin,host]})
    bubble(host,$('pauseUntil'))
    a.equal(field('stored-rain').hidden,false)
    if(source==='missing')field('fields').oninput({type:'input',target:host})
    else if(source==='different target')bubble(field('name'),$('pauseHours'))
    else bubble(host,source==='copy'?{id:'pauseHours'}:$(source))
    a.equal(field('stored-rain').hidden,true)
    a.equal(field('stored-card').hidden,true)
    a.equal(ui.state.writes,0)
  }
})
test('silently restored days without a release time cannot keep or renew a stored Weekly pause',async()=>{
  const ui=await withWeather(),{$,field}=ui
  await readSchedule(ui,storedWeek)
  const shown=()=>field('stored-rain-result').textContent
  a.equal(shown(),wetResult+fridayPreview)
  $('pauseHours').value='days'
  await ui.advance(500)
  a.match(shown(),/Threshold met.*12 mm/)
  a.doesNotMatch(shown(),pausePreview)
  await ui.advance(300000)
  $('pauseHours').value='until'
  $('pauseHours').onchange()
  a.ok(field('stored-rain').hidden)
  a.equal(shown(),'')
  a.equal(ui.state.calls.length,1)
  a.equal(ui.sent.length,1)
})
test('silently restoring an end time alongside a changed draft cannot reveal a stored pause',async()=>{
  const ui=await withWeather(),{$,field}=ui
  $('pauseHours').value='days'
  await readSchedule(ui,storedWeek)
  $('planMinutes').value='2'
  $('pauseHours').value='until'
  $('pauseUntil').value='2027-01-01T07:02'
  await ui.advance(500)
  a.ok(field('stored-rain').hidden)
  a.equal(field('stored-rain-result').textContent,'')
  a.equal(ui.state.calls.length,1)
  a.equal(ui.sent.length,1)
})
for(const [id,value,cyclic] of [
  ['planZone','Europe/Paris'],['planMinutes','3'],['chance','80%'],
  ['cycleDuration','3',true],['startIn','2',true]
]){
  test('a silent change to '+id+' retires the stored forecast on the next check without a pause edit',async()=>{
    for(const manual of [false,true]){
      const ui=await withWeather({manual,cyclic}),{$,field,state}=ui
      await readSchedule(ui,cyclic?storedCycle:storedWeek)
      a.match(field('stored-rain-result').textContent,/Threshold met/)
      const before=$(id).value
      a.notEqual(before,value)
      $(id).value=value
      await ui.advance(500)
      a.ok(field('stored-rain').hidden)
      a.equal(field('stored-rain-result').textContent,'')
      a.equal(field('stored-when').textContent,'')
      $(id).value=before
      await ui.advance(500)
      a.ok(field('stored-rain').hidden)
      a.equal(field('stored-card').hidden,false)
      a.equal(field('control').checked,manual)
      a.equal(state.writes,0)
      a.deepEqual(state.calls.map(([path])=>path),[manual?'/view-program':'/program-status'])
      a.equal(ui.sent.length,1)
    }
  })
}
test('a stored one-start example is distinct from the exact end chosen for the draft',async()=>{
  const ui=await withWeather(),{$,field}=ui
  await readSchedule(ui,storedWeek)
  $('pauseCheck').open=true
  $('pauseHours').value='until'
  $('pauseUntil').value='2027-01-01T06:55'
  $('pauseHours').onchange()
  a.match($('pauseSummary').textContent,/^0 starts/)
  a.match(field('stored-rain-result').textContent,/Separate example\nOne start covered if paused until 2027-01-01 07:02/)
  a.equal(ui.state.calls.length,1)
  a.equal(ui.sent.length,1)
  a.equal(ui.state.writes,0)
})
test('one stored Weekly pause spans local midnight without assigning weather to the following start',async()=>{
  const ui=await editor(),{$,field,state,panel}=ui
  $('planZone').value='Asia/Kathmandu'
  $('enable0').checked=false
  $('enable3').checked=true
  $('time4').value='23:58'
  $('planMinutes').value='3'
  $('planMinutes').oninput()
  await ui.advance((17*60+43)*60000)
  const draft=panel.encode(),data=hourly()
  // 23:58 local is 18:13 UTC. The final covered hour ends at 07:00 UTC on Saturday.
  for(const values of Object.values(data.hourly))values.length=32
  ui.begin().send()
  ui.sent[0].port.onmessage({data})
  await readSchedule(ui,{...storedWeek,line:'Garden Weekly estimate | Mon Wed Fri | Start 4 | 23:58 | 3 min'})
  a.equal(field('stored-rain').hidden,false)
  a.equal(field('stored-rain-result').textContent,wetResult+
    '\n\nPreview only · Separate example\nOne start covered if paused until 2027-01-02 00:02\nNext start 2027-01-04 23:58 (Asia/Kathmandu)')
  a.equal(panel.encode(),draft)
  a.equal(ui.sent.length,1)
  a.deepEqual(state.calls.map(([path])=>path),['/program-status'])
  a.equal(state.writes,0)
})
test('a wet later start or a forecast ending one hour early cannot supply a stored Weekly or Cyclic pause',async()=>{
  for(const incomplete of [false,true])for(const cyclic of [false,true]){
    const ui=await editor(),{$,field,state}=ui,data=hourly()
    if(cyclic)$('cyclicMode').onclick()
    await ui.advance(5.5*3600000)
    // A check at 05:30 needs hours ending 07–18. This start needs 08–19.
    if(incomplete)for(const values of Object.values(data.hourly))values.length=19
    else data.hourly.rain.fill(0,8,20)
    ui.begin().send()
    ui.sent[0].port.onmessage({data})
    a.match($('areaStatus').textContent,/Forecast ready/)
    await readSchedule(ui,cyclic?storedCycle:storedWeek)
    const result=field('stored-rain-result').textContent
    a.match(result,incomplete?/forecast coverage/i:/Below threshold.*0 mm/)
    a.doesNotMatch(result,pausePreview)
    a.equal(ui.sent.length,1)
    a.deepEqual(state.calls.map(([path])=>path),['/program-status'])
    a.equal(state.writes,0)
  }
})
async function localCycle(now,zone,{at='01:00',days=3,delay=0,minutes=1}={}){
  const ui=await editor(),{$,state,panel}=ui
  await ui.advance(now-Date.UTC(2027,0,1))
  $('planZone').value=zone
  $('cyclicMode').onclick()
  $('cycleTime').value=at
  $('cycleDuration').value='00:'+String(minutes).padStart(2,'0')
  $('interval').value=String(days)
  $('startIn').value=String(delay)
  $('startIn').oninput()
  const draft=panel.encode()
  ui.begin().send()
  ui.sent[0].port.onmessage({data:hourly(now-now%86400000)})
  await readSchedule(ui,{...storedCycle,days,delay,minutes,at})
  a.equal(panel.encode(),draft)
  a.equal(ui.sent.length,1)
  a.deepEqual(state.calls.map(([path])=>path),['/program-status'])
  a.equal(state.writes,0)
  return ui
}
test('stored Cyclic projects from the assumed garden date and keeps the following start outside the weather comparison',async()=>{
  for(const days of [3,4,6]){
    // 23:30 locally. The entire first run takes place tomorrow but on the same UTC date.
    const {field}=await localCycle(Date.UTC(2027,0,1,17,45),'Asia/Kathmandu',{days,delay:1,minutes:59})
    a.equal(field('stored-when').textContent,'Assumed first start · 2027-01-02 01:00 · Asia/Kathmandu')
    a.equal(field('stored-rain-result').textContent,wetResult+
      '\n\nPreview only · What if a pause ended at 2027-01-02 02:00?\nOnly the assumed first start would fall within it.\nNext projected start 2027-01-0'+(days+2)+' 01:00 (Asia/Kathmandu). Garden sent no pause.')
  }
  const {field}=await localCycle(Date.UTC(2027,0,1,22,30),'UTC',{at:'23:00',minutes:59})
  a.match(field('stored-rain-result').textContent,/ended at 2027-01-02 00:00\?[^]*Next projected start 2027-01-04 23:00/)
})
test('stored Cyclic withdraws its assumed date at garden midnight even before the next minute tick',async()=>{
  for(const skew of [0,500,-500]){
    const ui=await localCycle(Date.UTC(2027,0,1,18,14,59),'Asia/Kathmandu',{delay:1})
    a.match(ui.field('stored-rain-result').textContent,/What if a pause/)
    await ui.advance(skew,true)
    await ui.advance(skew>0?500:1000)
    a.equal(ui.field('stored-rain').hidden,true,'clock difference '+skew)
    a.equal(ui.field('stored-rain-result').textContent,'')
    a.equal(ui.sent.length,1)
    a.equal(ui.state.calls.length,1)
    a.equal(ui.state.writes,0)
  }
})
test('stored Cyclic cannot assume an exact pause across ambiguous starts, a missing end or a clock shift',async()=>{
  for(const [now,options] of [
    [Date.UTC(2027,10,4,4,30),{}], // The next 01:00 occurs twice.
    [Date.UTC(2027,10,5,10,30),{at:'07:00'}], // Both starts are unique, but the offset changes.
    [Date.UTC(2027,2,14,5,30),{minutes:59}] // There is no 02:00 that morning.
  ]){
    const {field}=await localCycle(now,'America/New_York',options)
    a.equal(field('stored-rain-result').textContent,wetResult)
  }
})
test('stored Cyclic requires the unchanged active draft and the assumed first start still ahead',async()=>{
  for(const change of ['time','minutes','delay','interval','hours','overdue','expired','silent','partial']){
    const ui=await withWeather({cyclic:true,when:change==='overdue'?7*3600000:change==='expired'?0:due})
    const {$,field}=ui
    const record={...storedCycle}
    if(change==='time')record.at='08:00'
    if(change==='minutes')record.minutes=2
    if(change==='delay')record.delay=1
    if(change==='interval'){$('interval').value='4';$('interval').oninput()}
    if(change==='hours'){$('unit').value='hours';$('unit').oninput()}
    if(change==='silent')$('startIn').value='1'
    if(change==='partial')delete record.delay
    await readSchedule(ui,record)
    if(change==='partial')a.equal(field('stored-card').hidden,true)
    a.doesNotMatch(field('stored-rain-result').textContent||'',pausePreview,change)
    a.equal(ui.state.writes,0,change)
    a.equal(ui.sent.length,1,change)
    a.equal(ui.state.calls.length,1,change)
  }
})
test('an ambiguous following start leaves only the first stored Weekly forecast',async()=>{
  const ui=await editor(),{$,field,state}=ui,friday=Date.UTC(2027,10,5)
  await ui.advance(friday-Date.UTC(2027,0,1)+5*3600000)
  // Friday 01:30 is unique. Sunday 01:30 occurs twice when New York leaves daylight saving.
  $('planZone').value='America/New_York'
  $('planTime').value='01:30'
  $('day0').onclick()
  ui.begin().send()
  ui.sent[0].port.onmessage({data:hourly(friday)})
  await readSchedule(ui,{...storedWeek,line:'Garden Weekly estimate | Sun Mon Wed Fri | Start 1 | 01:30 | 1 min'})
  a.match(field('stored-when').textContent,/2027-11-05.*01:30.*America\/New_York/)
  a.equal(field('stored-rain-result').textContent,wetResult)
  a.equal(ui.sent.length,1)
  a.deepEqual(state.calls.map(([path])=>path),['/program-status'])
  a.equal(state.writes,0)
})
test('the timer card cannot use fictional rain or reassociate a forecast with different timing',async()=>{
  for(const reason of ['off','sample','time','slot','day','duration','second start','different mode','too early','restored','old','scenario']){
    const ui=['off','sample'].includes(reason)?await editor():await withWeather({when:reason==='too early'?0:due})
    const {field,$}=ui
    let row={...storedWeek}
    if(reason==='off'){$('rainOpt').checked=false;$('rainOpt').oninput()}
    if(reason==='time')row.line=row.line.replace('07:00','07:01')
    if(reason==='slot')row.line=row.line.replace('Start 1','Start 2')
    if(reason==='day')row.line=row.line.replace('Mon ','')
    if(reason==='duration')row.line=row.line.replace('1 min','2 min')
    if(reason==='second start'){$('time2').value='08:31';$('enable1').checked=true;$('enable1').oninput()}
    if(reason==='different mode')row=storedCycle
    if(reason==='restored')$('chance').value='80%'
    if(reason==='old')await ui.advance(7200001)
    if(reason==='scenario'){$('planScenario').value='busy';$('planScenario').oninput()}
    await readSchedule(ui,row)
    a.ok(!field('stored-card').hidden,reason)
    a.equal(field('stored-rain').hidden,['off','restored'].includes(reason),reason)
    a.doesNotMatch(field('stored-rain-result').textContent,/Threshold met|Below threshold|mm/,reason)
    a.doesNotMatch(field('stored-rain-result').textContent,pausePreview,reason)
    if(reason==='too early')a.match(field('stored-rain-result').textContent,/expire/i)
    if(reason==='slot')a.match(field('stored-rain-result').textContent,/differ/i)
    if(reason==='sample')a.match(field('stored-rain-result').textContent,/forecast/i)
    if(reason!=='too early'){
      a.equal(field('stored-credit').hidden,true,reason)
      a.equal(field('stored-credit').innerHTML,'',reason)
    }
    a.equal(ui.state.writes,0,reason)
    a.deepEqual(ui.state.calls.map(([path])=>path),['/program-status'],reason)
    a.equal(ui.sent.length,['off','sample'].includes(reason)?0:1,reason)
  }
})
test('silently restored Ready and idle requires an explicit refresh before a timer forecast',async()=>{
  const ui=await withWeather(),{$,field}=ui
  $('planScenario').value='busy'
  $('planScenario').oninput()
  $('planScenario').value='good'
  await readSchedule(ui,storedWeek)
  a.match(field('stored-rain-result').textContent,/refresh the preview/)
  a.doesNotMatch(field('stored-rain-result').textContent,pausePreview)
  $('recalculate').onclick()
  await readSchedule(ui,storedWeek)
  a.equal(field('stored-rain-result').textContent,wetResult+fridayPreview)
})
test('the stored forecast follows the preview clock and cannot survive a silent restore or a non-input edit',async()=>{
  for(const reason of ['day','mode','off','sample','silent','clock','conflict','area','settings']){
    const ui=await withWeather(),{field,$}=ui
    await readSchedule(ui,storedWeek)
    await ui.advance(60000)
    a.equal(field('stored-rain-result').textContent,wetResult+fridayPreview)
    if(reason==='day')$('day1').onclick()
    if(reason==='mode')$('cyclicMode').onclick()
    if(reason==='off'){$('rainOpt').checked=false;$('rainOpt').oninput()}
    if(reason==='sample')$('useSample').onclick()
    if(reason==='silent'){$('chance').value='80%';await ui.advance(60000)}
    if(reason==='clock'){await ui.advance(240000,true);await ui.advance(60000)}
    if(reason==='conflict')ui.panel.interruptedStored()
    if(reason==='area')ui.place()
    if(reason==='settings')ui.panel.holdAdvice()
    a.ok(field('stored-rain').hidden,reason)
    a.equal(field('stored-rain-result').textContent,'',reason)
    a.equal(ui.sent.length,1)
    a.equal(ui.state.calls.length,1)
  }
})
test('a new read retires the pause immediately and a pending edit cannot revive it',async()=>{
  const ui=await withWeather(),{$,field,state}=ui,gate=deferred()
  await readSchedule(ui,storedWeek)
  a.equal(field('stored-rain-result').textContent,wetResult+fridayPreview)
  const reading=readSchedule(ui,gate.promise)
  await settle()
  a.ok(field('stored-rain').hidden)
  a.equal(field('stored-rain-result').textContent,'')
  $('planMinutes').value='2'
  $('planMinutes').oninput()
  gate.resolve(storedWeek)
  await reading
  a.doesNotMatch(field('stored-rain-result').textContent,pausePreview)
  a.equal(ui.sent.length,1)
  a.deepEqual(state.calls.map(([path])=>path),['/program-status','/program-status'])
  a.equal(state.writes,0)
})
test('a read crossing the planned start keeps the timer record without offering a later rain decision',async()=>{
  for(const cyclic of [false,true]){
    const ui=await withWeather({when:7*3600000-15000,cyclic}),{state,field}=ui,gate=deferred()
    const reading=readSchedule(ui,gate.promise)
    await settle()
    a.equal(state.calls.length,1)
    await ui.advance(20000)
    gate.resolve(cyclic?storedCycle:storedWeek)
    await reading
    a.equal(field('stored-time').textContent,'07:00')
    a.doesNotMatch(field('stored-rain-result').textContent,/Threshold met|Below threshold|mm/)
    a.doesNotMatch(field('stored-rain-result').textContent,pausePreview)
    a.equal(ui.sent.length,1)
    a.equal(state.writes,0)
  }
})
test('a forecast comparison ends on the start or the five-minute read deadline and never moves to another start',async()=>{
  for(const gap of [1,30]){
    const ui=await withWeather({when:7*3600000-gap*60000}),{field}=ui
    await readSchedule(ui,storedWeek)
    a.equal(field('stored-rain-result').textContent,wetResult+fridayPreview)
    await ui.advance(Math.min(gap,5)*60000)
    a.ok(field('stored-rain').hidden)
    a.equal(field('stored-rain-result').textContent,'')
    a.equal(field('stored-time').textContent,'07:00')
    a.equal(ui.sent.length,1)
    a.equal(ui.state.calls.length,1)
  }
})
function noRainAfterVisit({field,state,sent},manual=false){
  a.equal(sent.length,1)
  a.deepEqual(state.calls.map(([path])=>path),[manual?'/view-program':'/program-status'])
  a.equal(state.writes,0)
  a.equal(state.canSave,false)
  a.equal(field('control').checked,manual)
  a.equal(field('stored-rain').hidden,true)
  a.equal(field('stored-when').textContent,'')
  a.equal(field('stored-rain-result').textContent,'')
}
for(const wake of ['focus','pageshow','resume','timer'])for(const gap of [1,30]){
  const deadline=gap===1?'first start':'five-minute read deadline'
  test('stored Weekly rain preview clears on '+wake+' after sleep past the '+deadline,async()=>{
    const pageEvents={}
    const ui=await withWeather({when:7*3600000-gap*60000,pageEvents}),{field}=ui
    await readSchedule(ui,storedWeek)
    a.equal(field('stored-rain').hidden,false)
    a.equal(field('stored-rain-result').textContent,wetResult+fridayPreview)
    // Suspend local timers and the elapsed clock. Only wall time crosses the deadline.
    await ui.advance(Math.min(gap,5)*60000+1,true)
    if(wake==='timer')await ui.advance(500)
    else pageEvents[wake]()
    noRainAfterVisit(ui)
  })
}
for(const leave of ['close and reopen','hide and return'])for(const pending of [false,true]){
  test('stored Weekly rain cannot return after '+leave+' with a '+(pending?'pending':'visible')+' result',async()=>{
    for(const manual of [false,true]){
      const pageEvents={},gate=deferred()
      const ui=await withWeather({manual,pageEvents,integrated:true}),{field,document}=ui
      // The fixture creates fields lazily. Mirror the initially empty, hidden rain box.
      field('stored-rain').hidden=true
      field('stored-when').textContent=field('stored-rain-result').textContent=''
      const reading=readSchedule(ui,gate.promise)
      await settle()
      a.equal(ui.state.calls.length,1)
      if(!pending){
        gate.resolve(storedWeek)
        await reading
        a.equal(field('stored-rain').hidden,false)
        a.equal(field('stored-rain-result').textContent,wetResult+fridayPreview)
      }
      if(leave==='close and reopen'){
        // The browser can combine both changes into a single toggle while open.
        const details=field('stored')
        details.open=false
        details.open=true
        pageEvents.stored?.([{attributeName:'open',oldValue:''},{attributeName:'open',oldValue:null}])
        details.ontoggle()
      }else{
        document.hidden=true
        pageEvents.visibilitychange()
        document.hidden=false
        pageEvents.visibilitychange()
      }
      if(pending){
        gate.resolve(storedWeek)
        await reading
      }
      noRainAfterVisit(ui,manual)
    }
  })
}
test('timing edits preserve pending and completed timer comparisons over an existing forecast',async()=>{
  for(const cyclic of [false,true])for(const change of ['areaLead','areaLater']){
    const ui=await editor(),{$,state,panel}=ui,gate=deferred()
    if(cyclic)$('cyclicMode').onclick()
    await ui.advance(370*60000)
    ui.begin().send()
    ui.sent[0].port.onmessage({data:hourly()})
    ui.delay(30)
    a.match($('occurrences').innerHTML,/Threshold met/)
    a.match($('occurrences').innerHTML,/One-time forecast[^<]*Garden sent no pause\./)
    const draft=panel.encode()
    state.answer=()=>gate.promise
    if(cyclic){
      $('confirmCycleDays').checked=true
      $('confirmCycleDays').oninput()
    }
    const read=cyclic?$('readCycleDays').onclick():ui.read()
    await settle()
    a.equal(state.calls.length,1)
    if(change==='areaLead')$('areaLead').value='15'
    else $('areaLater').checked=false
    $(change).onchange(trusted)
    gate.resolve(cyclic?{state:'interval',days:4}:estimate)
    await read
    for(const after of [false,true]){
      if(after)ui.delay(90)
      a.equal($('programDifference').hidden,false,change+' '+(cyclic?'Cyclic':'Weekly'))
      a.doesNotMatch($('occurrences').innerHTML,/Threshold met/)
      a.equal(panel.encode(),draft)
    }
    ui.place()
    a.ok($('areaConsent').disabled)
    a.equal(ui.sent.length,1)
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
  }
})

test('the one-time lead is optional and each choice opens one check at the displayed minute',async()=>{
  const choices=[5,10,15,30,45,60,90]
  for(const minutes of choices){
    const ui=await editor(),{$,panel,sent,state}=ui
    const lead=$('areaLead'),draft=panel.encode()
    a.match($('forecastMessage').inserted,/for="areaLead"[^>]*>Minutes before start/)
    a.deepEqual(lead.options.map(o=>o.value),choices.map(String))
    a.ok(!$('areaLater').checked&&$('areaLeadField').hidden&&lead.disabled)
    a.equal(lead.value,'30')
    ui.delay(minutes)
    a.ok(!$('areaLeadField').hidden&&!lead.disabled)
    ui.approve()
    const wait=(7*60-minutes)*60000
    const at=Date.UTC(2027,0,1)+wait
    const displayed=new Date(at).toISOString().slice(11,16)
    a.ok($('areaStatus').textContent.includes(displayed))
    $('areaCheck').onclick(trusted)
    a.ok(panel.pending()&&lead.disabled&&$('areaLater').disabled)
    a.ok($('forecastMessage').textContent.includes(displayed))
    await ui.advance(wait-1)
    a.equal($('areaPanel').children.length,0)
    await ui.advance(1)
    const {send}=ui.wired()
    a.equal(sent.length,0)
    send()
    send()
    a.equal(sent.length,1)
    a.deepEqual(sent[0].args,{coords:[52.5,-13.5],wall:at,mono:at})
    sent[0].port.onmessage({data:hourly()})
    a.ok(!lead.disabled&&!panel.pending())
    a.equal(panel.encode(),draft)
    a.equal(state.writes+state.calls.length,0)
  }
})

test('a changed lead cannot inherit the displayed time, consent or pending request',async()=>{
  for(const stage of ['display','input','change','silent','waiting','restore','frame','reply','immediate']){
    const ui=await editor(),{$,sent,panel}=ui
    const lead=$('areaLead'),consent=$('areaConsent'),check=$('areaCheck')
    if(stage!=='immediate')ui.delay(15)
    if(stage==='display'){
      ui.place()
      lead.value='45'
      consent.checked=true
      consent.onchange(trusted)
      a.match($('areaStatus').textContent,/06:15/)
    }else{
      ui.approve()
      const pending=['waiting','restore','frame','reply'].includes(stage)
      if(pending)check.onclick(trusted)
      if(stage==='frame'||stage==='reply'){
        await ui.advance((7*60-15)*60000)
        const {frame,send}=ui.wired()
        if(stage==='reply')send()
        lead.value='45'
        if(stage==='reply')sent[0].port.onmessage({data:hourly()})
        else send()
        a.ok(frame.removed)
        a.doesNotMatch($('occurrences').innerHTML,/12 mm counted/)
      }else{
        lead.value='45'
        if(stage==='input')lead.oninput()
        else if(stage==='change'||stage==='waiting')lead.onchange(trusted)
        else if(stage==='restore')await ui.advance(60000)
        else check.onclick(trusted)
      }
    }
    a.ok(!consent.checked&&check.disabled&&!panel.pending(),stage)
    await ui.advance(7*3600000)
    a.equal(sent.length,Number(stage==='reply'),stage)
    if(stage!=='frame'&&stage!=='reply')a.equal($('areaPanel').children.length,0,stage)
  }
})

test('an invalid or expired lead cannot silently turn into a different check',async()=>{
  const ui=await editor(),{$}=ui
  ui.delay()
  ui.place()
  for(const value of ['','015','15.0','46','90 ']){
    $('areaLead').value=value
    $('areaLead').onchange()
    a.ok($('areaConsent').disabled&&$('areaCheck').disabled,value)
  }
  ui.delay(90)
  ui.place()
  await ui.advance((7*60-90)*60000)
  a.ok($('areaConsent').disabled)
  a.match($('areaStatus').textContent,/90 minutes/)
  ui.delay(5)
  ui.approve()
  a.match($('areaStatus').textContent,/06:55/)
  $('areaLater').checked=false
  $('areaLater').onchange()
  a.ok($('areaLeadField').hidden&&$('areaLead').disabled&&!$('areaConsent').checked)
  a.equal($('areaCheck').textContent,'Check now')
  a.equal($('areaPanel').children.length+ui.sent.length,0)
})

test('choosing a lead updates pause advice without selecting the suggestion or authorizing a check',async()=>{
  const ui=await editor(),{$,panel,state}=ui
  $('time2').value='08:31'
  $('enable1').checked=true
  $('enable1').oninput()
  $('pauseHours').value='12'
  $('pauseCheck').open=true
  $('pauseCheck').ontoggle()
  const draft=panel.encode(),timing=$('pauseWhen')
  ui.delay(90)
  a.match(timing.textContent,/90 minutes.*too early.*15 minutes.*06:45/)
  a.equal($('areaLead').value,'90')
  $('areaLead').value='15'
  $('areaLead').onchange()
  a.match(timing.textContent,/07:00/)
  a.doesNotMatch(timing.textContent,/too early/)
  $('areaLater').checked=false
  $('areaLater').onchange()
  a.match(timing.textContent,/30 minutes.*too early/)
  a.ok(!$('areaConsent').checked&&$('areaCheck').disabled&&!panel.pending())
  a.equal(panel.encode(),draft)
  a.equal(ui.sent.length+state.calls.length+state.writes,0)
})

test('the one-day wait limit is measured from the selected check time',async()=>{
  const ui=await editor(),{$}=ui
  $('day6').onclick()
  $('day5').onclick()
  $('planTime').value='01:31'
  $('planTime').oninput()
  ui.delay(90)
  ui.place()
  a.ok($('areaConsent').disabled)
  a.match($('areaStatus').textContent,/25½ hours/)
  await ui.advance(60000)
  a.ok(!$('areaConsent').disabled&&!$('areaConsent').checked)
  a.match($('areaStatus').textContent,/02 Jan 2027.*00:01/)
  a.equal(ui.sent.length,0)
})

test('a non-default lead can cross midnight in the draft zone',async()=>{
  const ui=await editor(),{$}=ui
  $('planZone').value='Asia/Kathmandu'
  $('planZone').oninput()
  $('day6').onclick()
  $('day5').onclick()
  $('planTime').value='00:20'
  $('planTime').oninput()
  ui.later(90)
  a.match($('areaStatus').textContent,/01 Jan 2027.*22:50.*Asia\/Kathmandu.*2027-01-02 at 00:20/)
  await ui.advance((17*60+5)*60000)
  ui.wired().send()
  a.equal(ui.sent[0].args.wall,Date.UTC(2027,0,1,17,5))
})

for(const tomorrow of [true,false]){
  test('an open weather panel follows the '+(tomorrow?'opening':'closing')+' of the delayed window without a plan edit',async()=>{
    const ui=await editor(),{$,panel,sent,state}=ui
    // The fixture starts at Friday midnight UTC. Choose Saturday or keep today.
    if(tomorrow){$('day6').onclick();$('day5').onclick()}
    $('planTime').value='00:31'
    $('planTime').oninput()
    $('areaLater').checked=true
    $('areaLater').onchange(trusted)
    ui.place()
    const consent=$('areaConsent'),button=$('areaCheck'),status=$('areaStatus')
    a.equal(consent.disabled,tomorrow,status.textContent)
    const draft=panel.encode()
    await ui.advance(60000)
    a.equal(consent.disabled,!tomorrow,status.textContent)
    a.match(status.textContent,tomorrow?/Check once on .*00:01/:/30 minutes/)
    await ui.advance(60000)
    a.equal(consent.disabled,!tomorrow,status.textContent)
    a.match(status.textContent,tomorrow?/Check once on 02 Jan 2027, 00:01/:/30 minutes/)
    a.ok($('areaLater').checked&&!consent.checked&&button.disabled&&!panel.pending())
    a.equal(panel.encode(),draft)
    a.equal($('areaPanel').children.length+sent.length+state.writes+state.calls.length,0)
  })
}

test('the first clock update after sleep releases an expired check without waiting for its paused timeout',async()=>{
  const ui=await editor(),{$,panel,sent,state}=ui
  ui.later()
  await ui.advance(due,true)
  await ui.advance(60000)
  a.ok(!panel.pending()&&$('areaCancel').hidden)
  a.match($('forecastMessage').textContent,/expired/)
  await ui.advance(due)
  a.equal($('areaPanel').children.length+sent.length+state.writes+state.calls.length,0)
})

test('a scheduled or in-flight forecast points blocked actions to Cancel without cancelling the check',async()=>{
  for(const delayed of [false,true])for(const cyclic of [false,true]){
    const ui=await editor(),{$,field,panel,state}=ui
    if(cyclic)$('cyclicMode').onclick()
    const pin=$(cyclic?'pinCycle':'pinWeek')
    pin.onclick()
    if(delayed)ui.later()
    else ui.begin().send()
    const wait=/forecast.*Cancel.*Check weather here/
    $(cyclic?'prepareCycle':'prepareWeek').onclick()
    a.match($(cyclic?'cycleCheckStatus':'weekCheckStatus').textContent,wait)
    pin.onclick()
    a.match($(cyclic?'cycleDiffStatus':'weekDiffStatus').textContent,wait)
    if(cyclic){
      $('compareEstimate').onclick()
      a.match($('cyclePasteMessage').textContent,wait)
      $('confirmCycleDays').checked=true
      $('confirmCycleDays').oninput()
      await $('readCycleDays').onclick()
      a.match($('cycleReadMessage').textContent,wait)
    }else{
      await ui.read()
      a.match($('estimateMessage').textContent,wait)
    }
    await field('apply').onclick()
    a.match(field('message').textContent,wait)
    a.match(field('message').textContent,/Nothing was staged/)
    a.ok(panel.pending()&&!$('areaCancel').hidden)
    a.equal(state.calls.length+state.writes,0)
    $('areaCancel').onclick()
    a.ok(!panel.pending())
    await ui.advance(due)
    a.equal(ui.sent.length,delayed?0:1)
  }
})

test('Apply still identifies a real draft or forecast file while it opens',async()=>{
  for(const id of ['draftFile','forecastFile']){
    const {$,field,panel,state}=await editor(),gate=deferred()
    const file=$(id)
    file.files=[{size:1,text:()=>gate.promise}]
    const opening=file.onchange({currentTarget:file})
    await field('apply').onclick()
    a.match(field('message').textContent,/Wait for the file to open.*Nothing was staged/)
    a.doesNotMatch(field('message').textContent,/Cancel/)
    a.equal(state.writes,0)
    gate.resolve('{')
    await opening
    a.ok(!panel.pending())
  }
})

test('a delayed check waits for the reviewed instant, sends once and dates the result from receipt',async()=>{
  const ui=await editor(),{$,panel,sent,state}=ui
  const draft=panel.encode()
  ui.later()
  a.deepEqual([$('areaLat').value,$('areaLon').value],['',''])
  a.match($('forecastMessage').textContent,/Scheduled.*06:30.*UTC/)
  a.match($('areaStatus').textContent,/07:00/)
  a.ok($('areaCheck').disabled&&!$('areaCancel').hidden)
  await ui.advance(due-1)
  a.ok(panel.pending())
  a.equal($('areaPanel').children.length,0)
  await ui.advance(1)
  const {send}=ui.wired()
  a.equal(sent.length,0)
  send()
  send()
  a.equal(sent.length,1)
  a.deepEqual(sent[0].args,{coords:[52.5,-13.5],wall:Date.UTC(2027,0,1,6,30),mono:Date.UTC(2027,0,1,6,30)})
  await ui.advance(500)
  sent[0].port.onmessage({data:hourly()})
  a.match($('areaStatus').textContent,/Forecast ready/)
  a.match($('forecastMessage').textContent,/06:30 UTC · 0 min ago/)
  a.match($('occurrences').innerHTML,/12 mm counted/)
  a.ok(!panel.pending()&&$('areaCancel').hidden)
  await ui.advance(120000)
  a.equal($('areaPanel').children.length,1)
  a.equal(panel.encode(),draft)
  a.equal(state.writes,0)
  a.deepEqual(state.calls,[])
})

test('the editor and Rain check close a delayed check at the same minute boundary',async()=>{
  for(const offset of [59999,60000,65000]){
    const ui=await editor(),{$,sent,state}=ui
    ui.later()
    await ui.advance(due+58000)
    ui.wired().send()
    a.equal(sent.length,1)
    const reply=sent[0].port.onmessage
    await ui.advance(offset-58000)
    reply({data:hourly()})
    a.equal($('occurrences').innerHTML.includes('12 mm counted'),offset<60000)
    a.equal(ui.panel.pending(),false)
    a.equal(sent.length,1)
    a.equal(state.writes,0)
  }
})
test('changing time of request clears consent and never silently falls back to Check now',async()=>{
  const ui=await editor(),{$,advance}=ui
  ui.approve()
  $('areaLater').checked=true
  $('areaLater').onchange(trusted)
  a.ok(!$('areaConsent').checked&&$('areaCheck').disabled)
  ui.approve()
  $('areaLater').checked=false // silent form restoration
  $('areaCheck').onclick(trusted)
  a.equal($('areaPanel').children.length,0)
  $('areaLater').checked=true
  await advance(due+1)
  ui.place()
  a.ok($('areaConsent').disabled&&$('areaCheck').disabled&&$('areaLater').checked)
  a.match($('areaStatus').textContent,/30 minutes/)
  a.ok(!ui.panel.pending())
})

test('cancel, plan edits, old hosts and expired windows retire the queued check before loading a frame',async()=>{
  for(const action of [
    ({$})=>$('areaCancel').onclick(),
    ({$})=>{$('amount').value='5 mm'},
    ({$})=>{$('day4').onclick();$('day4').onclick()},
    ({$})=>{$('areaLater').checked=false},
    ({$})=>{$('areaLat').value='40'},
    ({$})=>{$('planTime').value='07:05'},
    ({$})=>{$('planScenario').value='offline'},
    ({$})=>{$('areaPanel').open=false},
    ({field})=>{field('programs').open=false},
    ({window})=>{window.homebridge=null},
    ({host})=>{delete host.request},
    ({panel})=>panel.holdAdvice(),
    ({weatherWindow})=>weatherWindow.events.pagehide(),
    ({advance})=>advance(60000+due),
    ({advance})=>advance(2100,true)
  ]){
    const ui=await editor()
    ui.later()
    await action(ui)
    await ui.advance(due)
    a.equal(ui.$('areaPanel').children.length,0,String(action))
    a.ok(!ui.panel.pending(),String(action))
    a.doesNotMatch(ui.$('occurrences').innerHTML,/mm counted|Sample weather/)
  }
})

test('both clocks must reach the scheduled minute and leave time for the sandbox handoff',async()=>{
  for(const drift of [0,1300]){
    const ui=await editor(),{$}=ui
    ui.later()
    if(drift){
      await ui.advance(drift,true)
      await ui.advance(due-drift)
      a.equal($('areaPanel').children.length,0)
    }
    await ui.advance((drift?drift:due)+58000-drift)
    const {send}=ui.wired()
    await ui.advance(1000)
    a.ok(ui.panel.pending())
    send()
    a.equal(ui.sent.length,0)
    a.ok(!ui.panel.pending())
  }
})

test('a slow wall clock cannot authorize a check after the reviewed time has already elapsed',async()=>{
  const ui=await editor(),{$}=ui
  await ui.advance(due-2000)
  $('areaLater').checked=true
  $('areaLater').onchange(trusted)
  ui.approve()
  await ui.advance(-1000,true)
  await ui.advance(2500)
  $('areaCheck').onclick(trusted)
  a.ok(!ui.panel.pending())
  await ui.advance(500)
  a.equal($('areaPanel').children.length,0)
  a.equal(ui.sent.length,0)
})

test('a Cyclic draft gets one forecast for its first start and does not arm another for the repeat',async()=>{
  const ui=await editor(),{$,sent,panel}=ui
  $('cyclicMode').onclick()
  $('cycleTime').value='08:15'
  $('cycleTime').oninput()
  const before=panel.encode()
  ui.later()
  a.match($('areaStatus').textContent,/07:45.*UTC.*2027-01-01 at 08:15/)
  await ui.advance((7*60+45)*60000)
  ui.wired().send()
  a.equal(sent.length,1)
  sent[0].port.onmessage({data:hourly()})
  a.match($('occurrences').innerHTML,/12 mm counted/)
  await ui.advance(3*86400000)
  a.ok(!panel.pending())
  a.equal($('areaPanel').children.length,1)
  a.equal(sent.length,1)
  a.equal(panel.encode(),before)
})

test('a check that precedes midnight keeps the start date in the draft zone',async()=>{
  const ui=await editor(),{$}=ui
  $('day6').onclick()
  $('day5').onclick()
  $('planTime').value='00:20'
  $('planTime').oninput()
  ui.later()
  a.match($('areaStatus').textContent,/01 Jan 2027.*23:50.*UTC.*2027-01-02 at 00:20/)
  await ui.advance(23*3600000+50*60000)
  ui.wired().send()
  a.equal(ui.sent.length,1)
  ui.sent[0].port.onmessage({data:hourly()})
  a.match($('occurrences').innerHTML,/12 mm counted/)
})

test('the one-time browser check is unavailable in practice, restricted and settings-only hosts',async()=>{
  for(const options of [{practice:true},{restricted:true},{saveGuard:false},{request:false},
    {blocks:[{...saved,platform:undefined}]}]){
    const ui=await open({weather:true,...options})
    a.equal(ui.hasButton('areaCheck'),false)
  }
})

test('only a trusted one-use approval dispatches the two reviewed numbers, even on a second load event',async()=>{
  const {$,begin,sent,state,panel,place}=await editor()
  place()
  $('areaConsent').checked=true
  $('areaConsent').onchange({isTrusted:false})
  a.ok($('areaCheck').disabled)
  const draft=panel.encode()
  const {frame,send}=begin()
  a.equal(sent.length,0)
  send()
  send()
  a.equal(sent.length,1)
  const [{args,port}]=sent
  a.deepEqual(args,{coords:[52.5,-13.5],wall:Date.UTC(2027,0,1),mono:Date.UTC(2027,0,1)})
  a.deepEqual([$('areaLat').value,$('areaLon').value],['',''])
  port.onmessage({data:hourly()})
  a.ok(frame.removed&&port.closed&&!panel.pending())
  a.match($('forecastMessage').textContent,/One-time forecast · Open-Meteo/)
  a.match($('occurrences').innerHTML,/90% peak · 12 mm counted/)
  a.equal(panel.encode(),draft)
  a.equal(state.writes,0)
  a.deepEqual(state.calls,[])
  a.ok(!$('areaConsent').checked&&$('areaCheck').disabled)
  $('recalculate').onclick()
  a.equal(sent.length,1)
  place()
  a.doesNotMatch($('occurrences').innerHTML,/90% peak|Sample weather/)
  a.equal($('areaLat').value,'52.543')
})

test('one-use consent cannot follow a silent edit, expiry, draft mismatch or clock jump',async()=>{
  for(const mutate of [
    ({$})=>{$('areaLat').value='52.544'},
    ({$})=>{$('amount').value='5 mm'},
    ({$})=>{$('planTime').value='12:35'},
    ({$})=>{$('day0').onclick();$('day0').onclick()},
    ({$})=>{$('planScenario').value='offline'},
    ({field})=>{field('programs').open=false},
    ({window})=>{window.homebridge=null},
    ({advance})=>advance(60000),
    ({advance})=>advance(3000,true)
  ]){
    const ui=await editor(),{$}=ui
    ui.approve()
    await mutate(ui)
    $('areaCheck').onclick(trusted)
    a.equal($('areaPanel').children.length,0,String(mutate))
    a.ok(!ui.panel.pending()&&$('areaCheck').disabled)
  }
})

test('permission and timing are checked again at frame load and on reply',async()=>{
  for(const after of [false,true])for(const change of [
    ({$})=>{$('planTime').value='08:00'},
    ({$})=>{$('chance').value='90%';$('chance').oninput()},
    ({$})=>{$('areaCancel').onclick()},
    ({$})=>{$('areaPanel').open=false;$('areaPanel').ontoggle()},
    ({panel})=>panel.holdAdvice(),
    ({weatherWindow})=>weatherWindow.events.pagehide(),
    ({field})=>{field('fields').disabled=true},
    ({window})=>{window.homebridge={}},
    ({advance})=>advance(9000),
    ({advance})=>advance(2200,true)
  ]){
    const ui=await editor(),{frame,send}=ui.begin()
    if(after)send()
    await change(ui)
    if(after)ui.sent[0].port.onmessage({data:hourly()})
    else send()
    a.equal(ui.sent.length,after?1:0,String(change))
    a.ok(frame.removed&&!ui.panel.pending(),String(change))
    a.doesNotMatch(ui.$('occurrences').innerHTML,/90% peak|Sample weather/)
    a.equal(ui.state.writes,0)
  }
})

test('failed checks do not reuse an old forecast or switch to sample weather',async()=>{
  for(const data of [null,{}, {...hourly(),utc_offset_seconds:60}]){
    const ui=await editor(),{$}=ui
    const first=ui.begin()
    first.send()
    ui.sent[0].port.onmessage({data:hourly()})
    ui.begin().send()
    ui.sent[1].port.onmessage({data})
    a.match($('forecastMessage').textContent,/No usable forecast/)
    a.doesNotMatch($('occurrences').innerHTML,/90% peak|Sample weather/)
    a.equal(ui.sent.length,2)
    a.ok(!ui.panel.pending())
  }
})

test('choosing sample weather, a file or a draft supersedes an unanswered request',async()=>{
  for(const id of ['useSample','forecastFile','draftFile','rainOpt']){
    const ui=await editor(),{$}=ui
    const {frame,send}=ui.begin()
    send()
    if(id==='useSample')$(id).onclick()
    else if(id==='rainOpt'){$(id).checked=false;$(id).oninput()}
    else{
      $(id).files=[{size:1,text:async()=>'x'}]
      await $(id).onchange({currentTarget:$(id)})
    }
    ui.sent[0].port.onmessage({data:hourly()})
    await settle()
    a.ok(frame.removed&&!ui.panel.pending(),id)
    a.doesNotMatch($('occurrences').innerHTML,/90% peak/)
    a.equal(ui.state.writes,0)
  }
})

test('an unresolved timing difference blocks area approval',async()=>{
  const ui=await editor(),{$}=ui
  await ui.read()
  a.equal($('programDifference').hidden,false)
  ui.place()
  a.equal($('areaConsent').disabled,true)
})

test('approval requires the exact area and start on display, including after silent restoration',async()=>{
  const ui=await editor(),{$}=ui
  ui.place()
  a.match($('areaStatus').textContent,/52\.5, -13\.5/)
  $('areaLat').value='10'
  $('areaConsent').checked=true
  $('areaConsent').onchange(trusted)
  a.ok(!$('areaConsent').checked&&$('areaCheck').disabled)
  a.match($('areaStatus').textContent,/10\.0, -13\.5/)
  ui.begin().send()
  ui.sent[0].port.onmessage({data:hourly()})
  $('areaLon').value='32'
  $('recalculate').onclick()
  a.doesNotMatch($('occurrences').innerHTML,/90% peak|Sample weather/)
  a.match($('forecastMessage').textContent,/Area changed/)
  ui.place()
  await ui.advance(7*3600000,true)
  $('areaConsent').checked=true
  $('areaConsent').onchange(trusted)
  a.ok(!$('areaConsent').checked&&$('areaCheck').disabled)
  a.equal(ui.sent.length,1)
})

test('a late or unapproved iframe message cannot start the lookup, including after sleep',async()=>{
  const {readFileSync}=require('node:fs')
  const {runInNewContext}=require('node:vm')
  const transport=readFileSync(require.resolve('../demo/area-provider.js'),'utf8')
    .replace('__PROVIDER__',readFileSync(require.resolve('../tools/forecast-client.js'),'utf8'))
  const now=Date.UTC(2027,0,1)
  for(const [age,elapsed,coords,count] of [
    [0,0,[52.5,-13.5],1],[990,990,[52.5,-13.5],1],
    [1000,1,[52.5,-13.5],0],[0,1000,[52.5,-13.5],0],
    [-1,1,[52.5,-13.5],0],[10,1,[52.543,-13.5],0],[0,0,[91,1],0]
  ]){
    let receive,calls=0,closed=false
    const parent={},port={postMessage(value){a.equal(value,null)},close(){closed=true}}
    const window={addEventListener(event,fn,{once}){
      a.equal(event,'message')
      a.equal(once,true)
      receive=fn
    },async fetch(url){
      calls++
      a.equal(new URL(url).searchParams.has('wall'),false)
      throw Error('mock only')
    }}
    runInNewContext(transport,{window,parent,URL,URLSearchParams,AbortSignal,
      performance:{timeOrigin:now,now:()=>elapsed},Date:{now:()=>now+age}})
    await receive({source:parent,ports:[port],data:{coords,wall:now,mono:now}})
    a.equal(calls,count)
    a.ok(closed)
  }
})

for(const wake of ['focus','resume','timer']){
  test('stored pause respects the forecast clock before either display deadline on '+wake,async()=>{
    const pageEvents={}
    const ui=await withWeather({pageEvents}),{field}=ui
    await readSchedule(ui,storedWeek)
    a.equal(field('stored-rain-result').textContent,wetResult+fridayPreview)
    // Less than both the five-minute view limit and the time until the
    // first start. Only the forecast's clock tolerance has been exceeded.
    await ui.advance(150000,true)
    if(wake==='timer')await ui.advance(500)
    else pageEvents[wake]()
    await settle()
    a.ok(field('stored-rain').hidden)
    a.equal(field('stored-rain-result').textContent,'')
    a.equal(field('stored-time').textContent,'07:00')
    a.equal(ui.sent.length,1)
    a.equal(ui.state.calls.length,1)
    a.equal(ui.state.writes,0)
  })
}

test('silently revoked link hides a forecast on return without changing manual controls',async()=>{
  for(const manual of [false,true]){
    const pageEvents={}
    const ui=await withWeather({manual,pageEvents}),{field}=ui
    await readSchedule(ui,storedWeek)
    a.equal(field('stored-rain-result').textContent,wetResult+fridayPreview)
    field('enabled').checked=false
    pageEvents.focus()
    await settle()
    a.ok(field('stored-rain').hidden)
    a.equal(field('stored-rain-result').textContent,'')
    a.equal(field('control').checked,manual)
    a.equal(ui.sent.length,1)
    a.equal(ui.state.calls.length,1)
    a.equal(ui.state.writes,0)
  }
})

for(const cyclic of [false,true])for(const wet of [false,true]){
  test('stored '+(cyclic?'Cyclic':'Weekly')+' advice follows the first start across the '+(wet?'wet':'dry')+' forecast cutoff',async()=>{
    for(const [lead,margin] of [[0,0],[1,0],[1000,1000],[2000,1999]]){
      const manual=lead===1||lead===1000
      const ui=await withWeather({manual,cyclic,wet,when:5*3600000+margin}),{field,$}=ui
      await readSchedule(ui,cyclic?storedCycle:storedWeek)
      const result=field('stored-rain-result').textContent
      a.match(result,wet?/Threshold met/:/Below threshold/)
      const draft=ui.panel.encode()
      // The next timer tick sees the wall clock slightly behind elapsed time.
      // The receipt is still recent, but it might expire by the first start.
      await ui.advance(-lead,true)
      await ui.advance(60000)
      const first=$('occurrences').innerHTML.split('class="planRow"')[1]
      a.equal(first.includes('Recheck'),lead>margin)
      if(lead>margin){
        noRainAfterVisit(ui,manual)
        await ui.advance(lead,true)
        await ui.advance(60000)
        noRainAfterVisit(ui,manual)
      }else{
        a.equal(field('stored-rain').hidden,false)
        a.equal(field('stored-rain-result').textContent,result)
      }
      a.equal(field('stored-time').textContent,'07:00')
      a.equal(ui.panel.encode(),draft)
      a.equal(ui.sent.length,1)
      a.equal(ui.state.calls.length,1)
      a.equal(ui.state.writes,0)
    }
  })
}
test('a small elapsed lead clears the stored pause on wake before its next timer tick',async()=>{
  for(const wake of ['pageshow','focus','resume']){
    const pageEvents={}
    const ui=await withWeather({when:5*3600000,pageEvents})
    await readSchedule(ui,storedWeek)
    a.equal(ui.field('stored-rain-result').textContent,wetResult+fridayPreview)
    await ui.advance(-1,true)
    await ui.advance(100)
    pageEvents[wake]()
    noRainAfterVisit(ui)
    a.equal(ui.field('stored-time').textContent,'07:00')
  }
})
test('an existing forecast expiry warning remains a warning after a clock check',async()=>{
  const ui=await withWeather({when:5*3600000-1})
  await readSchedule(ui,storedWeek)
  await ui.advance(60000)
  a.equal(ui.field('stored-rain').hidden,false)
  a.match(ui.field('stored-rain-result').textContent,/expire before the start/)
  a.doesNotMatch(ui.field('stored-rain-result').textContent,pausePreview)
  a.equal(ui.sent.length,1)
  a.equal(ui.state.calls.length,1)
  a.equal(ui.state.writes,0)
})
// Use different 12-hour windows. Only the 07:00 start includes the wet hour.
async function switchForecast(cyclic){
  const ui=await editor(),{$,field}=ui
  if(cyclic)$('cyclicMode').onclick()
  await ui.advance(due)
  ui.begin().send()
  const sample=hourly()
  sample.hourly.rain.fill(0)
  sample.hourly.rain[8]=4
  ui.sent[0].port.onmessage({data:sample})
  await readSchedule(ui,cyclic?storedCycle:storedWeek)
  a.match(field('stored-rain-result').textContent,/Threshold met.*4 mm/)
  $('pauseCheck').open=true
  $('pauseCheck').ontoggle()
  return ui
}
async function focusedRead(ui,cycle,at,{partial=false,refresh=true,answer}={}){
  const {$,state}=ui
  if(cycle){
    state.answer=()=>answer||(partial?{state:'interval',days:3}:{state:'interval',days:3,delay:0,at,minutes:1})
    $('confirmCycleDays').checked=true
    $('confirmCycleDays').oninput()
    $('refreshCycleDaysOption').open=refresh
    await $(refresh?'refreshCycleDays':'readCycleDays').onclick()
  }else{
    state.answer=()=>answer||({state:'estimate',line:storedWeek.line.replace('07:00',at),reviewId:'ab'.repeat(16)})
    $('refreshWeeklyOption').open=refresh
    await $(refresh?'refreshWeekly':'readWeekly').onclick()
  }
}
function expectAdviceHeld({$}){
  a.equal($('programDifference').hidden,false)
  a.match($('occurrences').innerHTML,/Review/)
  a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
  a.equal($('pauseRain').textContent,'')
  a.ok($('rainBreakdown').hidden)
}
test('a newer timer pattern retires the conflicting forecast on the other tab',async()=>{
  for(const cyclic of [false,true])for(const refresh of [false,true]){
    const ui=await switchForecast(cyclic),{$,state}=ui
    $(cyclic?'weeklyMode':'cyclicMode').onclick()
    const time=$(cyclic?'planTime':'cycleTime')
    time.value='08:00'
    time.oninput()
    await focusedRead(ui,!cyclic,'08:00',{refresh})
    a.ok($('programDifference').hidden)
    a.match($('occurrences').innerHTML,/0 mm counted/)
    $(cyclic?'cyclicMode':'weeklyMode').onclick()
    expectAdviceHeld(ui)
    a.ok(ui.field('stored-rain').hidden)
    a.equal(ui.field('stored-rain-result').textContent,'')
    await ui.advance(60001)
    expectAdviceHeld(ui)
    a.equal(state.calls.length,2)
    await focusedRead(ui,cyclic,'07:00')
    a.ok($('programDifference').hidden)
    a.match($('occurrences').innerHTML,/Threshold met.*4 mm/)
    $(cyclic?'weeklyMode':'cyclicMode').onclick()
    expectAdviceHeld(ui)
    a.equal(state.calls.length,3)
    a.equal(ui.sent.length,1)
    a.equal(state.writes,0)
  }
})
test('a day count alone cannot revive a conflicting stored comparison on either tab',async()=>{
  const ui=await switchForecast(false),{$,state}=ui
  $('cyclicMode').onclick()
  await focusedRead(ui,true,'07:00',{partial:true})
  expectAdviceHeld(ui)
  $('pauseHours').value='days'
  $('pauseHours').onchange()
  a.match($('pauseNote').textContent,/Recheck the estimate/)
  a.equal($('pauseNext').textContent,'')
  a.match($('pauseHelp').textContent,/Cancel Rain Off.*check Status again/)
  $('weeklyMode').onclick()
  expectAdviceHeld(ui)
  $('cyclicMode').onclick()
  await focusedRead(ui,true,'07:00')
  a.ok($('programDifference').hidden)
  a.match($('occurrences').innerHTML,/Threshold met/)
  a.equal(state.calls.length,3)
  a.equal(state.writes,0)
})
test('a Weekly timer reading from Cyclic immediately retires Cyclic advice even without a tab change',async()=>{
  const ui=await switchForecast(true),{$,panel,state}=ui
  const draft=panel.encode()
  $('estimateText').value=storedWeek.line
  $('reviewEstimate').onclick()
  a.ok($('programDifference').hidden)
  await focusedRead(ui,false,'08:00')
  a.ok(!$('estimateReview').hidden)
  expectAdviceHeld(ui)
  a.equal(panel.encode(),draft)
  await focusedRead(ui,true,'07:00',{partial:true})
  expectAdviceHeld(ui)
  a.equal(state.calls.length,3)
  a.equal(ui.sent.length,1)
  a.equal(state.writes,0)
})
test('a direct comparison on each tab also invalidates the earlier timer match and preserves pasted warnings',async()=>{
  const ui=await withWeather(),{$,state}=ui
  await focusedRead(ui,false,'07:00')
  a.ok($('programDifference').hidden)
  $('cyclicMode').onclick()
  await focusedRead(ui,true,'07:00')
  a.ok($('programDifference').hidden)
  $('weeklyMode').onclick()
  expectAdviceHeld(ui)
  $('estimateText').value=storedWeek.line.replace('07:00','08:00')
  $('reviewEstimate').onclick()
  await focusedRead(ui,false,'07:00')
  a.match($('differenceText').textContent,/Pasted estimate/)
  expectAdviceHeld(ui)
  $('cyclicMode').onclick()
  await focusedRead(ui,true,'07:00',{partial:true})
  expectAdviceHeld(ui)
  $('weeklyMode').onclick()
  a.match($('differenceText').textContent,/Pasted estimate/)
  expectAdviceHeld(ui)
  $('discardCheck').onclick()
  a.ok($('programDifference').hidden)
  a.match($('occurrences').innerHTML,/Threshold met/)
  $('cyclicMode').onclick()
  expectAdviceHeld(ui)
  a.equal(state.calls.length,4)
  a.equal(state.writes,0)
})
test('a late timer reply holds previous comparisons without applying a superseded reading',async()=>{
  for(const cyclic of [false,true])for(const reply of ['same','other','busy','draft']){
    const ui=reply==='draft'?await withWeather({cyclic}):await switchForecast(cyclic)
    const {$,panel,state}=ui,original=panel.encode(),gate=deferred()
    const interval=reply==='same'?cyclic:!cyclic
    if(reply!=='same')$(interval?'cyclicMode':'weeklyMode').onclick()
    const pending=focusedRead(ui,interval,'08:00',{answer:gate.promise})
    await settle()
    a.equal(state.calls.length,reply==='draft'?1:2)
    $(interval?'weeklyMode':'cyclicMode').onclick()
    gate.resolve(reply==='busy'?{state:'busy'}:interval?
      {state:'interval',days:3,delay:0,at:'08:00',minutes:1}:
      {state:'estimate',line:storedWeek.line.replace('07:00','08:00'),reviewId:'ab'.repeat(16)})
    await pending
    if(reply==='same')$(cyclic?'cyclicMode':'weeklyMode').onclick()
    if(reply==='same'||reply==='other'){
      expectAdviceHeld(ui)
      await ui.advance(60001)
      expectAdviceHeld(ui)
      await focusedRead(ui,cyclic,'07:00')
    }
    a.ok($('programDifference').hidden)
    a.match($('occurrences').innerHTML,/Threshold met/)
    a.equal(panel.encode(),original)
    a.equal(ui.sent.length,1)
    a.equal(state.writes,0)
  }
})

test('an unconfirmed timer withdraws the previous comparison without changing the draft or claiming a pause',async()=>{
  for(const manual of [true,false])for(const cyclic of [true,false])for(const state of ['check-rain','unavailable']){
    const ui=await withWeather({manual,cyclic}),{field,panel,$}=ui
    const before=panel.encode(),program=cyclic?storedCycle:storedWeek
    await readSchedule(ui,program)
    a.match(field('stored-rain-result').textContent,/Threshold met/)
    a.match($('occurrences').innerHTML,/Threshold met/)
    await readSchedule(ui,{state})
    a.ok(field('stored-card').hidden && field('stored-rain').hidden)
    a.equal(field('stored-rain-result').textContent,'')
    a.ok(field('stored-copy').hidden)
    a.equal($('programDifference').hidden,false)
    const notice=field('stored-note').textContent
    if(state==='check-rain'){
      a.match(notice,/Rain off.*Next irrigation/)
      a.match($('differenceText').textContent,/Rain off/)
    }else a.doesNotMatch(notice,/Rain off/)
    a.doesNotMatch(notice,/is paused|days left|will resume|timer is idle/i)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
    a.doesNotMatch($('pauseRain').textContent,/at threshold/)
    a.ok($('rainOpt').checked)
    a.equal(panel.encode(),before)
    await readSchedule(ui,program)
    a.equal(field('stored-note').textContent,'')
    a.match(field('stored-rain-result').textContent,/Threshold met/)
    a.match($('occurrences').innerHTML,/Threshold met/)
    a.equal(ui.sent.length,1)
    a.equal(ui.state.calls.length,3)
    a.equal(ui.state.writes,0)
  }
})

test('a refusal after closing the stored view reaches both timer comparisons, and busy alone preserves them',async()=>{
  const ui=await withWeather(),{$,field,panel,state}=ui
  await readSchedule(ui,storedWeek)
  await readSchedule(ui,{state:'busy'})
  a.match($('occurrences').innerHTML,/Threshold met/)
  const reply=deferred(), pending=readSchedule(ui,reply.promise)
  await settle()
  field('stored').open=false
  field('stored').ontoggle()
  reply.resolve({state:'check-rain'})
  await pending
  a.ok(field('stored-card').hidden)
  a.doesNotMatch(field('stored-note').textContent,/Rain off/)
  for(const mode of ['weekly','cyclic']){
    if(mode==='cyclic')$('cyclicMode').onclick()
    a.match($('differenceText').textContent,/Rain off/)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
  }
  a.equal(state.writes,0)
  a.ok(panel.encode())
})

test('Rain off guidance never comes from an extra field or a changed host',async()=>{
  for(const value of [{state:'check-rain',extra:1},{state:'check-rain',line:'unexpected'}]){
    const ui=await withWeather(),{field,$}=ui
    await readSchedule(ui,value)
    a.doesNotMatch(field('stored-note').textContent,/Rain off|unexpected/)
    a.doesNotMatch($('differenceText').textContent,/Rain off/)
  }
  const ui=await withWeather(),{state,field,$}=ui
  const reply=deferred(), pending=readSchedule(ui,reply.promise)
  await settle()
  state.blocks[0].enabled=false
  reply.resolve({state:'check-rain'})
  await pending
  a.doesNotMatch(field('stored-note').textContent,/Rain off/)
  a.doesNotMatch($('differenceText').textContent,/Rain off/)
  a.match(field('stored-note').textContent,/Settings changed/)
  a.equal(state.writes,0)
})

function expectRainRefusal({$,state}){
  a.equal($('programDifference').hidden,false)
  a.match($('differenceText').textContent,/could not confirm idle.*Rain off.*Read stored program/i)
  a.doesNotMatch($('differenceText').textContent,/paused|pause may be active|will resume|days left/i)
  a.ok($('discardCheck').hidden&&$('differenceHelp').hidden)
  a.doesNotMatch($('occurrences').innerHTML,/Threshold met|mm counted/)
  a.ok($('pauseCompare').hidden)
  a.match($('pauseNote').textContent,/Rain off/)
  for(const id of ['pauseWindow','pauseRain','pauseOffer','pauseNext','pauseTiming','pauseWhen'])
    a.equal($(id).textContent,'',id)
  a.equal(state.writes,0)
}

for(const manual of [false,true])for(const cyclic of [false,true]){
  test('a refused program check protects both tabs until a fresh stored read · '+
       (cyclic?'Cyclic':'Weekly')+(manual?' · Manual':' · Status only'),async()=>{
    for(const prior of [false,true]){
      const ui=await withWeather({manual,cyclic,integrated:true}),{$,field,state,panel}=ui
      const draft=panel.encode(),program=cyclic?storedCycle:storedWeek
      $('pauseHours').value='12'
      $('pauseCheck').open=true
      $('pauseCheck').ontoggle()
      if(prior)await readSchedule(ui,program)
      a.match($('occurrences').innerHTML,/Threshold met/)
      await readSchedule(ui,{state:'check-rain'})
      expectRainRefusal(ui)
      // Keep hourly weather available without counting it toward a pause.
      a.equal($('rainBreakdown').hidden,false)
      a.match($('rainHours').innerHTML,/<td>1<\/td><td>90%<\/td>/)
      a.doesNotMatch($('rainHours').innerHTML,/class="counts"|<td>(?:Yes|No)<\/td>/)
      a.doesNotMatch($('rainRule').textContent,/mm counted/)
      a.match($('rainRule').textContent,/Rain off/)
      field('stored').open=false
      field('stored').ontoggle()
      $('discardCheck').onclick()
      expectRainRefusal(ui)
      $(cyclic?'weeklyMode':'cyclicMode').onclick()
      expectRainRefusal(ui)
      $(cyclic?'cyclicMode':'weeklyMode').onclick()
      const time=$(cyclic?'cycleTime':'planTime')
      time.value='08:00'
      time.oninput()
      expectRainRefusal(ui)
      time.value='07:00'
      time.oninput()
      expectRainRefusal(ui)
      a.equal(panel.encode(),draft)
      a.equal(state.calls.length,prior?2:1)
      field('rain-check').open=true
      state.answer=()=>({state:'rain-indicator',indicator:0})
      await field('rain-read').onclick(trusted)
      expectRainRefusal(ui)
      await readSchedule(ui,program)
      a.ok($('programDifference').hidden)
      a.match($('occurrences').innerHTML,/Threshold met/)
      a.match($('rainRule').textContent,/mm counted/)
      a.match(field('stored-rain-result').textContent,/Threshold met/)
      a.equal(state.calls.length,prior?4:3)
      a.equal(ui.sent.length,1)
      a.equal(state.writes,0)
      a.equal(panel.encode(),draft)
    }
  })
}

test('a zero explains a rain hold until a visible program check clears it',async()=>{
  for(const previous of ['indicator','check-rain','none']){
    const ui=await withWeather({integrated:true}),{field,state}=ui
    const rain=async indicator=>{
      field('rain-check').open=true
      state.answer=()=>({state:'rain-indicator',indicator})
      await field('rain-read').onclick(trusted)
    }
    if(previous==='indicator')await rain(7)
    if(previous==='check-rain')await readSchedule(ui,{state:'check-rain'})
    await rain(0)
    const title=()=>field('rain-title').textContent
    const note=()=>field('rain-note').textContent
    const ordinary=()=>{
      a.match(title(),/No pause signal/)
      a.doesNotMatch(note(),/Read stored program|on hold/)
    }
    a.match(field('rain-value').textContent,/Indicator 0\./)
    if(previous==='none')ordinary()
    else{
      a.match(title(),/Rain advice is still on hold/)
      a.match(note(),/zero.*Galcon BT.*Rain off.*Next irrigation.*Disconnect.*Read stored program.*visible/i)
      a.doesNotMatch(note(),/pause is active|cancel rain off/i)
      a.equal(field('rain-report')['data-tone'],'attention')
    }
    await readSchedule(ui,storedWeek)
    a.ok(field('rain-report').hidden)
    await rain(0)
    ordinary()
    a.equal(ui.sent.length,1)
    a.equal(state.calls.length,previous==='none'?3:4)
    a.equal(state.writes,0)
  }
})

test('a refused read keeps only current hourly weather and never downgrades a previous nonzero indicator',async()=>{
  for(const indicator of [false,true]){
    const ui=await withWeather({integrated:true}),{$,state,field}=ui
    if(indicator){
      field('rain-check').open=true
      state.answer=()=>({state:'rain-indicator',indicator:7})
      await field('rain-read').onclick(trusted)
    }
    await readSchedule(ui,{state:'check-rain'})
    a.equal($('rainBreakdown').hidden,false)
    a.match($('rainHours').innerHTML,/<td>1<\/td><td>90%<\/td>/)
    await ui.advance(3000,true)
    $('rainBreakdown').open=true
    $('rainBreakdown').ontoggle()
    a.ok($('rainBreakdown').hidden)
    a.equal($('rainHours').innerHTML,'')
    a.match($('differenceText').textContent,indicator?/pause may be active/i:/could not confirm idle/i)
    a.match($('differenceText').textContent,/Rain off/)
    a.equal(ui.sent.length,1)
    a.equal(state.calls.length,indicator?2:1)
    a.equal(state.writes,0)
  }
})

test('an obsolete stored read never clears a prior Rain off refusal',async()=>{
  for(const why of ['dismissed','hidden','changed-link','changed-draft','expired','busy','wrong-shape']){
    const gate=deferred(),pageEvents={}
    const ui=await withWeather({integrated:true,pageEvents}),{document,field,state,$}=ui
    $('pauseHours').value='12'
    $('pauseCheck').open=true
    $('pauseCheck').ontoggle()
    await readSchedule(ui,{state:'check-rain'})
    const pending=readSchedule(ui,gate.promise)
    await settle()
    if(why==='dismissed'){
      field('stored').open=false
      field('stored').ontoggle()
      field('stored').open=true
    }
    if(why==='hidden'){
      document.hidden=true
      pageEvents.visibilitychange()
      document.hidden=false
      pageEvents.visibilitychange()
    }
    if(why==='changed-link')state.blocks[0].address=Array(6).fill('c3').join(':')
    if(why==='changed-draft'){
      $('planTime').value='08:00'
      $('planTime').oninput()
    }
    if(why==='expired')await ui.advance(56000)
    gate.resolve(why==='busy'?{state:'busy'}:why==='wrong-shape'?{...storedWeek,extra:true}:storedWeek)
    await pending
    expectRainRefusal(ui)
    a.equal(state.calls.length,2)
    a.equal(ui.sent.length,1)
  }
})

test('a delayed first Rain off refusal outlives closing the linked program card',async()=>{
  const ui=await withWeather({integrated:true}),{$,field}=ui
  $('pauseHours').value='12'
  $('pauseCheck').open=true
  $('pauseCheck').ontoggle()
  const reply=deferred(),pending=readSchedule(ui,reply.promise)
  await settle()
  field('stored').open=false
  field('stored').ontoggle()
  reply.resolve({state:'check-rain'})
  await pending
  expectRainRefusal(ui)
  a.equal(field('stored-note').textContent,'')
})

test('draft weather remains independent without a timer and on ordinary first failures',async()=>{
  const offline=await open({blocks:[],practice:true,request:false})
  offline.$('rainOpt').checked=true
  offline.$('rainOpt').oninput()
  offline.$('sky').value='rain'
  offline.$('sky').oninput()
  a.ok(offline.$('programDifference').hidden)
  a.match(offline.$('occurrences').innerHTML,/Threshold met/)
  a.equal(offline.state.writes,0)
  for(const state of ['busy','unavailable']){
    const ui=await withWeather({integrated:true})
    await readSchedule(ui,{state})
    a.ok(ui.$('programDifference').hidden)
    a.match(ui.$('occurrences').innerHTML,/Threshold met/)
  }
})

for(const manual of [false,true])for(const cyclic of [false,true]){
  test('first nonzero rain indicator holds pause advice across drafts · '+(cyclic?'Cyclic':'Weekly')+
       (manual?' · Manual':' · Status only'),async()=>{
    const ui=await withWeather({manual,cyclic,integrated:true}),{$,field,state,panel}=ui
    const draft=panel.encode()
    $('pauseHours').value='12'
    $('pauseCheck').open=true
    $('pauseCheck').ontoggle()
    a.match($('pauseRain').textContent,/1 at threshold/)
    a.match($('pauseNext').textContent,/07:00/)
    a.deepEqual(state.calls,[])
    async function indicator(value){
      field('rain-check').open=true
      state.answer=()=>({state:'rain-indicator',indicator:value})
      await field('rain-read').onclick(trusted)
      a.match(field('rain-value').textContent,new RegExp('Indicator '+value+'\\.'))
    }
    function held(stage){
      const caution=[$('programDifference').hidden?'':$('differenceText').textContent,
        $('pauseSummary').textContent,$('pauseNote').textContent].join(' ')
      a.doesNotMatch(caution,/No pause has been set|only the next start falls inside/i,stage)
      a.match(caution,/Rain off/i,stage)
      a.ok($('differenceHelp').hidden,stage)
      a.ok($('discardCheck').hidden,stage)
      a.ok($('pauseCompare').hidden,stage)
      for(const id of ['pauseWindow','pauseNext','pauseOffer','pauseWhen','pauseTiming'])
        a.doesNotMatch($(id).textContent,/\d\d:\d\d|Forecast received in time|after the pause/i,stage+' '+id)
      a.doesNotMatch($('pauseRain').textContent,/at threshold/,stage)
      a.ok($('rainOpt').checked,stage)
      a.equal(state.writes,0,stage)
    }
    await indicator(7)
    a.match(field('rain-note').textContent,/pause may be active/i)
    held('first observation')
    a.ok($('discardCheck').hidden)
    $('discardCheck').onclick()
    held('discarding a comparison cannot clear a timer warning')
    a.equal(panel.encode(),draft)
    field('rain-check').open=false
    field('rain-check').ontoggle()
    a.ok(field('rain-report').hidden)
    held('reading closed')
    $('pauseCheck').open=false
    $('pauseCheck').ontoggle()
    $('pauseCheck').open=true
    $('pauseCheck').ontoggle()
    held('preview reopened')
    $(cyclic?'weeklyMode':'cyclicMode').onclick()
    held('other tab')
    $(cyclic?'cyclicMode':'weeklyMode').onclick()
    const at=$(cyclic?'cycleTime':'planTime'),previous=at.value
    at.value='08:00'
    at.oninput()
    held('start changed')
    at.value=previous
    at.oninput()
    held('start restored')
    await indicator(0)
    a.match(field('rain-title').textContent,/Rain advice is still on hold/)
    a.match(field('rain-note').textContent,/Read stored program/)
    held('zero alone cannot establish a release time')
    $('pauseHours').value='until'
    $('pauseUntil').value='2027-01-01T07:02'
    $('pauseHours').onchange()
    held('typed end after zero')
    a.equal(panel.encode(),draft)
    a.equal(ui.sent.length,1)
    a.equal(field('control').checked,manual)
    const route=manual?'/view-rain':'/rain-status'
    a.deepEqual(state.calls.map(([path])=>path),[route,route])
    const fresh=cyclic?storedCycle:storedWeek
    await readSchedule(ui,{state:'unavailable'})
    held('unavailable')
    await readSchedule(ui,{state:'no-link'})
    held('no-link')
    a.match(field('stored-note').textContent,/No status request was sent/)
    a.equal(ui.sent.length,1)
    await readSchedule(ui,fresh)
    a.ok($('programDifference').hidden)
    a.match($('occurrences').innerHTML,/Threshold met/)
    a.match(field('stored-rain-result').textContent,/Threshold met/)
    a.equal(panel.encode(),draft)
    a.equal(state.writes,0)
  })
}

test('only a current full program check releases a nonzero Rain off warning',async()=>{
  for(const scenario of ['close','hide','edited','partial','clock','busy','invalid']){
    const pageEvents={},gate=deferred()
    const ui=await withWeather({pageEvents,integrated:true}),{field,document,$,state}=ui
    const draft=ui.panel.encode()
    field('rain-check').open=true
    state.answer=()=>({state:'rain-indicator',indicator:255})
    await field('rain-read').onclick(trusted)
    if(scenario==='partial')await focusedRead(ui,false,'07:00')
    const work=scenario==='partial'?Promise.resolve():readSchedule(ui,gate.promise)
    await settle()
    a.equal(state.calls.length,2)
    if(scenario==='close'){
      const section=field('stored')
      section.open=false
      section.open=true
      pageEvents.stored([{attributeName:'open',oldValue:''},{attributeName:'open',oldValue:null}])
      section.ontoggle()
    }
    if(scenario==='hide'){
      document.hidden=true
      pageEvents.visibilitychange()
      document.hidden=false
      pageEvents.visibilitychange()
    }
    if(scenario==='edited'){
      const at=$('planTime'),prior=at.value
      at.value='08:00'
      at.oninput()
      at.value=prior
      at.oninput()
    }
    if(scenario==='clock')await ui.advance(301000)
    if(scenario!=='partial')gate.resolve(scenario==='invalid'?{...storedWeek,extra:1}:scenario==='busy'?{state:'busy'}:storedWeek)
    await work
    a.match($('differenceText').textContent,/pause may be active/i,scenario)
    a.doesNotMatch($('occurrences').innerHTML,/Threshold met/,scenario)
    a.equal(state.writes,0)
    a.equal(ui.panel.encode(),draft)
  }
})

// One optional program read at forecast time. None of these tests talks to
// Bluetooth or Open-Meteo. Load the frame by hand to cover late dispatch.
test('linked forecast checks the complete program once and sends only the rounded area and clocks',async()=>{
  for(const cyclic of [false,true])for(const manual of [false,true]){
    const ui=await editor({integrated:true,blocks:[{...saved,enableControl:manual}]})
    const {$,state,field,panel}=ui,gate=deferred()
    if(cyclic)$('cyclicMode').onclick()
    const before=panel.encode()
    state.answer=()=>gate.promise
    ui.approve()
    a.equal($('areaLinked').hidden,false)
    a.equal($('areaLinked').disabled,false)
    $('areaLinked').onclick(trusted)
    await settle()
    a.deepEqual(state.calls,[[manual?'/view-program':'/program-status',
      {address:saved.address.toUpperCase(),addressType:saved.addressType,confirm:manual?'view-program':'program-status'}]])
    a.equal($('areaPanel').children.length,0)
    a.equal(field('read-program').disabled,true)
    a.match($('areaStatus').textContent,/Checking the linked timer/)
    gate.resolve(cyclic?storedCycle:storedWeek)
    await settle()
    const {send}=ui.wired()
    send();send()
    a.equal(ui.sent.length,1)
    a.deepEqual(Object.keys(ui.sent[0].args).sort(),['coords','mono','wall'])
    a.deepEqual(ui.sent[0].args.coords,[52.5,-13.5])
    ui.sent[0].port.onmessage({data:hourly()})
    a.match($('areaStatus').textContent,/Forecast ready/)
    a.equal(panel.encode(),before)
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
    a.equal(field('stored-card').hidden,true)
    a.equal(field('read-program').disabled,false)
  }
})
test('scheduled linked forecast waits until its chosen time and requires the original visible editor',async()=>{
  for(const why of ['match','cancel','host','replaced','hidden','late']){
    const pageEvents={},ui=await editor({integrated:true,pageEvents})
    const {$,state,document,host}=ui
    $('cyclicMode').onclick()
    state.answer=()=>storedCycle
    ui.delay()
    ui.approve()
    a.equal($('areaLinked').textContent,'Schedule with timer check')
    $('areaLinked').onclick(trusted)
    await ui.advance(due-1)
    a.deepEqual(state.calls,[])
    a.equal($('areaPanel').children.length,0)
    if(why==='cancel')$('areaCancel').onclick()
    if(why==='host')state.blocks[0].name='Other'
    if(why==='replaced')host.request=()=>storedCycle
    if(why==='hidden'){document.hidden=true;pageEvents.visibilitychange();document.hidden=false}
    await ui.advance(why==='late'?60001:1)
    if(why==='match'){
      a.equal(state.calls.length,1)
      ui.wired().send()
      a.equal(ui.sent.length,1)
    }else{
      a.deepEqual(state.calls,[],why)
      a.equal($('areaPanel').children.length,0,why)
      a.equal(ui.sent.length,0)
    }
    a.equal(state.writes,0)
  }
})
test('linked forecast refuses every program difference, uncertain reading or pause without fallback',async()=>{
  const weekly=line=>({...storedWeek,line})
  for(const cyclic of [false,true]){
    const bad=cyclic?[storedWeek,{...storedCycle,delay:1},{...storedCycle,minutes:2},
      {...storedCycle,at:'08:00'},{...storedCycle,days:4,delay:1}]:
      [storedCycle, ...[['Mon Wed Fri','Mon Fri'],['07:00','07:01'],['Start 1','Start 4'],['1 min','2 min']]
        .map(([x,y])=>weekly(storedWeek.line.replace(x,y))),weekly('no estimate'),{...storedWeek,extra:true}]
    for(const reply of [...bad,...['check-rain','expired','unavailable','busy','no-link','configuration'].map(state=>({state})),undefined]){
      const ui=await editor({integrated:true})
      const {$,state}=ui
      if(cyclic)$('cyclicMode').onclick()
      state.answer=()=>reply
      ui.approve()
      $('areaLinked').onclick(trusted)
      await settle()
      a.equal(state.calls.length,1)
      a.equal($('areaPanel').children.length,0,JSON.stringify(reply))
      a.equal(ui.sent.length,0)
      a.equal(ui.panel.pending(),false)
      a.equal($('areaConsent').checked,false)
      if(reply?.state==='check-rain')a.equal(ui.panel.hasRainHold(),true)
      a.equal(state.writes,0)
    }
  }
})
test('a revoked or overdue Bluetooth result cannot initiate a forecast or restart a check',async()=>{
  for(const why of ['cancel','changed','clock','timeout','closed','settings','after-read','replacement','hidden']){
    const ui=await editor({integrated:true}),gate=deferred()
    const {$,state,field}=ui
    state.answer=()=>gate.promise
    ui.approve()
    $('areaLinked').onclick(trusted)
    await settle()
    if(why==='cancel')$('areaCancel').onclick()
    if(why==='changed')$('planMinutes').value='2'
    if(why==='clock')await ui.advance(60000,true)
    if(why==='timeout')await ui.advance(55001)
    if(why==='closed')$('areaPanel').open=false
    if(why==='settings')state.blocks[0].name='Changed'
    if(why==='replacement')field('control').checked=true
    if(why==='hidden')ui.document.hidden=true
    gate.resolve(storedWeek)
    await settle()
    if(why==='after-read'){
      const {send}=ui.wired()
      field('name').value='Different'
      send()
    }else a.equal($('areaPanel').children.length,0,why)
    a.equal(ui.sent.length,0,why)
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
  }
})
test('draft-only consent, stale editors and manual access cannot arm a delayed Bluetooth read',async()=>{
  for(const why of ['draft','untrusted','manual','unbound','legacy','changed']){
    const ui=await editor({integrated:why!=='legacy',blocks:why==='unbound'?[]:[{...saved,enableControl:why==='manual'}]})
    const {$,state}=ui
    if(why==='manual')ui.delay()
    ui.approve()
    if(why==='draft')ui.begin().send()
    else if(why==='untrusted')$('areaLinked').onclick({isTrusted:false})
    else if(why==='changed'){
      ui.field('name').value='Changed'
      $('areaLinked').onclick(trusted)
    }else{
      a.equal($('areaLinked').hidden,true,why)
      $('areaLinked').onclick?.(trusted)
    }
    await ui.advance(due)
    a.deepEqual(state.calls,[],why)
    a.equal(ui.sent.length,Number(why==='draft'))
    a.equal(state.writes,0)
  }
})

test('closing or hiding either panel revokes a linked check even if the panel reopens before toggle',async()=>{
  for(const why of ['areaPanel','programs','hidden','inert','caption','help','deadline']){
    const pageEvents={},ui=await editor({integrated:true,pageEvents}),{$,state}=ui
    state.answer=()=>storedWeek
    ui.delay()
    ui.approve()
    $('areaLinked').onclick(trusted)
    if(why==='areaPanel'||why==='programs'){
      pageEvents[why]([{attributeName:'open',oldValue:''},{attributeName:'open',oldValue:null}])
      a.equal(ui.panel.pending(),false,why)
    }
    if(why==='hidden')$('areaPanel').hidden=true
    if(why==='inert')ui.field('programs').inert=true
    if(why==='caption')$('areaLinked').textContent='Check now'
    if(why==='help')$('areaLinkedHelp').hidden=true
    await ui.advance(due+(why==='deadline'?57500:0))
    a.deepEqual(state.calls,[],why)
    a.equal($('areaPanel').children.length,0,why)
    a.equal(ui.panel.pending(),false,why)
    a.equal(state.writes,0)
  }
})
test('changing a linked action label before click spends consent without sharing',async()=>{
  const ui=await editor({integrated:true}),{$,state}=ui
  ui.approve()
  $('areaLinked').textContent='Check weather for this draft'
  $('areaLinked').onclick(trusted)
  await settle()
  a.deepEqual(state.calls,[])
  a.equal($('areaConsent').checked,false)
  a.equal($('areaPanel').children.length,0)
})

// Saved reviews and browser-only forecasts have independent lifetimes.
async function savedWeather({manual=false,cyclic=false,tomorrow=false}={}){
  const plan=cyclic?{first:tomorrow?'2027-01-02':'2027-01-01',at:tomorrow?'01:00':'07:00',every:3,unit:'days'}:
    {days:[1,3,5],starts:['07:00',null,null,null]}
  const mode=cyclic?'cyclic':'weekly'
  const draft={version:1,mode,minutes:1,zone:'UTC',plan,rain:{enabled:true,minimum:2,chance:60}}
  const pageEvents={}
  const ui=await editor({integrated:true,pageEvents,blocks:[{...saved,enableControl:manual,programDraft:JSON.stringify(draft)}]})
  const {$,state}=ui
  const ready={state:'ready',visit:'3'.repeat(32),slot:tomorrow?Date.UTC(2027,0,2,1):Date.UTC(2027,0,1,7),mode,zone:'UTC',manual,ending:'C2:C2',
    plan,chance:60,minimum:2,minutes:1}
  const match='4'.repeat(32)
  const responses={
    review:ready,compare:{state:'matched',match},recheck:{state:'current'},cancel:{state:'cancelled'}
  }
  state.answer=()=>{
    const [name,body]=state.calls.at(-1)
    a.equal(name,'/rain-advice')
    return responses[body.action]
  }
  const review=async()=>{
    a.equal($('savedWeather').hidden,false)
    await $('savedWeatherReview').onclick(trusted)
  }
  const compare=async()=>{
    a.equal($('savedWeatherRead').hidden,false,$('savedWeatherInfo').textContent)
    await $('savedWeatherRead').onclick(trusted)
  }
  return {...ui,review,compare,responses,pageEvents}
}

test('the saved review separates local checks, Bluetooth and one anonymous weather request',async()=>{
  for(const cyclic of [false,true])for(const manual of [false,true]){
    const ui=await savedWeather({cyclic,manual})
    const {$,state,panel}=ui
    const before=panel.encode()
    await $('savedWeatherReview').onclick({isTrusted:false})
    a.equal(state.calls.length,0)
    await ui.review()
    a.match($('savedWeatherInfo').textContent,/Rain threshold 2 mm at 60%/)
    a($('areaConsent').disabled)
    await $('savedWeatherRead').onclick({isTrusted:false})
    a.equal(state.calls.length,1)
    await ui.compare()
    a.match($('savedWeatherInfo').textContent,/program matched/)
    a($('areaLinked').hidden)
    a.equal($('areaPanel').children.length,0)
    ui.approve()
    a.equal(state.calls.length,2)
    $('areaCheck').onclick(trusted)
    await settle()
    const {send}=ui.wired()
    send();send()
    a.equal(ui.sent.length,1)
    a.deepEqual(state.calls,[
      ['/rain-advice',{action:'review'}],
      ['/rain-advice',{action:'compare',visit:'3'.repeat(32),checkTimer:true}],
      ['/rain-advice',{action:'recheck',match:'4'.repeat(32)}]
    ])
    a.deepEqual(Object.keys(ui.sent[0].args).sort(),['coords','mono','wall'])
    a.deepEqual(ui.sent[0].args.coords,[52.5,-13.5])
    ui.sent[0].port.onmessage({data:hourly()})
    a.match($('areaStatus').textContent,/Forecast ready/)
    a.equal(state.writes,0)
    a.equal(panel.encode(),before)
    a.equal($('areaConsent').checked,false)
  }
})
for(const reason of ['wrong slot','wrong program','late review','pause','hidden','cancel','expired','changed settings','journal','stale click'])
test('saved plan withholds weather after '+reason,async()=>{
  const ui=await savedWeather()
  const {$,state,responses,pageEvents}=ui
  const gate=deferred()
  if(reason==='wrong slot')responses.review.slot+=60000
  if(reason==='wrong program')responses.review.plan.days=[1,2,3]
  if(reason==='pause')responses.compare={state:'possible-pause'}
  if(reason==='hidden'||reason==='cancel')responses.compare=gate.promise
  if(reason==='journal')responses.recheck={state:'blocked'}
  await ui.review()
  if(reason==='late review')await ui.advance(120000,true)
  if(!$('savedWeatherRead').hidden){
    const pending=ui.compare()
    await settle()
    if(reason==='hidden'){
      ui.document.hidden=true
      pageEvents.visibilitychange()
      ui.document.hidden=false
    }
    if(reason==='cancel')$('savedWeatherEnd').onclick(trusted)
    gate.resolve({state:'matched',match:'4'.repeat(32)})
    await pending
  }
  ui.place()
  if(reason==='expired')await ui.advance(41000,true)
  if(reason==='changed settings')state.blocks[0].name='Different'
  $('areaConsent').checked=true
  $('areaConsent').onchange(trusted)
  if(reason==='stale click')$('savedWeatherInfo').textContent='Other plan'
  // No program refusal may send the browser down a fallback path.
  if(reason!=='hidden'&&reason!=='cancel')$('areaCheck').onclick(trusted)
  await settle()
  a.equal(ui.sent.length,0)
  a.equal($('areaPanel').children.length,0)
  a.equal(state.writes,0)
})

for(const cyclic of [true,false])for(const late of [true,false])
  test('a saved plan withholds advice across drafts on a '+(late?'late':'visible')+' idle refusal '+cyclic,async()=>{
    const ui=await savedWeather({cyclic})
    const {$,panel,responses}=ui
    await ui.advance(due)
    $('pauseHours').value='12'
    $('pauseCheck').open=true
    $('pauseCheck').ontoggle()
    const gate=deferred()
    responses.compare=gate.promise
    await ui.review()
    const awaiting=ui.compare()
    await settle()
    if(late)$('savedWeatherEnd').onclick(trusted)
    gate.resolve({state:'possible-pause'})
    await awaiting
    a(panel.hasRainHold())
    a.equal($('savedWeatherInfo').textContent,'')
    a.match($('areaStatus').textContent,/Could not confirm idle.*Rain off/)
    a.equal(ui.sent.length,0)
    expectRainRefusal(ui)
    $(cyclic?'weeklyMode':'cyclicMode').onclick()
    a(panel.hasRainHold())
    a.match($('differenceText').textContent,/Read stored program/)
  })

for(const stage of ['review','compare','recheck','plan','days'])test('saved plan withholds weather on extra '+stage+' data',async()=>{
  const ui=await savedWeather()
  const {$,responses}=ui
  const target=stage==='days'?responses.review.plan.days:stage==='plan'?responses.review.plan:responses[stage]
  target.paused=true
  await ui.review()
  if(!$('savedWeatherRead').hidden)await ui.compare()
  if($('savedWeatherInfo').textContent.includes('program matched')){
    ui.approve()
    $('areaCheck').onclick(trusted)
    await settle()
  }
  a.equal($('areaPanel').children.length,0)
  a(!ui.state.calls.some(([,body])=>body.action==='recheck')||stage==='recheck')
})

for(const manual of [false,true])for(const cyclic of [false,true])
  test('saved weather explains the idle refusal until a full read · '+
       (cyclic?'Cyclic':'Weekly')+(manual?' · Manual':' · Status only'),async()=>{
    const ui=await savedWeather({cyclic,manual})
    const {$,field,responses,state,panel}=ui
    const draft=panel.encode()
    const held=()=>{
      a(panel.hasRainHold())
      a.match($('areaStatus').textContent,/Could not confirm idle.*Rain off.*Next irrigation.*Read stored program/)
      a.doesNotMatch($('areaStatus').textContent,/expired|pause may be active|Choose Ready and idle/i)
      a.equal($('savedWeatherInfo').textContent,'')
      a($('savedWeather').hidden)
      a($('areaConsent').disabled&&!$('areaConsent').checked)
      a($('areaCheck').disabled&&$('areaLinked').disabled)
      a.equal($('areaPanel').children.length,0)
    }
    responses.compare={state:'possible-pause'}
    await ui.review()
    ui.place()
    await ui.compare()
    held()
    a.deepEqual(state.calls.map(([,body])=>body.action),['review','compare','cancel'])
    const area=$('areaPanel')
    area.open=false
    area.ontoggle()
    area.open=true
    area.ontoggle()
    held()
    field('rain-check').open=true
    state.answer=()=>({state:'rain-indicator',indicator:0})
    await field('rain-read').onclick(trusted)
    held()
    await readSchedule(ui,cyclic?storedCycle:storedWeek)
    a(!panel.hasRainHold())
    a.doesNotMatch($('areaStatus').textContent,/Rain off|Read stored program|expired/)
    a(!$('savedWeather').hidden&&!$('savedWeatherReview').disabled)
    a($('savedWeatherRead').hidden)
    a(!$('areaConsent').checked&&$('areaCheck').disabled)
    a.equal(ui.sent.length,0)
    a.equal(state.writes,0)
    a.equal(panel.encode(),draft)
  })

for(const manual of [false,true])for(const cyclic of [false,true])
  for(const [state,message] of [['no-link',/could not confirm a Bluetooth connection/],['reader-busy',/timer reader is busy or unavailable/i]]){
    test('saved weather explains '+state+' without inferring a pause '+[manual,cyclic],async()=>{
      const ui=await savedWeather({manual,cyclic})
      const {$,responses,panel}=ui
      const draft=panel.encode()
      responses.compare={state}
      await ui.review()
      ui.place()
      await ui.compare()
      const text=$('savedWeatherInfo').textContent
      a.match(text,message)
      a.match(text,/No area shared/)
      a.doesNotMatch(text,/active pause|program matched|No fresh match|config\.json/)
      a(!panel.hasRainHold())
      a($('savedWeatherRead').hidden)
      a(!$('areaConsent').checked&&$('areaCheck').disabled)
      a.equal(ui.sent.length,0)
      a.equal(ui.state.writes,0)
      a.equal(panel.encode(),draft)
      a.deepEqual(ui.state.calls.map(([,body])=>body.action),['review','compare','cancel'])
    })
    for(const key of ['unexpected','match'])test('saved weather drops extra '+key+' in '+state+' '+[manual,cyclic],async()=>{
      const ui=await savedWeather({manual,cyclic})
      ui.responses.compare={state,[key]:'5'.repeat(32)}
      await ui.review()
      await ui.compare()
      a.match(ui.$('savedWeatherInfo').textContent,/No fresh match/)
      a(!ui.panel.hasRainHold())
      a.equal(ui.sent.length,0)
      a.equal(ui.state.writes,0)
    })
  }

test('saved weather keeps expiry and malformed replies distinct from a timer warning',async()=>{
  for(const expired of [true,false]){
    const ui=await savedWeather(),{$,responses,panel}=ui
    await ui.review()
    if(expired)await ui.advance(116000)
    else{
      responses.compare={state:'possible-pause',extra:true}
      await ui.compare()
    }
    a(!panel.hasRainHold())
    a.match($('savedWeatherInfo').textContent,expired?/expired/:/No fresh match/)
    a.doesNotMatch($('areaStatus').textContent,/Rain off|Read stored program/)
    a.equal(ui.sent.length,0)
    a.equal(ui.state.writes,0)
  }
})

async function checkedForecast({cyclic=false,manual=false,delayed=false,savedPlan=true,when=due,
    change=()=>{}}={}){
  const ui=await savedWeather({cyclic,manual})
  const {$,state}=ui
  if(when)await ui.advance(when)
  if(savedPlan){
    await ui.review()
    await ui.compare()
  }else{
    state.answer=()=>cyclic?storedCycle:storedWeek
    if(delayed)ui.delay()
  }
  ui.approve()
  $(savedPlan?'areaCheck':'areaLinked').onclick(trusted)
  if(delayed)await ui.advance(due)
  await settle()
  ui.wired().send()
  a.equal(ui.sent.length,1)
  const payload=hourly()
  change(payload.hourly)
  ui.sent[0].port.onmessage({data:payload})
  return ui
}

test('a matched forecast names the route, first start and rain rule without promising a pause',async()=>{
  for(const cyclic of [false,true])for(const manual of [false,true]){
    const {$,state,panel}=await checkedForecast({cyclic,manual})
    a.equal($('areaResult').hidden,false)
    a.match($('areaBasis').textContent,/Timer matched the saved plan/)
    a.match($('areaStart').textContent,cyclic?/Cyclic · Assumed first start.*2027-01-01 at 07:00 · UTC/:/Weekly · Estimated start.*2027-01-01 at 07:00 · UTC/)
    a.equal($('areaVerdict').textContent,'Rain threshold met')
    a.match($('areaDetail').textContent,/12 mm.*60%.*2 mm/)
    a.match($('areaGuide').textContent,/No pause sent.*Rain off.*Next irrigation/)
    a.equal($('areaDates').hidden,false)
    a.match($('areaCalendar').children.map(row=>row.textContent).join(' '),/Today.*1 start.*07:00.*Tomorrow/)
    $('areaDates').open=true
    $('areaDates').ontoggle()
    a.equal($('areaResult').hidden,false)
    a.equal(state.writes,0)
    a.equal(state.calls.length,3)
    a.equal(panel.pending(),false)
  }
})

test('linked checks label a matched draft and never promote an ordinary forecast',async()=>{
  for(const delayed of [false,true]){
    const ui=await checkedForecast({when:delayed?0:due,savedPlan:false,delayed,
      change:h=>h.precipitation_probability.fill(1)})
    const {$,state}=ui
    a.equal($('areaResult').hidden,false)
    a.equal($('areaBasis').textContent,'Timer matched this draft')
    a.equal($('areaVerdict').textContent,'Below rain threshold')
    a.equal($('areaDates').hidden,true)
    a.match($('areaDetail').textContent,/0 mm/)
    a.doesNotMatch($('areaGuide').textContent,/will water|will run|cancel/i)
    a.equal(state.calls.length,1)
    if(delayed){
      $('areaLater').checked=false
      $('areaLater').onchange(trusted)
    }
    const {send}=ui.begin()
    send()
    ui.sent.at(-1).port.onmessage({data:hourly()})
    a.equal($('areaResult').hidden,true)
    a.equal($('areaBasis').textContent,'')
    a.match($('areaStatus').textContent,/Forecast ready.*Draft only/)
    a.equal(state.calls.length,1)
    a.equal(state.writes,0)
  }
})

test('an early forecast gives the next check time in the garden zone and missing hours never borrow a later result',async()=>{
  for(const bad of [false,true]){
    const {$,state}=await checkedForecast({when:bad?due:0,change:h=>{
      if(bad)for(const list of Object.values(h))list.splice(10,1)
    }})
    if(bad){
      a.equal($('areaResult').hidden,true)
      a.doesNotMatch($('areaVerdict').textContent||'',/threshold/i)
    }else{
      a.equal($('areaVerdict').textContent,'Check closer to the start')
      a.equal($('areaDates').hidden,true)
      a.match($('areaGuide').textContent,/05:00.*UTC/)
      a.doesNotMatch($('areaDetail').textContent,/mm/)
    }
    a.equal(state.writes,0)
  }
})

test('a weather match cannot follow later starts or survive a new visit, timer check or changed plan',async()=>{
  for(const cause of ['start','plan','threshold','program','pause','hidden','panel','silent','clock']){
    const ui=await checkedForecast(),{$,state,document,pageEvents,panel}=ui
    a.equal($('areaResult').hidden,false,cause)
    if(cause==='start')await ui.advance(1800000)
    if(cause==='clock')await ui.advance(600000,true)
    if(cause==='plan'||cause==='threshold'){
      const f=$(cause==='plan'?'planMinutes':'amount'),old=f.value
      f.value=cause==='plan'?'2':'5 mm';f.oninput()
      f.value=old;f.oninput()
    }
    if(cause==='program')panel.retireTimerReview()
    if(cause==='pause')panel.focusedReading(null,'rain-indicator')
    if(cause==='hidden')document.hidden=true
    if(cause==='silent')$('chance').value='30%'
    if(cause==='panel'){
      $('areaPanel').open=false;$('areaPanel').ontoggle()
      $('areaPanel').open=true;$('areaPanel').ontoggle()
    }
    if(['clock','hidden','silent'].includes(cause))pageEvents.visibilitychange()
    a.equal($('areaResult').hidden,true,cause)
    a.equal($('areaGuide').textContent,'',cause)
    a.equal($('areaDates').hidden,true,cause)
    a.equal($('areaDates').open,false,cause)
    a.equal($('areaCalendar').children.length,0,cause)
    if(cause==='pause')a.match($('areaStatus').textContent,/pause may be active/i)
    a.equal(state.writes,0)
    a.equal(state.calls.length,3,cause)
    a.equal(ui.sent.length,1)
  }
})

test('a matched Cyclic delay is tied to both clocks on the garden day of the comparison',async()=>{
  for(const phase of ['review','forecast','result'])for(const skew of [-500,0,500]){
    const ui=await savedWeather({cyclic:true,tomorrow:true})
    const {$,state}=ui
    await ui.advance(86400000-5000)
    await ui.review()
    await ui.compare()
    if(phase!=='review'){
      ui.approve()
      $('areaCheck').onclick(trusted)
      await settle()
      ui.wired().send()
      if(phase==='result'){
        ui.sent[0].port.onmessage({data:hourly()})
        a.equal($('areaResult').hidden,false)
        a.equal($('startIn').value,'1')
      }
    }
    await ui.advance(skew,true)
    await ui.advance(skew>0?4500:5000)
    if(phase==='forecast')ui.sent[0].port.onmessage({data:hourly()})
    $('recalculate').onclick()
    a.equal($('areaResult').hidden,true,phase+' · '+skew)
    a.equal($('areaBasis').textContent||'','')
    a.equal(ui.sent.length,phase==='review'?0:1)
    a.doesNotMatch($('savedWeatherInfo').textContent,/program matched/)
    a.equal(state.writes,0)
  }
})

test('closing the stored program or starting a focused read retires the weather comparison immediately',async()=>{
  for(const cause of ['close','busy','unavailable','cycle']){
    const ui=await checkedForecast({cyclic:cause==='cycle'})
    const {$,field,state,pageEvents}=ui
    a.equal($('areaResult').hidden,false)
    if(cause==='close'){
      field('stored').open=true
      field('stored').open=false
      pageEvents.stored([{attributeName:'open',oldValue:''}])
      field('stored').ontoggle()
    }else{
      const gate=deferred()
      state.answer=()=>gate.promise
      if(cause==='cycle'){
        $('confirmCycleDays').checked=true
        $('confirmCycleDays').oninput()
      }
      const task=cause==='cycle'?$('readCycleDays').onclick():ui.read()
      await settle()
      a.equal($('areaResult').hidden,true,'during '+cause)
      gate.resolve({state:cause==='cycle'?'busy':cause})
      await task
      a.equal(state.calls.length,4,cause)
    }
    a.equal($('areaResult').hidden,true,cause)
    a.equal($('areaBasis').textContent,'')
    a.doesNotMatch($('areaStatus').textContent,/Forecast ready\. See Next three times/)
    a.equal(ui.sent.length,1)
    a.equal(state.writes,0)
  }
})
