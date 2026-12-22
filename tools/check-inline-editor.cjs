'use strict'
// Run the source-only fragment with a simulated restricted host. No catalog,
// client session, Homebridge server, adapter or timer is involved.
const assert=require('node:assert/strict')
const {execFileSync}=require('node:child_process')
const {mkdtempSync,writeFileSync,rmSync}=require('node:fs')
const {tmpdir}=require('node:os')
const {join,resolve}=require('node:path')
const {browser,webkit}=require('./capture-config.cjs')

async function exercise(fragment,width){
  let phase='origin',failed=false
  const initial=innerWidth
  const report=result=>parent.postMessage({phase,result,initial,actual:innerWidth},'*')
  const error=()=>{failed=true;report('failed')}
  for(const event of ['error','securitypolicyviolation','unhandledrejection'])addEventListener(event,error)
  const check=(value,what)=>{if(!value){if(what)phase+='-'+what;throw Error(phase)}}
  try{
    check(parent!==window&&self.origin==='null')
    // The sandbox can still report zero after load and the first paint.
    // Wait for the child layout as well as the window, even if one is ready.
    phase='viewport'
    const until=performance.now()+2000
    while(document.readyState!=='complete'||document.documentElement.clientWidth!==width||innerWidth!==width){
      check(performance.now()<until,'timeout-'+document.readyState+'-'+document.documentElement.clientWidth)
      await new Promise(done=>setTimeout(done,16))
    }
    check(innerWidth===width)
    phase='open'
    Date.now=()=>Date.UTC(2027,1,14,5,30)
    const root=document.querySelector('main')
    const field=id=>document.getElementById('gg-'+id)
    const panel=()=>field('planner').shadowRoot
    const p=id=>panel().getElementById(id)
    const change=(input,value)=>{
      input.value=value
      input.dispatchEvent(new Event('input',{bubbles:true,composed:true}))
    }
    const settle=async()=>{for(let n=0;n<12;n++)await Promise.resolve()}
    let saved=[],proposed,reads,writes,saves=0
    const host={
      async getPluginConfig(){reads++;return structuredClone(proposed||saved)},
      async updatePluginConfig(value){writes++;proposed=structuredClone(value)},
      async savePluginConfig(){error()},
      async request(){error()}
    }
    async function inject(){
      root.innerHTML=fragment
      const scripts=Array.from(root.querySelectorAll('script'))
      check(scripts.length===3,'scripts')
      for(const tag of scripts){
        check(!tag.src)
        const run=document.createElement('script')
        run.textContent=tag.textContent
        tag.replaceWith(run)
      }
      await settle()
    }
    async function open(){
      proposed=null
      reads=writes=0
      window.homebridge=host
      await inject()
      check(!failed&&reads===1&&writes===0&&!field('fields').disabled,'read')
      check(field('enabled').disabled&&!field('enabled').checked&&field('control').disabled&&!field('control').checked,'controls')
      check(field('draftAction').value==='keep'&&field('apply').disabled,'default')
      field('programs').open=true
      layout()
    }
    function layout(){
      check(innerWidth===width,'viewport')
      check(field('project').textContent.trim()==='Author · Elad Hayun (eladhay)','author')
      for(const part of [root,panel()]){
        check(!part.querySelector('input[type="file"],a[href],a[download],.draftTools,#openForecast,#openDraft,#saveDraft,#openWeekPair,#saveWeekPair,#openCyclePair,#saveCyclePair'),'file')
        for(const control of part.querySelectorAll('input,select,button,textarea,summary')){
          const rect=control.getBoundingClientRect()
          if(rect.width)check(rect.left>=-1&&rect.right<=innerWidth+1,'clipped-'+(control.id||control.tagName))
        }
      }
      check(document.documentElement.scrollWidth<=innerWidth+1,'overflow-'+document.documentElement.scrollWidth)
    }
    const encode=()=>field('planner').gardenPlanner.encode()
    async function stage(action){
      change(field('draftAction'),action)
      check(!field('apply').disabled&&writes===0)
      field('apply').click()
      await settle()
      check(field('fields').disabled&&field('planner').inert&&!failed)
    }
    async function save(action){
      const expected=action==='store'?encode():undefined
      const prior=JSON.stringify(saved)
      await stage(action)
      check(reads===3&&writes===1&&proposed.length===1&&JSON.stringify(saved)===prior)
      const value=proposed[0]
      check(value.platform==='GalconGarden'&&value.enabled===false&&value.enableControl===false&&!value.address)
      check(value.programDraft===expected&&value.duration===60&&value.maximumDuration===300)
      check(field('message').textContent.includes('Use Save in the host'))
      // Only this fixture acts as the host Save button. Reopen with scoped
      // configuration, omitting the alias, just like a plugin-only block.
      saved=JSON.parse(JSON.stringify(proposed))
      delete saved[0].platform
      saves++
    }
    phase='weekly'
    await open()
    change(p('planZone'),'UTC')
    change(p('planMinutes'),'17')
    p('enable0').click()
    p('enable3').click()
    change(p('time4'),'18:40')
    p('rainOpt').click()
    check(p('occurrences').textContent.includes('Threshold met'))
    layout()
    const week=encode()
    check(JSON.parse(week).plan.starts.join(',')===',,,18:40')
    phase='silent-change'
    change(field('draftAction'),'store')
    p('time4').value='18:41'
    field('apply').click()
    await settle()
    check(writes===0&&!field('fields').disabled&&field('message').textContent.includes('Choose Refresh'))
    p('recalculate').click()
    check(JSON.parse(encode()).plan.starts[3]==='18:41')
    change(p('time4'),'18:40')
    check(encode()===week)
    await save('store')
    phase='reopen-weekly'
    await open()
    check(encode()===week&&p('rainOpt').checked&&p('enable3').checked&&p('planMinutes').value==='17')
    phase='cyclic'
    p('cyclicMode').click()
    change(p('startIn'),'1')
    change(p('cycleTime'),'08:45')
    change(p('cycleDuration'),'00:23')
    change(p('interval'),'4')
    layout()
    const cycle=encode(),draft=JSON.parse(cycle)
    check(draft.mode==='cyclic'&&draft.plan.at==='08:45'&&draft.plan.every===4&&draft.minutes===23)
    await save('store')
    phase='reopen-cyclic'
    await open()
    check(encode()===cycle&&p('cyclicMode').getAttribute('aria-pressed')==='true')
    phase='concurrent-change'
    saved[0].name='Updated elsewhere'
    await stage('clear')
    check(!writes&&field('message').textContent.includes('Settings changed')&&saved[0].programDraft===cycle)
    phase='remove'
    await open()
    await save('clear')
    await open()
    check(saves===3&&saved[0].name==='Updated elsewhere'&&!Object.hasOwn(saved[0],'programDraft'))
    check(field('draftInfo').textContent.includes('No draft is stored'))
    // A host may reuse both the document and its API while replacing the
    // editor. Resolve a late callback only once the new form is interactive.
    for(const step of ['load','failed-load','preflight','update','failed-update','confirmation']){
      phase='late-'+step
      let current=false,finish,proposal,oldReads=0,updates=0,newReads=0,enabled=0
      const wait=()=>new Promise((resolve,reject)=>{finish=value=>step.startsWith('failed-')?reject(Error('closed')):resolve(value)})
      const older=[{name:'Older'}]
      window.homebridge={
        disableSaveButton(){},
        enableSaveButton(){enabled++},
        async getPluginConfig(){
          if(current){newReads++;return [{name:'Fresh'}]}
          oldReads++
          if(oldReads===1&&step.endsWith('load')||oldReads===2&&step==='preflight'||oldReads===3&&step==='confirmation')return wait()
          return structuredClone(older)
        },
        async updatePluginConfig(value){
          updates++
          proposal=structuredClone(value)
          if(step.endsWith('update'))return wait()
        }
      }
      await inject()
      if(!step.endsWith('load')){
        change(field('draftAction'),'store')
        field('apply').click()
        await settle()
      }
      check(typeof finish==='function')
      current=true
      await inject()
      const message=field('message').textContent
      finish(proposal||older)
      await settle()
      check(!failed&&newReads===1&&enabled===0)
      check(updates===(step.endsWith('update')||step==='confirmation'?1:0))
      check(field('message').textContent===message&&!field('fields').disabled&&!field('planner').inert)
      check(field('name').value==='Fresh'&&field('cap').options.length===180)
    }
    // Simulate suspension while the host owes a response. The host has no
    // Save guard, so make the result clear at the top and next to Apply.
    for(const step of ['load','preflight','update','confirmation']){
      phase='sleep-'+step
      const now=Date.now
      let reads=0,updates=0,proposal
      const suspend=at=>{if(step===at)Date.now=()=>now()+11000}
      window.homebridge={
        async getPluginConfig(){
          suspend(['load','preflight','confirmation'][reads++])
          return structuredClone(proposal||saved)
        },
        async updatePluginConfig(value){
          updates++
          proposal=structuredClone(value)
          suspend('update')
        }
      }
      await inject()
      if(step!=='load'){
        change(field('draftAction'),'store')
        field('apply').click()
        await settle()
      }
      Date.now=now
      check(!failed&&field('fields').disabled&&field('planner').inert,'lock')
      const warning=field('message').textContent
      check(warning.includes('Close without saving')&&warning===field('intro').textContent,'warning')
      const attempted=step==='update'||step==='confirmation'
      check(warning.includes('may be staged')===attempted,'stage')
      field('apply').click()
      await settle()
      check(updates===(attempted?1:0)&&reads===(step==='load'?1:step==='confirmation'?3:2),'retry')
      layout()
    }
    phase='missing-host'
    delete window.homebridge
    await inject()
    check(!failed&&writes===0&&field('fields').disabled&&field('planner').inert)
    check(field('message').textContent.includes('Open these settings from Homebridge'))
    phase='complete'
    report('ok')
  }catch{error()}
}

function mount(markup){
  const body=document.body
  body.dataset.step='frames'
  for(const event of ['error','securitypolicyviolation','unhandledrejection'])
    addEventListener(event,()=>{body.dataset.error=event})
  const active=new Set()
  addEventListener('message',event=>{
    const frame=Array.from(active).find(node=>node.contentWindow===event.source)
    if(!frame||event.origin!=='null')return
    body.dataset['width'+frame.width]=event.data.initial+'-'+event.data.actual
    if(event.data.result!=='ok'||event.data.phase!=='complete'){
      body.dataset.error=frame.width+'-'+event.data.phase
      return
    }
    if(event.data.actual!==Number(frame.width)){
      body.dataset.error=frame.width+'-final-viewport'
      return
    }
    active.delete(frame)
    if(active.size===0)body.dataset.step='passed'
  })
  for(const w of [320,640]){
    const frame=document.createElement('iframe')
    frame.setAttribute('sandbox','allow-scripts')
    frame.width=w
    frame.height=700
    active.add(frame)
    body.append(frame)
  }
  // Lay out both blank frames before either sandbox can run the editor.
  // A child cannot inspect its parent across the opaque origin boundary.
  const until=performance.now()+1000
  function start(){
    const waiting=Array.from(active).find(frame=>frame.clientWidth!==Number(frame.width))
    if(waiting){
      if(performance.now()>=until)body.dataset.error=waiting.width+'-host-viewport-timeout-'+waiting.clientWidth
      else setTimeout(start,16)
      return
    }
    for(const frame of active)frame.srcdoc=markup.replace('/*FRAME_WIDTH*/',frame.width)
  }
  start()
}

async function verify(){
  const base=resolve(__dirname,'..')
  const fragment=execFileSync(process.env.PYTHON||'python3',['-ISB','-c',
    'import runpy;print(runpy.run_path("demo/build.py")["hoobs_editor"]())'],
    {cwd:base,encoding:'utf8',timeout:10000})
  const policy="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'"
  const page=(fn,data,extra='')=>'<!doctype html><html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+extra+'">'+
    '<style>body{margin:0;padding:12px;color:#182f29;font:15px sans-serif}</style><body><main></main><script>('+
    String(fn)+')('+JSON.stringify(data).replaceAll('<','\\u003c')+(fn===exercise?',/*FRAME_WIDTH*/':'')+')</script></body></html>'
  const tmp=mkdtempSync(join(tmpdir(),'garden-inline-'))
  try{
    const html=join(tmp,'check.html')
    writeFileSync(html,page(mount,page(exercise,fragment),"; frame-src 'self' about:"))
    const dom=await browser({html,width:1024,height:850,tmp})
    const body=dom.match(/<body[^>]*>/)[0]
    assert.ok(body.includes('data-step="passed"')&&!body.includes('data-error='),body)
    console.log('Frame widths before and after layout',body)
    console.log('Inline editor passed at 320 and 640 px in '+(webkit?'WebKit':'Chrome')+' with simulated host Save. No timer or catalog.')
  }finally{rmSync(tmp,{recursive:true,force:true})}
}
module.exports=verify
if(require.main===module)verify().catch(error=>{console.error(error);process.exitCode=1})
