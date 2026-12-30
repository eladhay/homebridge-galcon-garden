'use strict'

// Run the pinned, unmodified Plugins page and the installed Garden iframe in
// an isolated browser. Routes below are test doubles, never a server. There
// is no real sign-in, catalog, Socket.IO service or radio. After the browser
// closes, feed the linked blocks only to isolated, offline boot children.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const {execFileSync}=require('node:child_process')
const {createRequire}=require('node:module')
const {join,resolve,normalize,extname}=require('node:path')
const {runInNewContext}=require('node:vm')
const load=createRequire(require.resolve('../tools/browser/package.json'))
const {fileStore}=require('./packed-ui-save.cjs')
const {checkProject,checkCards}=require('./packed-card.cjs')
const Draft=require('../demo/draft')
const Plan=require('../demo/planner')
const origin='https://garden.invalid'
const provider='https://api.open-meteo.com'
const immediateForecasts=['wet','denied','distant','timeout','cancel']
const forecasts=[...immediateForecasts,'scheduled']

function settings(version,now){
  const env={instanceId:'sample',setupWizardComplete:true,lang:'en',platform:'linux',
    homebridgeInstanceName:'Practice',packageName:'homebridge-config-ui-x',packageVersion:version,
    homebridgeVersion:'2.5.1',nodeVersion:'v24.0.0',featureFlags:{},hasInstalledPlugins:true,
    plugins:{hideUpdatesFor:[],showBetasFor:[],hideChildBridgeSetupFor:[]},
    recommendChildBridges:false,disableServerMetricsMonitoring:true}
  return {env,formAuth:false,sessionTimeout:28800,theme:'deep-purple',lightingMode:'light',
    menuMode:'default',serverTimestamp:new Date(now).toISOString(),webRoot:''}
}

// Exercise the actual wrapper, response headers and relative URLs. Use
// only the asset handler on the prototype, never instantiate a UI service.
async function wrap({ui,pinned,patterns,name,publicPath,version},now){
  const file=pinned('modules/custom-plugins/plugins-settings-ui/plugins-settings-ui.service.js',
    '2d1a91f97d7331c3ae8121473660f6841035b73931a8f49c8137b924f1f796bc')
  const body=file.slice(file.indexOf('let PluginsSettingsUiService = class'),
    file.indexOf('\nPluginsSettingsUiService = __decorate'))
  const prototype=runInNewContext(patterns+'\n'+body+'\nPluginsSettingsUiService.prototype',{
    join,normalize,resolve,process:{env:{}},
    readFile:path=>{
      assert.equal(path,join(publicPath,'index.html'))
      return fs.readFile(path,'utf8')
    }
  })
  const service=Object.assign(Object.create(prototype),{
    pluginsService:ui,loggerService:{error:assert.fail,warn:assert.fail},
    pluginUiMetadataCache:Object.assign(new Map(),{del:Map.prototype.delete}),pluginUiLastVersionCache:new Map(),
    configService:{webRoot:'',uiSettings:()=>settings(version,now),package:{version}}
  })
  const headers={}
  const reply={
    header(key,value){headers[key]=value;return this},
    type(value){return this.header('Content-Type',value)},
    send(body){return {headers,body}}
  }
  const index=await service.serveCustomUiAsset(reply,name,'index.html','',ui.installedPlugins[0].installedVersion)
  assert.match(headers['Content-Security-Policy'],/frame-ancestors 'self'/)
  return index
}

// The UI waits for a child-bridge list and a ready event per editor visit.
// Advertise polling only. Resolve the pending long poll when the test ends.
const uiEvent='42/plugins/settings-ui,'
const uiRequest=uiEvent+'["request",'
function channel(name,state){
  const queue=[]
  let poll
  const send=value=>{
    if(!poll)return queue.push(value)
    const deliver=poll
    poll=null
    deliver(value)
  }
  async function receive(req,url){
    if(!url.searchParams.has('sid')){
      return '0'+JSON.stringify({sid:'sample',upgrades:[],pingInterval:60000,pingTimeout:60000,maxPayload:1000000})
    }
    if(req.method()==='GET'){
      assert.ok(!poll)
      if(queue.length)return queue.splice(0).join('\x1e')
      return new Promise(resolve=>{poll=resolve})
    }
    for(const item of req.postData().split('\x1e')){
      const connect=/^40(\/[^,]+,)?/.exec(item)
      const list=/^42\/child-bridges,(\d+)\["get-homebridge-child-bridge-status"/.exec(item)
      if(connect)send('40'+(connect[1]||'')+JSON.stringify({sid:'fixture'}))
      if(list)send('43/child-bridges,'+list[1]+'[[]]')
      if(item===uiEvent+JSON.stringify(['start',name])){
        send(uiEvent+'["ready",{"server":true}]')
      }
      if(item.startsWith(uiRequest)){
        state.pluginRequests++
        const packet=JSON.parse(item.slice(uiEvent.length))
        const requestId=packet[1]?.requestId
        assert.match(requestId,/^[1-9]\d*-[a-z0-9]+$/)
        if(state.returning&&['/catalog-program','/recover-program','/review-change','/cancel-change'].includes(packet[1].path)){
          const {path,body}=packet[1]
          assert.deepEqual(packet,['request',{action:'request',path,body,requestId}])
          const data=state.returning(path,body)
          send(uiEvent+JSON.stringify(['response',{requestId,success:true,data}]))
          continue
        }
        if(state.saved){
          const {path,body}=packet[1]
          assert.ok(['/rain-history','/rain-advice'].includes(path))
          assert.deepEqual(packet,['request',{action:'request',path,body,requestId}])
          const data=await state.saved({path,body})
          send(uiEvent+JSON.stringify(['response',{requestId,success:true,data}]))
          continue
        }
        if(packet[1]?.path==='/check-host'||packet[1]?.path==='/check-bluez'){
          const {path}=packet[1], local=path==='/check-host'
          const body=local?{}:{confirm:'check-bluez-service'}
          assert.deepEqual(packet,['request',{action:'request',path,body,requestId}])
          const result=state.nextCheck
          state.nextCheck=undefined
          assert.ok((local?['selection-needed','check-discovery']:['bluez-registered','bluez-absent','bindings-unavailable']).includes(result),
            'Each local check needs its own click')
          state.checks.push(path)
          const data={state:local?'host':'bluez',result}
          send(uiEvent+JSON.stringify(['response',{requestId,success:true,data}]))
          continue
        }
        if(packet[1]?.path==='/link-timer'||packet[1]?.path==='/confirm-link'){
          const {path,body,data}=state.nextLink
          assert.deepEqual(packet,['request',{action:'request',path,body,requestId}])
          state.nextLink=undefined
          send(uiEvent+JSON.stringify(['response',{requestId,success:true,data}]))
          continue
        }
        assert.ok(state.weeklyBinding,'Wait for a click on a saved link')
        if(packet[1]?.path==='/view-program'){
          const body={...state.weeklyBinding,confirm:'view-program'}
          assert.deepEqual(packet,['request',{action:'request',path:'/view-program',body,requestId}])
          const data=await state.reader.viewProgram(body)
          if(state.refuseProgram){
            assert.deepEqual(data,{state:'no-link'})
            if(state.refuseProgram==='malformed')data.elapsedMs=1
            state.refuseProgram=false
          }else assert.equal(data.state,'program')
          send(uiEvent+JSON.stringify(['response',{requestId,success:true,data}]))
          continue
        }
        if(packet[1]?.path==='/time-idle'){
          const data=state.idleReply
          assert.ok(data,'Each timing request requires a separate click')
          state.idleReply=undefined
          state.idleRequests++
          const body={...state.weeklyBinding,confirm:'idle-only'}
          assert.deepEqual(packet,['request',{action:'request',path:'/time-idle',body,requestId}])
          send(uiEvent+JSON.stringify(['response',{requestId,success:data!=='service-error',data}]))
          continue
        }
        if(packet[1]?.path==='/confirm-program'){
          const body={...state.weeklyBinding,confirm:'copy-draft'}
          assert.deepEqual(packet,['request',{action:'request',path:'/confirm-program',body,requestId}])
          const data=state.reader.confirmProgram(body)
          assert.equal(data.state,'program')
          send(uiEvent+JSON.stringify(['response',{requestId,success:true,data}]))
          continue
        }
        if(packet[1]?.path==='/program-status'){
          const body={...state.weeklyBinding,confirm:'program-status'}
          assert.deepEqual(packet,['request',{action:'request',path:'/program-status',body,requestId}])
          const data=await state.reader.programStatus(body)
          if(state.refuseProgram){
            assert.deepEqual(data,{state:state.refuseProgram==='check-rain'?'check-rain':'no-link'})
            if(state.refuseProgram==='malformed')data.elapsedMs=1
            state.refuseProgram=false
          }else assert.equal(data.state,'program')
          send(uiEvent+JSON.stringify(['response',{requestId,success:true,data}]))
          continue
        }
        if(packet[1]?.path==='/view-countdown'){
          const body={...state.weeklyBinding,confirm:'view-countdown'}
          assert.deepEqual(packet,['request',{action:'request',path:'/view-countdown',body,requestId}])
          const data=await state.reader.viewCountdown(body)
          assert.deepEqual(data,{state:'countdown',kind:'manual',seconds:95})
          send(uiEvent+JSON.stringify(['response',{requestId,success:true,data}]))
          continue
        }
        if(packet[1]?.path==='/countdown'){
          assert.equal(++state.snapshotRequests,1)
          const body={...state.weeklyBinding,confirm:'countdown-only'}
          assert.deepEqual(packet,['request',{action:'request',path:'/countdown',body,requestId}])
          const data={state:'countdown',kind:'unclassified',seconds:347}
          send(uiEvent+JSON.stringify(['response',{requestId,success:true,data}]))
          continue
        }
        if(packet[1]?.path==='/confirm-weekly'){
          assert.ok(++state.confirmations<=2)
          const body={reviewId:state.lastReview}
          assert.deepEqual(packet,['request',{action:'request',path:'/confirm-weekly',body,requestId}])
          const data=state.reader.confirmWeekly(packet[1].body)
          assert.equal(data.state,state.confirmations===1?'current':'configuration')
          send(uiEvent+JSON.stringify(['response',{requestId,success:true,data}]))
          continue
        }
        if(packet[1]?.path==='/weekly-status'||packet[1]?.path==='/cycle-days-status'){
          const path=packet[1].path
          const body={...state.weeklyBinding,confirm:path.slice(1)}
          assert.deepEqual(packet,['request',{action:'request',path,body,requestId}])
          state.refreshes.push(path)
          const data=path==='/weekly-status'?await state.reader.weeklyStatus(body):
            {state:'interval',days:6,delay:1,at:'06:00',minutes:15}
          if(path==='/weekly-status'){
            assert.equal(data.state,'estimate')
            state.lastReview=data.reviewId
          }
          send(uiEvent+JSON.stringify(['response',{requestId,success:true,data}]))
          continue
        }
        if(packet[1]?.path==='/cycle-days'){
          assert.equal(state.weeklyRequests,1)
          assert.equal(++state.intervalRequests,1)
          assert.deepEqual(packet,['request',{action:'request',path:'/cycle-days',body:state.weeklyBinding,requestId}])
          state.replyDays=()=>send(uiEvent+JSON.stringify(['response',{requestId,success:true,data:{state:'interval',days:4}}]))
          continue
        }
        assert.ok(++state.weeklyRequests<=2)
        assert.deepEqual(packet,['request',{action:'request',path:'/weekly',body:state.weeklyBinding,requestId}])
        // UI X forwards the response to the iframe using its original request ID.
        // Hold it until the walkthrough has inspected the pending review.
        const data=await state.reader.read(packet[1].body)
        assert.equal(data.state,'estimate')
        state.lastReview=data.reviewId
        state.replyWeekly=()=>send(uiEvent+JSON.stringify(['response',{requestId,success:true,data}]))
        if(state.weeklyRequests===2)state.replyWeekly()
      }
    }
    return 'ok'
  }
  return {receive,close:()=>send('1')}
}

const types={'.html':'text/html','.css':'text/css','.js':'application/javascript','.svg':'image/svg+xml',
  '.png':'image/png','.webp':'image/webp','.json':'application/json','.woff2':'font/woff2',
  '.webmanifest':'application/manifest+json','.ico':'image/x-icon'}

// This route never contacts the provider. Keep the expected request independent
// of the URL builder in the plugin and hold the reply until we see the busy UI.
async function forecastReply(req,url,state){
  const pending=state.forecast
  state.forecast=undefined
  assert.ok(pending,'A forecast needs its own explicit click')
  assert.equal(pending.kind,forecasts[state.lookups++],'No automatic or repeated forecast requests')
  assert.equal(req.method(),'GET')
  assert.equal(req.resourceType(),'fetch')
  assert.equal(req.postData(),null)
  assert.equal(req.redirectedFrom(),null)
  assert.equal(url.origin+url.pathname,provider+'/v1/forecast')
  assert.equal(url.username+url.password+url.hash,'')
  assert.deepEqual([...url.searchParams],[
    ['latitude','52.5'],['longitude','-13.5'],['forecast_days','7'],['timeformat','unixtime'],
    ['timezone','GMT'],['hourly','precipitation_probability,rain,showers'],['precipitation_unit','mm']
  ])
  const headers=await req.allHeaders()
  assert.equal(headers.origin,'null')
  assert.equal(headers.accept,'application/json')
  for(const name of ['authorization','proxy-authorization','cookie','referer'])assert.ok(!(name in headers),name)
  const source=req.frame()
  assert.ok(source.parentFrame()?.parentFrame(),'Forecast must come from a frame inside the editor')
  const element=await source.frameElement()
  const sandbox=(await element.getAttribute('sandbox'))?.split(/\s+/)
  assert.ok(sandbox?.includes('allow-scripts')&&!sandbox.includes('allow-same-origin'))
  pending.checked()
  await pending.release
  if(pending.kind==='timeout')return null
  // Playwright can supply a matching allow-origin when the field is absent.
  // An explicit mismatch is essential to exercise a real browser refusal.
  const allowed=pending.kind==='denied'?'https://denied.invalid':'*'
  const time=Array.from({length:168},(_,i)=>pending.midnight+i*3600)
  return {headers:{'Access-Control-Allow-Origin':allowed},json:{
    latitude:pending.kind==='distant'?31:52.5,longitude:-13.5,utc_offset_seconds:0,
    hourly_units:{time:'unixtime',rain:'mm',showers:'mm',precipitation_probability:'%'},
    hourly:{time,rain:time.map(()=>1),showers:time.map(()=>0),precipitation_probability:time.map(()=>75)}
  }}
}

async function routes(context,options,store,state){
  const {ui,uiRoot,publicPath,name}=options
  const pluginPath='/api/plugins/settings-ui/'+name+'/'
  const assets=await fs.realpath(join(uiRoot,'public'))
  const channelApi=channel(name,state)
  // Use the page's sample time for the simulated host as well. A clock
  // warning from UI X can otherwise cover the result in a narrow editor.
  const now=state.sampleTime??Date.now()
  // Inert session data for this in-memory origin. No real credentials.
  const user={instanceId:'sample',admin:true,username:'sample',name:'Sample',exp:Math.floor(now/1000)+3600}
  const fixture=['{}',JSON.stringify(user),'fixture'].map(x=>Buffer.from(x).toString('base64url')).join('.')
  const page=await wrap(options,now)
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),p=url.pathname
    const json=value=>route.fulfill({json:value})
    try{
      if(url.origin===provider){
        const reply=await forecastReply(req,url,state)
        return reply?await route.fulfill(reply):await route.abort('timedout')
      }
      assert.equal(url.origin,origin)
      if(p==='/socket.io/'){
        return route.fulfill({body:await channelApi.receive(req,url),contentType:'text/plain'})
      }
      if(p==='/api/auth/settings')return json(settings(options.version,now))
      if(p==='/api/auth/session'||p==='/api/auth/noauth')return json({access_token:fixture})
      if(p==='/api/auth/check')return json(user)
      if(p==='/api/status/homebridge/child-bridges')return json([])
      // The 5.31 dashboard can request both inventories during setup.
      if(options.version==='5.31.0'&&['/api/server/cached-accessories','/api/server/pairings'].includes(p)){
        assert.equal(req.method(),'GET')
        assert.equal(url.search,'')
        return json([])
      }
      if(p==='/api/plugins')return json(state.card?[state.card]:await ui.getInstalledPluginsWithConfig())
      if(p==='/api/plugins/'+name+'/editor-context')return json(await ui.getEditorContext(name))
      if(p===pluginPath+'ticket')return json({ticket:'sample'})
      if(p===pluginPath+'session/revoke')return json({status:'OK'})
      if(p===pluginPath+'index.html')return route.fulfill(page)
      if(p===pluginPath+'editor.js'){
        state.requests++
        if(state.missing)return route.fulfill({status:404,body:'No editor'})
        return route.fulfill({path:join(publicPath,'editor.js'),contentType:types['.js']})
      }
      if(p==='/api/config-editor/plugin/'+name){
        assert.equal(req.method(),'POST')
        assert.equal(url.searchParams.get('include'),'restart-info')
        assert.ok(!state.missing)
        const before=await fs.readFile(store.configPath)
        const result=await store.session().updateConfigForPluginWithRestartInfo(name,req.postDataJSON())
        assert.deepEqual(await fs.readFile(join(store.folder,'config.json.'+store.now())),before)
        state.saves++
        return json(result)
      }
      assert.equal(req.method(),'GET')
      const file=p==='/plugins'?'index.html':p.slice(1)
      assert.ok(!p.startsWith('/api/')&&/^[a-z0-9_.@/-]+$/i.test(file)&&!file.includes('..'))
      const contentType=types[extname(file)]
      assert.ok(contentType)
      const path=join(assets,file)
      assert.equal(await fs.realpath(path),path)
      return route.fulfill({path,contentType})
    }catch(e){
      state.errors.push(p+': '+e.message)
      return route.abort()
    }
  })
  return channelApi
}

async function closeDialogs(page){
  // Restart Required can appear while the editor is still fading out.
  // Click the active dialog, then wait for the entire stack to detach.
  const active=page.locator('ngb-modal-window:not([aria-hidden="true"])')
  await active.getByText('Close',{exact:true}).click()
  await page.waitForFunction(()=>!document.querySelector('ngb-modal-window'))
}

async function checkOverlappingDialogs(page){
  // Model two simultaneous exit transitions on a blank page. The obscured
  // window remains in the DOM for one more frame after the front one.
  await page.setContent('<ngb-modal-window><button>Close</button></ngb-modal-window>'+
    '<ngb-modal-window aria-hidden="true"><button>Close</button></ngb-modal-window>')
  await page.evaluate(()=>{
    const [front,back]=document.querySelectorAll('ngb-modal-window')
    front.onclick=()=>{
      document.body.dataset.closed='front'
      requestAnimationFrame(()=>{
        front.remove()
        requestAnimationFrame(()=>back.remove())
      })
    }
    back.onclick=()=>{ document.body.dataset.closed='back' }
  })
  await closeDialogs(page)
  assert.equal(await page.locator('body').getAttribute('data-closed'),'front')
  assert.equal(await page.locator('ngb-modal-window').count(),0)
}

async function attachForecast(page,panel){
  await page.exposeFunction('gardenForecastAttached',()=>
    panel.locator('iframe').contentFrame().locator('html').evaluate(()=>true))
  await panel.evaluate(node=>{
    node.addEventListener('load',async event=>{
      const frame=event.target
      if(!(frame instanceof HTMLIFrameElement))return
      const loaded=frame.onload
      event.stopImmediatePropagation()
      await window.gardenForecastAttached()
      if(frame.isConnected&&frame.onload===loaded)loaded.call(frame,event)
    },true)
  })
}

async function checkArea({page,field,save,state,configPath}){
  const before=await fs.readFile(configPath)
  // A sandboxed srcdoc may fire load before Chrome attaches its Playwright
  // session. Make one round trip into that frame so the mocked clock and
  // request interception are ready before the editor spends its consent.
  const panel=field('areaPanel')
  await attachForecast(page,panel)
  const lat=field('areaLat'),lon=field('areaLon'),consent=field('areaConsent'),check=field('areaCheck')
  const cancel=field('areaCancel'),later=field('areaLater'),lead=field('areaLead')
  if(!await field('areaPanel').evaluate(panel=>panel.open))await field('areaPanel > summary').click()
  assert.ok(!await later.isChecked()&&!await consent.isChecked()&&await check.isDisabled())
  await lat.fill('91')
  await lon.fill('-13.4789')
  assert.ok(await consent.isDisabled()&&await check.isDisabled())
  await lat.fill('52.5432')
  assert.match(await field('areaStatus').textContent(),/52\.5, -13\.5/)
  assert.ok(await check.isDisabled())
  await consent.check()
  // Even a change that rounds to the same area needs fresh approval.
  await lat.fill('52.5433')
  assert.ok(!await consent.isChecked()&&await check.isDisabled())
  await consent.check()
  assert.ok(await check.isEnabled())
  assert.ok(await lead.isHidden()&&await lead.isDisabled())
  assert.equal(state.lookups,0)
  const wet=field('occurrences').filter({hasText:/75% peak · 12 mm counted/})
  async function unchanged(){
    assert.equal(state.saves,0)
    assert.ok(await save.isDisabled()&&await field('gg-apply').isDisabled())
    assert.deepEqual(await fs.readFile(configPath),before)
    assert.deepEqual(state.errors,[])
  }
  async function lookup(kind,trigger){
    const index=forecasts.indexOf(kind),success=kind==='wet'||kind==='scheduled'
    // The fixture must cover the draft's UTC day, even across midnight.
    const midnight=await page.evaluate(()=>Math.floor(Date.now()/86400000)*86400)
    assert.equal(state.lookups,index)
    let release,checked
    const seen=new Promise(resolve=>{checked=resolve})
    state.forecast={midnight,kind,checked,release:new Promise(resolve=>{release=resolve})}
    // Let the route finish checking the frame before cancellation removes it.
    // Every failure must clear advice, even when the preceding reply was wet.
    let deadline
    try{
      await Promise.all([page.waitForRequest(req=>req.url().startsWith(provider+'/')),trigger()])
      await cancel.waitFor()
      assert.ok(await check.isDisabled()&&await save.isDisabled())
      assert.deepEqual(await Promise.all([lat.inputValue(),lon.inputValue()]),['',''])
      await Promise.race([seen,new Promise((_,reject)=>{
        deadline=setTimeout(()=>reject(Error('Missing forecast request checks')),5000)
      })])
      if(kind==='cancel'){
        await cancel.click()
        assert.equal(await field('areaPanel iframe').count(),0,'Cancel must remove the pending frame')
      }
    }finally{clearTimeout(deadline);release()}
    await cancel.waitFor({state:'hidden'})
    const message=success?/One-time forecast · Open-Meteo/:
      kind==='cancel'?/Weather check cancelled/:/No usable forecast/
    const verifyAdvice=async()=>{
      await field('forecastMessage').filter({hasText:message}).waitFor()
      if(success)await wet.waitFor()
      else{
        const rows=field('occurrences').locator('.planRow small')
        assert.deepEqual(await rows.allTextContents(),['Review','Review','Review'])
        assert.doesNotMatch(await field('occurrences').innerText(),/Sample weather|mm counted|Threshold met/)
      }
      assert.ok(!await consent.isChecked()&&await check.isDisabled())
      assert.equal(state.lookups,index+1)
    }
    await verifyAdvice()
    await field('recalculate').click()
    await verifyAdvice()
    await unchanged()
  }
  async function place(){
    await lat.fill('52.5433')
    await lon.fill('-13.4789')
    assert.ok(await wet.isHidden(),'Editing the area must remove the earlier advice')
    assert.ok(await consent.isEnabled()&&!await consent.isChecked()&&await check.isDisabled())
  }
  for(const [index,kind] of immediateForecasts.entries()){
    if(index){
      await place()
      await consent.check()
    }
    await lookup(kind,()=>check.click())
  }

  // Use the most recent selected weekday. Advance both clocks together only
  // for this exercise, then restore the original time for Save and reopen.
  const original=await later.evaluate(()=>Date.now()),due=new Date(original)
  due.setUTCHours(6,30,0,0)
  while(due.getTime()>original||![1,3,5].includes(due.getUTCDay()))due.setUTCDate(due.getUTCDate()-1)
  async function noRequest(){
    assert.equal(await field('areaPanel iframe').count(),0)
    assert.equal(state.lookups,immediateForecasts.length)
    await unchanged()
  }
  async function queue(when){
    assert.ok(await later.isChecked()&&!await consent.isChecked()&&await check.isDisabled())
    await consent.check()
    await check.click()
    for(const id of ['areaStatus','forecastMessage'])assert.match(await field(id).textContent(),when)
    assert.ok(await cancel.isVisible()&&await cancel.isEnabled()&&await check.isDisabled())
    assert.deepEqual(await Promise.all([lat.inputValue(),lon.inputValue()]),['',''])
    await noRequest()
  }
  await page.clock.pauseAt(original)
  try{
    // Leaving a tab open can cross either limit without changing the start.
    // Resume into the window and advance to its end without an input event.
    await page.clock.setSystemTime(due.getTime()-86460000)
    await field('recalculate').click()
    await place()
    await later.check()
    assert.ok(await consent.isDisabled())
    assert.match(await field('areaStatus').textContent(),/24½ hours/)
    await page.clock.setSystemTime(due.getTime()-86400000)
    await later.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
    assert.ok(await consent.isEnabled()&&!await consent.isChecked()&&await check.isDisabled())
    assert.match(await field('areaStatus').textContent(),/Check once on .*06:30/)
    await noRequest()
    await page.clock.setSystemTime(due.getTime()-30000)
    await later.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
    await consent.check()
    assert.ok(await check.isEnabled())
    await page.clock.fastForward(30000)
    assert.ok(await consent.isDisabled()&&!await consent.isChecked()&&await check.isDisabled())
    assert.ok(await later.isChecked())
    await noRequest()
    await later.uncheck()
    // Wall time can pass the dispatch minute while the page's timers sleep.
    await page.clock.setSystemTime(due.getTime()-65000)
    await field('recalculate').click()
    await place()
    await later.check()
    await queue(/Scheduled.*06:30.*UTC/)
    await page.clock.setSystemTime(due.getTime()+60000)
    await later.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
    assert.ok(await cancel.isHidden())
    assert.match(await field('forecastMessage').textContent(),/expired/)
    await noRequest()
    await later.uncheck()
    await page.clock.setSystemTime(due.getTime()-65000)
    await field('planTime').fill('06:59')
    await place()
    await consent.check()
    await later.check()
    assert.ok(!await consent.isChecked()&&await check.isDisabled())
    await consent.check()
    await later.uncheck()
    assert.ok(!await consent.isChecked()&&await check.isDisabled())
    await later.check()
    await queue(/Scheduled.*06:29.*UTC/)
    await field('weekCompare > summary').click()
    await field('pinWeek').click()
    assert.match(await field('weekDiffStatus').textContent(),/forecast.*Cancel.*Check weather here/)
    assert.ok(await cancel.isVisible()&&await field('clearWeek').isDisabled())
    await noRequest()
    await field('weekCompare > summary').click()
    await cancel.click()
    assert.ok(await cancel.isHidden())
    assert.match(await field('forecastMessage').textContent(),/Weather check cancelled/)
    await place()
    await queue(/Scheduled.*06:29.*UTC/)
    await field('planTime').fill('07:00')
    assert.ok(await cancel.isHidden())
    assert.doesNotMatch(await field('forecastMessage').textContent(),/Scheduled/)
    await page.clock.fastForward(5000) // Cross both retired requests' deadlines.
    await noRequest()
    await place()
    assert.deepEqual(await lead.locator('option').allTextContents(),['5','10','15','30','45','60','90'])
    assert.equal(await lead.inputValue(),'30')
    await consent.check()
    await lead.selectOption('15')
    assert.ok(!await consent.isChecked()&&await check.isDisabled())
    assert.match(await field('areaStatus').textContent(),/Check once on .*06:45.*UTC/)
    await noRequest()
    await queue(/Scheduled.*06:45.*UTC/)
    assert.ok(await lead.isDisabled())
    // A browser can restore a different selection without an input event.
    await lead.evaluate(el=>{el.value='30';document.dispatchEvent(new Event('visibilitychange'))})
    assert.ok(await cancel.isHidden()&&await lead.isEnabled())
    await noRequest()
    await place()
    await lead.selectOption('15')
    if(process.argv.includes('--capture-weather')){
      await field('areaPanel').screenshot({path:'docs/images/area-check.png',animations:'disabled'})
    }
    await queue(/Scheduled.*06:45.*UTC/)
    await page.clock.fastForward(16*60000-1)
    await noRequest()
    await lookup('scheduled',()=>page.clock.fastForward(1))
    assert.ok(await later.isChecked())
    assert.equal(await field('areaPanel iframe').count(),0)
  }finally{
    await page.clock.setFixedTime(original)
    await page.clock.resume()
  }
}

async function walkthrough(page,state,store,onReopen,downloads){
  const {configPath,readJson}=store
  const frame=page.frameLocator('iframe')
  const field=id=>frame.locator('#'+id)
  const save=page.getByRole('button',{name:'Save',exact:true})
  const capture=process.argv.includes('--capture-dashboard')
  let firstDay
  const close=()=>closeDialogs(page)
  async function open(linked=false){
    await page.getByRole('button',{name:'Plugin Actions'}).click()
    if(capture&&state.requests===0){
      await page.getByText('Plugin Config',{exact:true}).first().waitFor()
      await page.screenshot({path:'docs/images/plugin-actions.png',animations:'disabled',
        clip:{x:60,y:0,width:564,height:294}})
    }
    await page.getByText('Plugin Config',{exact:true}).first().click()
    await save.waitFor()
    await field('gg-range').waitFor({state:'visible'})
    assert.match(await field('gg-range').textContent(),/Bluetooth LE.*Linux Homebridge.*HOOBS.*direct range/)
    // The private plugin card can omit funding and author. Check the installed
    // editor itself, without opening a provider or disclosing the host address.
    await checkProject(field('gg-project').locator('a'))
    if(state.missing){
      await frame.getByText(/close without saving/i).waitFor()
      assert.ok(await frame.locator('#gg-fields[disabled]').isVisible() && await field('gg-name').isDisabled())
    }else if(linked){
      await frame.getByText('Saved timer ending 04:81',{exact:true}).waitFor()
      assert.ok(await field('gg-paste').isHidden())
      assert.ok(await field('gg-host-check').isHidden())
      assert.equal(await field('gg-result').inputValue(),'')
      assert.equal(await field('gg-enabled').isDisabled(),false)
      assert.equal(await field('gg-ack').isChecked(),false)
      assert.equal(await field('gg-long-ack').isChecked(),false)
    }else{
      await frame.getByText('Plan a draft or link a timer',{exact:true}).waitFor()
      await frame.locator('#gg-programs > summary').click()
      assert.equal(await field('gg-enabled').isChecked(),false)
      assert.ok(await field('gg-apply').isDisabled())
    }
    assert.ok(await save.isDisabled(),'Save must stay disabled until Apply')
  }
  const expected={platform:'GalconGarden',name:'Garden',enabled:false,enableControl:false,
    duration:60,maximumDuration:300}
  const check=async(mode)=>{
    const doc=await readJson(configPath)
    const [block]=doc.platforms
    if(mode){
      const draft=Draft.decode(block.programDraft,Plan,Date.now())
      assert.equal(draft.zone,'UTC')
      assert.equal(draft.mode,mode)
      assert.equal(draft.rain.enabled,false)
      if(mode==='weekly'){
        assert.equal(draft.minutes,10)
        assert.deepEqual(draft.plan,{days:[1,3,5],starts:['07:00',null,null,null]})
      }else{
        assert.equal(draft.minutes,72)
        assert.deepEqual(draft.plan,{first:firstDay,at:'07:00',every:4,unit:'days'})
      }
      expected.programDraft=block.programDraft
    }else delete expected.programDraft
    assert.deepEqual(doc,{bridge:store.bridge,accessories:[],platforms:[expected]})
    onReopen(block)
  }
  async function commit(mode){
    await field('gg-draftAction').selectOption(mode?'store':'clear')
    assert.ok(await save.isDisabled())
    await field('gg-apply').click()
    if(capture&&mode==='weekly'){
      await frame.getByText(/Draft change ready/).waitFor()
      await page.locator('ngb-modal-window').evaluate(el=>{el.scrollTop=el.scrollHeight})
      await page.screenshot({path:'docs/images/dashboard.png',animations:'disabled',
        clip:{x:175,y:402,width:800,height:558}})
    }
    await save.click()
    await page.getByText('Restart Required',{exact:true}).waitFor()
    await check(mode)
    await close()
  }
  await page.goto(origin+'/plugins')
  await open()
  await close() // Missing script. No Save, no changes.
  assert.deepEqual((await readJson(configPath)).platforms,[])
  assert.equal(state.requests,1)
  state.missing=false
  await open()
  assert.deepEqual(state.checks,[])
  // No name or discovery until the optional libraries and service are checked. A failed
  // attempt consumes this host result, even if the same editor stays open.
  const support=field('gg-check-bluez'), report=field('gg-host-report')
  for(const result of ['bindings-unavailable','bluez-absent','bluez-registered']){
    assert.ok(await field('gg-bluez-check').isHidden())
    state.nextCheck='selection-needed'
    await field('gg-check-host').click()
    await support.waitFor()
    assert.equal(state.nextCheck,undefined)
    assert.ok(await field('gg-identify').isHidden())
    assert.ok(await field('gg-link-timer').isHidden())
    state.nextCheck=result
    await support.click()
    await field('gg-bluez-check').waitFor({state:'hidden'})
    assert.equal(state.nextCheck,undefined)
    if(result!=='bluez-registered'){
      assert.match(await report.innerText(),result==='bluez-absent'?/not registered/:/Gio and GLib/)
      assert.ok(await field('gg-scanner-help').isVisible())
      assert.match(await report.innerText(),/Check this server/)
      assert.ok(await field('gg-identify').isHidden())
      assert.ok(await field('gg-link-timer').isHidden())
    }else{
      assert.ok(await field('gg-scanner-help').isHidden())
      assert.match(await report.innerText(),/BlueZ/)
      assert.match(await report.innerText(),/range/i)
      assert.ok(await field('gg-identifier').isVisible())
      assert.ok(await field('gg-link-timer').isDisabled())
    }
    assert.equal(await field('gg-identifier').inputValue(),'')
    assert.ok(await save.isDisabled() && await field('gg-apply').isDisabled())
    assert.deepEqual((await readJson(configPath)).platforms,[])
    assert.deepEqual(state.probes,[])
  }
  assert.deepEqual(state.checks,['/check-host','/check-bluez','/check-host','/check-bluez','/check-host','/check-bluez'])
  state.nextCheck='check-discovery'
  await field('gg-check-host').click()
  await field('gg-host-report').filter({hasText:/passed the local check.*range/i}).waitFor()
  assert.equal(state.nextCheck,undefined)
  assert.equal(state.checks.length,7)
  assert.ok(await field('gg-bluez-check').isHidden())
  assert.ok(await save.isDisabled() && await field('gg-apply').isDisabled())
  assert.equal(await field('gg-result').inputValue(),'')
  assert.equal(await field('gg-enabled').isChecked(),false)
  assert.deepEqual((await readJson(configPath)).platforms,[])
  await field('planZone').selectOption('UTC')
  await field('planMinutes').selectOption('10')
  await field('rainOpt').check()
  await frame.locator('#forecastHelp > summary').click()
  const prior=JSON.stringify(state)
  assert.deepEqual(downloads,[])
  const [file]=await Promise.all([page.waitForEvent('download',{timeout:8000}),field('getRainCheck').click()])
  try{
    assert.equal(file.suggestedFilename(),'Galcon-Rain-Check.html')
    assert.ok(file.url().startsWith('blob:'))
    assert.deepEqual(await fs.readFile(await file.path()),await fs.readFile(join(__dirname,'../demo/Galcon-Rain-Check.html')))
    assert.equal(JSON.stringify(state),prior)
    assert.deepEqual((await readJson(configPath)).platforms,[])
    assert.ok(await save.isDisabled() && await field('gg-apply').isDisabled())
    assert.equal(page.context().pages().length,1)
  }finally{await file.delete()}
  state.mark('rain consent')
  await checkArea({page,field,save,state,configPath})
  await field('rainOpt').uncheck()
  state.mark('stored drafts')
  await commit('weekly')
  await open()
  assert.equal(await field('planMinutes').inputValue(),'10')
  await field('cyclicMode').click()
  await field('unit').selectOption('days')
  await field('interval').fill('4')
  await field('cycleDuration').fill('01:12')
  const today=await field('anchor').inputValue()
  await field('startIn').selectOption('2')
  firstDay=await field('anchor').inputValue()
  assert.equal(Date.parse(firstDay)-Date.parse(today),2*86400000)
  await commit('cyclic')
  await open()
  assert.equal(await field('cyclicMode').getAttribute('aria-pressed'),'true')
  assert.equal(await field('interval').inputValue(),'4')
  assert.equal(await field('unit').inputValue(),'days')
  assert.equal(await field('cycleDuration').inputValue(),'01:12')
  assert.equal(await field('anchor').inputValue(),firstDay)
  assert.equal(await field('cycleTime').inputValue(),'07:00')
  await commit(null)
  await open()
  assert.match(await field('gg-draftInfo').textContent(),/No draft is stored/)
  await close()
  assert.equal(state.requests,5)
  assert.equal(state.saves,3)
  assert.equal((await fs.readdir(store.folder)).length,4)
  state.mark('timer link')
  return linkedVisits({field,open,close,save,store,state})
}

async function linkedVisits({field,open,close,save,store,state}){
  // Keep these separate from the disabled blocks in packed.cjs. The source
  // here is the record read from the UI's file after Save, never the form.
  const steps={}
  const {direct,bluez}=state.samples
  const link=JSON.parse(direct)
  assert.equal(link.addressType,'random')
  assert.equal(JSON.parse(bluez).addressType,'public')
  const apply=field('gg-apply')
  const control=field('gg-control'),enabled=field('gg-enabled')
  const mode=field('gg-access-mode'),warning=field('gg-access-warning')
  const page=save.page()
  let draft
  async function checkResponse(reply,expected){
    const count=state.idleRequests
    state.idleReply=reply
    await field('gg-time-idle').click()
    await field('gg-idle-report').filter({hasText:expected}).waitFor()
    assert.equal(state.idleRequests,count+1)
    assert.equal(state.idleReply,undefined)
    assert.ok(await save.isDisabled() && !await control.isChecked() && await enabled.isChecked())
    assert.equal(await mode.textContent(),'Status only')
  }
  async function commit(step,settings) {
    assert.ok(await save.isDisabled())
    await apply.click()
    await save.click()
    await page.getByText('Restart Required',{exact:true}).waitFor()
    const doc=await store.readJson(store.configPath)
    if(step==='first'){
      draft=doc.platforms[0].programDraft
      const parsed=Draft.decode(draft,Plan,Date.now())
      assert.equal(parsed.mode,'weekly')
      assert.equal(parsed.minutes,10)
      assert.equal(parsed.rain.enabled,false)
    }
    const expected={...link,...settings,programDraft:draft}
    assert.deepEqual(doc,{bridge:store.bridge,accessories:[],platforms:[expected]})
    steps[step]=doc.platforms[0]
    await close()
  }
  await open()
  // Restored text from another timer cannot become the link. An explicit
  // paste must not inherit either hidden duration from an earlier visit.
  await field('gg-result').evaluate((el,value)=>{el.value=value},bluez)
  await field('gg-draftAction').selectOption('store')
  assert.ok(await apply.isDisabled() && await save.isDisabled())
  assert.equal(await enabled.isChecked(),false)
  assert.match(await field('gg-status-first').textContent(),/Paste.*again/)
  await field('gg-draftAction').selectOption('keep')
  await field('gg-result').fill(bluez)
  assert.match(await field('gg-status-first').textContent(),/New timer ending D2:D2 .*Status only/)
  assert.ok(!await apply.isDisabled() && await save.isDisabled() && await control.isHidden())
  await field('gg-result').fill(JSON.stringify({...link,enableControl:true}))
  assert.doesNotMatch(await field('gg-status-first').textContent(),/D2:D2/)
  assert.ok(await apply.isDisabled())
  assert.ok(await field('gg-access').isHidden())
  assert.equal(await enabled.isChecked(),false)
  await field('gg-cap').evaluate(el=>{el.value='10800'})
  await field('gg-length').evaluate(el=>{el.value='10800'})
  assert.equal(await field('gg-cap').inputValue(),'10800')
  assert.equal(await field('gg-length').inputValue(),'10800')
  await field('gg-result').fill(direct)
  assert.match(await field('gg-status-first').textContent(),/New timer ending 04:81 .*Status only/)
  assert.ok(await field('gg-placement').isHidden())
  assert.ok(await enabled.isChecked() && await enabled.isDisabled())
  assert.ok(await mode.isVisible())
  assert.equal(await mode.textContent(),'Status only')
  assert.ok(await warning.isHidden())
  assert.ok(await control.isHidden())
  // Exercise the installed editor and this host's real Save flow. Substitute
  // only the discovery and confirmation replies with private test data.
  await field('gg-result').fill('')
  state.nextCheck='check-discovery'
  await field('gg-check-host').click()
  await field('gg-identifier').waitFor()
  assert.equal(state.nextCheck,undefined)
  assert.deepEqual(state.checks,['/check-host','/check-bluez','/check-host','/check-bluez','/check-host','/check-bluez','/check-host','/check-host'])
  assert.ok(await field('gg-bluez-check').isHidden())
  const timerName='GL7001A--'+'C'.repeat(7),linkId='6e'.repeat(16)
  await field('gg-identifier').fill(timerName)
  state.nextLink={path:'/link-timer',body:{name:timerName,confirm:'link-timer'},
    data:{state:'verified',config:link,elapsedMs:9400,linkId}}
  await field('gg-link-timer').click()
  await field('gg-link-note').filter({hasText:/Idle verified.*slow reply/}).waitFor()
  assert.equal(state.nextLink,undefined)
  assert.ok(await save.isDisabled() && await control.isHidden())
  assert.ok(await field('gg-result').isHidden() && await field('gg-identifier').isHidden())
  for(const key of ['gg-result','gg-identifier'])assert.equal(await field(key).inputValue(),'')
  assert.match(await field('gg-status-first').textContent(),/New timer ending 04:81 .*Status only/)
  state.nextLink={path:'/confirm-link',body:{linkId},data:{state:'current',config:link}}
  await field('planZone').selectOption('UTC')
  await field('planMinutes').selectOption('10')
  await field('gg-draftAction').selectOption('store')
  await commit('first',{})
  assert.equal(state.nextLink,undefined)

  await open(true)
  assert.ok(await enabled.isChecked() && !await control.isChecked())
  // Simulate restored checkboxes without input. The host must not receive
  // a change while the reviewed access still says "Status only".
  await control.evaluate(el=>{
    el.checked=true
    el.ownerDocument.querySelector('#gg-ack').checked=true
  })
  assert.equal(await mode.textContent(),'Status only')
  await apply.click()
  await field('gg-message').filter({hasText:/Nothing was staged/}).waitFor()
  assert.ok(await save.isDisabled() && !await control.isChecked())
  assert.ok(!await field('gg-ack').isChecked())
  await control.check()
  assert.ok(await field('gg-placement').isHidden())
  assert.ok(await apply.isDisabled())
  await field('gg-ack').check()
  await field('gg-cap').selectOption('10800')
  await field('gg-length').selectOption('180')
  assert.equal(await mode.textContent(),'Manual watering allowed')
  assert.match(await field('gg-access-detail').textContent(),/3 min.*3 h/)
  assert.ok(await apply.isDisabled() && await save.isDisabled())
  assert.ok(!await field('gg-ack').isChecked())
  await field('gg-long-ack').check()
  assert.ok(await apply.isDisabled())
  await field('gg-ack').check()
  const limits={maximumDuration:10800,duration:180}
  await commit('restart',{...limits,enableControl:true})

  // Use a Friday before the stored sample start with both clocks moving.
  state.mark('forecast comparison')
  const day=await page.evaluate(()=>Date.now())
  const received=Date.UTC(2027,0,1,6,10)
  await page.clock.setSystemTime(received)
  await open(true)
  assert.ok(await enabled.isChecked() && await control.isChecked())
  assert.ok(await field('gg-schedule-edits').isHidden() && await field('gg-schedule-edits').isDisabled())
  assert.equal(await field('gg-cap').inputValue(),'10800')
  assert.equal(await field('gg-length').inputValue(),'180')
  assert.ok(await apply.isDisabled())
  const manualConfig=await fs.readFile(store.configPath)
  state.weeklyBinding={address:steps.restart.address,addressType:steps.restart.addressType}
  state.reader=state.openReader(store.configPath)
  // Compare a forecast file to the real settings reader's synthetic
  // Weekly reply. This visit must never reconfigure the enabled valve.
  if(!await field('gg-programs').evaluate(el=>el.open))await field('gg-programs > summary').click()
  await field('planZone').selectOption('UTC')
  await field('planMinutes').selectOption('24')
  await field('enable0').uncheck()
  await field('enable3').check()
  await field('time4').fill('06:37')
  await field('rainOpt').check()
  const time=Array.from({length:48},(_,i)=>Date.UTC(2027,0,1,i)/1000)
  const sample={version:1,received,time,rain:time.map((_,i)=>i===8?2.6:0),
    showers:time.map(()=>0),precipitation_probability:time.map(()=>75)}
  await field('forecastFile').setInputFiles({name:'sample.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(sample))})
  await field('occurrences').filter({hasText:/2.6 mm counted/}).waitFor()
  const lookups=state.lookups
  await field('gg-stored > summary').click()
  assert.match(await field('gg-stored-help').textContent(),/Manual watering stays enabled/)
  assert.deepEqual(state.probes,[])
  await field('gg-read-program').click()
  await field('gg-stored-kind').filter({hasText:'Weekly pattern'}).waitFor()
  assert.equal(await field('gg-stored-time').textContent(),'06:37')
  assert.match(await field('gg-stored-when').innerText(),/Estimated.*2027-01-01 06:37.*UTC/)
  assert.match(await field('gg-stored-rain-result').innerText(),/Threshold met.*2.6 mm/)
  // Friday 06:37 for 24 minutes. Only the forecast for Friday was checked.
  // The following Monday is outside the forecast and outside the preview.
  const conditional=await field('gg-stored-rain-result').innerText()
  assert.match(conditional,/2027-01-01 07:02[\s\S]*2027-01-04 06:37/)
  assert.match(conditional,/preview only · separate example/i)
  assert.equal(await field('gg-stored').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
  assert.ok(await apply.isDisabled() && await save.isDisabled() && await control.isChecked())
  assert.deepEqual(await fs.readFile(store.configPath),manualConfig)
  assert.equal(state.lookups,lookups)
  if(process.argv.includes('--capture-program-rain')){
    await field('gg-stored').screenshot({path:'docs/images/program-rain.png',animations:'disabled'})
  }
  // A day count cannot prove the hypothetical end, even when the weekly
  // forecast was already on screen. No extra lookup or timer read is needed.
  const priorPause=await field('pauseHours').inputValue()
  await field('pauseCheck > summary').click()
  await field('pauseHours').selectOption('days')
  const unknown=await field('gg-stored-rain-result').innerText()
  assert.match(unknown,/Threshold met.*2.6 mm/)
  assert.match(unknown,/Suspension end unknown.*Galcon BT/)
  assert.doesNotMatch(unknown,/07:02|2027-01-04|one start covered|paused until/i)
  assert.match(await field('gg-stored-when').innerText(),/2027-01-01 06:37.*UTC/)
  assert.equal(await field('pauseSummary').textContent(),'Suspension end unknown')
  await field('pauseHours').selectOption(priorPause)
  assert.equal(await field('gg-stored-rain-result').innerText(),conditional)
  await field('pauseCheck > summary').click()
  assert.deepEqual(state.probes,['program-status'])
  assert.equal(state.lookups,lookups)
  assert.ok(await control.isChecked()&&await save.isDisabled()&&await apply.isDisabled())
  assert.deepEqual(await fs.readFile(store.configPath),manualConfig)
  await field('day1').click()
  assert.ok(await field('gg-stored-rain').isHidden())
  assert.ok(await field('programDifference').isVisible())
  assert.equal(state.lookups,lookups)
  async function noTimerPermission(){
    assert.ok(await save.isDisabled())
    assert.ok(await field('gg-change-review').evaluate(el=>el.hidden))
    assert.ok(!await field('gg-change-agree').isChecked())
    for(const part of ['before','after','zone','time'])assert.equal(await field('gg-change-'+part).textContent(),'')
    const timerSave=field('gg-change-save')
    assert.ok(await timerSave.isDisabled()&&await timerSave.isHidden())
  }
  async function rejectMalformedOpening(){
    // Apply edits Homebridge configuration. Only the separate Save to
    // timer can accept a reviewed change, even when Apply is available.
    const applied=await apply.isDisabled(),prior=await fs.readFile(store.configPath)
    await noTimerPermission()
    state.refuseProgram='malformed'
    await field('gg-read-program').click()
    await field('gg-stored-note').filter({hasText:/Could not confirm a supported pattern/}).waitFor()
    assert.doesNotMatch(await field('gg-stored-note').textContent(),/No status request|Bluetooth connection/)
    assert.ok(await field('gg-stored-card').isHidden() && await field('gg-copy-draft').isHidden())
    assert.ok(await field('forecastSource').evaluate(el=>el.hidden))
    assert.equal(await apply.isDisabled(),applied)
    assert.deepEqual(await fs.readFile(store.configPath),prior)
    await noTimerPermission()
  }
  // Private preview.6 includes both editors. In Manual, neither may
  // be visible or operable by focus, a DOM click or a synthetic event.
  assert.equal(await field('gg-learn').getAttribute('data-schedule-editor'),'1')
  for(const part of ['gg-learn','gg-change']){
    const section=field(part)
    assert.equal(await section.count(),1)
    assert.ok(await section.isHidden())
    assert.ok(await section.evaluate(el=>el.hidden&&!el.open))
  }
  for(const part of ['gg-learn-list','gg-learn-action','gg-change-check','gg-duration-check',
    'gg-repeat-check','gg-change-save']){
    const button=field(part)
    assert.ok(await button.isHidden()&&await button.isDisabled(),part)
    assert.ok(await button.evaluate(el=>{
      if(el.onclick!==null)return false
      el.focus()
      if(el.ownerDocument.activeElement===el)return false
      el.click()
      el.dispatchEvent(new MouseEvent('click',{bubbles:true}))
      return el.disabled&&el.onclick===null
    }),part)
  }
  assert.deepEqual(state.probes,['program-status'])
  // A missed opening cannot leave a stale snapshot or change Manual access.
  state.refuseProgram='no-link'
  await field('gg-read-program').click()
  await field('gg-stored-note').filter({hasText:/could not confirm a Bluetooth connection to the timer in time\. No status request was sent.*Galcon BT/}).waitFor()
  await rejectMalformedOpening()
  assert.ok(await control.isChecked() && await apply.isDisabled() && await save.isDisabled())
  assert.ok(await field('gg-stored-card').isHidden() && await field('gg-stored-rain').isHidden())
  assert.equal(state.lookups,lookups)
  assert.deepEqual(await fs.readFile(store.configPath),manualConfig)
  // A read is a separate deliberate click and leaves Stop access intact.
  await field('gg-snapshot > summary').click()
  await field('gg-read-countdown').evaluate(button=>button.click())
  assert.deepEqual(state.probes,Array(3).fill('program-status'))
  await field('gg-read-countdown').click()
  await field('gg-countdown-value').filter({hasText:'1 min 35 s'}).waitFor()
  assert.match(await field('gg-countdown-note').textContent(),/manual run/)
  assert.equal(state.snapshotRequests,0)
  await field('gg-snapshot > summary').click()
  await field('gg-countdown-report').waitFor({state:'hidden'})
  await field('gg-snapshot > summary').click()
  assert.equal(await field('gg-countdown-value').textContent(),'')
  assert.ok(await field('gg-countdown-report').isHidden())
  for(const part of ['gg-stored-copy','gg-placement'])
    assert.ok(await field(part).isHidden(),part)
  assert.ok(await control.isChecked() && await apply.isDisabled() && await save.isDisabled())
  assert.deepEqual(await fs.readFile(store.configPath),manualConfig)
  assert.deepEqual(state.probes,['program-status','program-status','program-status','countdown'])
  state.reader.close()
  state.weeklyBinding=undefined
  state.probes=[]
  await control.uncheck()
  assert.ok(await field('gg-stored').isHidden())
  assert.ok(await enabled.isChecked())
  assert.equal(await mode.textContent(),'Status only')
  assert.ok(await warning.isVisible())
  assert.match(await warning.textContent(),/does not stop/)
  // The forecast comparison changed preview fields only. Require an
  // explicit discard before the independent manual access change.
  await apply.click()
  await field('gg-message').filter({hasText:/Your draft has changed.*Nothing was applied/}).waitFor()
  assert.ok(await save.isDisabled())
  assert.deepEqual(await fs.readFile(store.configPath),manualConfig)
  await field('gg-draftAction').selectOption('discard')
  // A blank select in the hidden panel must not prevent revocation.
  await field('gg-cap').evaluate(el=>{el.selectedIndex=-1})
  assert.equal(await field('gg-cap').inputValue(),'')
  await commit('readonly',limits)
  await page.clock.setFixedTime(day)

  await open(true)
  assert.ok(await enabled.isChecked() && !await control.isChecked())
  // Keep the failed checks in their own status-only visit. The exact
  // response is the only one that can rule out a timer status request.
  const prior=await fs.readFile(store.configPath)
  state.weeklyBinding={address:steps.readonly.address,addressType:steps.readonly.addressType}
  await field('gg-placement > summary').click()
  assert.equal(state.idleRequests,0)
  await checkResponse('service-error',/Idle unconfirmed.*settings service.*dashboard.*Garden bridge/i)
  const report=field('gg-idle-report')
  assert.doesNotMatch(await report.textContent(),/service-error|No status request|could not connect/)
  if(process.argv.includes('--capture-response')){
    const samples=process.env.GARDEN_SAMPLES
    assert(samples)
    await fs.writeFile(join(samples,'timer-response.png'),
      await field('gg-placement').screenshot({animations:'disabled'}),{flag:'wx',mode:0o600})
  }
  await checkResponse({state:'no-link'},/Idle unconfirmed.*No status request was sent.*direct Bluetooth range.*another app/i)
  await checkResponse({state:'no-link',elapsedMs:9400},/Idle unconfirmed\. Check the timer and the Bluetooth connection separately\./)
  assert.doesNotMatch(await field('gg-idle-report').textContent(),/status request|9400|reported idle/i)
  // A malformed reply blocks advice until this modal closes. Keep it
  // separate from the later same-visit recovery on a valid no-link reply.
  state.reader=state.openReader(store.configPath)
  await field('gg-stored > summary').click()
  await rejectMalformedOpening()
  assert.deepEqual(state.probes,['program-status'])
  state.reader.close()
  state.probes=[]
  assert.deepEqual(await fs.readFile(store.configPath),prior)
  state.weeklyBinding=undefined
  await enabled.uncheck()
  assert.equal(await field('gg-idle-report').textContent(),'')
  assert.ok(await control.isDisabled())
  assert.equal(await mode.textContent(),'Bluetooth status off')
  assert.ok(await warning.isHidden())
  await commit('revoked',{...limits,enabled:false})

  await open(true)
  assert.equal(await enabled.isChecked(),false)
  await enabled.check()
  assert.ok(await control.isHidden() && await control.isDisabled())
  assert.equal(await mode.textContent(),'Status only')
  await commit('resumed',limits)

  // Pin this visit before opening the editor. The sample week starts
  // on Monday and both upcoming starts fall inside a 72-hour preview.
  await page.clock.setFixedTime(Date.UTC(2027,0,4))
  await open(true)
  assert.ok(await enabled.isChecked() && !await control.isChecked())
  assert.match(await field('gg-draftInfo').textContent(),/stored preview is open/)
  const before=await fs.readFile(store.configPath)
  // A separate file lets us change the saved timer while the unmodified
  // host still serves its original modal. Use the installed reader.
  state.mark('timer reads')
  await fs.writeFile(state.reviewFile,before,{flag:'wx',mode:0o600})
  state.reader=state.openReader()
  const {address,addressType}=steps.resumed
  await field('gg-placement > summary').click()
  assert.equal(state.idleRequests,3)
  state.weeklyBinding={address,addressType}
  await checkResponse({state:'idle',elapsedMs:9400},/reported idle.*9400 ms.*closer/i)
  assert.equal(state.idleRequests,4)
  await field('gg-placement').evaluate(el=>{el.open=false;el.open=true})
  assert.equal(await field('gg-idle-report').textContent(),'')
  assert.deepEqual(await fs.readFile(store.configPath),before)
  await field('gg-placement > summary').click()
  await field('gg-snapshot > summary').click()
  assert.equal(state.snapshotRequests,0)
  await field('gg-read-countdown').click()
  await field('gg-countdown-value').filter({hasText:'5 min 47 s'}).waitFor()
  assert.match(await field('gg-countdown-note').textContent(),/unconfirmed/i)
  assert.equal(state.snapshotRequests,1)
  if(process.argv.includes('--capture-countdown')){
    await field('gg-snapshot').screenshot({path:'docs/images/time-left.png',animations:'disabled'})
  }
  assert.ok(await save.isDisabled() && !await control.isChecked())
  assert.deepEqual(await fs.readFile(store.configPath),before)
  await field('gg-snapshot > summary').click()
  await field('gg-stored > summary').click()
  assert.deepEqual(state.probes,[])
  await field('gg-read-program').click()
  await field('gg-stored-kind').filter({hasText:'Weekly pattern'}).waitFor()
  assert.equal(await field('gg-stored-days').textContent(),'Mon, Wed, Fri')
  assert.equal(await field('gg-stored-time').textContent(),'06:37')
  assert.equal(await field('gg-stored-length').textContent(),'24 min')
  assert.ok(await field('gg-stored-delay-row').isHidden() && await save.isDisabled())
  await field('gg-review-copy').click()
  assert.equal(await field('gg-copy-heading').textContent(),'Weekly · 24 min · UTC')
  // A failed recheck must retire the open review and the previous comparison.
  assert.ok(await field('gg-copy-draft').isVisible())
  const lookupsBeforeRefusal=state.lookups
  state.refuseProgram='check-rain'
  await field('gg-read-program').click()
  await field('gg-stored-note').filter({hasText:/^Could not confirm idle\. Open Check Rain off below or check Status and Rain off in Galcon BT\.$/}).waitFor()
  assert.ok(await field('gg-rain-check').isVisible())
  // Following the warning focuses the separate check without requesting it.
  await field('gg-show-rain').click()
  assert.ok(await field('gg-rain-read').evaluate(b=>b===document.activeElement))
  assert.deepEqual(state.probes,['program-status','program-status'])
  await field('gg-rain-check > summary').click()
  assert.match(await field('differenceText').textContent(),/Rain off.*Next irrigation/)
  for(const id of ['gg-stored-card','gg-stored-copy','gg-copy-draft'])assert.ok(await field(id).isHidden(),id)
  for(const id of ['gg-stored-time','gg-copy-heading','gg-copy-calendar'])assert.equal(await field(id).textContent(),'',id)
  assert.deepEqual(state.probes,['program-status','program-status'])
  state.refuseProgram='no-link'
  await field('gg-read-program').click()
  await field('gg-stored-note').filter({hasText:/could not confirm a Bluetooth connection to the timer in time\. No status request was sent.*Galcon BT/}).waitFor()
  assert.match(await field('differenceText').textContent(),/Rain off.*Next irrigation/)
  assert.deepEqual(state.probes,Array(3).fill('program-status'))
  await noTimerPermission()
  assert.ok(await field('gg-stored-card').isHidden() && await field('gg-copy-draft').isHidden())
  assert.equal(await field('planMinutes').inputValue(),'10')
  assert.ok(!await control.isChecked() && await save.isDisabled())
  assert.deepEqual(await fs.readFile(store.configPath),before)
  await field('gg-read-program').click()
  await field('gg-stored-kind').filter({hasText:'Weekly pattern'}).waitFor()
  assert.equal(await field('gg-stored-note').textContent(),'')
  assert.doesNotMatch(await field('differenceText').textContent(),/Rain off/)
  assert.equal(state.lookups,lookupsBeforeRefusal)
  await field('gg-review-copy').click()
  assert.equal(await field('gg-copy-heading').textContent(),'Weekly · 24 min · UTC')
  await field('gg-copy-cancel').click()
  assert.ok(await field('gg-copy-draft').isHidden() && await save.isDisabled())
  assert.deepEqual(await fs.readFile(store.configPath),before)
  await field('gg-stored > summary').click()
  await field('gg-programs > summary').click()
  await field('weekImport > summary').click()
  const read=field('readWeekly'),review=field('estimateReview'),message=field('estimateMessage')
  assert.equal((await read.textContent()).trim(),'Read Weekly from timer')
  assert.equal(await field('planZone').inputValue(),'UTC')
  assert.equal(await field('planMinutes').inputValue(),'10')
  assert.equal(state.weeklyRequests,0)
  await Promise.all([
    page.waitForResponse(res=>res.url().startsWith(origin+'/socket.io/') &&
      res.request().method()==='POST' && res.request().postData()?.includes(uiRequest)),
    read.click()
  ])
  await message.filter({hasText:/reading Weekly/i}).waitFor()
  assert.ok(await review.isHidden() && await read.isDisabled())
  assert.ok(await apply.isDisabled() && await save.isDisabled())
  state.replyWeekly()
  await review.waitFor()
  assert.match(await message.textContent(),/Estimate from the timer/)
  assert.equal(await field('estimateWhen').textContent(),'Start 4 at 06:37 · UTC')
  assert.equal(await field('estimateDays').textContent(),'Mon, Wed, Fri · 24 min per start')
  assert.equal(await field('planMinutes').inputValue(),'10')
  assert.ok(!await field('confirmEstimate').isChecked() && await field('useEstimate').isDisabled())
  await field('confirmEstimate').check()
  await field('useEstimate').click()
  await message.filter({hasText:/No settings saved/}).waitFor()
  assert.equal(state.confirmations,1)
  assert.match(await message.textContent(),/No settings saved/)
  assert.equal(await field('planMinutes').inputValue(),'24')
  assert.ok(await field('enable3').isChecked())
  assert.equal(await field('time4').inputValue(),'06:37')
  assert.ok(await save.isDisabled())
  // A day count or date gives no release time. Drop the prior estimate while
  // keeping the confirmed, unsaved Weekly draft and its calendar.
  const preview=()=>field('gg-planner').evaluate(el=>el.gardenPlanner.encode())
  const weekly=await preview()
  assert.deepEqual(JSON.parse(weekly).plan,{days:[1,3,5],starts:[null,null,null,'06:37']})
  assert.ok(!await field('rainOpt').isChecked())
  await field('pauseCheck > summary').click()
  await field('pauseHours').selectOption('72')
  assert.equal(await field('pauseSummary').textContent(),'2 starts · 48 min')
  assert.equal(await field('pauseDays > div').count(),2)
  assert.ok(await field('pauseFirst').isVisible())
  state.mark('draft calendar')
  await field('pauseHours').selectOption({label:'Days or date · no time'})
  assert.equal(await field('pauseSummary').textContent(),'Suspension end unknown')
  assert.match(await field('pauseNote').innerText(),/day count.*Until.*without a time/)
  assert.match(await field('pauseHelp').innerText(),/Cancel Rain Off.*check Status again/)
  assert.ok(await field('pauseNext').isVisible())
  assert.ok(await field('pauseCalendar').isVisible())
  assert.match(await field('pauseCalendar').textContent(),/Today.*2027-01-04.*1 start.*06:37.*Tomorrow.*2027-01-05.*No draft starts/)
  assert.equal(await field('pauseNext').textContent(),
    'Next draft start · 2027-01-04 at 06:37 · Following draft start · 2027-01-06 at 06:37 · UTC')
  for(const id of ['pauseWindow','pauseDays','pauseTiming','pauseWhen','pauseRain','pauseOffer'])
    assert.equal(await field(id).textContent(),'',id)
  assert.ok(await field('pauseCompare').isHidden() && await field('pauseExact').isHidden())
  assert.equal(await preview(),weekly)
  assert.equal(await field('gg-draftAction').inputValue(),'keep')
  assert.ok(!await field('rainOpt').isChecked() && await save.isDisabled())
  assert.deepEqual(await fs.readFile(store.configPath),before)
  await field('pauseHours').selectOption('24')
  assert.ok(await field('pauseCalendar').isHidden())
  assert.equal(await field('pauseCalendar').textContent(),'')
  state.mark('timer reads')
  await field('pauseCheck > summary').click()
  await field('weekCompare > summary').click()
  await field('pinWeek').click()
  await field('planMinutes').selectOption('23')
  await field('prepareWeek').click()
  assert.ok(await field('weekProposal').isVisible() && await field('weeklyMatch').isHidden())
  await field('refreshWeeklyOption > summary').click()
  assert.deepEqual(state.refreshes,[])
  await field('refreshWeekly').click()
  await field('estimateWhen').filter({hasText:/Start 3 at 08:45/}).waitFor()
  assert.equal(await field('estimateDays').textContent(),'Tue, Thu · 15 min per start')
  assert.equal(await field('planMinutes').inputValue(),'23')
  assert.match(await field('weeklyMatch').textContent(),/^Matches neither plan · Timer estimate/)
  assert.ok(await field('programDifference').isVisible())
  assert.ok(await field('useEstimate').isDisabled() && await save.isDisabled())
  // A different private read compares only days. It must never apply or
  // import them and must not share the earlier Weekly review.
  state.mark('Cyclic interval')
  await field('cyclicMode').click()
  assert.ok(await field('weeklyMatch').isHidden())
  await field('cycleRead > summary').click()
  const dayRead=field('readCycleDays'), confirmDays=field('confirmCycleDays')
  assert.equal(state.intervalRequests,0)
  assert.equal(await field('interval').inputValue(),'3')
  assert.ok(await dayRead.isDisabled() && !await confirmDays.isChecked())
  await confirmDays.check()
  await Promise.all([
    page.waitForResponse(res=>res.url().startsWith(origin+'/socket.io/') &&
      res.request().method()==='POST' && res.request().postData()?.includes(uiRequest)),
    dayRead.click()
  ])
  await field('cycleReadMessage').filter({hasText:/Checking the day interval/}).waitFor()
  assert.ok(await dayRead.isDisabled() && await apply.isDisabled() && await save.isDisabled())
  state.replyDays()
  await field('cycleReadResult').waitFor()
  assert.equal(await field('cycleReadTitle').textContent(),'Day counts differ')
  assert.equal(await field('cycleReadValue').textContent(),'Timer estimate 4 days · Draft 3 days')
  assert.equal(await field('interval').inputValue(),'3')
  assert.ok(await dayRead.isDisabled() && !await confirmDays.isChecked() && await save.isDisabled())
  await field('programDifference').waitFor()
  assert.match(await field('differenceText').textContent(),/Timer estimate 4 days · Draft 3 days/)
  await field('rainOpt').check()
  assert.match(await field('occurrences').textContent(),/Review/)
  assert.doesNotMatch(await field('occurrences').textContent(),/Threshold met/)
  await field('pauseCheck > summary').click()
  await field('pauseNote').filter({hasText:/Recheck the estimate/}).waitFor()
  assert.equal(await field('pauseRain').textContent(),'')
  await field('discardCheck').click()
  assert.ok(await field('programDifference').isHidden() && await save.isDisabled())
  await field('refreshCycleDaysOption > summary').click()
  assert.ok(await field('refreshCycleDays').isDisabled())
  await confirmDays.check()
  await field('refreshCycleDays').click()
  await field('cycleReadTable').filter({hasText:/Timer estimate.*6 days.*3 days.*06:00.*00:15/}).waitFor()
  assert.ok(await field('programDifference').isVisible())
  assert.ok(await field('refreshCycleDays').isDisabled() && !await confirmDays.isChecked())
  assert.deepEqual(state.refreshes,['/weekly-status','/cycle-days-status'])
  assert.ok(await save.isDisabled())
  await field('unit').selectOption('hours')
  assert.ok(await field('cycleReadResult').isHidden() && await confirmDays.isDisabled())
  // Copy the Cyclic reading without another visit to the timer. The
  // saved Weekly draft must survive a Cyclic preview in the same modal.
  await field('gg-stored > summary').click()
  await field('gg-read-program').click()
  await field('gg-stored-kind').filter({hasText:'Cyclic days pattern'}).waitFor()
  const tomorrow=await page.evaluate(()=>new Date(Date.now()+86400000).toISOString().slice(0,10))
  await field('gg-review-copy').click()
  assert.ok((await field('gg-copy-calendar').textContent()).includes(tomorrow))
  await field('gg-copy-draft').click()
  await field('gg-copy-result').filter({hasText:'No changes saved'}).waitFor()
  assert.equal(await field('unit').inputValue(),'days')
  assert.equal(await field('interval').inputValue(),'4')
  assert.equal(await field('anchor').inputValue(),tomorrow)
  assert.equal(await field('cycleTime').inputValue(),'08:00')
  assert.equal(await field('cycleDuration').inputValue(),'00:13')
  assert.equal(await field('gg-draftAction').inputValue(),'keep')
  assert.ok(!await field('rainOpt').isChecked() && await save.isDisabled())
  assert.deepEqual(await fs.readFile(store.configPath),before)
  // Do this last. Rejection also suspends rain advice for the stale modal.
  state.mark('Weekly return')
  await field('weeklyMode').click()
  if(!await read.isVisible())await field('weekImport > summary').click()
  await field('planMinutes').selectOption('23')
  await read.click()
  await review.waitFor()
  const changed=JSON.parse(before)
  changed.platforms.find(block=>block.address===address).enabled=false
  await fs.writeFile(state.reviewFile,JSON.stringify(changed))
  await field('confirmEstimate').check()
  await field('useEstimate').click()
  await message.filter({hasText:/Close without saving/}).waitFor()
  assert.equal(state.confirmations,2)
  assert.equal(await field('planMinutes').inputValue(),'23')
  assert.ok(await review.isHidden() && await apply.isDisabled() && await save.isDisabled())
  assert.deepEqual(state.probes,['program-status','program-status','program-status','program-status',
    'weekly','weekly-status','program-status','weekly'])
  await field('planMinutes').selectOption('22')
  assert.ok(await apply.isDisabled() && await save.isDisabled())
  await close()
  await page.clock.setFixedTime(day)
  assert.deepEqual(await fs.readFile(store.configPath),before)
  assert.equal(state.weeklyRequests,2)
  assert.equal(state.intervalRequests,1)
  assert.equal(state.requests,11)
  assert.equal(state.saves,8)
  assert.equal((await fs.readdir(store.folder)).length,9)
  state.mark('schedule permissions')
  state.permission=await checkSchedulePermission({field,open,close,save,store,state,block:steps.resumed})
  assert.equal(state.requests,15)
  assert.equal(state.saves,11)
  assert.equal((await fs.readdir(store.folder)).length,12)
  return steps
}

// Exercise the installed editor against UI X's real settings merge and backup
// code. Keep these settings out of the earlier manual-control boot sequence.
async function checkSchedulePermission({field,open,close,save,store,state,block}){
  const edit=field('gg-schedule-edits'),keep=field('gg-schedule-ack')
  const apply=field('gg-apply'),name=field('gg-name'),page=save.page()
  const calls=state.pluginRequests, initial=state.saves
  const panel=field('gg-rights')
  async function permissions(before,after){
    assert.ok(await panel.isVisible())
    for(const [id,was,next] of [
      ['status','On','On'],['control','Off','Off'],
      ['edits',before?'On':'Off',after?'On':'Off']
    ]){
      assert.equal(await field('gg-was-'+id).textContent(),was)
      const proposed=field('gg-next-'+id)
      assert.equal(await proposed.textContent(),next)
      assert.equal(await proposed.getAttribute('data-change'),was===next?'no':'yes')
    }
    assert.equal(state.pluginRequests,calls)
  }
  async function fits(){
    assert.ok(await panel.evaluate(box=>[box,...box.querySelectorAll('th,td,p')]
      .every(el=>el.clientWidth>0&&el.clientWidth>=el.scrollWidth)))
    // UI X has a global td color. Verify legibility in the installed page.
    const contrast=await panel.evaluate(box=>{
      const luminance=value=>{
        const [r,g,b]=value.match(/\d+/g).slice(0,3).map(x=>Number(x)/255)
          .map(x=>x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4)
        return 0.2126*r+0.7152*g+0.0722*b
      }
      return Math.min(...Array.from(box.querySelectorAll('td'),cell=>{
        const style=getComputedStyle(cell)
        const bg=cell.dataset.change==='yes'?style.backgroundColor:getComputedStyle(box).backgroundColor
        const a=luminance(style.color),b=luminance(bg)
        return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)
      }))
    })
    assert.ok(Number.isFinite(contrast)&&contrast>=4.5)
  }
  let saved=block
  const checkDisk=async()=>{
    assert.deepEqual(await store.readJson(store.configPath),
      {bridge:store.bridge,accessories:[],platforms:[saved]})
  }
  async function reopen(granted){
    await checkDisk()
    await open(true)
    await edit.waitFor()
    assert.equal(await name.inputValue(),saved.name)
    assert.ok(!await field('gg-control').isChecked() && await field('gg-enabled').isChecked())
    assert.equal(await edit.isChecked(),granted)
    await permissions(granted,granted)
    assert.equal(await keep.isVisible(),granted)
    assert.ok(!await keep.isChecked() && await save.isDisabled())
    assert.ok(await field('gg-change-save').isDisabled())
    if(!granted)assert.ok(await field('gg-change-check').isDisabled())
  }
  async function commit(expected){
    assert.ok(await apply.isEnabled() && await save.isDisabled())
    await apply.click()
    await page.locator('button:enabled').and(save).waitFor()
    await checkDisk() // Only Homebridge Save may update the file.
    assert.ok(await field('gg-change-save').isDisabled())
    await save.click()
    await page.getByText('Restart Required',{exact:true}).waitFor()
    saved=expected
    await checkDisk()
    await close()
  }
  // Existing status-only links have no grant, even if a browser restores
  // a checkbox or a script triggers trusted input and change events.
  assert.ok(!Object.hasOwn(block,'enableScheduleEdits'))
  await reopen(false)
  await edit.evaluate(el=>el.click())
  assert.ok(!await edit.isChecked())
  await edit.check()
  assert.ok(await keep.isHidden() && await field('gg-change-check').isDisabled())
  await permissions(false,true)
  await fits()
  assert.match(await field('gg-rights-note').textContent(),/save and reopen/)
  const capture=process.argv.includes('--capture-permissions')
  const samples=capture&&process.env.GARDEN_SAMPLES
  if(capture){
    assert.ok(samples)
    await fs.mkdir(samples,{mode:0o700})
    await fs.writeFile(join(samples,'permission-summary.png'),
      await panel.screenshot({animations:'disabled'}),{flag:'wx',mode:0o600})
  }
  const viewport=page.viewportSize()
  try{
    await page.setViewportSize({width:375,height:810})
    await page.emulateMedia({colorScheme:'dark'})
    await permissions(false,true)
    await fits()
    if(capture)await fs.writeFile(join(samples,'permission-narrow.png'),
      await panel.screenshot({animations:'disabled'}),{flag:'wx',mode:0o600})
  }finally{
    await page.emulateMedia({colorScheme:null})
    await page.setViewportSize(viewport)
  }
  assert.ok(await field('gg-change-check').isDisabled())
  await commit({...block,enableScheduleEdits:true})

  await reopen(true)
  await name.fill('Sample garden')
  assert.ok(await apply.isDisabled())
  await keep.evaluate(el=>el.click())
  assert.ok(!await keep.isChecked() && await apply.isDisabled() && await save.isDisabled())
  await keep.check()
  await commit({...saved,name:'Sample garden'})

  await reopen(true)
  assert.ok(await apply.isDisabled())
  await edit.uncheck()
  assert.ok(await keep.isHidden())
  await permissions(true,false)
  assert.match(await field('gg-rights-note').textContent(),/turns off schedule edits/)
  await commit({...saved,enableScheduleEdits:false})

  await reopen(false)
  await close()
  await checkDisk()
  assert.equal(state.saves-initial,3)
  assert.equal(state.pluginRequests,calls)
  return {visits:4,saves:3,requests:0,retained:true,revoked:true}
}

module.exports=async function dashboard(options){
  const {tmp,ui,onReopen,mark}=options
  mark('browser startup')
  const store=await fileStore(options)
  const doc={bridge:store.bridge,accessories:[],platforms:[]}
  await fs.writeFile(store.configPath,JSON.stringify(doc),{flag:'wx',mode:0o600})
  ui.configService.configPath=store.configPath
  ui.childBridgesService={getChildBridges:async()=>[]}
  const state={errors:[],requests:0,pluginRequests:0,saves:0,missing:true,weeklyRequests:0,confirmations:0,intervalRequests:0,checks:[],idleRequests:0,snapshotRequests:0,refreshes:[],lookups:0}
  // The CLI and discovery scripts are byte-checked against the installation
  // by packed.cjs. The helper substitutes fictional radio data in a private tty.
  state.samples=JSON.parse(execFileSync(process.env.PYTHON||'python3',
    ['-ISB',join(__dirname,'test_guided.py'),'--dashboard-samples'],{
      cwd:tmp,env:{PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp},
      encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000
    }))
  state.reviewFile=join(tmp,'weekly-review.json')
  state.probes=[]
  const installed=require(join(options.publicPath,'..','weekly.js'))
  state.mark=mark
  state.openReader=(path=state.reviewFile)=>installed.reader(path,{
    allowed:()=>true,
    probe:async(binding,signal,kind)=>{
      state.probes.push(kind)
      if(kind==='countdown'){
        await require('node:timers/promises').setTimeout(1250,null,{signal})
        return {kind:'manual',seconds:95}
      }
      if(kind==='program-status'){
        if(state.refuseProgram){
          // Exercise the installed exit-code decoder without spawning a helper.
          const code=state.refuseProgram==='check-rain'?77:76
          if(code===77)await require('node:timers/promises').setTimeout(1250,null,{signal})
          return installed.inspect(binding,signal,(_file,args)=>{
            assert.equal(args.at(-1),'--program-status')
            const {PassThrough}=require('node:stream')
            const child=Object.assign(new (require('node:events').EventEmitter)(),{
              stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()
            })
            child.stdin.once('finish',()=>child.emit('close',code,null))
            return child
          },kind)
        }
        await require('node:timers/promises').setTimeout(2650,null,{signal})
        if(state.probes.includes('weekly-status'))return {days:4,delay:1,at:'08:00',minutes:13}
      }
      if(kind==='weekly'||kind==='program-status')return 'Garden Weekly estimate | Mon Wed Fri | Start 4 | 06:37 | 24 min'
      assert.equal(kind,'weekly-status')
      await require('node:timers/promises').setTimeout(2650,null,{signal})
      return 'Garden Weekly estimate | Tue Thu | Start 3 | 08:45 | 15 min'
    }
  })
  let linked
  const browser=await load('playwright-core').chromium.launch({
    ...(process.env.CHROME?{executablePath:process.env.CHROME}:{channel:'chrome'}),
    headless:true,chromiumSandbox:true,timeout:30000,
    args:['--disable-background-networking','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND'],
    env:{HOME:tmp,TMPDIR:tmp,TZ:'UTC',LANG:'en_US.UTF-8',PATH:process.env.PATH}
  })
  let cards,savedWeather,firstPlan
  try{
    const contextOptions={viewport:{width:1150,height:960},locale:'en-US',
      deviceScaleFactor:process.argv.some(flag=>['--capture-dashboard','--capture-weather','--capture-program-rain','--capture-countdown','--capture-permissions','--capture-response'].includes(flag))?2:1,
      offline:true,serviceWorkers:'block',acceptDownloads:true,timezoneId:'UTC'}
    mark('plugin cards')
    cards=await checkCards(options,async(card,check)=>{
      const context=await browser.newContext(contextOptions)
      const probe={card,errors:[],requests:0,pluginRequests:0,saves:0}
      const api=await routes(context,options,store,probe)
      try{
        const page=await context.newPage()
        page.setDefaultTimeout(7000)
        page.on('crash',()=>probe.errors.push('Renderer crashed'))
        page.on('pageerror',e=>probe.errors.push(e.message))
        await page.goto(origin+'/plugins')
        const result=await check(page)
        assert.equal(probe.requests+probe.saves+probe.pluginRequests,0)
        return result
      }finally{
        api.close()
        await context.close()
        assert.deepEqual(probe.errors,[])
      }
    })
    mark('first program')
    firstPlan=await require('./packed-first-return.cjs')({browser,options,contextOptions,routes,fileStore,origin})
    mark('saved weather')
    savedWeather=await require('./packed-saved-weather.cjs')({
      browser,options,contextOptions,routes,fileStore,attachForecast,origin})
    const context=await browser.newContext(contextOptions)
    const api=await routes(context,options,store,state)
    try{
      const page=await context.newPage()
      // Keep the same UTC day across midnight. Use a whole minute so that
      // elapsed time during a lookup cannot cross an imminent 07:00 start.
      await page.clock.setFixedTime(new Date(Math.floor(Date.now()/60000)*60000))
      page.setDefaultTimeout(12000)
      page.on('crash',()=>state.errors.push('Renderer crashed'))
      page.on('pageerror',e=>state.errors.push(e.message))
      mark('dialogs')
      await checkOverlappingDialogs(page)
      const downloads=[]
      page.on('download',file=>downloads.push(file.suggestedFilename()))
      mark('setup')
      linked=await walkthrough(page,state,store,onReopen,downloads)
      assert.deepEqual(downloads,['Galcon-Rain-Check.html'])
      assert.equal(state.lookups,forecasts.length)
    }finally{
      api.close()
      await context.close()
      assert.deepEqual(state.errors,[])
    }
  }finally{state.reader?.close();await browser.close()}
  const hb=process.env.HOMEBRIDGE_ROOT||'/usr/local/lib/node_modules/homebridge'
  mark('saved boots')
  const boots=require('./boot.cjs').checkDashboardBoot(tmp,hb,linked)
  return {cards,savedWeather,firstPlan,visits:state.requests,forecastChecks:forecasts,missingScriptBlocked:true,drafts:['weekly','cyclic'],removed:true,
    backups:state.saves,guidedLink:true,schedulePermission:state.permission,boots}
}
