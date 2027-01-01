'use strict'

// Exercise the installed saved-plan review through the UI X plugin page.
// Only the radio sample, program catalog and provider are fixtures. Host
// time is scoped to a separate worker so the dashboard's own clock is intact.
const assert=require('node:assert/strict')
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads')
const {join}=require('node:path')
const fs=require('node:fs/promises')
const {once}=require('node:events')
const start=Date.UTC(2027,0,1,6,30)
const peer={address:Array(6).fill('C2').join(':'),addressType:'public'}
const line='Garden Weekly estimate | Sun Tue Fri | Start 3 | 07:00 | 9 min'

function settings(cyclic){
  const plan=cyclic?{first:'2027-01-02',at:'07:00',unit:'days',every:3}:
    {days:[0,2,5],starts:[null,null,'07:00',null]}
  const draft={version:1,mode:cyclic?'cyclic':'weekly',zone:'UTC',minutes:9,plan,
    rain:{enabled:true,minimum:2,chance:60}}
  return {platform:'GalconGarden',name:'Sample Garden',enabled:true,enableControl:false,
    duration:60,maximumDuration:300,...peer,programDraft:JSON.stringify(draft)}
}

function host(){
  const {file,installed,cyclic,mismatch,refusal}=workerData
  const origin=performance.now()
  Date.now=()=>start+Math.floor(performance.now()-origin)
  const {openLocalProfile}=require(join(installed,'profile.cjs'))
  const {rainSetup}=require(join(installed,'session.cjs'))
  const {savedAdvice}=require(join(installed,'advice.cjs'))
  let readings=0
  const reader={
    allowed:()=>true,
    launch(path,msg){
      assert.equal(path,file)
      assert.equal(msg.action,'catalog')
      return {done:Promise.resolve('catalog:0:-:-'),cancel(){}}
    },
    async probe(binding,signal,kind){
      assert.deepEqual(binding,peer)
      assert.equal(kind,'program-status')
      assert.equal(++readings,1)
      if(refusal){
        // Run the installed parser against a closed, empty helper stream.
        const {inspect}=require(join(installed,'..','weekly.js'))
        const {PassThrough}=require('node:stream')
        const {EventEmitter}=require('node:events')
        return inspect(binding,signal,()=>{
          const child=Object.assign(new EventEmitter(),{
            stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()
          })
          setImmediate(()=>child.emit('close',refusal==='no-link'?76:75,null))
          return child
        },kind)
      }
      await require('node:timers/promises').setTimeout(2700,null,{signal})
      return cyclic?{days:3,delay:1,at:'07:00',minutes:9}:mismatch?line.replace('9 min','8 min'):line
    }
  }
  const history=rainSetup(file,args=>openLocalProfile(args,reader))
  const advice=savedAdvice(file,reader,history.remember)
  parentPort.on('message',async request=>{
    if(request==='close'){
      advice.close()
      history.close()
      parentPort.close()
      return
    }
    const child=request.path==='/rain-history'?history:advice
    const data=await child.run(request.body)
    parentPort.postMessage({data,readings})
  })
}

if(!isMainThread)host()

// Every host message has an exact shape. In particular the server never
// receives the area, and the weather frame gets no visit or timer identity.
function exchange(worker,events){
  let first,visit,match,pending=false
  return async({path,body})=>{
    assert.equal(pending,false)
    pending=true
    const expected={
      inspect:{action:'inspect'},link:{action:'link',firstUse:true,linkHistory:true,visit:first},
      review:{action:'review'},compare:{action:'compare',checkTimer:true,visit},
      recheck:{action:'recheck',match},cancel:{action:'cancel'}
    }
    assert(Object.hasOwn(expected,body.action))
    assert.deepEqual(body,expected[body.action])
    if(body.action!=='cancel')assert.equal(path,['inspect','link'].includes(body.action)?'/rain-history':'/rain-advice')
    const signal=AbortSignal.timeout(8000)
    const response=once(worker,'message',{signal})
    worker.postMessage({path,body})
    const [{data,readings}]=await response
    if(data.state==='new')first=data.visit
    if(data.state==='ready')visit=data.visit
    if(data.state==='matched')match=data.match
    if(body.action!=='cancel')events.push([body.action,data.state,readings])
    pending=false
    return data
  }
}

async function closeHost(worker,closed){
  // A stuck message port must fail the job without keeping Node alive.
  let timer
  try{
    worker.postMessage('close')
    const [status]=await Promise.race([closed,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error('Weather worker did not close')),2000)
    })])
    assert.equal(status,0)
  }catch(error){
    await worker.terminate()
    throw error
  }finally{
    clearTimeout(timer)
  }
}

// The browser and host use a disposable profile. Every request here
// stays local. Never treat an unfinished rain check as a setup invitation.
async function checkInterrupted({field,page,state,events,save,store,file,cyclic,picture}){
  const panel=field('gg-history'),probe=field('gg-history-inspect'),note=field('gg-history-note')
  const first=field('gg-history-first'),accept=field('gg-history-link'),create=field('gg-history-create')
  const section=field('gg-history-new')
  const view=async()=>{await probe.click();await section.waitFor()}
  const paint=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
  const flip=async attr=>{
    await panel.evaluate((el,k)=>{
      if(k==='open'){el.open=false;el.open=true}
      else {el.setAttribute(k,'');el.removeAttribute(k)}
    },attr)
    await paint()
  }
  const noApproval=async()=>{
    assert(await section.isHidden())
    assert(await create.isDisabled())
    assert(!await first.isChecked()&&!await accept.isChecked())
    assert(await probe.isVisible()&&await probe.isEnabled())
  }
  async function dismissed(){
    await noApproval()
    assert.equal(await note.textContent(),'')
  }
  let cancels=0,hold,notify,blocked=false
  const saved=state.saved
  state.saved=async packet=>{
    const reply=await saved(packet)
    if(packet.body.action==='cancel')cancels++
    if(hold&&packet.body.action==='inspect'){
      blocked=true
      notify()
      await hold
      hold=undefined
    }
    return reply
  }
  async function waitForCancellation(at){
    for(let i=0;i<80&&cancels===at;i++)await new Promise(r=>setTimeout(r,25))
    assert.equal(cancels,at+1)
  }
  const attrs=['open','hidden','inert']
  for(const attr of attrs){
    const count=cancels
    await view()
    await first.check()
    await accept.check()
    assert(!await create.isDisabled())
    await flip(attr)
    await dismissed()
    await waitForCancellation(count)
  }
  assert.equal(events.length,3)
  const root=join(store.folder,'.galcon-rain')
  assert.equal((await fs.readdir(store.folder)).includes('.galcon-rain'),false)
  await view()
  await first.check()
  await accept.check()
  await create.click()
  await note.filter({hasText:'History created'}).waitFor()
  await noApproval()
  await probe.click()
  await note.filter({hasText:'History linked'}).waitFor()
  await flip('open')
  await dismissed()
  const dir=join(root,(await fs.readdir(root)).find(n=>/^rain-[a-f0-9]{64}$/.test(n)))
  const head=join(dir,'head'),pending=join(dir,'pending'),owner=join(root,'rain-owner')
  const unchanged=async paths=>Promise.all(paths.map(async p=>{
    const a=await fs.lstat(p,{bigint:true})
    return [a.dev,a.ino,a.mode,a.ctimeNs,await fs.readFile(p)]
  }))
  const initial=await unchanged([file,head,owner])
  await fs.writeFile(pending,cyclic?'incomplete private fixture':'',{mode:0o600,flag:'wx'})
  const files=[file,head,owner,pending]
  const held=await unchanged(files)
  assert.deepEqual(initial,held.slice(0,3))
  async function observe(){
    await probe.click()
    await note.filter({hasText:'Rain check pending'}).waitFor()
    await noApproval()
    const txt=await note.textContent()
    assert.match(txt,/outcome may be unknown/)
    assert.match(txt,/do not repeat/)
    assert.match(txt,/Never cancel an unfamiliar pause/)
    assert.doesNotMatch(txt,/private fixture|pending\.json|C2:|config\.json|rain-owner|[a-f0-9]{32}/)
    assert.equal(await note.getAttribute('role'),'status')
    assert.equal(await note.getAttribute('data-tone'),'attention')
    assert(await note.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
    assert(await panel.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
  }
  for(const attr of attrs){
    await observe()
    if(attr==='open'&&!cyclic)await picture('gg-history','history-pending')
    await flip(attr)
    await dismissed()
  }
  for(const attr of attrs){
    let done
    const began=new Promise(resolve=>{notify=resolve})
    hold=new Promise(resolve=>{done=resolve})
    blocked=false
    const count=cancels
    try{
      await probe.click()
      await Promise.race([began,new Promise((_,reject)=>setTimeout(()=>reject(Error('No delayed inspection')),5000).unref())])
      assert(blocked&&await probe.isDisabled())
      await flip(attr)
      await dismissed()
    }finally{done()}
    await waitForCancellation(count)
    await paint()
    await dismissed()
  }
  await observe()
  assert.deepEqual(await unchanged(files),held)
  assert.equal(events.filter(e=>e[1]==='pending').length,7)
  const archive=root+'-saved'
  const lastCount=cancels
  assert.equal(lastCount,6)
  await fs.rename(root,archive)
  await probe.click()
  await note.filter({hasText:'History could not be verified'}).waitFor()
  await waitForCancellation(lastCount)
  await noApproval()
  assert.equal((await fs.readdir(store.folder)).includes('.galcon-rain'),false)
  assert.deepEqual(await unchanged(files.map(n=>n===file?n:archive+n.slice(root.length))),held)
  assert.equal(events.at(-1)[1],'blocked')
  assert.equal(state.saves+state.lookups,0)
  assert(await save.isDisabled())
  assert.ok(events.every(e=>e[2]===0))
  assert.equal(events.filter(e=>e[0]==='link').length,1)
  assert.equal(cancels,7)
}

async function run({browser,options,contextOptions,routes,fileStore,attachForecast,origin}){
  const previous=options.ui.configService.configPath
  const capture=process.argv.includes('--capture-saved-weather')
  const samples=capture&&process.env.GARDEN_SAMPLES
  if(capture){
    assert(samples)
    await fs.mkdir(samples,{mode:0o700})
  }
  const summary=[]
  for(const kind of ['weekly','cyclic','different-duration','edited-after-match','no-link','reader-busy',
      'weekly-pending','cyclic-pending']){
    const refusal=['no-link','reader-busy'].includes(kind)?kind:null
    const held=kind.endsWith('-pending')
    const cyclic=kind==='cyclic'||kind==='cyclic-pending',mismatch=kind==='different-duration'
    const changed=kind==='edited-after-match'
    const store=await fileStore(options)
    const file=store.configPath
    const profile=JSON.stringify({bridge:store.bridge,accessories:[],platforms:[settings(cyclic)]})
    await fs.writeFile(file,profile,{flag:'wx',mode:0o600})
    const events=[],errors=[]
    let api,context,worker,closed
    try{
      context=await browser.newContext(held?{
        ...contextOptions,viewport:cyclic?{width:390,height:844}:{width:1320,height:1056},deviceScaleFactor:2
      }:capture?{
        ...contextOptions,viewport:{width:1840,height:1160},deviceScaleFactor:2
      }:contextOptions)
      options.ui.configService.configPath=file
      worker=new Worker(__filename,{execArgv:[],workerData:{
        installed:join(options.publicPath,'..','rain'),file,cyclic,mismatch,refusal}})
      closed=once(worker,'exit').catch(()=>{errors.push('Worker error');return [-1]})
      const state={errors,requests:0,pluginRequests:0,saves:0,lookups:0,sampleTime:start,saved:exchange(worker,events)}
      api=await routes(context,options,store,state)
      const page=await context.newPage()
      page.setDefaultTimeout(10000)
      await page.clock.install({time:new Date(state.sampleTime)})
      page.on('pageerror',()=>errors.push('Page error'))
      page.on('crash',()=>errors.push('Renderer crash'))
      const frame=page.frameLocator('iframe')
      const field=id=>frame.locator('#'+id)
      const check=field('areaCheck'),consent=field('areaConsent')
      const save=page.getByRole('button',{name:'Save',exact:true})
      async function picture(id,fileName){
        if(!capture||mismatch||changed||refusal)return
        const png=await field(id).screenshot({animations:'disabled'})
        await fs.writeFile(join(samples,fileName+'.png'),png,{mode:0o600,flag:'wx'})
      }
      async function open(id){
        if(!await field(id).evaluate(el=>el.open))await field(id+' > summary').click()
      }
      await page.goto(origin+'/plugins')
      await page.getByRole('button',{name:'Plugin Actions'}).click()
      await page.getByText('Plugin Config',{exact:true}).first().click()
      await save.waitFor()
      await field('gg-history').waitFor()
      await open('gg-history')
      if(held){
        await checkInterrupted({field,page,state,events,save,store,file,cyclic,picture})
        continue
      }
      await field('gg-history-inspect').click()
      await field('gg-history-new').waitFor()
      const create=field('gg-history-create')
      assert(await create.isDisabled())
      await field('gg-history-first').check()
      assert(await create.isDisabled())
      await field('gg-history-link').check()
      if(!cyclic)await picture('gg-history','history-setup')
      await create.click()
      await field('gg-history-note').filter({hasText:'History created'}).waitFor()
      await field('gg-history-inspect').click()
      await field('gg-history-note').filter({hasText:'History linked'}).waitFor()
      if(cyclic)await picture('gg-history','history-linked')
      const log=join(store.folder,'.galcon-rain')
      const head=join(log,(await fs.readdir(log)).find(f=>/^rain-[a-f0-9]{64}$/.test(f)),'head')
      const before=await fs.readFile(head)
      const expected=[['inspect','new',0],['link','created',0],['inspect','linked',0]]
      assert.deepEqual(events,expected)
      await open('gg-programs')
      await open('areaPanel')
      await attachForecast(page,field('areaPanel'))
      await field('savedWeatherReview').click()
      await field('savedWeatherRead').waitFor()
      expected.push(['review','ready',0])
      assert.deepEqual(events,expected)
      assert.equal(state.lookups,0)
      assert(await consent.isDisabled()&&await check.isDisabled())
      if(cyclic)await picture('savedWeather','saved-weather-review')
      await field('savedWeatherRead').click()
      const info=field('savedWeatherInfo')
      if(refusal){
        await info.filter({hasText:refusal==='no-link'?'could not confirm a Bluetooth connection':'The timer reader is busy or unavailable'}).waitFor()
        assert.match(await info.textContent(),/No area shared/)
        expected.push(['compare',refusal,1])
        assert(await check.isDisabled()&&!await consent.isChecked())
        assert(await field('savedWeatherRead').isHidden())
      }else if(mismatch){
        await info.filter({hasText:'No fresh match'}).waitFor()
        expected.push(['compare','blocked',1])
        assert(await check.isDisabled()&&!await consent.isChecked())
      }else{
        await info.filter({hasText:'program matched'}).waitFor()
        expected.push(['compare','matched',1])
        assert.deepEqual(events,expected)
        await field('areaLat').fill('52.5432')
        await field('areaLon').fill('-13.4789')
        assert.match(await field('areaStatus').textContent(),/52\.5, -13\.5/)
        assert.match(await field('areaPrivacy').textContent(),/Open-Meteo.*IP address/)
        assert.equal(await consent.locator('..').innerText(),'Share this rounded area once with Open-Meteo.')
        assert(await check.isDisabled()&&!await consent.isChecked())
        await consent.check()
        assert.equal(await check.textContent(),'Check weather for this match')
        if(!cyclic)await picture('areaPanel','saved-weather-match')
        assert.equal(state.lookups,0)
        assert.deepEqual(events,expected)
        if(changed){
          // Another dashboard saved after the match. The same parsed
          // settings on a different file revision still need a new review.
          await fs.writeFile(file,profile+'\n')
          expected.push(['recheck','blocked',1])
          await check.click()
          await field('forecastMessage').filter({hasText:'No area shared'}).waitFor()
          assert.equal(await field('areaPanel iframe').count(),0)
        }else{
          expected.push(['recheck','current',1])
          let checked=false
          state.forecast={kind:'wet',midnight:Date.UTC(2027,0,1)/1000,release:Promise.resolve(),
            checked(){assert.deepEqual(events,expected);checked=true}}
          await check.click()
          await field('forecastMessage').filter({hasText:'One-time forecast'}).waitFor()
          assert(checked)
          assert.equal(await field('occurrences').locator('.planRow').count(),3)
          const result=field('areaResult')
          await result.waitFor()
          assert.equal(await field('areaBasis').textContent(),'Timer matched the saved plan')
          assert.equal(await field('areaVerdict').textContent(),cyclic?'Check closer to the start':'Rain threshold met')
          assert.match(await field('areaStart').textContent(),cyclic?/Assumed first start.*2027-01-02 at 07:00 · UTC/:/Estimated start.*2027-01-01 at 07:00 · UTC/)
          assert.match(await field('areaGuide').textContent(),cyclic?/05:00.*UTC/:/No pause sent.*Rain off.*Next irrigation/)
          assert.equal(await result.locator('button,input,a').count(),0)
          assert(await result.evaluate(el=>el.scrollWidth<=el.clientWidth))
          if(!cyclic){
            assert.match(await field('areaDetail').textContent(),/12 mm.*60%.*2 mm/)
            await picture('areaResult','saved-weather-decision')
            await open('areaDates')
            const dates=field('areaCalendar')
            await dates.waitFor()
            assert.match(await dates.textContent(),/Today.*2027-01-01.*1 start.*07:00.*Tomorrow.*2027-01-02.*No draft starts/)
            assert(await dates.evaluate(el=>el.scrollWidth<=el.clientWidth))
            assert.equal(await field('areaVerdict').textContent(),'Rain threshold met')
          }
          if(cyclic){
            assert(await field('areaDates').isHidden())
            const labels=await field('occurrences').locator('.planRow small').allTextContents()
            assert.deepEqual(labels,['Recheck','Recheck','Review'])
            await picture('occurrences','saved-weather-result')
          }
        }
        assert(!await consent.isChecked()&&await check.isDisabled())
        assert.equal(await field('areaLat').inputValue()+await field('areaLon').inputValue(),'')
        if(!changed){
          await field('areaPanel').locator('summary').first().click()
          await field('areaResult').filter({hasText:'Timer matched'}).waitFor({state:'detached'})
          await open('areaPanel')
          await field('areaStatus').filter({hasText:'Draft only'}).waitFor()
        }
      }
      assert(await field('areaResult').isHidden())
      assert.equal(await field('areaBasis').textContent(),'')
      assert(await field('areaDates').isHidden())
      assert.equal(await field('areaCalendar').textContent(),'')
      assert.deepEqual(events,expected)
      assert.equal(state.lookups,mismatch||changed||refusal?0:1)
      assert(await save.isDisabled())
      assert.equal(state.saves,0)
      assert.equal(await fs.readFile(file,'utf8'),changed?profile+'\n':profile)
      assert.deepEqual(await fs.readFile(head),before)
      summary.push({kind,readings:events.at(-1)[2],weather:state.lookups,saves:state.saves})
    }finally{
      options.ui.configService.configPath=previous
      try{
        try{await api?.close()}finally{await context?.close()}
      }finally{
        if(worker)await closeHost(worker,closed)
      }
      assert.deepEqual(errors,[])
    }
  }
  return summary
}
module.exports=run
