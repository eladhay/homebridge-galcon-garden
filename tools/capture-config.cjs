'use strict'

// Render the shipped editor in a clean, offline sample host. No bridge, config,
// credentials, external requests or browser profile from this machine are used.
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {existsSync} = require('node:fs')
const {mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync,copyFileSync} = require('node:fs')
const {join,resolve} = require('node:path')

const {tmpdir} = require('node:os')
const root=resolve(__dirname,'..')
const output=join(root,'docs/images')
const read=file=>readFileSync(join(root,file),'utf8')
const shots={'link-timer':1196,'timer-response':329,'stored-program':612,'weekly-view':430,'time-left':305,'manual-control':842,'weekly-draft':772,'weekly-compare':559,'weekly-review':835,
  'cyclic-compare':660,'cyclic-review':899,'mode-compare':520,'weekly-import':502,'weekly-reader':842,
  'cyclic-draft':829,'cyclic-reader':1380,'rain-preview':1382,'rain-hours':592,'pause-coverage':578,'pause-until':509}

// Run inside the local HTML fixture. Exercise the editor's own input handlers.
function startHost(id,weekly){
  Date.now=()=>weekly?Date.UTC(2027,0,1):Date.UTC(2027,1,14,5,30)
  const sample=weekly?{...weekly.saved,enableControl:true}:{platform:'GalconGarden',name:'Garden',address:'02:00:00:00:A3:21',addressType:'public',
    enabled:true,enableControl:false,maximumDuration:300,duration:60}
  window.homebridge=Object.freeze({
    // Reader controls require a full UI X host. Every example keeps Save off.
    disableSaveButton(){},
    enableSaveButton(){throw Error('No save allowed')},
    getPluginConfig:async()=>id==='link-timer'?[]:[{...sample}],
    ...(id==='link-timer'?{request:async(path,body)=>{
      if(path!=='/check-host'||Object.keys(body).length)throw Error('Unexpected local check')
      return {state:'host',result:'check-discovery'}
    }}:{}),
    ...(id==='timer-response'?{request:async(path,body)=>{
      if(path!=='/time-idle'||body.confirm!=='idle-only'||body.address!==sample.address||body.addressType!==sample.addressType)
        throw Error('Unexpected idle check')
      return {state:'idle',elapsedMs:7120}
    }}:{}),
    ...(id==='stored-program'?{request:async(path,body)=>{
      if(path!=='/program-status'||body.confirm!=='program-status'||body.address!==sample.address||body.addressType!==sample.addressType)
        throw Error('Unexpected program request')
      return {state:'program',pattern:'cyclic',days:4,delay:1,at:'06:00',minutes:15}
    }}:{}),
    ...(id==='weekly-view'?{request:async(path,body)=>{
      if(path!=='/view-program'||body.confirm!=='view-program'||body.address!==sample.address.toUpperCase()||
         body.addressType!==sample.addressType||Object.keys(body).length!==3)
        throw Error('Unexpected view request')
      return {state:'program',pattern:'weekly',line:weekly.line}
    }}:{}),
    ...(id==='time-left'?{request:async(path,body)=>{
      if(path!=='/countdown'||body.confirm!=='countdown-only'||body.address!==sample.address||body.addressType!==sample.addressType)
        throw Error('Unexpected countdown check')
      return {state:'countdown',kind:'unclassified',seconds:347}
    }}:{}),
    ...(['weekly-reader','cyclic-reader'].includes(id)?{request:async(path,body)=>{
      if(path!==(id==='cyclic-reader'?'/cycle-days-status':'/weekly-status')||body.confirm!==path.slice(1)||
         body.address!==sample.address||body.addressType!==sample.addressType)
        throw Error('Unexpected sample request')
      if(id==='cyclic-reader')return {state:'interval',days:4,delay:1,at:'06:00',minutes:15}
      return {state:'estimate',reviewId:'ab'.repeat(16),line:'Garden Weekly estimate | Mon Wed Fri | Start 4 | 06:37 | 24 min'}
    }}:{}),
    updatePluginConfig:async()=>{throw Error('No changes allowed')}
  })
  window.addEventListener('error',()=>{document.body.dataset.error='script'})
  window.addEventListener('unhandledrejection',()=>{document.body.dataset.error='promise'})
  window.addEventListener('securitypolicyviolation',()=>{document.body.dataset.error='policy'})
}
async function navigate(id){
  const g=k=>document.getElementById('gg-'+k)
  const shadow=g('planner').shadowRoot
  const p=k=>shadow.getElementById(k)
  function set(field,value){
    field.value=value
    if(field.value!==value)throw Error('No such choice')
    field.dispatchEvent(new Event('input',{bubbles:true,composed:true}))
  }
  if(g('fields').disabled)throw Error('Editor unavailable')
  if(id==='link-timer'){
    await g('check-host').onclick()
    if(g('host-check').hidden||g('identify').hidden||g('identifier').value||!g('link-timer').disabled||!g('host-report').textContent.includes('passed the local check')||!g('apply').disabled)
      throw Error('Missing local access check')
  }
  if(id==='manual-control')g('control').click()
  let top=0
  if(id==='timer-response'){
    g('placement').open=true
    await g('time-idle').onclick()
    if(g('placement').hidden||g('control').checked||!g('idle-report').textContent.includes('7120 ms'))
      throw Error('Missing sample placement result')
    top=g('enabled').closest('label').getBoundingClientRect().top-10
  }else if(id==='weekly-view'){
    g('stored').open=true
    await g('read-program').onclick()
    if(g('stored').hidden||!g('enabled').checked||!g('control').checked||g('stored-card').hidden||
       !g('stored-help').textContent.includes('Manual watering stays enabled')||
       g('stored-kind').textContent!=='Weekly pattern'||g('stored-days').textContent!=='Mon, Wed, Fri'||
       g('stored-slot').textContent!=='Start 4'||g('stored-time').textContent!=='06:37'||
       g('stored-length').textContent!=='24 min'||!g('stored-copy').hidden||!g('stored-delay-row').hidden||
       g('review-copy').onclick||g('copy-draft').onclick||!g('apply').disabled)
      throw Error('Missing read-only Weekly sample')
    top=g('stored').getBoundingClientRect().top-12
  }else if(id==='stored-program'){
    set(p('planZone'),'UTC')
    g('stored').open=true
    await g('read-program').onclick()
    if(g('stored').hidden||g('control').checked||g('stored-card').hidden||
       g('stored-kind').textContent!=='Cyclic days pattern'||g('stored-days').textContent!=='Every 4 days'||
       g('stored-delay').textContent!=='1 day'||g('stored-time').textContent!=='06:00')
      throw Error('Missing sample program')
    g('review-copy').click()
    if(g('copy-review').hidden||!g('copy-calendar').textContent.includes('2027-02-15')||
       !g('copy-heading').textContent.endsWith('UTC')||g('programs').open)
      throw Error('Missing draft review')
    top=g('stored').getBoundingClientRect().top-12
  }else if(id==='time-left'){
    g('snapshot').open=true
    await g('read-countdown').onclick()
    if(g('snapshot').hidden||g('control').checked||g('countdown-report').hidden||
       g('countdown-value').textContent!=='5 min 47 s'||!g('countdown-note').textContent.includes('unconfirmed'))
      throw Error('Missing sample countdown')
    top=g('snapshot').getBoundingClientRect().top-12
  }else if(!['manual-control','link-timer'].includes(id)){
    g('programs').open=true
    set(p('planZone'),'UTC')
    set(p('planMinutes'),'10')
    if(id==='weekly-review'||id==='weekly-reader'){
      p('enable0').click()
      p('enable3').click()
      set(p('time4'),'06:37')
      set(p('planMinutes'),'24')
      p('weekCompare').open=true
      p('pinWeek').click()
      set(p('planMinutes'),'23')
      p('prepareWeek').click()
      if(!p('openWeekPair').getClientRects().length||!p('saveWeekPair').getClientRects().length||
         p('weekProposal').hidden||p('weekLine').value!==
        'Garden Weekly v1 | UTC | Start 4 | From Mon Wed Fri 06:37 24 min | To Mon Wed Fri 06:37 23 min')throw Error('Unexpected Weekly review')
    }
    if(id==='weekly-import'||id==='weekly-reader'){
      p('weekImport').open=true
      if(id==='weekly-reader'){
        p('refreshWeeklyOption').open=true
        await p('refreshWeekly').onclick()
        if(p('estimateText').value||!p('estimateMessage').textContent.includes('Estimate from the timer')||
           p('weeklyMatch').hidden||!p('weeklyMatch').textContent.startsWith('Matches the reference · Timer estimate')||
           p('planMinutes').value!=='23'||p('programDifference').hidden)
          throw Error('Missing Weekly sample')
      }else{
        set(p('estimateText'),'Garden Weekly estimate | Mon Wed Fri | Start 4 | 06:37 | 24 min')
        p('reviewEstimate').click()
      }
      if(p('estimateReview').hidden||!p('estimateWhen').textContent.includes('06:37')||
        p('confirmEstimate').checked||!p('useEstimate').disabled)throw Error('Unexpected Weekly estimate')
    }else if(id==='cyclic-reader'){
      p('cyclicMode').click()
      set(p('startIn'),'1')
      set(p('cycleTime'),'06:00')
      set(p('cycleDuration'),'00:10')
      p('cycleRead').open=true
      p('refreshCycleDaysOption').open=true
      p('confirmCycleDays').click()
      await p('refreshCycleDays').onclick()
      if(p('cycleReadResult').hidden||p('cycleReadTitle').textContent!=='Check Repeat every, Duration'||
         p('cycleReadTable').querySelectorAll('tbody tr').length!==4||
         !p('cycleReadTable').textContent.includes('00:15')||
         p('interval').value!=='3'||p('confirmCycleDays').checked||!p('readCycleDays').disabled)throw Error('Missing day comparison')
      if(p('programDifference').hidden||!p('differenceText').textContent.includes('Timer estimate differs from the draft in Repeat every, Duration'))
        throw Error('Missing weather warning')
    }else if(id==='weekly-review'){
      if(!p('weeklyMatch').hidden)throw Error('An unread plan cannot match a timer')
    }else if(id==='mode-compare'){
      for(const n of [0,2,4,6])p('day'+n).click()
      p('enable0').click()
      p('enable3').click()
      set(p('time4'),'06:00')
      set(p('planMinutes'),'15')
      p('weekCompare').open=true
      p('pinWeek').click()
      p('cyclicMode').click()
      set(p('unit'),'days')
      set(p('interval'),'3')
      set(p('startIn'),'0')
      set(p('cycleTime'),'06:00')
      p('modeCompare').open=true
      const table=p('modeDiffTable')
      const dates=Array.from(table.querySelectorAll('tfoot td'),cell=>cell.textContent)
      if(p('modeCompare').hidden||table.hidden||!p('modeDiffStatus').textContent.includes('following start differs')||
        JSON.stringify(dates)!==JSON.stringify([14,14,15,17,16,20].map(day=>'2027-02-'+day+' 06:00')))
        throw Error('Unexpected switch preview')
    }else if(id==='weekly-compare'){
      p('weekCompare').open=true
      p('pinWeek').click()
      p('day3').click()
      set(p('planTime'),'07:30')
      set(p('planMinutes'),'15')
      const table=p('weekDiffTable')
      if(table.hidden||p('weekDiffStatus').textContent!=='3 settings differ.'||
        table.querySelectorAll('tfoot td').length!==2||
        !Array.from(table.querySelectorAll('tfoot td')).every(cell=>cell.textContent==='30 min'))throw Error('Unexpected sample comparison')
    }else if((id==='cyclic-compare'||id==='cyclic-review')){
      p('cyclicMode').click()
      set(p('startIn'),'1')
      set(p('cycleTime'),'07:00')
      set(p('cycleDuration'),'00:10')
      set(p('interval'),'3')
      set(p('unit'),'days')
      p('cycleCompare').open=true
      if(!p('openCyclePair').getClientRects().length)throw Error('Missing Cyclic import')
      p('pinCycle').click()
      if(id==='cyclic-review'){
        set(p('interval'),'4')
        p('prepareCycle').click()
        if(!p('saveCyclePair').getClientRects().length||p('cycleProposal').hidden||!p('cycleControls').textContent.includes('Start in 1 day')||
           !p('cycleEvery').textContent.includes('3 days → 4 days')||
           !p('cycleFirst').textContent.includes('2027-02-15')||
           !p('cycleFollowing').textContent.includes('2027-02-18')||
           !p('cycleFollowing').textContent.includes('2027-02-19'))throw Error('Unexpected Cyclic review')
      }else{
        set(p('unit'),'hours')
        const table=p('cycleDiffTable')
        // Both start on 15 February at 07:00 UTC. The second start shows the difference.
        const second=Array.from(table.rows).find(row=>row.textContent.includes('07:00')&&row.textContent.includes('10:00'))
        if(table.hidden||!second||!p('cycleDiffStatus').textContent.includes('Units differ')||
          !p('occurrences').textContent.includes('10:00'))throw Error('Unexpected cyclic comparison')
      }
    }else if(id.startsWith('pause-')){
      Date.now=()=>Date.UTC(2027,1,14,6)
      p('cyclicMode').click()
      set(p('startIn'),'0')
      set(p('cycleTime'),'07:00')
      set(p('cycleDuration'),'00:10')
      set(p('interval'),'3')
      set(p('unit'),'hours')
      p('rainOpt').click()
      p('pauseCheck').open=true
      p('pauseHours').value='6'
      p('pauseHours').dispatchEvent(new Event('change',{bubbles:true}))
      if(p('pauseCompare').hidden||!p('pauseFirst').clientWidth||
        !p('pauseOffer').textContent.includes('07:11'))throw Error('Missing shorter comparison')
      if(id==='pause-until'){
        p('pauseFirst').click()
        if(p('pauseUntil').value!=='2027-02-14T07:11'||!p('pauseCompare').hidden)throw Error('Wrong suggested end')
        p('pauseUntil').blur()
        if(p('pauseSummary').textContent!=='1 start · 10 min'||
          !p('pauseWindow').textContent.includes('07:11')||p('pauseZone').textContent!=='UTC'||
          !p('pauseDays').textContent.includes('07:00 · Threshold met')||
          p('pauseDays').textContent.includes('10:00')||
          !p('pauseNext').textContent.includes('10:00'))throw Error('Unexpected exact end')
      }else if(p('pauseSummary').textContent!=='2 starts · 20 min'||
        p('pauseTiming').textContent!=='One forecast cannot cover these starts.'||
        !p('pauseWhen').textContent.includes('at least two hours apart')||
        !p('pauseDays').textContent.includes('07:00 · Threshold met')||
        !p('pauseDays').textContent.includes('10:00 · Below threshold')||
        p('pauseRain').textContent!=='Sample weather · 1 at threshold · 1 below · 0 to review'||
        !p('pauseNext').textContent.includes('13:00'))throw Error('Unexpected pause coverage')
    }else if(id==='cyclic-draft')p('cyclicMode').click()
    else p('enable3').click()
    if(id==='rain-hours'){
      p('cyclicMode').click()
      set(p('startIn'),'0')
      set(p('cycleTime'),'07:00')
      set(p('cycleDuration'),'00:10')
      set(p('interval'),'3')
      set(p('unit'),'hours')
      p('rainOpt').click()
      // Synthetic forecast file through the same importer used by the dashboard.
      const received=Date.now(),time=Array.from({length:72},(_,i)=>(Math.floor(received/3600000)+i)*3600)
      const sample={version:1,received,time,rain:time.map((_,i)=>[0,0,0,0.3,1.2,0.4,0,0,0,0.6][i]||0),
        showers:time.map((_,i)=>i===5?0.1:0),precipitation_probability:time.map((_,i)=>[0,0,0,35,85,70,20,10,25,60,15,5][i]||0)}
      const dt=new DataTransfer()
      dt.items.add(new File([JSON.stringify(sample)],'practice.json',{type:'application/json'}))
      p('forecastFile').files=dt.files
      await p('forecastFile').onchange()
      p('rainBreakdown').open=true
      if(p('rainBreakdown').hidden||p('rainHours').rows.length!==12||
         !p('rainRule').textContent.includes('2.3 mm counted'))throw Error('Missing forecast detail')
    }
    if(id==='rain-preview'){
      p('rainOpt').click()
      p('forecastHelp').open=true
      set(g('draftAction'),'store')
      // Keep the next section out of the crop on browsers with shorter native fields.
      g('apply').style.visibility='hidden'
      if(!p('occurrences').textContent.includes('Threshold met'))throw Error('No sample reached the rain threshold')
    }
    g('planner').gardenPlanner.encode()
    top=id.startsWith('pause-')?p('pauseCheck').getBoundingClientRect().top-12:
      id==='rain-hours'?p('rainBreakdown').getBoundingClientRect().top-12:
      id==='cyclic-reader'?p('cycleRead').getBoundingClientRect().top-12:
      (id==='weekly-import'||id==='weekly-reader')?p('weekImport').getBoundingClientRect().top-12:
      id==='mode-compare'?p('modeCompare').getBoundingClientRect().top-12:
      id==='weekly-compare'||id==='weekly-review'?p('weekCompare').getBoundingClientRect().top-12:
      (id==='cyclic-compare'||id==='cyclic-review')?p('cycleCompare').getBoundingClientRect().top-12:
      id==='rain-preview'?shadow.querySelector('[for=planScenario]').getBoundingClientRect().top-16:
      g('programs').getBoundingClientRect().top-12
  }
  if(id==='manual-control'&&(!g('control').checked||g('consent').hidden||g('access').hidden||!g('access-detail').textContent.includes('1 min')))throw Error('No manual consent')
  if(id==='link-timer'&&(g('result').value||g('enabled').checked))throw Error('Unexpected binding')
  // A fixed viewport around this section avoids racing the browser's initial scroll.
  document.body.style.position='relative'
  document.body.style.top=-Math.floor(top)+'px'
  const edge=(element,key='bottom')=>Math.round(element.getBoundingClientRect()[key])
  const sizes=[innerWidth,innerHeight,edge(id==='timer-response'?g('placement'):['stored-program','weekly-view'].includes(id)?g('stored'):id==='time-left'?g('snapshot'):g('message')),edge(g('programs')),edge(p('planZone')),
    edge(p('examplePlay')),edge(p('planScenario'),'top'),edge(g('draftAction')),edge(g('apply')),edge(p(id==='mode-compare'?'modeCompare':'weekCompare')),edge(p('weekImport')),
    id==='cyclic-reader'?edge(p('programDifference')):(id==='cyclic-compare'||id==='cyclic-review')?edge(p('cycleCompare')):0,
    edge(p(id==='rain-hours'?'rainBreakdown':'pauseCheck'))]
  document.body.dataset.bounds=sizes.join(',')
}
function render(id){
  const ordinary=read('homebridge-ui/public/index.html')
  const shell=ordinary
  const script=read('homebridge-ui/public/editor.js')
  const linked='<script src="editor.js"></script>'
  assert.equal(shell.split(linked).length,2)
  const policy="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'"
  const args=[id]
  if(id==='weekly-view'){
    const {saved,line}=require('../test/weekly-editor-fixture.cjs')
    args.push({saved,line})
  }
  const run=fn=>'<script>('+String(fn)+')(...'+JSON.stringify(args).replaceAll('<','\\u003c')+')</script>'
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'">'+
    '<style>body{margin:0;padding:12px 24px 84px;color:#193d32;background:white;font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}input,select,textarea{background:white;color:inherit}</style><body>'+
    run(startHost)+shell.replace(linked,()=>'<script>'+script+'</script>')+
    '<script>addEventListener("load",()=>('+String(navigate)+')('+JSON.stringify(id)+'))</script></body></html>'
}
// Use the local WebKit framework on macOS, where headless Chrome may hang
// on shutdown after producing the page. CI still uses Chrome on Ubuntu.
const webkit=process.platform==='darwin'&&!process.env.CHROME
async function browser({html,width,height,tmp,png}){
  const shot=Boolean(png)
  if(webkit){
    const folder=mkdtempSync(join(tmp,'wk-'))
    const bin=join(tmp,'GardenConfigPreview')
    const opts={cwd:folder,timeout:30000,encoding:'utf8',stdio:['pipe','pipe','inherit']}
    if(!existsSync(bin))execFileSync('/usr/bin/xcrun',['clang','-Wall','-Werror','-fobjc-arc',
      '-framework','Cocoa','-framework','WebKit',join(__dirname,'preview-webkit.m'),'-o',bin],opts)

    const dom=execFileSync(bin,[String(width),String(height),shot?'1':'0'],
      {...opts,input:readFileSync(html),env:{...process.env,TZ:'UTC'}})
    if(shot)copyFileSync(join(folder,'screen.png'),png)
    return dom
  }
  // Only the optional Chrome tools need this test-only dependency.
  return require('./browser/chrome.cjs')({html,width,height,tmp,png})
}
async function capture(id,tmp){
  const html=join(tmp,id+'.html'),png=join(tmp,id+'.png')
  writeFileSync(html,render(id))
  const dom=await browser({html,width:672,height:shots[id],tmp,png})
  const bounds=dom.match(/<body[^>]*data-bounds="([0-9,-]+)"/)
  assert.ok(bounds && !dom.match(/<body[^>]*data-error=/),'Incomplete render for '+id)
  const [, ,bottom,programs,zone,,,,,comparison,estimate,cycle,pause]=bounds[1].split(',').map(Number)
  const last=(id.startsWith('pause-')||id==='rain-hours')?pause:(id==='cyclic-compare'||id==='cyclic-review'||id==='cyclic-reader')?cycle:(id==='weekly-import'||id==='weekly-reader')?estimate:['weekly-compare','weekly-review','mode-compare'].includes(id)?comparison:
    id==='rain-preview'?programs:id.endsWith('-draft')?zone:bottom
  assert.ok(last<=shots[id]-4 && last>shots[id]-70,'Review the screenshot bounds for '+id+' ('+last+')')
  console.log(id, 'verified', shots[id]-last, 'px below final control')
  const image=readFileSync(png)
  assert.ok(image.length>20000 && image.readUInt32BE(16)===1344 && image.readUInt32BE(20)===2*shots[id])
}
async function main(){
  const names=process.argv.slice(2)
  // Extra examples support offline tests. Only shipped illustrations belong
  // in the guide when regenerating the default set.
  const included=new Set(require('../package.json').files)
  const chosen=names.length?names:Object.keys(shots).filter(id=>included.has('docs/images/'+id+'.png'))
  assert.ok(chosen.every(s=>Object.hasOwn(shots,s)))
  const tmp=mkdtempSync(join(tmpdir(),'galcon-example-'))
  try{
    for(const id of chosen)await capture(id,tmp)
    mkdirSync(output,{recursive:true})
    for(const id of chosen)copyFileSync(join(tmp,id+'.png'),join(output,id+'.png'))
  }finally{rmSync(tmp,{recursive:true,force:true})}
}
module.exports={shots,browser,webkit,render}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1})
