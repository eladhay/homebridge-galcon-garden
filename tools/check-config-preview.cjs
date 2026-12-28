'use strict'

const assert = require('node:assert/strict')
const {mkdtempSync,readFileSync,writeFileSync,rmSync} = require('node:fs')
const {resolve,join} = require('node:path')

const {tmpdir} = require('node:os')
const {browser,webkit,render,shots}=require('./capture-config.cjs')

async function check(){
  const $=id=>document.getElementById(id)
  const p=id=>$('gg-planner').shadowRoot.getElementById(id)
  const step=label=>{document.body.dataset.step=label}
  const expect=value=>{if(!value)throw Error('Preview check failed')}
  const tick=async()=>{for(let i=0;i<40;i++)await Promise.resolve()}
  function checkProject(){
    const row=$('gg-project'),links=Array.from(row.querySelectorAll('a'))
    expect(!row.closest('fieldset,details')&&row.clientWidth>0&&row.scrollWidth<=row.clientWidth+1)
    expect(links.length===4&&links[0].textContent==='Author · Elad Hayun (eladhay)')
    const bounds=row.getBoundingClientRect()
    for(const link of links){
      const box=link.getBoundingClientRect()
      expect(box.width>0&&box.height>=24&&box.left>=bounds.left-1&&box.right<=bounds.right+1)
      expect(link.tabIndex===0&&link.target==='_blank'&&link.rel==='noopener noreferrer'&&link.referrerPolicy==='no-referrer')
    }
  }
  const change=(field,value)=>{
    field.value=value
    field.dispatchEvent(new Event('input',{bubbles:true,composed:true}))
  }
  async function apply(){
    $('gg-apply').click()
    await tick()
    expect(!$('save').disabled)
    $('save').click()
    await tick()
    expect($('save').disabled&&!$('gg-fields').disabled)
  }
  async function whileOpening(id,text){
    const input=p(id),dt=new DataTransfer()
    dt.items.add(new File([text],'sample.json',{type:'application/json'}))
    input.files=dt.files
    let release
    Object.defineProperty(input.files[0],'text',{value:()=>new Promise(done=>{release=done})})
    const loading=input.onchange({currentTarget:input})
    expect(typeof release==='function'&&!$('gg-apply').disabled)
    $('gg-apply').click()
    await tick()
    expect($('save').disabled&&!$('gg-fields').disabled&&$('gg-message').textContent.includes('Wait for the file'))
    release(text)
    await loading
    await tick()
    expect($('save').disabled&&!$('gg-fields').disabled)
  }
  await tick()
  step('linked')
  checkProject()
  expect($('gg-enabled').checked&&!$('gg-control').checked)
  expect(!$('gg-access').hidden&&$('gg-access-mode').textContent==='Status only'&&$('gg-access-warning').hidden)
  $('first').click()
  await tick()
  step('unbound')
  expect($('gg-access').hidden)
  expect($('gg-intro').textContent.includes('Fill sample result')&&!$('gg-intro').textContent.includes('--link'))
  expect($('gg-result').readOnly&&!$('gg-result').value&&!$('gg-enabled').checked)
  $('paste').click()
  step('display-only sample')
  const label=$('sample-result'),internal=$('gg-result')
  expect(label.readOnly&&label.getClientRects().length&&/Offline sample.*••••/.test(label.value))
  expect(!/(?:[\da-f]{2}:){5}[\da-f]{2}/i.test(label.value))
  expect(internal.hidden&&internal.inert&&!internal.getClientRects().length)
  expect($('gg-paste').control===label)
  expect($('gg-enabled').checked&&$('gg-manual').hidden)
  // Replay what the user can copy against the same editor used on a live host.
  change(internal,label.value)
  expect($('gg-apply').disabled&&!$('gg-enabled').checked&&$('save').disabled)
  expect($('gg-access').hidden)
  expect($('gg-status-first').textContent.includes('Fill sample result'))
  $('paste').click()
  expect($('sample-result')===label&&document.querySelectorAll('#sample-result').length===1)
  expect($('gg-enabled').checked&&$('gg-manual').hidden)
  await apply()
  step('restored controls')
  $('gg-control').checked=true
  $('gg-ack').checked=true
  expect($('gg-access-mode').textContent==='Status only'&&!$('gg-apply').disabled)
  $('gg-apply').click()
  await tick()
  expect($('save').disabled&&!$('gg-fields').disabled&&!$('gg-control').checked&&!$('gg-ack').checked)
  expect($('gg-message').textContent.includes('Nothing was staged'))
  step('manual')
  $('gg-control').click()
  expect($('gg-apply').disabled)
  expect($('gg-access-mode').textContent==='Manual watering allowed')
  expect(/1 min.*5 min/.test($('gg-access-detail').textContent))
  $('gg-ack').checked=true
  change($('gg-name'),$('gg-name').value)
  expect(!$('gg-ack').checked&&$('gg-apply').disabled)
  $('gg-ack').click()
  change($('gg-length'),'120')
  expect(!$('gg-ack').checked&&$('gg-apply').disabled)
  change($('gg-length'),'60')
  $('gg-ack').click()
  await apply()
  expect($('gg-control').checked&&!$('gg-ack').checked&&$('gg-apply').disabled)
  $('gg-control').click()
  expect($('gg-access-mode').textContent==='Status only'&&!$('gg-access-warning').hidden)
  $('gg-enabled').click()
  expect($('gg-access-mode').textContent==='Bluetooth status off'&&!$('gg-access-warning').hidden)
  $('gg-enabled').click()
  expect(!$('gg-control').checked&&$('gg-access-mode').textContent==='Status only'&&!$('gg-access-warning').hidden)
  step('weekly')
  $('gg-programs').open=true
  step('reference')
  const encoded=()=>$('gg-planner').gardenPlanner.encode()
  const before=encoded()
  p('weekCompare').open=true
  p('pinWeek').click()
  expect(encoded()===before&&!p('weekDiffTable').hidden&&p('weekDiffStatus').textContent.includes('match'))
  p('enable0').click()
  expect(p('weekDiffTable').hidden&&!p('weekDiffTable').textContent&&p('pinWeek').disabled)
  p('enable0').click()
  p('day3').click()
  change(p('planTime'),'07:30')
  p('enable3').click()
  change(p('planMinutes'),'10')
  const comparison=p('weekDiffTable')
  expect(p('weekDiffStatus').textContent==='3 settings differ.'&&comparison.textContent.includes('07:30, 19:30'))
  step('narrow panel')
  $('host').style.width='320px'
  expect(comparison.clientWidth>0&&comparison.clientWidth<320&&p('weekCompare').scrollWidth<=p('weekCompare').clientWidth+1)
  const originalZone=p('planZone').value
  change(p('planZone'),originalZone==='America/New_York'?'UTC':'America/New_York')
  expect(p('weekDiffStatus').textContent.startsWith('3 settings differ. Time zones differ.'))
  expect(comparison.textContent.includes('America/New York')&&p('weekCompare').scrollWidth<=p('weekCompare').clientWidth+1)
  change(p('planZone'),originalZone)
  expect(!comparison.textContent.includes('Time zone')&&p('weekDiffStatus').textContent==='3 settings differ.')
  $('host').style.removeProperty('width')
  const edited=encoded()
  p('clearWeek').click()
  expect(encoded()===edited&&comparison.hidden&&!comparison.textContent)
  step('one Weekly change')
  change(p('planZone'),'UTC')
  p('enable0').click()
  p('pinWeek').click()
  change(p('planMinutes'),'11')
  const target=encoded()
  $('host').style.width='320px'
  p('prepareWeek').click()
  const proposal=p('weekLine')
  expect(!p('weekProposal').hidden&&proposal.readOnly&&proposal.value.startsWith('Garden Weekly v1 | UTC | Start 4 | From '))
  expect(proposal.value.includes('19:30 10 min | To ')&&proposal.value.endsWith('19:30 11 min'))
  expect(p('weekCompare').scrollWidth<=p('weekCompare').clientWidth+1&&encoded()===target)
  step('private Weekly comparison file')
  // Capture the browser-generated blob before any download leaves the fixture.
  const create=URL.createObjectURL,tap=HTMLAnchorElement.prototype.click
  let blob,name
  try{
    URL.createObjectURL=value=>{blob=value;return create.call(URL,value)}
    HTMLAnchorElement.prototype.click=function(){name=this.download}
    p('saveWeekPair').click()
    expect(blob?.type==='application/json'&&name==='Garden-weekly-comparison.json')
    const file=await blob.text(),saved=JSON.parse(file)
    expect(Object.keys(saved).join(',')==='format,reference,preview'&&saved.format==='garden-weekly-v1')
    expect(JSON.stringify(saved.preview)===target&&saved.reference.minutes===10)
    p('chance').value='90%'
    name=''
    p('saveWeekPair').click()
    expect(!name&&p('weekProposal').hidden)
    p('chance').value=saved.preview.rain.chance+'%'
    change(p('planMinutes'),'15')
    p('clearWeek').click()
    const previous=$('gg-draftAction').value
    change($('gg-draftAction'),'store')
    await whileOpening('weekPairFile',file)
    change($('gg-draftAction'),previous)
    expect(encoded()===target&&!p('weekDiffTable').hidden&&p('weekProposal').hidden)
    p('prepareWeek').click()
    expect(proposal.value.includes('19:30 10 min | To ')&&proposal.value.endsWith('19:30 11 min'))
    p('saveWeekPair').click()
    expect(name==='Garden-weekly-comparison.json'&&await blob.text()===file)
    expect(p('weekCompare').scrollWidth<=p('weekCompare').clientWidth+1)
  }finally{URL.createObjectURL=create;HTMLAnchorElement.prototype.click=tap}
  $('host').style.removeProperty('width')
  p('rainOpt').click()
  expect(p('weekProposal').hidden&&!proposal.value)
  p('prepareWeek').click()
  expect(!proposal.value&&p('weekCheckStatus').textContent.includes('rain advice'))
  p('rainOpt').click()
  change(p('planMinutes'),'10')
  p('enable3').click()
  p('enable0').click()
  change(p('planTime'),'19:30')
  expect(p('weekDiffStatus').textContent.includes('different start rows'))
  p('prepareWeek').click()
  expect(!proposal.value&&p('weekCheckStatus').textContent.includes('numbered rows'))
  p('clearWeek').click()
  change(p('planTime'),'07:30')
  p('enable3').click()
  change(p('planZone'),originalZone)
  expect(encoded()===edited&&p('weekCheck').hidden&&!proposal.value)
  p('pinWeek').click()
  step('hold Apply during draft import')
  change($('gg-draftAction'),'store')
  await whileOpening('draftFile',edited)
  expect(encoded()===edited)
  step('silent form restoration')
  p('planTime').value='07:15'
  $('gg-apply').click()
  await tick()
  expect($('save').disabled&&!$('gg-fields').disabled&&$('gg-message').textContent.includes('Choose Refresh'))
  p('recalculate').click()
  expect(JSON.parse(encoded()).plan.starts[0]==='07:15')
  change(p('planTime'),'07:30')
  expect(encoded()===edited)
  step('save weekly draft')
  await apply()
  expect(!$('gg-control').checked&&p('enable3').checked&&p('planMinutes').value==='10')
  expect(p('planTime').value==='07:30'&&p('clearWeek').disabled&&p('weekDiffTable').hidden)
  step('cyclic')
  $('gg-programs').open=true
  p('pinWeek').click()
  expect(!p('weekDiffTable').hidden)
  change(p('planZone'),'UTC')
  p('cyclicMode').click()
  expect(p('weekDiffTable').hidden&&!p('weekDiffTable').textContent)
  step('cyclic start and duration')
  const active=()=>JSON.parse(encoded())
  const priorDate=active().plan.first
  change(p('startIn'),'1')
  expect(Date.parse(active().plan.first)-Date.parse(priorDate)===86400000)
  change(p('cycleTime'),'23:59')
  change(p('cycleDuration'),'23:59')
  expect(active().minutes===1439&&active().plan.at==='23:59')
  expect($('gg-cap').options.length===180&&p('planMinutes').value==='10')
  step('restored duration updates the idle clock without approving Store')
  p('cycleDuration').value='01:37'
  p('pauseCheck').dispatchEvent(new Event('toggle'))
  expect(p('exampleClock').textContent==='1:37:00')
  let stale=false
  try{encoded()}catch{stale=true}
  expect(stale)
  p('cycleDuration').value=''
  p('examplePlay').click()
  expect(p('examplePlay').disabled&&p('clockCaption').textContent==='Check your plan')
  change(p('cycleDuration'),'23:59')
  expect(active().minutes===1439&&p('exampleClock').textContent==='23:59:00')
  for(const key of ['cycleRepeats','startAtEnabled']){
    p(key).click()
    let invalid=false
    try{encoded()}catch{invalid=true}
    expect(invalid&&p('examplePlay').disabled&&p('occurrences').textContent.includes('off'))
    p(key).click()
  }
  $('host').style.width='320px'
  expect(p('cyclePane').clientWidth>0&&p('cyclePane').scrollWidth<=p('cyclePane').clientWidth+1)
  step('cyclic comparison on a narrow screen')
  expect(!p('cycleCompare').hidden&&p('weekCompare').hidden)
  p('cycleCompare').open=true
  const cycleTable=p('cycleDiffTable'),previousInterval=p('interval').value
  change(p('interval'),'3')
  const beforePin=encoded()
  p('pinCycle').click()
  expect(encoded()===beforePin&&!cycleTable.hidden)
  change(p('unit'),'hours')
  expect(cycleTable.hidden&&p('pinCycle').disabled&&!cycleTable.textContent)
  change(p('cycleDuration'),'00:10')
  expect(p('cycleDiffStatus').textContent.includes('Units differ')&&cycleTable.textContent.includes('3 hours'))
  expect(p('cycleCompare').clientWidth>0&&p('cycleCompare').scrollWidth<=p('cycleCompare').clientWidth+1)
  change(p('unit'),'days')
  change(p('cycleDuration'),'23:59')
  expect(encoded()===beforePin&&p('cycleDiffStatus').textContent.includes('match'))
  p('clearCycle').click()
  expect(cycleTable.hidden&&!cycleTable.textContent)
  step('compare a Cyclic estimate before using weather')
  p('cyclePaste').open=true
  change(p('cycleText'),'Garden Cyclic estimate | 4 days')
  p('compareEstimate').click()
  expect(!p('programDifference').hidden&&p('differenceText').textContent.includes('Pasted estimate 4 days · Draft 3 days'))
  expect(encoded()===beforePin&&!p('rainOpt').checked)
  p('rainOpt').click()
  expect(!p('occurrences').textContent.includes('Threshold met')&&p('occurrences').textContent.includes('Review'))
  for(const id of ['cyclePaste','programDifference'])expect(p(id).clientWidth>0&&p(id).scrollWidth<=p(id).clientWidth+1)
  p('discardCheck').click()
  expect(p('programDifference').hidden)
  p('rainOpt').click()
  expect(encoded()===beforePin)
  p('cyclePaste').open=false
  step('review one day interval on a narrow screen')
  change(p('cycleTime'),'07:00')
  change(p('cycleDuration'),'00:10')
  p('pinCycle').click()
  change(p('interval'),'4')
  const changedCycle=encoded()
  p('prepareCycle').click()
  expect(!p('cycleProposal').hidden&&p('cycleControls').textContent.includes('Start in 1 day'))
  expect(p('cycleEvery').textContent.includes('3 days → 4 days')&&encoded()===changedCycle)
  expect(p('cycleCompare').scrollWidth<=p('cycleCompare').clientWidth+1)
  step('private Cyclic comparison file')
  try{
    blob=null
    name=''
    URL.createObjectURL=value=>{blob=value;return create.call(URL,value)}
    HTMLAnchorElement.prototype.click=function(){name=this.download}
    p('saveCyclePair').click()
    expect(blob?.type==='application/json'&&name==='Garden-cyclic-comparison.json')
    const file=await blob.text(),saved=JSON.parse(file)
    expect(saved.format==='garden-cyclic-v1'&&saved.reference.plan.every===3&&JSON.stringify(saved.preview)===changedCycle)
    name=''
    p('startIn').value='0'
    p('saveCyclePair').click()
    expect(!name&&p('cycleProposal').hidden)
    p('recalculate').click()
    p('clearCycle').click()
    change(p('interval'),'6')
    const previous=$('gg-draftAction').value
    change($('gg-draftAction'),'store')
    await whileOpening('cyclePairFile',file)
    change($('gg-draftAction'),previous)
    expect(encoded()===changedCycle&&!cycleTable.hidden&&p('cycleProposal').hidden)
    p('prepareCycle').click()
    expect(p('cycleEvery').textContent.includes('3 days → 4 days'))
    p('saveCyclePair').click()
    expect(name==='Garden-cyclic-comparison.json'&&await blob.text()===file)
    expect(p('cycleCompare').scrollWidth<=p('cycleCompare').clientWidth+1)
  }finally{URL.createObjectURL=create;HTMLAnchorElement.prototype.click=tap}
  change(p('unit'),'hours')
  expect(p('cycleProposal').hidden&&!p('cycleFollowing').textContent)
  p('prepareCycle').click()
  expect(p('cycleCheckStatus').textContent.includes('Hourly intervals'))
  p('clearCycle').click()
  change(p('unit'),'days')
  change(p('interval'),'3')
  change(p('cycleTime'),'23:59')
  change(p('cycleDuration'),'23:59')
  expect(encoded()===beforePin&&p('cycleCheck').hidden)
  p('cycleCompare').open=false
  change(p('interval'),previousInterval)
  $('host').style.removeProperty('width')
  step('save and reopen a 23:59 cyclic draft')
  const longCycle=encoded()
  const manual=[$('gg-length').value,$('gg-cap').value]
  change($('gg-draftAction'),'store')
  await apply()
  $('gg-programs').open=true
  expect(encoded()===longCycle&&active().minutes===1439&&p('cycleDuration').value==='23:59')
  expect(p('cyclicMode').getAttribute('aria-pressed')==='true'&&p('cycleTime').value==='23:59')
  expect(!$('gg-control').checked&&$('gg-length').value===manual[0]&&$('gg-cap').value===manual[1])
  expect(Number(p('planMinutes').value)>0&&Number(p('planMinutes').value)<=180)
  step('pause impact on a saved cyclic draft')
  // The first start is tomorrow at 23:59 UTC, outside 24 hours but inside 72.
  const clock=Date.now
  try{
    Date.now=()=>Date.parse(priorDate+'T12:00:00Z')
    p('recalculate').click()
    const pause=p('pauseCheck'),hours=p('pauseHours')
    const state=async()=>JSON.stringify([
      await (window.sampleModal||window.homebridge).getPluginConfig(),encoded(),
      $('gg-draftAction').value,$('save').disabled,$('gg-control').checked,$('gg-length').value,$('gg-cap').value,
      p('exampleClock').textContent,p('examplePlay').textContent,p('rainOpt').checked,p('forecastMessage').textContent])
    const saved=await state()
    const opened=new Promise(resolve=>pause.addEventListener('toggle',resolve,{once:true}))
    pause.querySelector('summary').click()
    expect(pause.open)
    await opened
    expect(hours.clientWidth>0&&hours.value==='24')
    expect(Array.from(hours.options,o=>o.value).join(',')==='6,12,24,48,72,until,days')
    expect(p('pauseSummary').textContent==='0 starts · 0 min'&&await state()===saved)
    step('exact end for the saved Cyclic draft')
    hours.value='until'
    hours.dispatchEvent(new Event('change',{bubbles:true}))
    expect(!p('pauseExact').hidden&&p('pauseZone').textContent==='UTC')
    expect(p('pauseNote').textContent.includes('72 hours'))
    const end=p('pauseUntil')
    change(end,priorDate+'T14:00')
    expect(end.clientWidth>0&&p('pauseWindow').textContent.includes('14:00'))
    expect(p('pauseSummary').textContent==='0 starts · 0 min'&&await state()===saved)
    change(end,active().plan.first+'T23:59')
    expect(p('pauseSummary').textContent==='Review the timing'&&!p('pauseNext').textContent)
    expect(await state()===saved)
    step('return to elapsed hours')
    hours.value='72'
    hours.dispatchEvent(new Event('change',{bubbles:true}))
    await tick()
    expect(p('pauseSummary').textContent==='1 start · 1439 min'&&p('pauseDays').textContent.includes('23:59'))
    expect(await state()===saved)
    pause.open=false
  }finally{Date.now=clock}
  change(p('startIn'),'0')
  change(p('cycleTime'),'07:00')
  change(p('cycleDuration'),'00:10')
  expect(active().plan.first===priorDate&&active().minutes===10)
  p('rainOpt').click()
  step('open forecast')
  const noCredits=()=>['weekCredit','pauseCredit'].every(id=>p(id).hidden&&!p(id).querySelector('a'))
  expect(noCredits())
  const planned=encoded(),received=Date.now()
  const wetFile=received=>{
    const time=Array.from({length:480},(_,i)=>(Math.floor(received/3600000)+i)*3600)
    return JSON.stringify({version:1,received,time,rain:time.map(()=>2),showers:time.map(()=>0),
      precipitation_probability:time.map(()=>90)})
  }
  const data=wetFile(received)
  const open=async(text,expected=planned)=>{
    const dt=new DataTransfer(),input=p('forecastFile')
    dt.items.add(new File([text],'forecast.json',{type:'application/json'}))
    input.files=dt.files
    await input.onchange()
    expect(!input.value&&p('sky').disabled&&!p('useSample').hidden&&encoded()===expected)
  }
  step('hold Apply during forecast import')
  change($('gg-draftAction'),'store')
  await whileOpening('forecastFile',data)
  change($('gg-draftAction'),'keep')
  step('replace forecast')
  await open(data)
  const checkAdvice=()=>{
    const text=p('occurrences').textContent
    const due=(text.match(/Forecast expires before this start/g)||[]).length
    expect(due>=2&&due<=3&&(text.match(/Recheck/g)||[]).length===due&&(text.match(/Threshold met/g)||[]).length===3-due)
  }
  expect(p('forecastMessage').textContent.includes('Imported forecast'))
  checkAdvice()
  step('select an hourly window without editing the draft')
  expect(!p('rainBreakdown').hidden&&p('rainStart').options.length===3)
  p('rainBreakdown').open=true
  const firstWindow=p('rainCaption').textContent
  p('rainStart').selectedIndex=1
  p('rainStart').dispatchEvent(new Event('change',{bubbles:true}))
  expect(firstWindow!==p('rainCaption').textContent&&encoded()===planned)
  expect(p('rainHours').rows.length===12&&p('rainRule').textContent.includes('24 mm counted'))
  step('weather source after turning rain advice off')
  const chooseWeather=()=>{
    expect(p('sky').disabled&&!p('useSample').hidden&&noCredits())
    expect(p('forecastMessage').textContent.includes('Open forecast or Use sample'))
    const rows=p('occurrences').textContent
    expect((rows.match(/Review/g)||[]).length===3&&!/Threshold met|Recheck|mm counted/.test(rows)&&encoded()===planned)
  }
  p('rainOpt').click()
  expect(p('rainSettings').hidden&&noCredits()&&p('rainBreakdown').hidden&&!p('rainHours').rows.length)
  p('rainOpt').click()
  chooseWeather()
  p('recalculate').click()
  chooseWeather()
  p('useSample').click()
  expect(p('occurrences').textContent.includes('Sample weather')&&encoded()===planned)
  await open(data)
  checkAdvice()
  step('narrow offline forecast credit')
  $('host').style.width='320px'
  checkProject()
  p('rainBreakdown').open=true
  p('forecastHelp').open=true
  for(const key of ['rainBreakdown','rainStart','forecastHelp','rainDownloadNote','getRainCheck']){
    const node=p(key)
    expect(node.clientWidth>0&&node.scrollWidth<=node.clientWidth+1)
  }
  p('forecastHelp').open=false
  const credit=p('forecastMessage')
  expect(credit.clientWidth>0&&credit.clientWidth<320&&credit.scrollWidth<=credit.clientWidth+1)
  expect(credit.textContent.includes('https://open-meteo.com/')&&
    credit.textContent.includes('https://creativecommons.org/licenses/by/4.0/')&&!credit.querySelector('a'))
  const checkCredit=node=>{
    expect(!node.hidden&&node.clientWidth>0&&node.scrollWidth<=node.clientWidth+1)
    const links=Array.from(node.querySelectorAll('a'))
    expect(links.length===2&&links[0].href==='https://open-meteo.com/'&&links[1].href==='https://creativecommons.org/licenses/by/4.0/')
    expect(links.every(a=>a.target==='_blank'&&a.rel==='noopener noreferrer'&&a.referrerPolicy==='no-referrer'))
  }
  checkCredit(p('weekCredit'))
  expect(p('pauseCredit').hidden)
  $('host').style.removeProperty('width')
  step('clock change during forecast review')
  const realNow=Date.now
  try{
    Date.now=()=>received+60000
    p('recalculate').click()
    expect(p('forecastMessage').textContent.includes('Clock changed')&&p('occurrences').textContent.includes('Review'))
    expect(p('rainBreakdown').hidden&&!p('rainHours').textContent)
  }finally{Date.now=realNow}
  p('recalculate').click()
  expect(!/Threshold met|Recheck/.test(p('occurrences').textContent)&&encoded()===planned&&noCredits())
  await open(data)
  checkAdvice()
  step('unavailable forecast')
  await open('{}')
  expect(p('forecastMessage').textContent.includes('Could not open')&&!/Threshold met|Recheck/.test(p('occurrences').textContent)&&noCredits())
  p('useSample').click()
  expect(!p('sky').disabled&&p('useSample').hidden&&encoded()===planned&&noCredits())
  step('pause credit beside an imported forecast')
  const pause=p('pauseCheck')
  try{
    // Use daily starts so the 72-hour preset includes three separate runs.
    change(p('interval'),'1')
    const daily=encoded()
    // A file received at 02:00 will expire before today's 07:00 start.
    Date.now=()=>Date.parse(priorDate+'T02:00:00Z')
    $('host').style.width='320px'
    await open(wetFile(Date.now()),daily)
    pause.open=true
    p('pauseHours').value='24'
    p('pauseHours').dispatchEvent(new Event('change',{bubbles:true}))
    expect(p('pauseRain').textContent.includes('Forecast file · 0 at threshold · 0 below · 1 to review'))
    expect(p('pauseTiming').textContent.startsWith('Request a forecast from ')&&p('pauseTiming').textContent.includes('05:00'))
    expect(p('pauseWhen').textContent.includes('07:00')&&p('pauseWhen').textContent.includes('UTC'))
    checkCredit(p('pauseCredit'))
    checkCredit(p('weekCredit'))
    step('compare the first start without changing the Cyclic draft or importing new weather')
    p('pauseHours').value='72'
    p('pauseHours').dispatchEvent(new Event('change',{bubbles:true}))
    expect(!p('pauseCompare').hidden&&p('pauseFirst').clientWidth>0)
    expect(p('pauseFirst').getBoundingClientRect().right<=p('pauseCheck').getBoundingClientRect().right)
    p('pauseFirst').click()
    expect(p('pauseHours').value==='until'&&p('pauseUntil').value===priorDate+'T07:11')
    expect(p('pauseSummary').textContent==='1 start · 10 min'&&p('pauseCompare').hidden)
    expect(encoded()===daily&&p('pauseRain').textContent.includes('1 to review'))
    checkCredit(p('pauseCredit'))
    step('days or a date without a time clear the comparison and preserve the Cyclic draft')
    p('pauseHours').value='days'
    p('pauseHours').dispatchEvent(new Event('change',{bubbles:true}))
    expect(p('pauseSummary').textContent==='Suspension end unknown')
    expect(/day count.*Until.*without a time/.test(p('pauseNote').textContent))
    expect(/Cancel Rain Off.*check Status again/.test(p('pauseHelp').textContent))
    expect(p('pauseNext').textContent.includes(priorDate+' at 07:00'))
    expect(p('pauseCompare').hidden&&p('pauseExact').hidden&&p('pauseUntil').value!==priorDate+'T07:11')
    expect(['Window','Days','Timing','When','Rain','Offer'].every(name=>!p('pause'+name).textContent))
    expect(p('pauseCredit').hidden&&!p('pauseCredit').querySelector('a'))
    expect(p('pauseHours').getBoundingClientRect().right<=pause.getBoundingClientRect().right)
    expect(encoded()===daily)
    checkCredit(p('weekCredit'))
    pause.open=false
    change(p('interval'),previousInterval)
    p('recalculate').click()
    expect(p('pauseCredit').hidden&&!p('pauseCredit').querySelector('a')&&encoded()===planned)
    p('useSample').click()
    expect(noCredits())
  }finally{Date.now=realNow;$('host').style.removeProperty('width')}
  await open(data)
  step('store without forecast')
  change($('gg-draftAction'),'store')
  await apply()
  expect(p('rainOpt').checked&&p('cyclicMode').getAttribute('aria-pressed')==='true')
  chooseWeather()
  step('review a Weekly estimate')
  $('gg-programs').open=true
  p('weekImport').open=true
  await open(data)
  const line='Garden Weekly estimate | Mon Wed Fri | Start 4 | 06:37 | 24 min'
  change(p('estimateText'),line+' | extra')
  p('reviewEstimate').click()
  expect(p('estimateReview').hidden&&encoded()===planned&&p('sky').disabled)
  change(p('estimateText'),line)
  p('reviewEstimate').click()
  expect(!p('estimateReview').hidden&&p('useEstimate').disabled&&encoded()===planned)
  p('confirmEstimate').click()
  expect(!p('useEstimate').disabled)
  p('planZone').value=p('planZone').value==='UTC'?'Europe/Amsterdam':'UTC'
  p('useEstimate').click()
  expect(p('estimateReview').hidden&&!p('cyclePane').hidden&&p('sky').disabled)
  let rejected=false
  try{encoded()}catch(error){rejected=error.message==='preview-changed'}
  expect(rejected)
  change(p('planZone'),'UTC')
  p('reviewEstimate').click()
  $('host').style.width='320px'
  expect(p('estimateReview').clientWidth>0&&p('weekImport').scrollWidth<=p('weekImport').clientWidth+1)
  $('host').style.removeProperty('width')
  p('confirmEstimate').click()
  p('useEstimate').click()
  const observed=encoded()
  expect(active().mode==='weekly'&&active().minutes===24&&active().zone==='UTC')
  expect(active().plan.days.join(',')==='1,3,5'&&active().plan.starts.join(',')===',,,06:37')
  expect(!p('rainOpt').checked&&!p('sky').disabled&&!p('forecastMessage').textContent)
  expect(!p('estimateText').value&&!p('confirmEstimate').checked&&$('save').disabled)
  step('Weekly estimate after changing time zones')
  expect(p('programDifference').hidden)
  change(p('planZone'),'America/New_York')
  expect(!p('programDifference').hidden&&p('differenceText').textContent.includes('time zone change'))
  change(p('planZone'),'UTC')
  expect(!p('programDifference').hidden&&encoded()===observed)
  change(p('estimateText'),line)
  p('reviewEstimate').click()
  expect(p('programDifference').hidden&&!p('estimateReview').hidden)
  p('confirmEstimate').click()
  p('useEstimate').click()
  expect(p('estimateReview').hidden&&encoded()===observed)
  step('store a reviewed Weekly draft')
  change($('gg-draftAction'),'store')
  await apply()
  expect(encoded()===observed&&p('enable3').checked&&p('time4').value==='06:37')
  expect(!$('gg-control').checked&&$('gg-length').value===manual[0]&&$('gg-cap').value===manual[1])
  step('Weekly calendar after resume')
  // An offscreen WebKit view can remain hidden for the whole walkthrough.
  // Model the visibility transition without changing the editor's clock rules.
  const hidden=Object.getOwnPropertyDescriptor(document,'hidden')
  try{
    Date.now=()=>Date.UTC(2027,0,1,6,36)
    p('recalculate').click()
    const first=()=>p('occurrences').querySelector('b').textContent
    expect(/Fri,? 1 Jan/.test(first()))
    step('Weekly hidden')
    Object.defineProperty(document,'hidden',{configurable:true,value:true})
    Date.now=()=>Date.UTC(2027,0,1,6,37)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(/Fri,? 1 Jan/.test(first()))
    step('Weekly first start passed')
    Object.defineProperty(document,'hidden',{configurable:true,value:false})
    window.dispatchEvent(new Event('pageshow'))
    expect(/Mon,? 4 Jan/.test(first())&&encoded()===observed&&$('save').disabled)
  }finally{
    if(hidden)Object.defineProperty(document,'hidden',hidden)
    else delete document.hidden
    Date.now=realNow
  }
  step('remove')
  change($('gg-draftAction'),'clear')
  await apply()
  expect($('gg-draftAction').options[2].disabled&&!p('rainOpt').checked)
  step('discard')
  change($('gg-name'),'Offline test')
  $('cancel').click()
  await tick()
  expect($('gg-name').value==='Garden')
  expect(!document.body.dataset.error)
  if(window.testHostCounts){
    const counts=window.testHostCounts
    expect(counts['config.get']>=14&&counts['config.update']===7&&counts['button.save.enabled']===7)
    expect(counts['button.save.disabled']>=7&&!counts['config.save']&&!counts.unexpected)
  }
  step('passed')
}

// In this offline document there is no outer Homebridge server. Keep the
// sample modal as the parent and exercise the actual browser-side helper,
// including structured cloning of undefined values used for draft removal.
function fixtureParent(){
  if(window.parent!==window)throw Error('Only run the isolated preview')
  window._homebridge={plugin:{name:'homebridge-galcon-garden'},serverEnv:{}}
  const counts=window.testHostCounts=Object.create(null)
  window.postMessage=function(value){
    const msg=structuredClone(value),parent=window.sampleModal
    const key=msg.action
    counts[key]=(counts[key]||0)+1
    if(key==='button.save.disabled')return parent.disableSaveButton()
    if(key==='button.save.enabled')return parent.enableSaveButton()
    if(key!=='config.get'&&key!=='config.update'){
      counts.unexpected=true
      throw Error('Unexpected UI action')
    }
    const reply=(success,data)=>window.dispatchEvent(new MessageEvent('message',{
      source:window,origin:'https://fixture.invalid',
      data:structuredClone({action:'response',requestId:msg.requestId,success,data})}))
    const request=key==='config.get'?parent.getPluginConfig():parent.updatePluginConfig(msg.pluginConfig)
    request.then(data=>reply(true,data),()=>reply(false,null))
  }
}

function withHelper(page,path){
  const {createHash}=require('node:crypto')
  const source=readFileSync(path)
  assert.equal(createHash('sha256').update(source).digest('hex'),
    '1289940c91868721b8df0d22d0c68c06b32ebdc16a64dcab9ee694d955c13516',
    'Expected the reviewed Homebridge Config UI X 5.30.2 / 5.31.0 browser helper')
  const marker='window.homebridge=Object.freeze({'
  assert.equal(page.split(marker).length,2)
  const helper=source.toString('utf8').replace(/^\/\/# sourceMappingURL=.*$/m,'')
  assert.ok(!helper.toLowerCase().includes('</script'))
  return page.replace(marker,'window.sampleModal=Object.freeze({')
    .replace('<body>',()=>'<body><script>('+String(fixtureParent)+')()</script><script>'+helper+'\n</script>')
}
// CI suppresses both streams. Only these fixed phase numbers leave the job.
// 70 setup, 71 sample host, 72–75 guide renders, 76 inline editor,
// 77 pinned UI X helper, 78 temporary directory cleanup.
// Add 10 for a timeout reported directly or wrapped by the page wait.
// Never derive a code from a page, a path, an error message or an exit status.
const guidePhases={'weekly-reader':72,'mode-compare':73,'weekly-view':74,'stored-program':75}
let phase=70
async function main(){
  const tmp=mkdtempSync(join(tmpdir(),'garden-test-'))
  try {
    const file=process.argv[2]
    if(file)phase=77
    let source=readFileSync(resolve(__dirname,'../demo/Galcon-Plugin-Config.html'),'utf8')
    if(file)source=withHelper(source,file)
    const page=join(tmp,'check.html')

    writeFileSync(page,source.replace('<body>','<body><script>for(const k of ["error","securitypolicyviolation","unhandledrejection"])window.addEventListener(k,()=>document.body.dataset.error=k)</script>')
      .replace('</body>',()=>'<script>('+String(check)+')().catch(()=>document.body.dataset.error="check")</script></body>'))
    if(!file)phase=71
    const dom=await browser({html:page,width:840,height:1100,tmp})
    const body=dom.match(/<body[^>]*>/)[0]
    assert.ok(body.includes('data-step="passed"')&&!body.includes('data-error='),body)
    // The illustrated guide supplies its own sample host. Exercise that
    // separate read and review path without replacing the committed image.
    if(!file){
      for(const [id,code] of Object.entries(guidePhases)){
        phase=code
        const html=join(tmp,id+'.html'),png=join(tmp,id+'.png')
        writeFileSync(html,render(id))
        const sample=await browser({html,width:672,height:shots[id],tmp,png})
        assert.ok(/<body[^>]*data-bounds=/.test(sample)&&!/<body[^>]*data-error=/.test(sample))
      }
      console.log('Weekly estimate, program comparison and stored Weekly and Cyclic patterns rendered with sample data.')
    }
    console.log('Sample setup, consent, weekly comparison, narrow layout, cyclic, pause impact, rain, forecast import, Weekly estimate review, removal and discard passed in '+(webkit?'WebKit':'Chrome')+(file?' using the UI X 5.30.2 / 5.31.0 browser helper.':'.'))
    if(!file){
      phase=76
      await require('./check-inline-editor.cjs')()
    }
  } finally {
    try{rmSync(tmp,{recursive:true,force:true})}
    catch(error){phase=78;throw error}
  }
}
main().catch(error=>{
  const timedOut=error?.name==='TimeoutError'||error?.cause?.name==='TimeoutError'
  process.exitCode=phase+(timedOut?10:0)
  console.error(error)
})
