function rainPage(initial,Plan,Draft,Rain,Provider,Window) {
  const $=id=>document.getElementById(id)
  const elem=(tag,text,cls)=>{
    const el=document.createElement(tag)
    el.textContent=text
    if(cls)el.className=cls
    return el
  }
  let draft,label,consentFor,job,alarm,controller,forecast,mode,message,importId=0
  let receipt,displayed,approvedArea,jobLead,lastObserved,latest
  let allowSamples
  const observedTime=Rain.pageClock()
  const showPause=pausePanel($,Plan,Rain,()=>render())
  const local=(t,date=false,offset=date)=>new Intl.DateTimeFormat('en-GB',{
    ...(date?{day:'numeric',month:'short'}:{}),timeZone:draft.zone,
    ...(offset?{timeZoneName:'shortOffset'}:{}),
    hourCycle:'h23',hour:'2-digit',minute:'2-digit'}).format(t)
  function clearJob(){
    clearTimeout(alarm)
    controller?.abort()
    controller=job=jobLead=consentFor=undefined
    $('consent').checked=false
  }
  function reset(note='',state='sample'){
    clearJob()
    forecast=receipt=displayed=approvedArea=lastObserved=undefined
    mode=state==='sample'&&!allowSamples?'off':state
    message=note
  }
  function visibleRule(){
    return {enabled:$('rule').checked,chance:Number($('chance').value),minimum:Number($('amount').value)}
  }
  const sameRule=(a,b)=>a.enabled===b.enabled&&a.chance===b.chance&&a.minimum===b.minimum
  const selectedLead=()=>Window.leadMinutes($('lead').value)
  // A field can change without an input or change event. Check the visible
  // settings before sending, accepting a reply or using a saved result.
  function checkInputs(){
    const rule=visibleRule()
    if(mode!=='loading'&&!sameRule(rule,draft.rain)){
      draft.rain=rule
      reset(rule.enabled?'Rain settings changed. Review the rule and approve sharing again.':'Rain advice is off.','off')
      return false
    }
    if((job||receipt)&&approvedArea!==$('area').value){
      reset('Area changed. Review the new coordinates.','off')
      return false
    }
    // The lead belongs to a one-time request. It cannot change an
    // existing forecast's receipt time or the advice calculated from it.
    if(job&&jobLead!==selectedLead()){
      reset('Check cancelled because the time changed.','off')
      return false
    }
    return true
  }
  function load(value,heading,sample=false){
    allowSamples=true
    if(!value.rain.enabled&&!sample)reset('Rain advice is off for this draft.','off')
    else reset()
    draft=value
    label=heading
    $('rule').checked=draft.rain.enabled
    $('amount').value=draft.rain.minimum
    $('chance').value=draft.rain.chance
    render()
  }
  function describePlan(){
    const {plan}=draft
    if(draft.mode==='cyclic'){
      const {every,unit,first,at}=plan
      return 'Every '+every+' '+(every===1?unit.slice(0,-1):unit)+' · First start '+first+' at '+at
    }
    const weekdays=['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
    const days=plan.days.length===7?'Every day':weekdays.filter((_,i)=>plan.days.includes(i)).join(', ')
    // Keep the draft's original row numbers even when the next starts sort differently.
    const starts=plan.starts.map((time,i)=>time&&'Start '+(i+1)+' at '+time).filter(Boolean)
    return [days,...starts].join(' · ')
  }
  function bars(rows){
    const picker=$('chartStart')
    const available=rows.filter(r=>r.bars)
    // Follow the chosen occurrence if an earlier start passes. Never carry
    // an array index into another day or reuse an expired forecast.
    const selected=available.find(r=>String(r.utc)===picker.value)
    const row=selected||available[0]
    if(!selected)$('breakdown').open=false
    const options=available.map(r=>{
      const day=new Date(r.utc).toLocaleDateString('en-GB',{day:'numeric',month:'short',timeZone:draft.zone})
      return [String(r.utc),day+' · '+r.at+(r.number?' · Start '+r.number:'')]
    })
    if(picker.options.length!==options.length||options.some(([id,label],i)=>
        picker.options[i].value!==id||picker.options[i].textContent!==label)){
      picker.replaceChildren(...options.map(([id,label])=>{
        const choice=elem('option',label)
        choice.value=id
        return choice
      }))
    }
    $('plot').replaceChildren()
    $('rainHours').replaceChildren()
    $('chart').hidden=!row
    if(!row){
      $('hoursCaption').textContent=$('graphText').textContent=''
      return
    }
    picker.value=String(row.utc)
    const floor=draft.rain.chance
    const max=Math.max(0.1,...row.bars.map(b=>b.mm))
    let previous,clockChange=false
    for(const b of row.bars){
      const ok=b.chance>=floor&&b.mm>0
      const when=local(b.from,true)
      const timeLabel=local(b.from)
      const minute=Number(timeLabel.slice(0,2))*60+Number(timeLabel.slice(3))
      if(previous!==undefined&&minute!==(previous+60)%1440)clockChange=true
      previous=minute
      const rain=b.mm>0&&b.mm<1e-6?'<0.000001':String(Number(b.mm.toFixed(6)))
      const bar=elem('div','','bar')
      bar.title=when+' · '+rain+' mm · '+b.chance+'%'
      const fill=elem('div','',b.mm>0?(ok?'wet':'low'):'')
      fill.style.height=Math.round(66*b.mm/max)+'px'
      bar.append(fill,elem('span',timeLabel.slice(0,2)))
      $('plot').append(bar)
      const tr=elem('tr','',ok?'counts':'')
      const time=elem('th',when)
      time.scope='row'
      tr.append(time,elem('td',rain),elem('td',b.chance+'%'),elem('td',ok?'Yes':'No'))
      $('rainHours').append(tr)
    }
    $('hoursCaption').textContent='Twelve full hours after '+local(row.utc,true)+' · '+draft.zone
    const first=local(row.bars[0].from)
    const note=(row.refreshBeforeStart?'Recheck before this start. ':'')+
      'Blue bars show rain at '+floor+'% chance or higher. '+row.mm+' mm counts toward the total.'+
      (first.endsWith(':00')?'':' The first hour begins at '+first+'.')+
      (clockChange?' Clock change in this window. See the hour offsets below.':'')
    if($('graphText').textContent!==note)$('graphText').textContent=note
  }
  function results(rows=[]){
    const live=mode==='live',sample=mode==='sample'
    $('source').textContent=live?'Open-Meteo':sample?'Sample weather':mode==='error'?'Review':
      mode==='loading'?'Opening draft':job?'Pending':'Off'
    $('source').dataset.live=String(live)
    $('attribution').hidden=!live
    $('status').textContent=message||(sample?(draft.rain.enabled?'Fictional weather. Opening a draft sends no request.':'Rain advice is off. These examples use fictional weather.'):'A forecast needs your approval each time.')
    $('export').hidden=!live
    $('starts').replaceChildren()
    for(const row of rows){
      const li=elem('li','')
      const head=elem('div','','slotTitle')
      const day=new Date(row.date+'T12:00Z').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'})
      const decision={skip:sample?'Example skip':'Consider skipping',clear:'Below threshold',review:'Review'}[row.decision]
      const badge=row.refreshBeforeStart?'Recheck':decision||'No advice'
      head.append(elem('strong',day+' · '+row.at),elem('span',badge,'decision '+(row.refreshBeforeStart?'review':row.decision||'')))
      li.append(head)
      let info='No weather calculation.'
      if(Number.isFinite(row.mm)){
        info=row.mm+' mm qualifying rain · '+row.peak+'% peak chance'
        if(row.refreshBeforeStart)info+=' · Forecast expires before this start'
      }else if(row.reason)info=row.reason==='coverage'?'Forecast does not cover the full window.':
        row.reason==='started'?'This start may already have passed. Check Galcon BT.':'Check local clock and daylight saving time.'
      li.append(elem('p',(row.number?'Draft start '+row.number+' · ':'')+info))
      $('starts').append(li)
    }
    bars(rows)
  }
  // A small backward step can bring a past start back into view even
  // when the wall and elapsed clocks are still within two seconds.
  function clockOK(now,tick){
    const current=job||receipt
    const origin=current||consentFor
    latest=observedTime(now,tick,origin?.began??origin?.at,origin?.tick)
    if(!current)return true
    const at=current.began??current.at
    if(!Window.clockOK(at,current.tick,now,tick,lastObserved))return false
    lastObserved=now
    return true
  }
  function render(now=Date.now()){
    checkInputs()
    const elapsed=performance.now()
    if(!clockOK(now,elapsed)||(receipt&&latest-receipt.at>Rain.maxAge)){
      reset('Check expired or the clock changed. Request a fresh forecast.','error')
    }else if(job&&latest>=job.at&&!Window.inWindow(job,latest)){
      // A suspended tab can repaint before its alarm or fetch callback.
      // Release the old request without transferring consent to the next run.
      reset('The scheduled check expired. Review the next start before checking again.','error')
    }
    const {enabled,chance,minimum}=draft.rain
    const area=$('area').value
    const coords=Window.coordinates(area)
    const loading=mode==='loading'
    // Keep the old plan read-only until this file (or a newer one) settles.
    for(const id of ['area','chance','amount','rule','lead'])$(id).disabled=loading
    let rows
    try {rows=loading?[]:Window.slots(draft,now)}
    catch {reset('Review the draft dates and this computer’s clock.','error');rows=[]}
    const first=rows[0]
    const lead=selectedLead()
    const at=lead===null?NaN:first?.utc-lead*60000
    const covered=Window.covered(first,now)
    const reached=first?.utc<=latest
    const ready=!!(!loading&&enabled&&coords&&covered&&!reached&&lead!==null)
    const allowLater=at>latest&&at-now<=86400000
    // Approval belongs to the area and times the user actually saw.
    // Expire it even if only the delayed check window has just closed.
    displayed=ready?{area,lead,slot:first.utc,alarm:allowLater?at:undefined,began:now,tick:elapsed}:undefined
    const changed=consentFor&&(!displayed||consentFor.area!==area||consentFor.lead!==lead||
      consentFor.slot!==displayed.slot||consentFor.alarm!==displayed.alarm||
      !Window.clockOK(consentFor.began,consentFor.tick,now,elapsed)||
      latest>=(consentFor.alarm??consentFor.slot))
    if(changed)clearJob()
    $('plan').textContent=label+' · '+(draft.mode==='weekly'?'Weekly':'Cyclic')+' · '+draft.minutes+' min per start'
    if(rows.length)$('plan').append(elem('br',''),elem('span',describePlan(),'small'))
    $('zone').textContent=draft.zone+(first?' · Next start '+first.date+' at '+first.at:'')
    $('logic').textContent='Consider skipping at '+minimum+' mm in the 12 full hours after a start. Count only hours with at least a '+chance+'% chance.'
    $('logic').append(elem('br',''),elem('strong','Advice covers one start. Rain Off in Galcon BT may pause several starts.'))
    $('rounded').textContent=coords?'Area to share · '+coords.latitude.toFixed(1)+', '+coords.longitude.toFixed(1):area?'Check latitude (±90) and longitude (±180).':''
    $('consent').disabled=!ready||!!job
    $('actions').hidden=!!job
    $('cancel').hidden=!job
    $('now').disabled=!ready||!consentFor||!$('consent').checked||!!job
    $('later').disabled=$('now').disabled||!allowLater
    $('later').textContent=lead===null?'Check before start':'Check '+lead+' min before start'
    $('when').textContent=loading?'Wait for the draft to open before reviewing the area.':
      job?'A delayed check needs this tab open and the computer awake.':
      !enabled?'Turn on rain advice above to request weather.':
      lead===null?'Choose how many minutes before the start to check.':
      reached?'This start may already have passed. Check the timer before requesting weather.':
      !covered?'Check the time zone and wait until the start and 12-hour window fit in the forecast.':
      allowLater?'Optional one-time check at '+local(at,true)+'. Keep this tab open and the computer awake.':
      at<=latest?'The selected check time has passed. You can still check now.':
      'You can schedule a delayed check up to 24 hours in advance.'
    if(changed)$('when').textContent='The time or area changed. Review it and approve sharing again. '+$('when').textContent
    if(latest>now){
      window.clearTimeout(displayTimer)
      scheduleDisplay(now,latest)
    }
    if(mode==='live'||mode==='sample'){
      try{
        const sample=mode==='sample'
        const age=sample?undefined:latest-receipt.at
        const weather=Window.analysis(draft,now,sample?null:forecast,age,latest)
        showPause(draft,now,enabled?{source:sample?'Sample weather':'Open-Meteo',real:!sample,check:weather.check}:null,latest,false,lead)
        return results(weather.rows)
      }
      catch{reset('The forecast expired or is incomplete. Check again for fresh advice.','error')}
    }
    showPause(rows.length?draft:null,now,null,latest,false,lead)
    results(rows)
  }
  async function request(record){
    if(job!==record)return
    if(!checkInputs())return render()
    const now=Date.now()
    const tick=performance.now()
    if(!clockOK(now,tick)){
      reset('The clock changed. No request sent.','error')
      render()
      return
    }
    if(now>=record.began&&now<record.at){
      alarm=setTimeout(()=>request(record),record.at-now)
      return
    }
    if(!Window.permitted(record,draft,now)||!Window.inWindow(record,latest)){
      reset('The scheduled window passed or the clock changed. No request sent.','error')
      render()
      return
    }
    controller=new AbortController()
    const active=controller
    message='Checking the next three starts…'
    render()
    if(job!==record)return
    if(!checkInputs())return render()
    const timeout=setTimeout(()=>active.abort(),8000)
    try{
      // The last paint can cross either deadline. The plan was checked
      // above, so use only a constant-time clock check before dispatch.
      const sending=Date.now()
      if(!Window.inWindow(record,sending)||!clockOK(sending,performance.now())||
         !Window.inWindow(record,latest)){
        reset('The scheduled window passed or the clock changed. No request sent.','error')
        return render()
      }
      const payload=await Provider.download(record.url,window.fetch.bind(window),active.signal)
      if(job!==record)return
      if(!checkInputs())return render()
      const received=Date.now()
      const ended=performance.now()
      if(active.signal.aborted||!clockOK(received,ended)||!Window.clockOK(now,tick,received,ended)||ended-tick>=8000||
         received-now>=8000||!Window.inWindow(record,latest))throw Error('late')
      if(!Window.matches(record,draft,received))throw Error('changed')
      forecast=Rain.encodeForecast({received,payload})
      receipt={at:received,tick:ended}
      clearJob()
      message='Checked '+local(received,true)+' · Valid for up to two hours. Watering stays unchanged.'
      mode='live'
    }catch{
      if(job!==record)return
      reset('No usable forecast received. Check your connection and request a fresh forecast.','error')
    }finally{clearTimeout(timeout)}
    render()
  }
  function begin(later){
    if(mode==='loading'||job||!$('consent').checked||!consentFor)return
    // A click can cross the boundary before the next refresh or resume.
    const now=Date.now(),tick=performance.now()
    render(now)
    if(!consentFor||$(later?'later':'now').disabled)return
    try{
      const {area,lead}=consentFor
      const record=Window.start({draft,area,consent:true,later,now,tick,...(later?{lead}:{})})
      if(record.slot!==consentFor.slot||(later&&record.at!==consentFor.alarm))throw Error('changed')
      // Once a check is armed, subsequent edits must not bring back
      // fictional rain for this draft, even after clearing or cancelling.
      allowSamples=false
      reset('Checking once at '+local(record.at,true)+'. No changes to the timer.','pending')
      approvedArea=area
      jobLead=lead
      job=record
      render()
      request(record)
    }catch{
      reset('Check the plan, area and time before trying again.','error')
      render()
    }
  }
  function revise(){
    if(mode==='loading')return
    const interrupted=!!job
    clearJob()
    draft.rain=visibleRule()
    if(!draft.rain.enabled)reset('Rain advice is off.','off')
    else if(interrupted)reset('Check cancelled because a setting changed.','off')
    else if(!forecast)reset()
    render()
  }
  async function openFile(file){
    if(!file)return
    const id=++importId
    const area=$('area').value,rule=visibleRule(),lead=$('lead').value
    reset('Reading the draft on this device…','loading')
    render()
    try{
      if(file.size>2048)throw Error('size')
      const text=await file.text()
      if(id!==importId)return
      // A browser can restore values even while controls are disabled. A
      // real edit takes priority, but only after the file has finished.
      const current=visibleRule()
      if(area!==$('area').value||!sameRule(rule,current)||lead!==$('lead').value){
        draft.rain=current
        reset('Settings changed while opening the draft. The previous plan is still selected. Check it or open the draft again.','error')
        return render()
      }
      load(Draft.decode(text,Plan,Date.now()),'Opened draft')
    }catch{
      if(id!==importId)return
      reset('Could not open this draft. The previous plan is still selected.','error')
      render()
    }
  }
  $('open').onclick=()=>$('file').click()
  $('file').onchange=()=>{
    const file=$('file').files[0]
    $('file').value=''
    return openFile(file)
  }
  for(const id of ['chance','amount']){
    for(const opt of $(id).options){
      opt.value=opt.textContent
      opt.textContent+=id==='chance'?'%':' mm'
    }
    $(id).onchange=revise
  }
  $('lead').replaceChildren(...Window.leads.map(minutes=>{
    const choice=elem('option',minutes+' min')
    choice.value=String(minutes)
    return choice
  }))
  $('lead').value='30'
  $('lead').onchange=()=>{
    if(mode==='loading')return
    if(job)reset('Check cancelled because the time changed.','off')
    else clearJob()
    render()
  }
  $('rule').onchange=revise
  $('chartStart').onchange=()=>render()
  $('area').oninput=()=>{
    if(mode==='loading')return
    const changed=!!(job||forecast)
    reset(changed?'Area changed. Review the new coordinates.':'',changed||!draft.rain.enabled?'off':'sample')
    render()
  }
  $('consent').onchange=()=>{
    // A late change from the prior plan must neither cancel the selected
    // file nor grant permission to send the old plan's request.
    if($('consent').disabled){
      $('consent').checked=false
      consentFor=undefined
      return
    }
    consentFor=$('consent').checked?displayed:undefined
    render()
  }
  $('now').onclick=()=>begin(false)
  $('later').onclick=()=>begin(true)
  $('cancel').onclick=()=>{reset('Check cancelled. No further requests.','off');render()}
  $('clear').onclick=()=>{reset('Forecast cleared.','off');render()}
  $('download').onclick=()=>{
    render()
    if(!forecast||mode!=='live')return
    const url=URL.createObjectURL(new Blob([forecast],{type:'application/json'}))
    const link=elem('a','Save forecast')
    link.download='Garden-forecast-'+JSON.parse(forecast).received+'.json'
    link.href=url
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(()=>URL.revokeObjectURL(url),20000)
  }
  // Keep this independent of the one-shot forecast request. A fixed
  // interval from page load can miss the minute a draft run begins.
  let displayTimer
  function scheduleDisplay(now,latest=now){
    displayTimer=window.setTimeout(refreshDisplay,Math.min(30000-now%30000,30000-latest%30000))
  }
  function refreshDisplay(){
    window.clearTimeout(displayTimer)
    const now=Date.now()
    scheduleDisplay(now)
    render(now)
  }
  const close=()=>{
    window.clearTimeout(displayTimer)
    importId++
    reset('Check cleared.','off')
    $('area').value=''
    $('lead').value='30'
  }
  window.addEventListener('pagehide',close)
  window.addEventListener('pageshow',event=>{if(event.persisted)refreshDisplay()})
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshDisplay()})
  $('area').value=''
  scheduleDisplay(Date.now())
  load(initial.draft,initial.label,true)
}
