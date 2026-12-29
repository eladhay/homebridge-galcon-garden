'use strict'

// Real installed editor, UI X page and stored-reader checks. Only the
// Bluetooth result, remembered names and review reply are fictional.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const {join}=require('node:path')
const {setTimeout:pause}=require('node:timers/promises')
const peer={address:Array(6).fill('C2').join(':'),addressType:'public'}
const point={...peer,zone:'UTC',hour:9,date:'2027-01-01'}

module.exports=async function checkReturns({browser,options,contextOptions,routes,fileStore,origin}){
  const previous=options.ui.configService.configPath
  const reader=require(join(options.publicPath,'..','weekly.js')).reader
  const samples=process.argv.includes('--capture-first-plan')&&process.env.GARDEN_SAMPLES
  if(samples)await fs.mkdir(samples,{mode:0o700})
  const results=[]
  for(const kind of ['weekly','cyclic','preview-only','original','proposed']){
    const interrupted=kind==='original'||kind==='proposed'
    const cyclic=kind==='cyclic',edits=!interrupted&&kind!=='preview-only'
    const block={platform:'GalconGarden',name:'Sample Garden',enabled:true,enableControl:false,
      duration:60,maximumDuration:300,...peer,...edits?{enableScheduleEdits:true}:{}}
    const store=await fileStore(options),file=store.configPath
    const profile=JSON.stringify({bridge:store.bridge,accessories:[],platforms:[block]})
    await fs.writeFile(file,profile,{flag:'wx',mode:0o600})
    const errors=[],calls=[]
    let api,context,device,probes=0
    try{
      options.ui.configService.configPath=file
      context=await browser.newContext({...contextOptions,viewport:edits?{width:1450,height:1000}:
        {width:390,height:820},deviceScaleFactor:samples?2:1})
      device=reader(file,{allowed:()=>true,async probe(binding,signal,action){
        assert.equal(++probes,1)
        assert.deepEqual(binding,peer)
        assert.equal(action,'program-status')
        await pause(2700,null,{signal})
        return cyclic?{days:4,delay:1,at:'09:00',minutes:1}:
          'Garden Weekly estimate | Sun Mon Tue Wed Thu Fri Sat | Start 4 | 09:00 | 12 min'
      }})
      const state={errors,requests:0,pluginRequests:0,saves:0,lookups:0,weeklyBinding:peer,reader:device,
        sampleTime:Date.UTC(2027,0,1,5,30),
        returning(path,body){
          calls.push(path)
          if(path==='/catalog-program'){
            assert.deepEqual(body,{...point,confirm:'catalog-program'})
            if(interrupted)return {state:'catalog',mask:1,before:'wm-1',after:'wm-15'}
            return {state:'catalog',mask:cyclic?8192:1,...cyclic?{seed:13}:{},before:'-',after:'-'}
          }
          if(interrupted){
            assert.equal(path,'/recover-program')
            assert.deepEqual(body,{...point,field:'weekly_minutes',current:1,proposed:15,
              nextDay:false,confirm:'recover-program'})
            return {state:kind}
          }
          assert.ok(edits)
          if(path==='/cancel-change'){
            assert.deepEqual(body,{})
            return {state:'cancelled'}
          }
          assert.equal(path,'/review-change')
          const choice=cyclic?{field:'cycle_days_1',current:4,proposed:3}:
            {field:'weekly_minutes',current:12,proposed:15}
          assert.deepEqual(body,{...point,...choice,nextDay:cyclic,confirm:'review-change'})
          return {...choice,state:'matched',seconds:60,challenge:'ae'.repeat(24)}
        }}
      api=await routes(context,options,store,state)
      const page=await context.newPage()
      page.setDefaultTimeout(10000)
      await page.clock.install({time:new Date(state.sampleTime)})
      page.on('pageerror',()=>errors.push('Page error'))
      page.on('crash',()=>errors.push('Renderer crash'))
      const frame=page.frameLocator('iframe')
      const field=id=>frame.locator('#'+id)
      const save=page.getByRole('button',{name:'Save',exact:true})
      async function open(id){
        if(!await field(id).evaluate(el=>el.open))await field(id+' > summary').click()
      }
      await page.goto(origin+'/plugins')
      await page.getByRole('button',{name:'Plugin Actions'}).click()
      await page.getByText('Plugin Config',{exact:true}).first().click()
      await save.waitFor()
      await open('gg-programs')
      await field('planZone').selectOption('UTC')
      if(interrupted){
        // Check a lost return with editing disabled, in the narrow dashboard.
        await open('gg-learn')
        await field('gg-learn-hour').selectOption('9')
        await field('gg-learn-list').click()
        await field('gg-learn-list-result').filter({hasText:/From .*1 min\s+To .*15 min/}).waitFor()
        assert.equal(await field('gg-learn-from-label').textContent(),'Plan before this save')
        const verify=field('gg-learn-action'),note=field('gg-learn-result')
        assert.equal(await field('gg-learn-task').inputValue(),'recover')
        assert.equal(await verify.innerText(),'Verify without saving')
        assert.equal(await field('gg-learn-from').evaluate(el=>el.selectedOptions[0].textContent),
          'Weekly · Every day · 1 min')
        assert.equal(await field('gg-learn-to').evaluate(el=>el.selectedOptions[0].textContent),
          'Weekly · Every day · 15 min')
        await verify.click()
        await note.filter({hasText:'The receipt is closed.'}).waitFor()
        const text=await note.innerText()
        assert.match(text,kind==='original'?/before this save.*1 min per run.*Requested duration was 15 min/:
          /requested plan.*15 min per run.*Previous duration was 1 min/)
        assert.ok(await note.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
        // A toast in the outer dashboard can cover an otherwise valid message.
        await note.scrollIntoViewIfNeeded()
        const box=await note.boundingBox()
        assert.ok(box && box.height>0 && box.width>0)
        assert.ok(await page.locator('iframe').evaluate((frame,rect)=>
          [.1,.5,.9].every(x=>[.1,.5,.9].every(y=>document.elementFromPoint(
            rect.x+x*rect.width,rect.y+y*rect.height)===frame)),box))
        assert.equal(await page.getByText(/date and time on your Homebridge server/i).count(),0)
        assert.ok(await verify.isDisabled()&&await save.isDisabled())
        assert.deepEqual(calls,['/catalog-program','/recover-program'])
        assert.equal(probes+state.saves+state.lookups,0)
        assert.equal(await fs.readFile(file,'utf8'),profile)
        results.push({kind,probes,reviewed:false,saves:0})
        continue
      }
      await open('gg-stored')
      // On a narrow page the preview and reader live in separate panels.
      // Bring the newly opened reader into view before the single real click.
      const readProgram=field('gg-read-program')
      await readProgram.waitFor({state:'visible'})
      await readProgram.evaluate(el=>el.scrollIntoView({behavior:'instant',block:'center'}))
      assert.ok(await readProgram.isEnabled())
      await readProgram.click({trial:true})
      await readProgram.click()
      // Synchronize with the completed read and distinguish a rejected
      // reading from a missing preview without logging the stored program.
      try{
        await field('gg-stored-kind').filter({hasText:cyclic?'Cyclic':'Weekly'}).waitFor()
        await field('gg-review-copy').waitFor()
      }catch{
        const note=await field('gg-stored-note').textContent()
        const stateName=/Checking/.test(note)?'pending':note?'message':'empty'
        throw Error('Missing copy in '+kind+' ('+stateName+', probes '+probes+', requests '+state.pluginRequests+')')
      }
      await field('gg-review-copy').click()
      await field('gg-copy-draft').click()
      await field('gg-alternative-find').click()
      const back=field('gg-return'),button=field('gg-return-preview')
      await button.waitFor()
      const detail=await field('gg-return-detail').innerText()
      if(cyclic)assert.match(detail,/Every 4 days.*Every 3 days.*restart the cycle/s)
      else assert.match(detail,/12 min.*15 min/s)
      assert.ok(await back.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      if(samples&&edits){
        const png=await back.screenshot({animations:'disabled'})
        await fs.writeFile(join(samples,'return-'+kind+'.png'),png,{mode:0o600,flag:'wx'})
      }
      await button.click()
      await back.waitFor({state:'hidden'})
      const action=cyclic?'repeat':'duration'
      await field('gg-copy-result').filter({hasText:edits?'Check '+action+' only':'Schedule editing is off'}).waitFor()
      assert.equal(await field(cyclic?'interval':'planMinutes').inputValue(),cyclic?'3':'15')
      assert.ok(await field('gg-change-save').isDisabled())
      assert.deepEqual(calls,['/catalog-program'])
      assert.equal(state.pluginRequests,3)
      if(edits){
        await open('gg-change')
        await field('gg-'+action+'-check').click()
        await field('gg-change-review').waitFor()
        for(const id of ['gg-change-before','gg-change-after']){
          const text=await field(id).innerText()
          assert.ok(text.length>10&&detail.includes(text))
        }
        assert.ok(!await field('gg-change-agree').isChecked()&&await field('gg-change-save').isDisabled())
        await field('gg-change-cancel').click()
        await field('gg-change-review').waitFor({state:'hidden'})
        for(let n=0;n<100&&calls.length<3;n++)await pause(25)
        assert.deepEqual(calls,['/catalog-program','/review-change','/cancel-change'])
      }else assert.ok(await field('gg-change').isHidden())
      assert.equal(probes,1)
      assert.equal(state.pluginRequests,edits?5:3)
      assert.equal(state.saves+state.lookups,0)
      assert.ok(await save.isDisabled())
      assert.equal(await fs.readFile(file,'utf8'),profile)
      results.push({kind,probes,reviewed:edits,saves:0})
    }finally{
      options.ui.configService.configPath=previous
      try{device?.close();await api?.close()}finally{await context?.close()}
      assert.deepEqual(errors,[])
    }
  }
  return results
}
