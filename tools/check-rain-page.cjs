'use strict'
// Exercise the generated page in an offline tab, including cancellation and
// expiry. The fixture replaces network permission with an explicit denial.
const assert=require('node:assert/strict')
const {mkdtempSync,readFileSync,writeFileSync,rmSync,copyFileSync}=require('node:fs')
const {resolve,join}=require('node:path')

const {tmpdir}=require('node:os')
const {browser,webkit}=require('./capture-config.cjs')

function fixtures(){
  for(const k of ['error','securitypolicyviolation','unhandledrejection'])
    window.addEventListener(k,()=>document.body.dataset.error=k)
  const base=Date.UTC(2026,3,17)
  const time=Array.from({length:168},(_,i)=>base/1000+i*3600)
  const payload={latitude:52.5,longitude:13.4,utc_offset_seconds:0,
    hourly_units:{time:'unixtime',rain:'mm',showers:'mm',precipitation_probability:'%'},
    hourly:{time,rain:time.map((_,i)=>i===10?2.7:0),showers:time.map(()=>0),
      precipitation_probability:time.map((_,i)=>i===10?75:25)}}
  const s=window.fixture={base,now:base+5*3600000,realTimeout:window.setTimeout.bind(window),count:0}
  Date.now=()=>s.now
  s.skew=0
  Object.defineProperty(performance,'now',{value:()=>s.now-base+s.skew})
  const oldClear=window.clearTimeout.bind(window)
  window.setTimeout=(fn,ms,...args)=>{
    if(ms>60000){s.wait=fn;s.delay=ms;return -1}
    return s.realTimeout(fn,ms,...args)
  }
  window.clearTimeout=id=>{if(id===-1)s.wait=null;else oldClear(id)}
  window.fetch=async(url,opts)=>{
    s.count++
    s.request=String(url)
    s.options=opts
    if(s.hold)await new Promise(resolve=>{s.finish=resolve})
    if(s.bad)return new Response('invalid',{status:500})
    return Response.json(s.far?{...payload,latitude:-33.87,longitude:151.21}:payload)
  }
  const create=URL.createObjectURL.bind(URL)
  URL.createObjectURL=b=>{s.blob=b;return create(b)}
  HTMLAnchorElement.prototype.click=function(){s.filename=this.download}
}
async function check(capture){
  const $=id=>document.getElementById(id)
  const s=window.fixture
  const tick=()=>new Promise(resolve=>s.realTimeout(resolve,8))
  const step=x=>document.body.dataset.step=x
  const test=x=>{if(!x)throw Error('Rain page check failed')}
  function type(id,value){
    $(id).value=value
    $(id).dispatchEvent(new Event(id==='area'?'input':'change',{bubbles:true}))
  }
  step('initial')
  test(!$('rule').checked&&$('now').disabled&&$('later').disabled&&$('starts').children.length===3)
  const lead=$('lead')
  test(lead.labels[0].textContent==='Minutes before start'&&lead.value==='30')
  test(Array.from(lead.options,o=>o.value).join(',')==='5,10,15,30,45,60,90')
  test($('later').textContent==='Check 30 min before start'&&lead.getBoundingClientRect().right<=innerWidth)
  test(s.count===0&&$('source').textContent==='Sample weather'&&$('plot').children.length===12)
  test($('starts').textContent.includes('Example skip')&&!$('starts').textContent.includes('Consider skipping'))
  test(document.documentElement.scrollWidth<=innerWidth+1)
  if(capture){document.body.dataset.bounds=String(document.body.scrollHeight);return}
  step('inspect hourly rain for every sample start')
  const slot=$('chartStart'),table=$('rainHours'),breakdown=$('breakdown')
  const choose=i=>type('chartStart',slot.options[i].value)
  const counted=()=>Array.from(table.rows).filter(r=>r.cells[3].textContent==='Yes').length
  test(slot.options.length===3&&slot.selectedIndex===0&&$('attribution').hidden)
  test(table.rows.length===12&&counted()===2&&$('graphText').textContent.includes('3.2 mm'))
  test(table.rows[0].cells[0].textContent.includes('08:00')&&table.rows[0].cells[0].textContent.includes('17 Apr'))
  breakdown.open=true
  choose(1)
  test(slot.selectedIndex===1&&table.rows.length===12&&counted()===0&&breakdown.open)
  test(table.rows[0].textContent.includes('18 Apr')&&s.count===0&&document.documentElement.scrollWidth<=innerWidth+1)
  choose(2)
  test(slot.selectedIndex===2&&table.rows[0].textContent.includes('19 Apr'))
  test(table.rows[3].cells[1].textContent==='0.2'&&table.rows[3].cells[2].textContent==='25%')
  choose(0)
  breakdown.open=false
  step('pause impact with rain off')
  const pause=$('pauseCheck'),hours=$('pauseHours')
  const impact=async(length,summary,at)=>{
    const weather=()=>JSON.stringify([s.count,$('plan').textContent,$('starts').textContent,$('source').textContent,
      $('rule').checked,$('consent').checked,$('consent').disabled,$('now').disabled,$('later').disabled,$('cancel').hidden])
    const before=weather(),pending=s.wait
    if(!pause.open){
      const opened=new Promise(resolve=>pause.addEventListener('toggle',resolve,{once:true}))
      pause.querySelector('summary').click()
      test(pause.open)
      await opened
    }
    if(hours.value!==String(length))type('pauseHours',String(length))
    await tick()
    test(pause.open&&hours.clientWidth>0&&hours.value===String(length))
    test($('pauseSummary').textContent.includes(summary)&&$('pauseDays').textContent.includes(at))
    test(weather()===before&&s.wait===pending)
    test(document.documentElement.scrollWidth<=innerWidth+1)
  }
  // It is 05:00 UTC. The daily 07:30 start falls once in 24 hours and three times in 72.
  test(!pause.open&&hours.value==='24'&&Array.from(hours.options,o=>o.value).join(',')==='6,12,24,48,72,until,days')
  await impact(24,'1 start · 10 min','07:30')
  test(!$('pauseRain').textContent&&!$('pauseDays').querySelector('.pauseTime'))
  step('consent')
  type('area','52.52, 13.41')
  test($('consent').disabled)
  $('rule').click()
  $('consent').click()
  type('area','52.51, 13.41')
  test($('now').disabled&&!$('consent').checked&&$('rounded').textContent.includes('52.5, 13.4'))
  $('consent').click()
  test(!$('later').disabled&&s.count===0)
  step('pause impact preserves approval')
  await impact(72,'3 starts · 30 min','07:30')
  $('later').click()
  test(!!s.wait&&!$('cancel').hidden&&s.count===0)
  const cancelled=s.wait
  step('pause impact preserves a delayed check')
  step('compare just the first start while keeping the existing delayed check')
  test(!$('pauseCompare').hidden&&$('pauseFirst').clientWidth>0)
  test($('pauseFirst').getBoundingClientRect().right<=innerWidth)
  $('pauseFirst').click()
  test(hours.value==='until'&&$('pauseUntil').value==='2026-04-17T07:41')
  test($('pauseSummary').textContent==='1 start · 10 min'&&$('pauseNext').textContent.includes('2026-04-18'))
  test($('pauseCompare').hidden&&cancelled===s.wait&&!$('cancel').hidden&&s.count===0)
  step('a day count or date without a time cannot identify affected Weekly starts')
  type('pauseHours','days')
  test($('pauseSummary').textContent==='Suspension end unknown')
  test(/day count.*Until.*without a time/.test($('pauseNote').textContent))
  test(/Cancel Rain Off.*check Status again/.test($('pauseHelp').textContent))
  test($('pauseNext').textContent.includes('2026-04-17 at 07:30')&&$('pauseNext').textContent.includes('2026-04-18 at 07:30'))
  test($('pauseCompare').hidden&&$('pauseExact').hidden&&!$('pauseUntil').value)
  test(['Window','Days','Timing','When','Rain','Offer'].every(name=>!$('pause'+name).textContent))
  test(document.documentElement.scrollWidth<=innerWidth+1)
  test(cancelled===s.wait&&!$('cancel').hidden&&s.count===0)
  type('pauseHours','until')
  step('an exact local end preserves the pending weather check')
  type('pauseUntil','')
  test(!$('pauseExact').hidden&&$('pauseNote').textContent.includes('72 hours'))
  test($('pauseUntil').clientWidth>0&&$('pauseZone').textContent==='UTC')
  type('pauseUntil','2026-04-17T08:00')
  test($('pauseSummary').textContent==='1 start · 10 min')
  test($('pauseWindow').textContent.includes('08:00')&&$('pauseNext').textContent.includes('2026-04-18'))
  test(document.documentElement.scrollWidth<=innerWidth+1)
  test($('pauseUntil').getBoundingClientRect().right<=innerWidth)
  type('pauseUntil','2026-04-17T07:35')
  test($('pauseNote').textContent.includes('before the last')&&!$('pauseNext').textContent)
  test(cancelled===s.wait&&s.count===0)
  await impact(6,'1 start · 10 min','07:30')
  $('cancel').click()
  await cancelled()
  test(!s.wait&&s.count===0&&$('now').disabled)
  step('each lead uses the displayed check time and changing it cancels the alarm')
  for(const [minutes,time] of [[5,'07:25'],[10,'07:20'],[15,'07:15'],[30,'07:00'],
      [45,'06:45'],[60,'06:30'],[90,'06:00']]){
    type('lead',String(minutes))
    test($('when').textContent.includes(time)&&$('later').textContent==='Check '+minutes+' min before start')
    $('consent').click()
    $('later').click()
    const alarm=s.wait
    test(!!alarm&&s.delay===(150-minutes)*60000&&!lead.disabled&&!$('cancel').hidden)
    test($('status').textContent.includes(time)&&s.count===0)
    type('lead',minutes===30?'15':'30')
    await alarm()
    test(!s.wait&&s.count===0&&$('cancel').hidden&&$('source').textContent==='Off')
    test(!$('consent').checked&&$('now').disabled&&$('later').disabled)
  }
  step('a changed or invalid check time cannot inherit approval')
  $('consent').click()
  type('lead','10')
  test(!$('consent').checked&&$('now').disabled&&$('later').disabled)
  $('consent').click()
  lead.value='5'
  $('later').click()
  test(!s.wait&&s.count===0&&!$('consent').checked&&$('when').textContent.includes('07:25'))
  $('consent').click()
  lead.selectedIndex=-1
  $('now').click()
  test(!$('consent').checked&&$('consent').disabled&&$('now').disabled&&$('later').disabled&&s.count===0)
  step('silent timing restoration before a delayed request')
  type('lead','90')
  $('consent').click()
  $('later').click()
  lead.value='60'
  s.now=s.base+6*3600000
  await s.wait()
  test(!s.wait&&s.count===0&&$('cancel').hidden&&$('source').textContent==='Off')
  step('even two unavailable alarms require a fresh approval for Check now')
  s.now=s.base+449*60000
  type('lead','30')
  $('consent').click()
  test(!$('now').disabled&&$('later').disabled)
  lead.value='45'
  $('now').click()
  test(!s.wait&&s.count===0&&!$('consent').checked&&$('now').disabled)
  s.now=s.base+5*3600000
  type('lead','30')
  step('rollover')
  for(const [action,minutes] of [['now',420],['later',450]]){
    $('consent').click()
    test(!$(action).disabled)
    // Cross the displayed alarm or the start before the next render.
    s.now=s.base+minutes*60000
    $(action).click()
    test(!s.wait&&s.count===0&&!$('consent').checked&&$('now').disabled&&$('later').disabled)
    test($('when').textContent.includes('approve sharing again'))
    s.now=s.base+5*3600000
    type('area','52.52, 13.41')
  }
  step('late')
  $('consent').click()
  $('later').click()
  s.now=s.base+7*3600000+60000
  await s.wait()
  test(s.count===0&&$('source').textContent==='Review')
  s.now=s.base+5*3600000
  type('area','52.52, 13.41')
  step('armed')
  $('consent').click()
  $('later').click()
  s.skew=3600000
  await s.wait()
  step('clock jump rejected')
  test(s.count===0&&$('source').textContent==='Review'&&!s.wait)
  // Let the wall clock catch up before requesting a fresh view. Simply
  // removing the skew would make performance.now() run backwards an hour.
  const high=performance.now()
  s.now+=s.skew
  s.skew=0
  test(performance.now()===high)
  type('area','52.52, 13.41')
  step('rearm after clock change')
  $('consent').click()
  $('later').click()
  test(!!s.wait&&s.count===0)
  s.now=s.base+7*3600000
  await s.wait()
  step('on-time result')
  test(s.count===1&&!s.wait&&$('source').textContent==='Open-Meteo')
  test(s.request.startsWith('https://api.open-meteo.com/v1/forecast?latitude=52.5&longitude=13.4&'))
  test(s.options.redirect==='error'&&s.options.credentials==='omit'&&s.options.referrerPolicy==='no-referrer')
  test(!$('consent').checked&&$('now').disabled&&$('starts').textContent.includes('2.7 mm'))
  test($('starts').children[0].textContent.includes('Consider skipping'))
  test($('starts').children[1].textContent.includes('Recheck')&&$('starts').children[2].textContent.includes('Recheck'))
  step('one weather check covers the pause without renewing consent')
  await impact(72,'3 starts · 30 min','07:30')
  test($('pauseRain').textContent==='Open-Meteo · 1 at threshold · 0 below · 2 to review')
  test($('pauseTiming').textContent==='One forecast cannot cover these starts.')
  test($('pauseDays').querySelectorAll('.pauseTime.review').length===2)
  test($('pauseDays').querySelector('.pauseTime.skip').textContent==='07:30 · Threshold met')
  await impact(6,'1 start · 10 min','07:30')
  test($('pauseRain').textContent==='Open-Meteo · 1 at threshold · 0 below · 0 to review')
  test($('pauseTiming').textContent==='Forecast received in time.'&&$('pauseWhen').textContent.includes('07:30'))
  test(s.count===1)
  step('one provider result feeds all three windows')
  test(!$('attribution').hidden&&$('starts').nextElementSibling===$('attribution')&&$('attribution').nextElementSibling===$('chart'))
  const credits=Array.from($('attribution').querySelectorAll('a'))
  test(credits.length===2&&credits.every(a=>a.rel.includes('noreferrer')&&a.target==='_blank'))
  test(credits[0].href==='https://open-meteo.com/'&&credits[1].href==='https://creativecommons.org/licenses/by/4.0/')
  test(slot.selectedIndex===0&&counted()===1&&table.rows[1].cells[1].textContent==='2.7')
  breakdown.open=true
  choose(2)
  test(s.count===1&&slot.selectedIndex===2&&counted()===0&&$('graphText').textContent.includes('Recheck'))
  test(table.rows[0].textContent.includes('19 Apr')&&document.documentElement.scrollWidth<=innerWidth+1)
  choose(0)
  step('export')
  $('download').click()
  const text=await s.blob.text()
  test(!/latitude|longitude|draft|zone|minutes|chance|lead/.test(text))
  test(s.filename==='Garden-forecast-'+s.now+'.json'&&JSON.parse(text).received===s.now)
  type('chance','90')
  test(s.count===1&&!$('starts').textContent.includes('Consider skipping'))
  test(breakdown.open&&counted()===0&&table.rows[1].cells[1].textContent==='2.7')
  s.now+=7200001
  document.dispatchEvent(new Event('visibilitychange'))
  if(document.hidden)$('download').click()
  test($('export').hidden&&$('source').textContent==='Review')
  test($('attribution').hidden&&$('chart').hidden&&!breakdown.open&&!table.rows.length&&!slot.options.length)
  step('cancel-inflight')
  s.hold=true
  $('consent').click()
  $('now').click()
  test(s.count===2)
  $('cancel').click()
  test(s.options.signal.aborted)
  s.finish()
  await tick()
  test($('export').hidden&&$('source').textContent==='Off')
  step('provider-error')
  s.hold=false
  s.bad=true
  $('consent').click()
  $('now').click()
  await tick()
  test($('source').textContent==='Review'&&$('export').hidden&&s.count===3)
  step('wrong-area')
  s.bad=false
  s.far=true
  $('consent').click()
  $('now').click()
  await tick()
  test($('source').textContent==='Review'&&$('export').hidden&&s.count===4)
  test(!$('pauseRain').textContent&&!$('pauseDays').querySelector('.pauseTime'))
  test(!$('starts').textContent.includes('qualifying rain'))
  s.far=false
  const standardRequest=s.request
  for(const action of ['edit','restore','complete']){
    step('nondefault delayed request · '+action)
    const before=s.count
    s.now=s.base+5*3600000
    s.hold=action!=='complete'
    type('lead','90')
    $('consent').click()
    $('later').click()
    test(!!s.wait&&s.count===before)
    s.now=s.base+6*3600000
    const pending=s.wait()
    test(s.count===before+1&&s.request===standardRequest)
    if(s.hold){
      if(action==='edit'){
        type('lead','45')
        test(s.options.signal.aborted)
      }else lead.value='45'
      s.finish()
    }
    await pending
    test(!s.wait&&!$('consent').checked&&$('now').disabled&&$('later').disabled)
    if(action==='complete'){
      test($('source').textContent==='Open-Meteo'&&!$('export').hidden)
      $('download').click()
      const saved=await s.blob.text()
      test(JSON.parse(saved).received===s.now&&!/lead|minutes|latitude|longitude/.test(saved))
      type('lead','30')
      test($('source').textContent==='Open-Meteo'&&!$('export').hidden)
    }else test(s.options.signal.aborted&&$('export').hidden&&$('source').textContent==='Off')
    test(s.count===before+1)
  }
  for(const offset of [59999,60000,65000]){
    step('scheduled result at '+offset+' ms')
    const before=s.count
    s.now=s.base+5*3600000
    s.hold=true
    type('area','52.52, 13.41')
    $('consent').click()
    $('later').click()
    const alarm=s.base+7*3600000
    s.now=alarm+58000
    const pending=s.wait()
    test(s.count===before+1)
    s.now=alarm+offset
    s.finish()
    await pending
    const expired=offset>=60000
    test($('source').textContent===(expired?'Review':'Open-Meteo'))
    test($('export').hidden===expired&&$('chart').hidden===expired)
    test(!s.wait&&!$('consent').checked&&$('cancel').hidden&&s.count===before+1)
  }
  for(const phase of ['delayed','inflight','render','download']){
    step('silent-area-'+phase)
    s.now=s.base+5*3600000
    s.hold=phase==='inflight'
    const before=s.count
    type('area','52.52, 13.41')
    $('consent').click()
    $('later').click()
    test(!!s.wait&&s.count===before)
    // Autofill can replace a value without firing an input event.
    const replaceArea=()=>{$('area').value='37.8, -122.4'}
    if(phase==='delayed')replaceArea()
    s.now=s.base+7*3600000
    const pending=s.wait()
    if(phase==='inflight'){
      test(s.count===before+1)
      replaceArea()
      s.finish()
    }
    await pending
    if(phase==='render'||phase==='download'){
      test(!$('export').hidden&&$('source').textContent==='Open-Meteo')
      replaceArea()
      s.blob=s.filename=undefined
      if(phase==='download')$('download').click()
      else type('chance','80')
      test(!s.blob&&!s.filename)
    }
    test(s.count===before+(phase==='delayed'?0:1)&&!s.wait)
    test($('export').hidden&&$('chart').hidden&&!$('starts').textContent.includes('qualifying rain'))
    test(!$('consent').checked&&$('now').disabled&&$('later').disabled)
    test($('status').textContent.includes('Area changed'))
  }
  step('a passed start stays untrusted after a small backward clock adjustment')
  s.now=s.base+5*3600000
  type('area','52.52, 13.41')
  $('consent').click()
  $('later').click()
  s.now=s.base+7*3600000
  await s.wait()
  test($('source').textContent==='Open-Meteo')
  choose(1)
  breakdown.open=true
  const secondStart=slot.value
  s.now+=1800500
  window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
  test($('source').textContent==='Open-Meteo'&&$('zone').textContent.includes('2026-04-18'))
  test(slot.value===secondStart&&slot.selectedIndex===0&&breakdown.open&&table.rows[0].textContent.includes('18 Apr'))
  s.now-=1400
  s.skew=1500
  s.blob=s.filename=undefined
  $('download').click()
  test($('source').textContent==='Review'&&$('export').hidden&&!s.blob&&!s.filename)
  // This slot has passed on the elapsed clock. An immediate reapproval
  // cannot restore it, even when the wall clock still reads 07:29:59.
  test($('consent').disabled&&$('now').disabled&&$('later').disabled)
  $('consent').click()
  test(!$('consent').checked&&$('now').disabled)
  s.now+=3500
  s.skew=0
  window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
  test(!$('consent').disabled&&$('zone').textContent.includes('2026-04-18'))
  step('import')
  const beforeImport=s.count
  const draft={version:1,mode:'cyclic',zone:'UTC',minutes:12,plan:{first:'2026-04-17',at:'14:00',every:3,unit:'days'},
    rain:{enabled:false,chance:60,minimum:2}}
  const file=async (text,edit)=>{
    const data=new DataTransfer(),input=$('file')
    data.items.add(new File([text],'fixture.json',{type:'application/json'}))
    input.files=data.files
    const reading=input.onchange()
    test(!input.value&&$('consent').disabled&&$('now').disabled&&$('later').disabled)
    test($('source').textContent==='Opening draft')
    // File.text() is still pending on this turn. A queued edit from the
    // previous plan must not cancel the read or let that plan share an area.
    const fields=['area','chance','amount','rule','lead']
    for(const id of fields){
      $(id).dispatchEvent(new Event(id==='area'?'input':'change',{bubbles:true}))
      test($(id).disabled&&$('source').textContent==='Opening draft')
    }
    edit?.()
    test($('source').textContent==='Opening draft')
    test($('consent').disabled&&$('now').disabled&&$('later').disabled)
    $('consent').click()
    test(!$('consent').checked&&s.count===beforeImport)
    await reading
    test(fields.every(id=>!$(id).disabled)&&!$('consent').checked&&s.count===beforeImport)
  }
  $('consent').click()
  test(!$('now').disabled)
  step('a restored setting during import keeps the previous plan without sharing')
  for(const id of ['area','chance']){
    const before=$('plan').textContent
    await file(JSON.stringify(draft),()=>type(id,id==='area'?'52.51, 13.41':$('chance').value==='60'?'80':'60'))
    test($('plan').textContent===before&&$('status').textContent.includes('previous plan'))
    test($('now').disabled&&$('later').disabled&&!s.wait)
  }
  step('a silent change of the check time while opening a draft keeps the previous plan')
  const previousPlan=$('plan').textContent
  await file(JSON.stringify(draft),()=>{lead.value='90'})
  test($('plan').textContent===previousPlan&&$('status').textContent.includes('previous plan'))
  test(lead.value==='90'&&$('now').disabled&&$('later').disabled&&!s.wait)
  step('read with no setting changes')
  await file(JSON.stringify(draft))
  step('valid-file')
  test($('plan').textContent.includes('Cyclic')&&!$('rule').checked&&$('consent').disabled)
  test($('plan').textContent.includes('Every 3 days · First start 2026-04-17 at 14:00'))
  test(!$('starts').textContent.includes('Draft start')&&$('logic').textContent.includes('Rain Off'))
  step('pause impact follows the imported cycle')
  await impact(12,'1 start · 12 min','14:00')
  test(!$('pauseDays').textContent.includes('07:30'))
  pause.open=false
  step('reading-invalid-file')
  await file('{"draft":true}')
  step('rejected-file')
  test($('source').textContent==='Review'&&s.count===beforeImport&&$('plan').textContent.includes('Cyclic'))
  step('four-weekly-starts')
  await file(JSON.stringify({...draft,mode:'weekly',plan:{days:[5,6],starts:['18:00','14:00','16:00','21:00']}}))
  test($('plan').textContent.includes('Fri, Sat')&&$('plan').textContent.includes('Start 4 at 21:00'))
  test($('starts').children[0].textContent.includes('Draft start 2')&&s.count===beforeImport)
  step('distinct hours on a clock change overnight')
  s.now=Date.UTC(2026,10,1,0,5)
  const autumn={...draft,zone:'America/New_York',mode:'weekly',rain:{...draft.rain,enabled:true},
    plan:{days:[0,1,2,3,4,5,6],starts:[null,null,null,'21:00']}}
  await file(JSON.stringify(autumn))
  test(slot.selectedIndex===0&&slot.options[0].text.includes('21:00')&&slot.options[0].text.endsWith('Start 4'))
  test($('graphText').textContent.includes('Clock change')&&$('hoursCaption').textContent.includes(autumn.zone))
  breakdown.open=true
  const dates=Array.from(table.rows,r=>r.cells[0].textContent)
  test(new Set(dates).size===12&&dates[0].includes('31 Oct')&&dates[2].includes('31 Oct')&&dates[3].includes('1 Nov'))
  test(dates[4].includes('01:00')&&dates[5].includes('01:00')&&dates[4]!==dates[5])
  choose(1)
  test(!$('graphText').textContent.includes('Clock change')&&s.count===beforeImport)
  step('local starts between hourly forecast boundaries')
  await file(JSON.stringify({...autumn,zone:'Asia/Kathmandu'}))
  test($('graphText').textContent.includes(':45')&&table.rows[0].cells[0].textContent.includes('21:45'))
  test(!breakdown.open&&s.count===beforeImport)
  breakdown.open=true
  step('mobile-layout')
  test(document.documentElement.scrollWidth<=innerWidth+1)
  step('passed')
}
async function main(){
  const tmp=mkdtempSync(join(tmpdir(),'garden-weather-'))
  try{
    const html=readFileSync(resolve(__dirname,'../demo/Galcon-Rain-Check.html'),'utf8')
    const disabled=html.replace('connect-src https://api.open-meteo.com;', "connect-src 'none';")
    assert.ok(disabled!==html&&disabled.includes("default-src 'none'"))
    const page=join(tmp,'check.html')

    const render=async(width,capture=false)=>{
      const png=join(tmp,'rain-'+width+'.png')
      writeFileSync(page,disabled.replace('<body>',()=>'<body><script>('+String(fixtures)+')()</script>')
        .replace('</body>',()=>'<script>('+String(check)+')('+capture+').catch(()=>document.body.dataset.error="check")</script></body>'))
      const dom=await browser({html:page,width,height:1070,tmp,png:capture?png:undefined})
      const body=dom.match(/<body[^>]*>/)[0]
      assert.ok(body.includes(capture?'data-bounds=':'data-step="passed"')&&!body.includes('data-error='),body)
      if(capture){
        const height=Number(body.match(/data-bounds="(\d+)"/)[1])
        assert.ok(height<=1070,'Contents taller than sample image')
        copyFileSync(png,resolve(__dirname,'../docs/images/rain-check.png'))
      }
    }
    await render(1024)
    await render(375)
    await render(320)
    if(process.argv[2]==='--capture')await render(1024,true)
    console.log('Desktop and phone passed in '+(webkit?'WebKit':'Chrome')+'. No external requests. Pause impact, consent, expiry, seven check times, abort, export and draft tested.')
  }finally{rmSync(tmp,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e);process.exitCode=1})
