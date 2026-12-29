// This panel previews local times. Only a configured host can offer a timer read.
function weekly(snapshot){
  clearTimer()
  const saved=snapshot?.source==='local'
  showStep(5,'Watering programs',saved?snapshot.caption:'Try a watering plan with sample conditions. Your timer stays unchanged.')
  $('steps').hidden=true
  $('scenario').disabled=true
  const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
  const local=snapshot?.zone || Intl.DateTimeFormat().resolvedOptions().timeZone
  const defaultDays=[1,3,5]
  const chosen=new Set(saved?[0,1,2,3,4,5,6]:defaultDays)
  const times=['07:00','11:30','15:00','19:30']
  const defaultCycle={at:'07:00',every:3,unit:'days'}
  const delays=Array.from({length:7},(_,i)=>'<option value="'+i+'">'+(i===0?'Today (0 days)':i===1?'1 day':i+' days')+'</option>').join('')
  const timeId=i=>i===0?'planTime':'time'+(i+1)
  let mode='weekly',until=0
  const selectedMinutes=saved?snapshot.minutes:duration/60
  const choices=[
    ['good','Ready and idle','In this example, the timer is ready for a timed run.'],
    ['conflict','Overlaps another program','A scheduled run takes priority.'],
    ['rain','Rain hold','Watering is suspended for rain.'],
    ['offline','Bluetooth offline','A missing connection skips this run.'],
    ['busy','Valve already running','An existing run keeps its original end time.'],
    ['late','Bridge restarted late','Missed starts are skipped.'],
    ['duplicate','Same start seen twice','Duplicate starts are ignored.'],
    ['clock','Clock not synchronized','Check the clock before scheduling.'],
    ['stale','Status too old','Wait for fresh status. The missed run stays skipped.']
  ]
  const reasons={gap:'Clock jumps forward',repeat:'Clock repeats',shift:'Clock changes during run'}
  const cal=draw('M8 3v4m8-4v4M3 10h18M6 5h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3m2 9h.1m4 0h.1m4 0h.1')
  const durationChoices=allMinutes.map(v=>'<option value="'+v+'" '+(selectedMinutes===v?'selected':'')+'>'+minutesLabel(v)+'</option>').join('')
  const slots=times.map((initial,i)=>{
    const active=saved?i+1===snapshot.pair:i===0
    const time=saved&&active?snapshot.time:initial
    return '<div class="window"><label><input type="checkbox" id="enable'+i+'" '+(active?'checked':'')+'>Start '+(i+1)+'</label>'+
      '<input type="time" aria-label="Start '+(i+1)+' time" id="'+timeId(i)+'" step="60" value="'+time+'" '+(active?'':'disabled')+'><span class="unused">Off</span></div>'
  }).join('')
  $('page').innerHTML='<div class="programTabs" role="group" aria-label="Program type"><button id="weeklyMode" aria-pressed="true">Weekly</button><button id="cyclicMode" aria-pressed="false">Cyclic</button></div>'+
    '<p class="sub">A draft saves only the selected mode. Both modes share time zone and rain settings.</p>'+
    '<div id="weekPane"><div class="field" id="daysLabel">Days of the week</div><div class="days" role="group" aria-labelledby="daysLabel">'+days.map((d,i)=>'<button id="day'+i+'" aria-label="'+d+'" aria-pressed="'+chosen.has(i)+'">'+d.slice(0,2)+'</button>').join('')+'</div>'+
    '<div class="windows">'+slots+'</div><p class="sub">Every enabled start repeats on each selected day.</p></div>'+
    '<div id="cyclePane" hidden><div class="timing split"><label class="field">Start in<select id="startIn">'+delays+'<option value="calendar" disabled>Custom date</option></select></label>'+
    '<label class="field">First day<input id="anchor" type="date"></label></div>'+
    '<div class="timing split"><div class="field"><label class="cycleToggle"><input type="checkbox" id="cycleRepeats" checked>Repeat every</label><input aria-label="Repeat interval" type="number" min="1" max="30" step="1" id="interval" value="'+defaultCycle.every+'"></div>'+
    '<label class="field">Unit<select id="unit"><option value="days">Days</option><option value="hours">Hours</option></select></label></div>'+
    '<div class="timing split"><div class="field"><label class="cycleToggle"><input type="checkbox" id="startAtEnabled" checked>Start at</label><input type="time" aria-label="Start time" id="cycleTime" value="'+defaultCycle.at+'" step="60"></div>'+
    '<label class="field">Duration (hh:mm)<input id="cycleDuration" type="text" placeholder="00:15" autocomplete="off" spellcheck="false"></label></div>'+
    '<p class="sub" id="cycleNote" role="status"></p>'+
    '<details id="cyclePaste"><summary>Compare a Cyclic estimate</summary>'+
    '<p>Paste just the day count line from setup/weekly.py. Check that Galcon BT shows Cyclic and Days. This comparison stays in this tab.</p>'+
    '<label class="field">Cyclic estimate<textarea rows="2" id="cycleText" spellcheck="false" autocomplete="off" placeholder="Garden Cyclic estimate | …"></textarea></label>'+
    '<div class="weekActions"><button type="button" id="compareEstimate">Compare days</button></div>'+
    '<p id="cyclePasteMessage" role="status"></p></details><p id="cycleMatch" class="sub" role="status" hidden></p></div>'+
    '<div class="timing split" id="durationZone"><label class="field" id="weekDuration">Duration per start<select id="planMinutes">'+durationChoices+'</select></label>'+
    '<label class="field">Time zone<select id="planZone"></select></label></div>'+
    '<div class="countDemo"><div><b id="clockCaption">Sample countdown</b><output aria-live="off" id="exampleClock"></output></div><button id="exampleJump" hidden>+10 min</button><button id="examplePlay">Try run</button></div>'+
    '<details id="cycleCompare" hidden><summary>Compare cyclic plans</summary>'+
    '<p class="sub">Keep a reference here, then change a setting or open a draft. Compare both starts before rain or other skips.</p>'+
    '<div class="weekActions"><button type="button" id="pinCycle">Use this cycle as reference</button>'+
    '<button type="button" id="clearCycle" disabled>Clear reference</button></div>'+
    '<p id="cycleDiffStatus" role="status"></p><table id="cycleDiffTable" hidden></table>'+
    '<div id="cycleCheck" hidden><div class="weekActions"><button type="button" id="prepareCycle">Review one Cyclic change</button></div>'+
    '<div role="status"><p id="cycleCheckStatus"></p><div id="cycleProposal" hidden>'+
    '<section><b id="cycleEvery"></b><p id="cycleControls"></p><p id="cycleFirst"></p><p id="cycleFollowing"></p></section>'+
    '<p class="sub">Only the day intervals were checked on one GL7001A. The starts are projections. This review never reads or changes the timer.</p>'+
    '</div></div></div></details>'+
    '<details id="weekCompare"><summary>Compare weekly plans</summary>'+
    '<p class="sub">The comparison counts weekdays, local start times and duration. Rain rules are excluded.</p>'+
    '<div class="weekActions"><button type="button" id="pinWeek">Use this week as reference</button>'+
    '<button type="button" id="clearWeek" disabled>Clear reference</button></div>'+
    '<div id="weekDiff"><p id="weekDiffStatus" role="status"></p><table id="weekDiffTable" hidden></table></div>'+
    '<div id="weekCheck" hidden><div class="weekActions"><button type="button" id="prepareWeek">Review one Galcon BT change</button></div>'+
    '<p role="status" id="weekCheckStatus"></p>'+
    '<div id="weekProposal" hidden><label for="weekLine">Private comparison line</label>'+
    '<textarea id="weekLine" readonly rows="4" autocomplete="off" spellcheck="false"></textarea>'+
    '<p class="sub">Keep this local. Open Import Weekly estimate below to compare a reading with both plans. No schedule is sent.</p></div></div></details>'+
    '<details id="modeCompare" hidden><summary>Compare Weekly with Cyclic</summary>'+
    '<p role="status" id="modeDiffStatus"></p><table id="modeDiffTable" hidden></table></details>'+
    '<label class="field" for="planScenario">Simulate conditions</label><select id="planScenario">'+choices.map(([id,title])=>'<option value="'+id+'">'+title+'</option>').join('')+'</select>'+
    '<section id="programDifference" hidden><strong>Check the program before using rain advice</strong>'+
    '<p id="differenceText" role="status"></p><p id="differenceHelp">Estimates can be old. Check the saved program and next irrigation in Galcon BT.</p>'+
    '<div class="weekActions"><button type="button" id="discardCheck">Continue with draft only</button></div></section>'+
    '<section class="forecast"><label class="check"><input type="checkbox" id="rainOpt"><span><b>Rain advice</b><span class="sub">Check 12 full hours after each start. Watering stays unchanged.</span></span></label>'+
    '<div id="rainSettings" hidden><div id="forecastSource"><label>Sample forecast<select id="sky"><option value="mixed">Mixed week</option><option value="rain">Rainy</option><option value="dry">Dry</option><option value="stale">Out of date</option></select></label></div>'+
    '<p class="sub" id="forecastMessage" role="status"></p>'+
    '<div class="rules"><label>Chance at least<select id="chance"><option>40%</option><option selected>60%</option><option>80%</option><option>90%</option></select></label><label>Total at least<select id="amount"><option>1 mm</option><option selected>2 mm</option><option>3 mm</option><option>5 mm</option></select></label></div></div></section>'+
    '<section class="planBox" aria-label="Upcoming examples"><div class="planLabel">'+cal+'Next three times<button id="recalculate" type="button">Refresh</button></div><div id="occurrences"></div><small id="planAsOf"></small></section><p class="sub" id="planWhy"></p>'
  $('weekCompare').insertAdjacentHTML('afterend','<details id="weekImport"><summary>Import Weekly estimate</summary>'+
    '<p class="sub">Use the schedule line from setup/weekly.py. Keep device details out of this field. Choose the timer’s time zone above.</p>'+
    '<label class="field">Weekly estimate<textarea rows="2" id="estimateText" spellcheck="false" autocomplete="off" placeholder="Garden Weekly estimate | …"></textarea></label>'+
    '<div class="weekActions"><button type="button" id="reviewEstimate">Review estimate</button></div>'+
    '<p class="sub" role="status" id="estimateMessage"></p>'+
    '<div id="estimateReview" hidden><section><b id="estimateWhen"></b><p id="estimateDays"></p>'+
    '<p id="weeklyMatch" role="status" hidden></p></section>'+
    '<p class="sub">The timer may have returned old data. Using this estimate replaces the preview and clears its forecast. Rain advice starts off. The timer stays unchanged.</p>'+
    '<label class="check"><input type="checkbox" id="confirmEstimate">I checked the program in Galcon BT and confirmed the timer’s time zone.</label>'+
    '<div class="weekActions"><button type="button" id="useEstimate" disabled>Use as preview</button></div></div></details>')
  $('planWhy').insertAdjacentHTML('afterend','<details id="pauseCheck"></details>')
  const showPause=pausePanel($,Plan,Rain,()=>{
    example(true)
    rainNotice?.recheck()
  })
  const summary=document.createElement('section')
  summary.id='planSummary'
  summary.setAttribute('aria-label','Draft summary')
  summary.innerHTML='<div class="draftTitle">Draft program</div><strong></strong><p></p><div class="draftLine"></div><small></small>'
  $('intro').after(summary)
  const comparisonHead='<thead><tr><th scope="col">Setting</th><th scope="col">Reference</th><th scope="col">Preview</th></tr></thead>'
  function comparisonRow(name,left,right,review=false){
    const changed=left!==right
    return '<tr><th scope="row">'+name+'<span class="'+(review||changed?'different':'same')+'">'+
      (review?'Review':changed?'Different':'Match')+'</span></th><td>'+toText(left)+'</td><td>'+toText(right)+'</td></tr>'
  }
  // Keep the numbered draft rows alongside the sorted times used for totals.
  // A draft replaces the preview, but the reference belongs to this panel.
  let reference=null,previewWeek=null,reviewedPair,planEdits=0
  function clearMatch(){
    $('weeklyMatch').hidden=true
    $('weeklyMatch').textContent=''
    $('estimateReview').setAttribute('data-diff','false')
  }
  function clearProposal(){
    reviewedPair=undefined
    clearMatch()
    if($('weekPairSaved'))$('weekPairSaved').textContent=''
    $('weekProposal').hidden=true
    $('weekLine').value=''
    $('weekCheckStatus').textContent=''
  }
  function reviewProposal(){
    const draft=currentDraft({forSave:true})
    if(!reference||!previewWeek||mode!=='weekly'||pending()||
       JSON.stringify(draft)!==JSON.stringify(previewWeek.draft))throw Error('stale')
    return GardenDraft.weeklyReview(reference.draft,draft,Plan,Date.now())
  }
  function stillCurrent(){
    try{
      if(!$('weekProposal').hidden&&reviewProposal().line===$('weekLine').value&&
         reviewedPair?.key===JSON.stringify([reference.draft,previewWeek.draft]))return true
    }catch{}
    clearProposal()
    $('weekCheckStatus').textContent='Refresh and review the change again before copying.'
    return false
  }
  $('weekLine').oncopy=event=>{if(!stillCurrent())event.preventDefault()}
  $('weekLine').onfocus=stillCurrent
  $('prepareWeek').onclick=()=>{
    clearProposal()
    const status=$('weekCheckStatus')
    if(pending())return void(status.textContent=pendingMessage('and review again'))
    if(!reference||!previewWeek||mode!=='weekly')return
    try{
      const result=reviewProposal()
      // Re-reviewing identical values still creates a new review. An earlier
      // in-flight timer reading cannot attach its result to that review.
      reviewedPair={key:JSON.stringify([reference.draft,previewWeek.draft])}
      status.textContent=result.field+' differs. Check both Weekly plans in the same time zone. Only Start 4 is on.'
      $('weekLine').value=result.line
      $('weekProposal').hidden=false
    }catch(error){
      status.textContent=({
        row:'Only Start 4 can be on in both plans. Check the numbered rows in Galcon BT.',
        length:'Use 1–59 minutes in both plans for this comparison.',
        rain:'Use two plans with rain advice off. Rain rules cannot be checked against the timer.',
        clock:'Check both plans for a clock change. The review covers the next start on each selected weekday and at least three starts per plan.',
        zone:'Use the same timer time zone for both plans.',
        hour:'Keep the Start 4 hour unchanged. Only a minute change has been observed.',
        single:'Change just one setting in the preview. Choose duration, weekdays or the minute of Start 4.'
      })[error.message]||'Refresh and check both drafts before comparing.'
    }
  }
  function compareWeeks(clockTick=false){
    if(clockTick&&!$('weekProposal').hidden)stillCurrent()
    else clearProposal()
    const table=$('weekDiffTable'),status=$('weekDiffStatus')
    $('pinWeek').disabled=!previewWeek
    $('clearWeek').disabled=!reference
    table.hidden=!reference||!previewWeek
    $('weekCheck').hidden=table.hidden
    if(table.hidden){
      table.innerHTML=''
      status.textContent=mode!=='weekly'?'Choose Weekly to compare plans.':
        !previewWeek?'Correct the weekly plan before comparing.':
        'Set a reference, then edit the week or switch to Cyclic to compare the next three starts.'
      return
    }
    const cells=key=>'<td>'+toText(reference[key])+'</td><td>'+toText(previewWeek[key])+'</td>'
    let differences=0
    const rows=[['Days','days'],['Start times','starts'],['Per start','duration']].map(([name,key])=>{
      if(reference[key]!==previewWeek[key])differences++
      return comparisonRow(name,reference[key],previewWeek[key])
    }).join('')
    const zoneChanged=reference.zone!==previewWeek.zone
    const differentRows=reference.starts===previewWeek.starts&&
      reference.draft.plan.starts.some((time,i)=>time!==previewWeek.draft.plan.starts[i])
    const count=differences===0?(differentRows?'Days, times and duration match.':zoneChanged?'Local settings match.':'All three settings match.'):
      differences===1?'1 setting differs.':differences+' settings differ.'
    status.textContent=count+(differentRows?' The same times use different start rows.':'')+
      (zoneChanged?' Time zones differ. Actual start times and rain advice can change.':'')
    const zones=zoneChanged?comparisonRow('Time zone',reference.zone,previewWeek.zone):''
    table.innerHTML='<caption>Weekly totals are before rain and other skips.</caption>'+
      comparisonHead+
      '<tbody>'+rows+'</tbody><tfoot>'+zones+'<tr><th scope="row">Per week</th>'+cells('total')+'</tr></tfoot>'
  }
  $('pinWeek').onclick=()=>{
    if(pending()){
      clearProposal()
      $('weekDiffStatus').textContent=pendingMessage('before setting a reference')
      return
    }
    // Restored form controls can change without an input event.
    example()
    if(!previewWeek)return
    reference={...previewWeek}
    compareWeeks()
  }
  $('clearWeek').onclick=()=>{reference=null;example(true)}
  let cycleReference=null,previewCycle=null,reviewedCycle,referenceUntil=Infinity
  let cycleMatchOrigin
  function clearCycleMatch(){
    cycleMatchOrigin=undefined
    $('cycleMatch').hidden=true
    $('cycleMatch').textContent=''
  }
  function matchInterval(proposal,days,origin){
    // This label compares intervals only. Detailed estimates have their own table.
    // Require the exact review that was visible when this comparison began.
    if(!proposal||proposal!==reviewedCycle||$('cycleProposal').hidden)return
    const interval=days===proposal.reference?'reference':days===proposal.preview?'preview':null
    cycleMatchOrigin=origin
    $('cycleMatch').textContent=origin+' estimate · '+(interval?
      'The day count matches the '+interval+' interval.':'Neither interval matches.')
    $('cycleMatch').hidden=false
  }
  function clearCycleReview(message=''){
    clearCycleMatch()
    reviewedCycle=undefined
    if($('cyclePairSaved'))$('cyclePairSaved').textContent=''
    $('cycleProposal').hidden=true
    $('cycleCheckStatus').textContent=message
    for(const id of ['cycleEvery','cycleControls','cycleFirst','cycleFollowing'])$(id).textContent=''
  }
  function reviewCycle(now,renew=false){
    if(pending())return clearCycleReview(pendingMessage('and review again'))
    if(!cycleReference||!previewCycle||mode!=='cyclic')return clearCycleReview()
    try{
      const draft=currentDraft({forSave:true})
      const result=GardenDraft.cyclicReview(cycleReference.draft,draft,Plan,now)
      const {zone,delay,first,at,minutes,reference:left,preview:right}=result
      if(displayedDelay!==String(delay)||$('startIn').value!==displayedDelay)throw Error('stale')
      // A passive clock check must never approve different inputs.
      const signature=JSON.stringify([cycleReference.draft,draft])
      if(!$('cycleProposal').hidden){
        if(reviewedCycle?.signature!==signature)throw Error('stale')
        if(!renew)return
      }
      clearCycleMatch()
      reviewedCycle={signature,reference:left.every,preview:right.every}
      $('cycleCheckStatus').textContent=''
      $('cycleEvery').textContent='Galcon BT · Every '+left.every+' days → '+right.every+' days'
      $('cycleControls').textContent='Start in '+delay+' day · Start at '+at+' · Duration '+durationText(minutes)
      $('cycleFirst').textContent='First start · '+first+' at '+at+' ('+zone+')'
      $('cycleFollowing').textContent='Following start · '+left.following+' at '+at+' → '+right.following+' at '+at
      $('cycleProposal').hidden=false
    }catch(error){
      clearCycleReview(({
        interval:'Use 3, 4 or 6 days in both plans. Hourly intervals have not been confirmed.',
        single:'Change only Every. Keep the same first date, start time and duration.',
        zone:'Use the same garden time zone in both plans.',
        rain:'Use two plans with rain advice off for this comparison.',
        length:'Use a duration of 1–59 minutes for this comparison.',
        hour:'Choose a start on the hour in both plans, such as 07:00.',
        delay:'The day interval trial used Start in 1 day. Both first dates must be tomorrow in the garden’s time zone.',
        clock:'A clock change affects these starts. Check both plans before comparing.'
      })[error.message]||'Choose Refresh and check the controls before reviewing again.')
    }
  }
  // A suspended tab or limited host may not have delivered its calendar tick.
  $('cycleCompare').ontoggle=()=>{if(mode==='cyclic'&&$('cycleCompare').open)example(true)}
  $('prepareCycle').onclick=()=>{
    if(mode!=='cyclic')return
    const now=Date.now()
    example(true,now)
    reviewCycle(now,true)
  }
  function compareCycles(now,clockTick=false){
    const table=$('cycleDiffTable'),status=$('cycleDiffStatus')
    const left=cycleReference,right=previewCycle
    $('pinCycle').disabled=!right
    $('clearCycle').disabled=!left
    referenceUntil=Infinity
    table.hidden=!left||!right
    $('cycleCheck').hidden=table.hidden
    if(!clockTick||table.hidden)clearCycleReview()
    table.innerHTML=''
    if(table.hidden){
      status.textContent=!right?'Choose a valid cyclic plan to compare.':'Set a reference, then edit the cycle or switch to Weekly to compare the next three starts.'
      return
    }
    // Project the two fixed first dates from one instant, including after sleep.
    const future=plan=>Plan.cyclic({...plan,now,count:2})
    let a,b
    try{a=future(left);b=future(right)}catch{}
    if(a?.length!==2||b?.length!==2){
      $('cycleCheck').hidden=table.hidden=true
      clearCycleReview()
      status.textContent='Unable to compare these dates. Check both plans.'
      return
    }
    referenceUntil=a[0].utc??0
    const text=slot=>slot.date+' '+slot.at+(slot.reason?' · Review':'')
    const interval=plan=>plan.every+' '+(plan.every===1?plan.unit.slice(0,-1):plan.unit)
    const start=plan=>plan.first+' '+plan.at
    const zone=plan=>plan.zone.replaceAll('_',' ')
    const zones=left.zone!==right.zone
    // Identical local clock labels can name different instants or a skipped time.
    const slotRow=(label,i)=>comparisonRow(label,text(a[i]),text(b[i]),zones||a[i].reason||b[i].reason)
    const reviewFirst=(plan,slot)=>slot.reason&&plan.first===slot.date&&plan.at===slot.at
    const flags=[]
    if(left.unit!==right.unit)flags.push('Units differ.')
    if(zones)flags.push('Time zones differ. Compare local times with care.')
    if([...a,...b].some(row=>row.reason))flags.push('Review the clock change before relying on these times.')
    else if(!zones&&a[0].utc===b[0].utc&&a[1].utc!==b[1].utc)flags.push('The next start matches, but the following start differs.')
    const same=['first','at','every','unit','minutes','zone'].every(k=>left[k]===right[k])
    status.textContent=flags.join(' ')||(same?'All cycle settings match.':'Cycle settings differ.')
    table.innerHTML='<caption>Local times in '+(zones?'each plan’s time zone':toText(zone(left)))+'. Preview only.</caption>'+
      comparisonHead+'<tbody>'+
      comparisonRow('Repeat every',interval(left),interval(right))+
      comparisonRow('First start',start(left),start(right),zones||reviewFirst(left,a[0])||reviewFirst(right,b[0]))+
      comparisonRow('Duration',durationText(left.minutes),durationText(right.minutes))+
      (zones?comparisonRow('Time zone',zone(left),zone(right)):'')+
      '</tbody><tfoot>'+slotRow('Next start',0)+slotRow('Following start',1)+'</tfoot>'
    if(!$('cycleProposal').hidden)reviewCycle(now)
  }
  $('pinCycle').onclick=()=>{
    if(pending())return void($('cycleDiffStatus').textContent=pendingMessage('before setting a reference'))
    example()
    if(!previewCycle)return
    cycleReference={...previewCycle}
    compareCycles(Date.now())
  }
  $('clearCycle').onclick=()=>{cycleReference=null;example(true)}
  // Compare both calendars from the same instant. A matching next run alone
  // says nothing about subsequent repeats or the program stored on a timer.
  let otherModeUntil=Infinity
  $('modeCompare').ontoggle=()=>{if($('modeCompare').open)example(true)}
  function compareModes(now,restored=false){
    const left=(mode==='weekly'?cycleReference:reference)?.draft
    const right=(mode==='weekly'?previewWeek:previewCycle)?.draft
    const panel=$('modeCompare'),status=$('modeDiffStatus'),table=$('modeDiffTable')
    otherModeUntil=Infinity
    panel.hidden=!left
    table.hidden=true
    table.innerHTML=''
    status.textContent=''
    if(!left)return
    if(!right||restored){
      status.textContent=restored?'Refresh the preview to compare the current settings.':'Correct the preview before comparing programs.'
      return
    }
    const project=({mode,zone,plan,minutes})=>Plan[mode]({...plan,zone,minutes,now,count:3})
    let a,b
    try{a=project(left);b=project(right)}catch{}
    if(a?.length!==3||b?.length!==3){
      status.textContent='Check both calendars before comparing programs.'
      return
    }
    otherModeUntil=a[0].utc??0
    const zones=left.zone!==right.zone
    const clocks=[...a,...b].some(row=>row.reason)
    const firstDifference=a.findIndex((row,i)=>row.utc!==b[i].utc)
    const notes=[]
    if(zones)notes.push('Time zones differ. Review the local times in each column.')
    if(clocks)notes.push('Review the clock change before comparing these starts.')
    if(!zones&&!clocks)notes.push(firstDifference<0?'The next three starts match. Later dates can differ.':
      ['The next start differs.','The next start matches. The following start differs.',
       'The first two starts match. The third start differs.'][firstDifference])
    if(left.minutes!==right.minutes)notes.push('The duration per start differs.')
    status.textContent=notes.join(' ')
    const repeat=({mode,plan})=>mode==='weekly'?
      'Weekly · '+(plan.days.length===7?'Every day':plan.days.slice().sort().map(d=>days[d].slice(0,3)).join(', ')):
      'Cyclic · Every '+plan.every+' '+(plan.every===1?plan.unit.slice(0,-1):plan.unit)
    const stamp=row=>row.date+' '+row.at+(row.reason?' · Review':'')
    table.innerHTML='<caption>Projected local times before rain or other skips. The timer stays unchanged.</caption>'+
      comparisonHead+'<tbody>'+comparisonRow('Program',repeat(left),repeat(right))+
      comparisonRow('Time zone',left.zone,right.zone)+
      comparisonRow('Per start',durationText(left.minutes),durationText(right.minutes))+'</tbody><tfoot>'+
      ['Next start','Following start','Third start'].map((name,i)=>
        comparisonRow(name,stamp(a[i]),stamp(b[i]),zones||a[i].reason||b[i].reason)).join('')+'</tfoot>'
    table.hidden=false
  }
  function cycleSummary(draft){
    return {...draft.plan,zone:draft.zone,minutes:draft.minutes,draft}
  }
  function weekSummary(draft){
    const {days:selected,starts}=draft.plan
    const times=starts.filter(Boolean).sort()
    return {draft,zone:draft.zone.replaceAll('_',' '),
      days:selected.map(i=>days[i].slice(0,3)).join(', '),starts:times.join(', '),
      duration:draft.minutes+' min',total:draft.minutes*times.length*selected.length+' min'}
  }
  function summarize(items,minutes,starts,from,clockTick,restored=false){
    const daily=chosen.size===7
    const running=starts.filter(Boolean).sort()
    const isWeek=mode==='weekly'
    const first=items[0]
    const count=isWeek?running.length:1
    const number=Number($('interval').value)
    const unit=$('unit').value
    const weekdays=Array.from(chosen).sort().map(i=>days[i].slice(0,3))
    previewWeek=items.length&&isWeek?weekSummary(currentDraft()):null
    compareWeeks(clockTick)
    previewCycle=items.length&&!isWeek?cycleSummary(currentDraft()):null
    compareCycles(from,clockTick)
    compareModes(from,restored)
    summary.querySelector('strong').textContent=items.length?(isWeek?
      (daily?'Every day':weekdays.join(' · ')):
      ('Every '+(number===1?unit.slice(0,-1):number+' '+unit))):'Review your plan'
    summary.querySelector('p').textContent=items.length?(isWeek?
      count+' start'+(count===1?'':'s')+' × '+minutesLabel(minutes)+' per watering day':
      minutesLabel(minutes)+' per cycle starting '+$('anchor').value+' at '+$('cycleTime').value):'Resolve the issue shown in the preview.'
    summary.querySelector('small').textContent=items.length?
      (isWeek?'Weekly total before skips · '+minutesLabel(minutes*count*chosen.size):
      'First preview · '+first.date+' at '+first.at):''
    const line=summary.querySelector('.draftLine')
    line.replaceChildren()
    const sequence=items.length?(isWeek?running:new Set(items.map(item=>item.at))):[]
    for(const start of sequence){
      const [h,m]=start.split(':').map(Number)
      const mark=document.createElement('i')
      mark.style.left=(h*60+m)/14.4+'%'
      mark.title=start
      line.append(mark)
    }
  }
  const alternatives=Intl.supportedValuesOf?.('timeZone')||
    ['Africa/Nairobi','Europe/Amsterdam','America/New_York','Asia/Tokyo','Australia/Sydney']
  function addZone(z){
    try{Plan.localDate(z,Date.now())}catch{return false}
    if(!Array.from($('planZone').options).some(opt=>opt.value===z))$('planZone').append(new Option(z.replaceAll('_',' '),z))
    return true
  }
  // The garden may be in a different zone from this browser. Populate from
  // its own list without constructing hundreds of calendars per panel.
  for(const z of new Set([local,'UTC',...alternatives])){
    if(z==='UTC'||z.includes('/'))$('planZone').append(new Option(z.replaceAll('_',' '),z))
  }
  let cycleOpened=false,displayedDelay
  const durationText=minutes=>String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0')
  function planLength(){
    if(mode==='weekly')return Number($('planMinutes').value)
    const raw=$('cycleDuration').value
    if(!/^([01]?\d|2[0-3]):[0-5]\d$/.test(raw))return null
    const [h,m]=raw.split(':').map(Number)
    return h*60+m
  }
  function cyclePlan(){
    return {first:$('anchor').value,at:$('startAtEnabled').checked?$('cycleTime').value:null,
      unit:$('unit').value,every:$('cycleRepeats').checked?Number($('interval').value):null}
  }
  function resetCycle(minutes){
    $('cycleRepeats').checked=true
    $('startAtEnabled').checked=true
    $('cycleDuration').value=durationText(minutes)
  }
  function renderCycle(zone,now,clockTick){
    // Detect a silent restore before recalculating the shortcut from First day.
    const restored=clockTick&&$('startIn').value!==displayedDelay
    let delay=-1
    try{delay=Plan.startInDays(zone,now,$('anchor').value)}catch{}
    $('startIn').value=delay>=0&&delay<=6?String(delay):'calendar'
    displayedDelay=restored?undefined:$('startIn').value
    const {every,at}=cyclePlan()
    $('interval').disabled=$('unit').disabled=every===null
    $('cycleTime').disabled=at===null
    const message=every===null?'Repeat is off. No repeating preview is available.':
      at===null?'Start at is off. The timer’s first start is unknown.':
      'Start in sets a date in the selected time zone. Drafts keep that date. Only future times are shown.'
    $('cycleNote').textContent=message+(at!==null&&every!==null&&every>0&&(every<3||every>12)?
      ' This interval is outside the 3 to 12 range reported in Galcon BT.':'')
  }
  // A positive value is the duration on the idle display. Keep the
  // result of a played sample until the user explicitly edits or refreshes.
  let idleMinutes=0
  function paint(left,caption){
    const text=clock(left)
    screenTime(text)
    $('exampleClock').textContent=text
    $('clockCaption').textContent=caption
    $('exampleJump').hidden=!until
    $('examplePlay').textContent=until?'End demo':'Try run'
  }
  function end(caption){
    clearInterval(renderTimer)
    until=0
    paint(0,caption)
  }
  function tick(){
    const left=Math.ceil((until-performance.now())/1000)
    if(left<=0)return end('Finished · sample')
    paint(left,'Time left · sample')
  }
  $('examplePlay').onclick=()=>{
    if(until)return end('Stopped · sample')
    // A browser can restore a duration without an input event. Recheck
    // the plan before starting the example, without authorizing Store.
    if(!previewMatches(currentDraft()))example(true)
    if($('examplePlay').disabled)return
    idleMinutes=null
    until=performance.now()+60000*planLength()
    renderTimer=setInterval(tick,250)
    tick()
  }
  $('exampleJump').onclick=()=>{if(until){until-=600000;tick()}}
  // A null source explicitly selects examples. Pending and failed files must
  // never use the previous import or fall back to fictional rain advice.
  let area,forecastSource=null,forecastRevision=0,stopPreviewClock,samplePlan,cancelDraft
  // A draft carries rain thresholds only. Do not infer permission to show
  // fictional totals when a file is cleared or a stored plan is reopened.
  const chooseForecast={reason:'choose',message:'No forecast selected. Choose Open forecast or Use sample.'}
  const settingsHold={reason:'settings',message:'Reopen Plugin Config and check the saved timer and draft before reviewing rain or pause coverage.'}
  function holdAdvice(){
    if(forecastSource===settingsHold)return
    // Replace even a pending file job. A late reply, a different draft or
    // clearing a comparison cannot confirm this editor's saved settings.
    area?.release()
    forecastSource=settingsHold
    $('forecastSource').hidden=true
    example(true)
  }
  function selectForecast(source){
    if(forecastSource===settingsHold)return
    cancelDraft?.()
    area?.changeSource()
    forecastSource=source
    if(!source)samplePlan=undefined
    forecastRevision++
  }
  // One local clock follows the selected calendar and any fresh forecast.
  // The countdown is independent. Never move the saved first day on a tick.
  const maxForecastAge=Rain.maxAge
  const observedTime=Rain.pageClock()
  function watchPreview(from,zone,first,age,latest){
    stopPreviewClock?.()
    const file=age!==undefined
    if(!file&&mode==='weekly'&&!first&&!$('pauseCheck').open)return
    if(!Number.isSafeInteger(from)||typeof setTimeout!=='function'||typeof clearTimeout!=='function')return
    const id=file?'forecastFile':mode==='weekly'?'weekPane':'cyclePane',panel=$(id)
    // Back/forward navigation may restore individual controls silently, even
    // without moving the calendar beyond a start. Redraw from those inputs
    // without approving the change for Store or a comparison export.
    const inputState=()=>JSON.stringify([currentDraft(),$('planScenario').value,
      $('sky').value,mode==='cyclic'?$('startIn').value:null])
    const inputs=inputState()
    let day
    if(!file)try{day=Plan.localDate(zone,from)}catch{return}
    const nextMinute=now=>60000-now%60000
    const calendarDelay=Math.min(nextMinute(from),nextMinute(latest))
    const delay=file?Math.min(calendarDelay,nextMinute(age),maxForecastAge+1-age):calendarDelay
    function changed(now){
      // A resumed panel can have advanced in elapsed time alone.
      if(file||$('pauseCheck').open||now<from||now>=referenceUntil||now>=otherModeUntil||inputs!==inputState())return true
      if(Plan.localDate(zone,now)!==day)return true
      if(!first)return false
      if(first.utc!==undefined)return now>=first.utc||(latest<first.utc&&observedTime(now,performance.now())>=first.utc)
      // A skipped or repeated local time has no unique UTC instant.
      const next=Plan[mode]({...currentDraft().plan,zone,minutes:planLength(),now,count:1})[0]
      return next?.date!==first.date||next.at!==first.at
    }
    function refresh(){
      if(stopPreviewClock!==stop)return
      if(panel.isConnected===false||panel!==$(id))return stop()
      const now=Date.now()
      let update=true
      try{update=changed(now)}catch{}
      if(update)return example(true)
      reconcileDays()
      // The forecast window can open or close while the next start stays fixed.
      area?.tick()
      if(stopPreviewClock!==stop)return
      // A pinned reference can cross a clock change before the visible plan.
      if(!$('weekProposal').hidden)stillCurrent()
      if(!$('cycleProposal').hidden)reviewCycle(now)
      clearTimeout(timer)
      // Even an unchanged sample can reach a start on the elapsed clock.
      timer=setTimeout(refresh,Math.min(nextMinute(now),nextMinute(observedTime(now,performance.now()))))
    }
    function resume(){if(!document.hidden)refresh()}
    function stop(){
      clearTimeout(timer)
      document.removeEventListener?.('visibilitychange',resume)
      document.defaultView?.removeEventListener?.('pageshow',resume)
      stopPreviewClock=undefined
    }
    let timer=setTimeout(refresh,delay)
    document.addEventListener?.('visibilitychange',resume)
    document.defaultView?.addEventListener?.('pageshow',resume)
    stopPreviewClock=stop
  }
  // A forecast may already have aged on disk or while the page was asleep.
  function ageOf(source,elapsed,latest){
    return Math.max(latest,source.began+Math.ceil(elapsed-source.tick))-source.data.received
  }
  function showForecast(from,elapsed,latest){
    const message=$('forecastMessage')
    // A draft import supersedes the earlier file even if the draft fails.
    // Let an outstanding read settle before releasing its pending guard.
    if(forecastSource?.replaced&&!forecastSource.loading)forecastSource=chooseForecast
    const selected=$('rainOpt').checked&&forecastSource
    $('sky').disabled=!!selected
    if($('useSample'))$('useSample').hidden=!selected
    const data=forecastSource?.data
    if(!data){
      message.textContent=selected?.message||''
      return
    }
    const {began,tick}=forecastSource
    // Include the age on disk, then count the read and any time in the panel.
    const age=ageOf(forecastSource,elapsed,latest)
    const received=new Date(data.received).toISOString().slice(0,16).replace('T',' ')
    const fresh=Number.isSafeInteger(from)&&from>=data.received&&age<=maxForecastAge
    const clockChanged=fresh&&!Rain.clockOK(began,tick,from,elapsed,forecastSource.last)
    const freshness=clockChanged?'Clock changed. Check the time on this device and open a fresh forecast.':
      fresh?Math.floor(age/60000)+' min ago':forecastSource.online?'Out of date. Check again.':'Out of date. Open a fresh file.'
    // Keep these addresses copyable in the offline editor. The file contains
    // numeric weather observations only and never supplies links or markup.
    message.textContent=(forecastSource.online?'One-time forecast':'Imported forecast')+' · Open-Meteo (CC BY 4.0) · Received '+received+' UTC · '+freshness+
      '\nGarden calculates the rain advice.\nhttps://open-meteo.com/ · https://creativecommons.org/licenses/by/4.0/'
    if(fresh&&!clockChanged){
      forecastSource.last=from
      return age
    }
    // Correcting the clock cannot revive advice for an earlier start.
    forecastSource={reason:clockChanged?'clock':'stale',message:message.textContent}
  }
  const forecastIssues={coverage:'Incomplete 12-hour coverage',stale:'Forecast out of date',
    choose:'Choose a forecast to check this start.',
    settings:'Check the saved timer and draft.',
    program:'Check the program in Galcon BT.',
    preview:'Check the draft and choose Refresh.',
    started:'This start may already have passed. Check Galcon BT.',
    clock:'Check the device clock',loading:'Opening forecast…'}
  function assessRain(row,samples,from,enabled,chance,minimum,ctx,ageNow){
    if(!enabled||row.reason)return {decision:'off'}
    const policy={enabled,kind:'garden',at:row.utc,chance,minimum}
    if(forecastSource){
      if(!forecastSource.data)return {decision:'review',reason:forecastSource.reason}
      return Rain.assess({...policy,asOf:from,...forecastSource.data,ageNow})
    }
    // Keep overlapping hours identical. In Mixed week the third distinct
    // window still demonstrates an expired forecast.
    const firstHour=Math.ceil(row.utc/3600000)
    if(!samples.has(firstHour)){
      const sky=$('sky').value
      const scenario=sky==='mixed'&&firstHour===samplePlan.expiredHour?'stale':sky
      samples.set(firstHour,Rain.example(row.utc,scenario,samplePlan.start))
    }
    return Rain.atStart(Plan,row,ctx,{...policy,...samples.get(firstHour)})
  }
  const label=new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',weekday:'short',day:'numeric',month:'short'})
  // Only the file-capable editors have a breakdown. Reuse each row's
  // assessment, including its coverage, clock and recheck decisions.
  let rainPlan
  function showHours(rows=[],key,chance,minimum){
    if(!fullEditor)return
    const box=$('rainBreakdown'),picker=$('rainStart'),table=$('rainHours')
    const note=$('rainRule'),caption=$('rainCaption')
    box.hidden=!rows.length
    // Follow a single instant as earlier starts pass, never a list index.
    const selected=key===rainPlan&&rows.find(r=>String(r.utc)===picker.value)
    rainPlan=rows.length?key:undefined
    if(!selected)box.open=false
    if(!rows.length){
      picker.innerHTML=table.innerHTML=note.textContent=caption.textContent=''
      picker.value=''
      return
    }
    const row=selected||rows[0],{zone,forecast}=row
    const options=rows.map(r=>'<option value="'+r.utc+'">'+toText(label.format(new Date(r.date+'T12:00Z'))+
      ' · '+r.at+(r.number?' · Start '+r.number:''))+'</option>').join('')
    if(picker.innerHTML!==options)picker.innerHTML=options
    picker.value=String(row.utc)
    const local=new Intl.DateTimeFormat('en-GB',{timeZone:zone,hourCycle:'h23',day:'numeric',month:'short',
      hour:'2-digit',minute:'2-digit',timeZoneName:'shortOffset'})
    const offset=t=>local.formatToParts(t).find(p=>p.type==='timeZoneName').value
    // As on Rain Check, timestamps label the end of the preceding UTC
    // hour. Rain.assess has verified all twelve consecutive entries.
    const hourly=forecastSource.data.payload.hourly
    const start=hourly.time.indexOf((Math.ceil(row.utc/3600000)+1)*3600)
    const changed=offset(row.utc)!==offset(hourly.time[start+11]*1000)
    const rule=(rainAlert===draftHold?'Forecast only. '+draftHold:
      rainAlert?'Forecast only. Check Rain off in Galcon BT before using rain advice.':
      (forecast.refreshBeforeStart?'Recheck before this start. The forecast expires first. ':'')+
      forecast.mm+' mm counted toward '+minimum+' mm. Rain and showers count at '+chance+'% chance or higher.')+
      (changed?' Clock change in this window. Follow the GMT offsets.':'')
    if(note.textContent!==rule)note.textContent=rule
    caption.textContent='12 full hours after '+local.format(row.utc)+' · '+zone+(forecastSource.online?' · One-time Open-Meteo forecast':' · Imported Open-Meteo forecast')
    const body=Array.from({length:12},(_,n)=>{
      const i=start+n,when=local.format(hourly.time[i]*1000-3600000)
      const mm=hourly.rain[i]+hourly.showers[i],probability=hourly.precipitation_probability[i]
      const amount=mm>0&&mm<1e-6?'&lt;0.000001':Number(mm.toFixed(6))
      const counts=!rainAlert&&mm>0&&probability>=chance
      return '<tr'+(counts?' class="counts"':'')+'><th scope="row">'+toText(when)+'</th><td>'+amount+
        '</td><td>'+probability+'%</td><td>'+(rainAlert?'—':counts?'Yes':mm?'No':'Dry')+'</td></tr>'
    }).join('')
    if(table.innerHTML!==body)table.innerHTML=body
  }
  function sampleWeather(key,planned,settings){
    // Find three distinct forecast windows, even when all four daily rows
    // share an hour and a clock change makes one day's hours ambiguous.
    const hours=new Set()
    let start,cursor=settings.now
    function include(rows){
      for(const row of rows){
        if(row.reason)continue
        start??=row.utc
        cursor=row.utc
        hours.add(Math.ceil(row.utc/3600000))
      }
    }
    include(planned)
    for(let page=0;hours.size<3&&page<2&&cursor<Date.UTC(2100,0,1);page++){
      const now=cursor
      include(Plan[mode]({...settings,now,count:12}))
      if(cursor<=now)break
    }
    return {key,start,expiredHour:Array.from(hours)[2]}
  }
  // Remember each comparison in this panel only. A match covers just the
  // fields the estimate can report. It cannot authorize or change anything.
  const comparisons={weekly:new Map(),cyclic:new Map()}
  const rainCheck='Could not confirm idle. In Galcon BT, check Rain off and Status → Next irrigation.'
  let pastedCycle,rainAlert=''
  const draftHold='To check rain advice for a remembered draft, choose Read stored program.'
  const rainReviewSteps='Check Rain off and Status → Next irrigation in Galcon BT. Disconnect the app and choose Read stored program before using rain advice.'
  // Both a refused program check and a nonzero indicator apply across drafts.
  // Only a new full program check on the same visible visit can retire it.
  function rainReview(includeDraft=false){
    if(!rainAlert&&includeDraft!==true)return
    const snapshot=()=>JSON.stringify([revision,forecastRevision,programInputs(),files.encode(),
      includeDraft===true?$('startIn').value:null])
    try{
      const before=snapshot()
      return ()=>before===snapshot()
    }catch{return}
  }
  function planKey({mode,zone,plan,minutes}){
    return JSON.stringify([mode,zone,plan,minutes])
  }
  const weeklyTiming=(plan,minutes)=>JSON.stringify([plan.days,plan.starts,minutes])
  function comparedTiming(plan,minutes){
    if(mode==='weekly')return weeklyTiming(plan,minutes)
    // A disabled repeat or an Hours interval cannot match a day count.
    return plan.unit==='days'?plan.every:'hours'
  }
  // A focused read can contradict a match even if its tab closed. A
  // superseded reply cannot establish a new match on either tab. Keep
  // independent pasted warnings and leave draft-only tabs alone.
  function focusedReading(pattern,refusal){
    area?.clearMatch()
    if(refusal==='rain-indicator'||refusal==='check-rain'){
      // A refused program read reports no indicator value. Preserve any
      // earlier explicit warning without inferring that a pause is active.
      if(refusal==='rain-indicator')rainAlert='A pause may be active. '+rainReviewSteps
      else if(!rainAlert||rainAlert===draftHold)rainAlert='Could not confirm idle. '+rainReviewSteps
      example(true)
      return
    }
    let redraw=false
    for(const [type,checks] of Object.entries(comparisons)){
      if(type===pattern||(!checks.has('Stored')&&!checks.has('Timer')))continue
      const prior=checks.get('Timer')
      if(refusal==='unavailable'){
        // A day-only reader can retry its own check but cannot settle
        // a full comparison or clear an independent Rain off warning.
        if(type==='cyclic'&&!checks.has('Stored')&&!prior.cycleKey){
          if(!prior.text)checks.set('Timer',{refusal})
          if(type===mode)redraw=true
          continue
        }
      }
      checks.set('Stored',refusal?{refusal}:pattern?{focused:true}:{interrupted:true})
      if(type===mode)redraw=true
    }
    if(redraw)example(true)
  }
  function compareEstimate(source,message,day){
    const origin=source?'Timer':'Pasted',draft=currentDraft()
    const item=message?
      {key:planKey(draft),text:origin+' estimate '+message}:
      {matched:comparedTiming(draft.plan,draft.minutes),zone:draft.zone}
    if(day){
      item.zone=draft.zone
      item.cycleKey=planKey(draft)
      item.day=day
    }
    // A focused timer comparison can replace a pattern warning for the same
    // mode. A pasted line or a legacy day count cannot settle all fields.
    if(source&&(mode==='weekly'||day))comparisons[mode].delete('Stored')
    comparisons[mode].set(origin,item)
    example(true)
    return !item.changed
  }
  // Weekly imports remain available from Cyclic. Check a reviewed estimate
  // against Weekly on return. Only a Weekly comparison can lift a hold.
  function rememberWeekly(source,plan,minutes,zone){
    const origin=source?'Timer':'Pasted',previous=comparisons.weekly.get(origin)
    if(previous?.text||previous?.changed||previous?.zoneChanged)return
    const matched=weeklyTiming(plan,minutes)
    if(previous?.matched!==matched)
      comparisons.weekly.set(origin,{matched,zone,fromCycle:true,changed:!!previous})
  }
  // The stored delay has no date or zone. Only project it within the
  // same garden day and keep the assumed first date visible for review.
  function storedDraft(record,started,now,zone){
    if(record.pattern==='weekly')return GardenDraft.estimate(record.line,zone,Plan,now)
    if(record.pattern!=='cyclic'||Plan.localDate(zone,now)!==Plan.localDate(zone,started))throw Error('date')
    const {days:every,at,minutes,delay}=record
    const plan={first:Plan.firstDay(zone,now,delay),at,unit:'days',every}
    return GardenDraft.encode({version:1,mode:'cyclic',zone,minutes,plan,
      rain:{enabled:false,chance:60,minimum:2}},Plan,now)
  }
  const programZone=()=>$('planZone').value
  // Include the inactive tab and disabled starts. A browser can restore
  // these fields without firing a change event or updating the draft.
  const programInputs=()=>JSON.stringify([times.map((_,i)=>[$('enable'+i).checked,$(timeId(i)).value]),
    $('planMinutes').value,$('anchor').value,mode==='cyclic'?$('startIn').value:null,$('cycleTime').value,$('interval').value,
    $('unit').value,$('cycleRepeats').checked,$('startAtEnabled').checked,$('cycleDuration').value,
    $('rainOpt').checked,$('chance').value,$('amount').value,$('sky').value,$('planScenario').value])
  let observedProgram,rainNotice
  function storedPause(draft,row,started){
    try{
      const {mode,plan,zone}=draft
      if(planKey(draft)!==planKey(currentDraft()))return ''
      if(mode==='cyclic'){
        // The timer supplies a delay, not a date. Only compare the assumed
        // first start of a recognized day interval, never a later cycle.
        const delay=Plan.startInDays(zone,started,plan.first)
        if(plan.unit!=='days'||row.date!==plan.first||row.at!==plan.at||
            !(delay===0&&plan.every===3||delay===1&&[3,4,6].includes(plan.every)))return ''
      }else if(mode!=='weekly'||plan.starts.filter(at=>at!==null).length!==1)return ''
      // Add a minute after the run in local calendar fields, then require
      // that exact end to resolve uniquely and cover just the stored start.
      const length=(draft.minutes+1)*60000
      const local=Date.parse(row.date+'T'+row.at+':00Z')
      const until=new Date(local+length).toISOString().slice(0,16)
      const {reason,end,rows,next}=Plan.pauseImpact(draft,started,until)
      if(reason||end!==row.utc+length||rows?.length!==1||rows[0].utc!==row.utc||
          !next||next.reason||!Number.isSafeInteger(next.utc)||next.utc<=end||
          (next.utc-row.utc)%86400000!==0||Plan.localDate(zone,next.utc)!==next.date)return ''
      if(mode==='cyclic'){
        if(next.at!==plan.at||next.date!==Plan.firstDay(zone,row.utc,plan.every)||
            next.utc-row.utc!==plan.every*86400000)return ''
        return '\n\nPreview only · What if a pause ended at '+until.replace('T',' ')+'?'+
          '\nOnly the assumed first start would fall within it.\nNext projected start '+
          next.date+' '+next.at+' ('+zone+'). Garden sent no pause.'
      }
      return '\n\nPreview only · Separate example\nOne start covered if paused until '+until.replace('T',' ')+'\nNext start '+
        next.date+' '+next.at+' ('+draft.zone+')'
    }catch{return ''}
  }
  // Bind a weather snapshot to the first occurrence from the start of
  // this read. Never pick a later forecast just because it has coverage.
  function storedRain(draft,started,now,first){
    if(!$('rainOpt').checked)return
    const review=result=>({when:'Rain check',result})
    if(!$('programDifference').hidden)return review('The readings and preview may differ. Check Programs & rain before using a forecast.')
    if($('planScenario').value!=='good'||reviewedScenario!=='good'||!previewMatches(currentDraft()))
      return review('Choose Ready and idle and refresh the preview in Programs & rain.')
    if(!forecastSource?.data)return review('Use a current forecast in Programs & rain. Sample weather cannot check this program.')
    const {mode:type,zone,plan,minutes}=draft
    const row=Plan[type]({...plan,zone,minutes,now:started,count:1})[0]
    if(!row||row.reason||row.utc<=now||!first||row.utc!==first.utc||
        type==='cyclic'&&row.date!==plan.first)
      return review('Check the next start and forecast coverage. The time could not be matched.')
    const when=(type==='cyclic'?'Assumed first start':'Estimated start')+' · '+row.date+' '+row.at+' · '+zone
    const {forecast,chance,minimum}=first
    const result=forecast.refreshBeforeStart?'This forecast will expire before the start. Check again within two hours of the start.':
      (forecast.decision==='skip'?'Threshold met':'Below threshold')+' · '+forecast.mm+' mm counted at '+chance+'% or higher. Target '+minimum+' mm.'
    const pause=forecast.decision==='skip'&&!forecast.refreshBeforeStart?storedPause(draft,row,started):''
    // A day label cannot establish the end of a pause. Keep the original
    // forecast and start even if the display choice changes after the read.
    // Only a measured comparison needs the same credit as the planner.
    // No links are derived from the file, the provider or a timer reply.
    if(typeof forecastCredit!=='function')return
    return {when,utc:row.utc,credit:forecastCredit,get result(){
      return result+(pause&&$('pauseHours').value==='days'?
        '\n\nSuspension end unknown. Check Rain off in Galcon BT.':pause)
    }}
  }
  // Reading never edits a draft. Compare against both tabs so changing
  // tabs cannot hide a mismatch. A reviewed copy may refresh this one
  // comparison, leaving independent pasted and focused warnings intact.
  function observeStored(record,started,canReviewRain,rememberOnly=false,{weatherOnly=false}={}){
    observedProgram=undefined
    const zone=$('planZone').value,now=Date.now()
    const weekly=record.pattern==='weekly'
    const here=weekly?'weekly':'cyclic',other=weekly?'cyclic':'weekly'
    if(weekly&&(typeof record.line!=='string'||record.line.trim()!==record.line))throw Error('estimate')
    const encoded=storedDraft(record,started,now,zone)
    const draft=JSON.parse(encoded),{plan,minutes}=draft
    let summary,check
    if(weekly){
      const index=plan.starts.findIndex(time=>time!==null)
      summary={pattern:here,repeat:plan.days.length===7?'Every day':plan.days.map(day=>days[day].slice(0,3)).join(', '),
        slot:'Start '+(index+1),at:plan.starts[index],minutes}
      check={zone,matched:weeklyTiming(plan,minutes)}
    }else{
      const {days:count,delay,at}=record
      const day=Plan.localDate(zone,now)
      summary={pattern:here,repeat:'Every '+count+' days',slot:'Start at',at,minutes,delay}
      check={zone,matched:count,day,cycleKey:planKey({mode:here,plan,minutes,zone})}
    }
    function compare(){
      // Remember can supply draft settings. Only a full stored-program read
      // can replace comparison evidence or clear a pause warning.
      if(rememberOnly){
        if(!rainAlert)rainAlert=draftHold
        return example(true)
      }
      comparisons[here].set('Stored',{...check,pattern:here})
      comparisons[other].set('Stored',{pattern:here})
      return example(true)
    }
    let firstRain=compare()
    // A forecast may record a difference but cannot create a reference
    // for copying, remembering or editing a program.
    if(weatherOnly)return !rainAlert&&planKey(draft)===planKey(currentDraft({forSave:true}))
    const observation=observedProgram={started,zone,encoded,now,tick:performance.now()}
    // A display remains useful even when a partial draft cannot be replaced.
    let original
    try{original=files.encode()}catch{return summary}
    const edits=revision,weather=forecastRevision,before=programInputs()
    // The browser can restore fields without events. Check the snapshot on
    // each card tick without re-encoding the draft or projecting its dates.
    const inputsMatch=()=>programZone()===zone&&before===programInputs()
    function current(){
      try{
        return (!rememberOnly||observation===observedProgram)&&!pending()&&!reading&&forecastSource!==settingsHold&&
          edits===revision&&weather===forecastRevision&&inputsMatch()&&
          original===files.encode()&&storedDraft(record,started,Date.now(),zone)===encoded
      }catch{return false}
    }
    function replace(){
      if(!current())throw Error('changed')
      files.load(encoded)
      compare()
      observation.copiedForDirect=true
    }
    // Copy can call compare() again. It cannot supply fresh evidence.
    if(!rememberOnly&&rainAlert&&canReviewRain&&current()){
      let verified=false
      try{verified=canReviewRain()===true}catch{}
      if(verified){
        rainAlert=''
        firstRain=compare()
      }
    }
    const rain=rememberOnly?undefined:storedRain(draft,started,now,firstRain)
    // The stored plan and its forecast have independent clocks. A clock
    // correction can invalidate the forecast before the card expires.
    if(rain){
      const source=forecastSource,record=observedProgram
      rain.fresh=(now=Date.now(),elapsed=performance.now(),latest)=>{
        if(source!==forecastSource||record!==observedProgram||!$('rainOpt').checked||!inputsMatch())return false
        if(rain.utc===undefined)return true
        if(!source?.data||!Rain.clockOK(source.began,source.tick,now,elapsed,source.last))return false
        // Reuse the planner's projection through the original start. An
        // earlier expiry warning may stay visible, but a changed decision
        // needs a new comparison. Never move the card to a later start.
        latest??=observedTime(now,elapsed,source.began,source.tick)
        if(latest>=rain.utc)return false
        // A Cyclic delay is relative to the day of the read. Either
        // clock can reach garden midnight before the next planner tick.
        if(!weekly&&(Plan.localDate(zone,latest)!==check.day||
            latest!==now&&Plan.localDate(zone,now)!==check.day))return false
        const {forecast,chance,minimum}=firstRain
        const review=Rain.assess({enabled:true,kind:'garden',at:rain.utc,chance,minimum,
          asOf:now,...source.data,ageNow:ageOf(source,elapsed,latest)})
        return review.decision===forecast.decision&&review.refreshBeforeStart===forecast.refreshBeforeStart
      }
    }
    if(rain)rain.watch=(dismiss,recheck=dismiss)=>{
      const notice={dismiss,recheck,current:(...sample)=>current()&&rain.fresh(...sample)}
      rainNotice=notice
      return ()=>{if(rainNotice===notice)rainNotice=undefined}
    }
    // A cached editor reads only rain and cannot render the data credit.
    // Keep that field for guidance and give measured results their own field.
    const report=rain?.utc===undefined?{rain}:{forecast:rain}
    return {...summary,zone,first:plan.first,current,replace,...report}
  }
  // Each entry names a complete supported program. Two plans
  // may share exactly one editable field with different enrolled values.
  // The host still has to verify both complete records independently.
  function programShape({mode,plan,zone,minutes},now,direct,forCapture=false){
    const weekly=mode==='weekly',at=weekly?plan.starts[3]:plan.at
    if(!/^(?:0[1-9]|1\d|2[0-3]):(?:00|05)$/.test(at))throw Error('shape')
    const hour=Number(at.slice(0,2)),minute=Number(at.slice(3))
    let repeat,mask,delay=0,options={}
    if(weekly){
      if(plan.starts.slice(0,3).some(value=>value!==null))throw Error('shape')
      mask=plan.days.reduce((n,d)=>n|(1<<d),0)
      if(mask===127&&minute===0&&[1,14,15].includes(minutes)){
        options.duration=minutes
        if(minutes===1)options.one_minute_mode=0
      }
      if(minutes===15&&minute===0&&[7,25,42,126,127].includes(mask))options.weekdays=mask
      if(minutes===15&&mask===127){
        options.minute=minute
        if(!minute)options.day_mode=0
      }
      const names=mask===127?'Every day':plan.days.map(i=>days[i].slice(0,3)).join(', ')
      repeat='Weekly · '+names+' · Start 4 only'
    }else{
      delay=Plan.startInDays(zone,now,plan.first)
      if(plan.unit!=='days'||minute!==0)throw Error('shape')
      if(minutes===15){
        if(delay===1&&[3,4,6].includes(plan.every))options.interval=plan.every
        if(plan.every===3&&(delay===0||delay===1))options.day_mode=1
      }else if(minutes===1&&plan.every===3&&delay===0)options.one_minute_mode=1
      repeat='Cyclic · Every '+plan.every+' days · First day '+plan.first+' · Delay '+(delay?'1 day':'0 days')
    }
    // Preserve the existing routes whenever the fixed part fits one.
    // Otherwise carry both values so the host can verify the unedited part.
    if(direct==='start'){
      // The signed-in host must still verify the sealed one-minute daily frame.
      if(!weekly||minutes!==1||mask!==127||plan.days.length!==7)throw Error('shape')
      options={weekly_start_1:minute}
    }else if(direct){
      const value=weekly?mask:plan.every
      const today=!weekly&&delay===0&&value===3&&direct==='duration'
      if(!Number.isInteger(minutes)||minutes<1||minutes>59||minute!==0||!Number.isInteger(value)||
          (weekly?value<1||value>127:!today&&(delay!==1||![3,4,6].includes(value))))throw Error('shape')
      if(direct==='duration'&&value===(weekly?127:3)){
        options=weekly?{weekly_minutes:minutes}:{cycle_minutes:minutes}
      }else if(direct==='repeat'&&[1,15].includes(minutes)){
        const field=(weekly?'weekly_days':'cycle_days')+(minutes===1?'_1':'')
        options={[field]:value}
      }else if(direct==='duration'||direct==='repeat'){
        options={[weekly?'weekly_plan':'cycle_plan']:value*100+minutes}
      }else throw Error('shape')
    }
    // There is no named transition for this delayed one-minute shape.
    // Only an explicit projection from the copied reading may pair it.
    const captureOnly=forCapture&&!weekly&&delay===1&&plan.every===3&&minutes===1
    if(!Object.keys(options).length&&!captureOnly)throw Error('shape')
    const first=Plan[mode]({...plan,zone,minutes,now,count:1})[0]
    if(!first||first.reason||(!weekly&&first.date!==plan.first))throw Error('window')
    const projection=(direct==='repeat'||direct==='start')&&weekly?' · Next planned date '+first.date:''
    return {hour,delay,options,captureOnly,text:repeat+' · '+at+' · '+minutes+' min · '+zone+projection}
  }
  function checkOneSetting(originalDraft,draft,direct,now){
    if(direct==='duration'&&draft!==GardenDraft.encode({...originalDraft,minutes:JSON.parse(draft).minutes},Plan,now))
      throw Error('shape')
    if(direct==='start'){
      if(originalDraft.mode!=='weekly')throw Error('shape')
      const starts=[...originalDraft.plan.starts]
      starts[3]=JSON.parse(draft).plan.starts?.[3]
      const plan={...originalDraft.plan,starts}
      if(draft!==GardenDraft.encode({...originalDraft,plan},Plan,now))throw Error('shape')
    }
    if(direct==='repeat'){
      const key=originalDraft.mode==='weekly'?'days':'every'
      const plan={...originalDraft.plan,[key]:JSON.parse(draft).plan[key]}
      if(plan[key]===undefined||draft!==GardenDraft.encode({...originalDraft,plan},Plan,now))throw Error('shape')
    }
  }
  // Keep the source separate from the changing preview. Importing it and
  // editing one setting is allowed. A new observation retires every offer.
  function programEvidence(record,started,direct,forCapture=false){
    const source=observedProgram,zone=programZone()
    if(!source||source.zone!==zone||source.started!==started||!Number.isSafeInteger(started)||
        started>source.now)throw Error('stale')
    const date=Plan.localDate(zone,source.now)
    if(Plan.localDate(zone,started)!==date)throw Error('window')
    function sameRecord(){
      const weekly=Object.getOwnPropertyDescriptor(record,'pattern')?.value==='weekly'
      const keys=weekly?['state','pattern','line']:['state','pattern','days','delay','at','minutes']
      return Reflect.ownKeys(record).length===keys.length&&keys.every(key=>{
        const field=Object.getOwnPropertyDescriptor(record,key)
        return field?.enumerable&&Object.hasOwn(field,'value')
      })&&record.state==='program'&&(weekly?record.line.trim()===record.line:!Object.is(record.delay,-0))&&
        storedDraft(record,started,source.now,zone)===source.encoded
    }
    function available(){
      if(direct&&!source.copiedForDirect)throw Error('stale')
      if(pending()||reading||review||until)throw Error('pending')
      if(forecastSource===settingsHold||$('planScenario').value!=='good')throw Error('conflict')
      for(const checks of Object.values(comparisons))for(const [origin,item] of checks){
        // A difference from this snapshot is the purpose of the review.
        if(item.interrupted||item.zoneChanged||(origin!=='Stored'&&(item.changed||item.text)))throw Error('conflict')
      }
      if($('rainOpt').checked)throw Error('rain')
      if($('page').isConnected===false||$(mode==='weekly'?'weekPane':'cyclePane').hidden||
          !(mode==='weekly'?previewWeek:previewCycle))throw Error('draft')
    }
    let last=source.now,lastTick=source.tick
    function checkTime(){
      const now=Date.now(),tick=performance.now()
      if(tick<lastTick||!Rain.clockOK(source.now,source.tick,now,tick,last))throw Error('stale')
      last=now
      lastTick=tick
      const latest=Math.max(now,source.now+Math.ceil(tick-source.tick))
      if(latest-started>=300000)throw Error('stale')
      if(Plan.localDate(zone,latest)!==date)throw Error('window')
      return latest
    }
    available()
    const now=checkTime()
    if(!sameRecord())throw Error('stale')
    let draft
    try{draft=GardenDraft.encode(currentDraft({forSave:true}),Plan,now)}catch{throw Error('draft')}
    const originalDraft=JSON.parse(source.encoded)
    checkOneSetting(originalDraft,draft,direct,now)
    const from=programShape(originalDraft,now,direct,forCapture)
    const hour=from.hour
    function pair(to){
      if(hour!==to.hour)throw Error('shape')
      if(forCapture&&(from.captureOnly||to.captureOnly)){
        const other=from.captureOnly?to:from
        if(other.delay!==0||![0,1].includes(other.options.one_minute_mode))throw Error('shape')
        // A delay change stays Cyclic in both directions. Only the exact
        // one-minute, three-day shapes may use this distinct approval.
        const field=other.options.one_minute_mode===1?'short_delay':'short_next_cycle'
        return Object.freeze({field,current:Number(from.captureOnly),
          proposed:Number(to.captureOnly),nextDay:true,date,zone,hour})
      }
      if(from.delay===to.delay&&JSON.stringify(from.options)===JSON.stringify(to.options))throw Error('same')
      const changes=Object.keys(from.options).filter(key=>Object.hasOwn(to.options,key)&&from.options[key]!==to.options[key])
      if(changes.length!==1)throw Error('shape')
      const field=changes[0]
      return Object.freeze({field,current:from.options[field],proposed:to.options[field],
        nextDay:!!(from.delay||to.delay),date,zone,hour})
    }
    const inputs=()=>JSON.stringify([mode,planEdits,revision,forecastRevision,programInputs(),$('startIn').value])
    const original=inputs()
    let retired=false
    function current(allowed){
      if(retired)return false
      try{
        available()
        if(source===observedProgram&&zone===programZone()&&original===inputs()&&draft===files.encode()&&
            sameRecord()&&allowed(checkTime()))return true
      }catch{ /* A stale review must never become current again. */ }
      retired=true
      return false
    }
    return {source,from,draft,date,hour,zone,now,current,checkTime,pair}
  }
  function programWindow(data,margin){
    const {zone,hour,date,now}=data
    // Today's whole hour is the boundary even for a :05 minute change,
    // an excluded weekday or a cycle starting tomorrow. Reject DST ambiguity.
    const start=Plan.dates({zone,days:[0,1,2,3,4,5,6],at:String(hour).padStart(2,'0')+':00',
      minutes:15,now,count:1})[0]
    if(!start||start.reason||start.date!==date||start.utc-data.checkTime()<margin)throw Error('window')
    return ()=>data.current(at=>start.utc-at>=margin)
  }
  const programChange=(record,started)=>changePair(record,started,false)
  function changePair(record,started,delayed){
    const data=programEvidence(record,started,undefined,delayed)
    const {from,draft,now,pair}=data
    const current=programWindow(data,delayed?reviewLead:1800000)
    const to=programShape(JSON.parse(draft),now,undefined,delayed)
    const request=pair(to)
    if(delayed&&!['short_next_cycle','short_delay'].includes(request.field))throw Error('shape')
    return Object.freeze({request,before:from.text,after:to.text,current})
  }
  // A new integrated review needs the 30-minute margin, the entire Save
  // budget and two seconds to offer approval (homebridge-ui/program.js).
  // This cutoff restricts only the shortcut. The host still checks every write.
  const reviewLead=1800000+145000+2000
  function programDirect(record,started,direct){
    const data=programEvidence(record,started,direct)
    const to=programShape(JSON.parse(data.draft),data.now,direct)
    const request=data.pair(to)
    return Object.freeze({request,before:data.from.text,after:to.text,current:programWindow(data,reviewLead)})
  }
  const programDuration=(record,started)=>programDirect(record,started,'duration')
  const programRepeat=(record,started)=>programDirect(record,started,'repeat')
  const programStart=(record,started)=>programDirect(record,started,'start')
  function weeklyBoundary({zone,date,hour,draft}){
    // Resolve today's slot from before this date, including *past* gaps
    // and repeated hours that a forward-looking calendar would skip.
    const day=Date.parse(date+'T00:00:00Z'),weekday=new Date(day).getUTCDay()
    function resolve(at){
      const row=Plan.dates({zone,days:[weekday],at,minutes:15,now:day-86400000,count:1})[0]
      if(!row||row.reason||row.date!==date||!Number.isSafeInteger(row.utc))throw Error('window')
      return row.utc
    }
    const at=String(hour).padStart(2,'0')+':00',utc=resolve(at)
    if(JSON.parse(draft).plan.starts[3]!==at)resolve(at.slice(0,3)+'05')
    return {utc,at,resolve}
  }
  // A copied reading need not itself be one of the catalog presets. Compare
  // it with a single catalog projection. Only the ordinary one-setting edit
  // checks can describe a return. No mode switch or new time is inferred.
  function firstPlanReturn(record,started){
    const ready=new Map()
    for(const kind of ['duration','repeat','start']){
      try{
        const data=programEvidence(record,started,kind)
        if(data.draft!==data.source.encoded)continue
        const current=programWindow(data,reviewLead)
        if(current())ready.set(kind,{data,current})
      }catch{ /* A copied shape can support just one of the three editors. */ }
    }
    if(!ready.size)throw Error('shape')
    const {data:{date,hour,zone,now},current}=ready.values().next().value
    function project(target){
      const encoded=storedDraft(target,started,now,zone)
      const next=JSON.parse(encoded)
      for(const [kind,option] of ready){
        const {data}=option
        if(!option.current())continue
        try{
          checkOneSetting(JSON.parse(data.draft),encoded,kind,data.now)
          const to=programShape(next,data.now,kind)
          const request=data.pair(to)
          // Change only the control(s) a manual edit would touch. Importing
          // a file instead would retire this copy and its review authority.
          function preview(){
            if(!option.current())throw Error('stale')
            planEdits++
            if(kind==='duration'){
              if(mode==='weekly')$('planMinutes').value=String(next.minutes)
              else $('cycleDuration').value=durationText(next.minutes)
            }else if(kind==='start')$(timeId(3)).value=next.plan.starts[3]
            else if(mode==='cyclic')$('interval').value=String(next.plan.every)
            else{
              chosen.clear()
              for(const day of next.plan.days)chosen.add(day)
              days.forEach((_,i)=>$('day'+i).setAttribute('aria-pressed',String(chosen.has(i))))
            }
            example()
            if(files.encode()!==encoded)throw Error('changed')
            return programDirect(record,started,kind)
          }
          return Object.freeze({kind,request,before:data.from.text,after:to.text,preview,current:option.current})
        }catch{ /* The captured plan differs in more than this setting. */ }
      }
    }
    return Object.freeze({date,hour,zone,current,project})
  }

  // The catalog contains pattern names only. Project them from the exact
  // confirmed copy, on its original clock. A projection is just a draft.
  function copiedProgram(record,started){
    const data=programEvidence(record,started,undefined,true)
    const {source,draft,date,hour,zone,now,pair}=data
    if(draft!==source.encoded)throw Error('changed')
    const weekly=record.pattern==='weekly'&&weeklyBoundary(data)
    const comparison=!!weekly&&weekly.utc-now<reviewLead
    // Never convert a live choice into a comparison or revive an expired
    // day. A different window needs its own fresh reading and confirmation.
    const passed=comparison&&weekly.utc<=now
    const current=comparison?
      ()=>data.current(at=>weekly.utc-at<reviewLead&&(weekly.utc<=at)===passed):
      programWindow(data,weekly?reviewLead:1800000)
    function project(kind,value){
      const tomorrow=kind==='capture_only'&&value===3
      if(data.from.captureOnly){
        if(tomorrow)return {match:true}
        if(!['duration','one_minute_mode'].includes(kind)||value!==1)throw Error('shape')
      }
      if(tomorrow&&(comparison||![0,1].includes(data.from.options.one_minute_mode)))throw Error('shape')
      // Only project listed presets. An unknown family must never silently
      // turn into the default 15-minute Weekly plan.
      const presets={base:[0],duration:[1,14],minute:[5],weekdays:[7,25,42,126],
        day_mode:[1],interval:[3,4,6],one_minute_mode:[1],capture_only:[3]}
      if(typeof kind!=='string'||!Object.hasOwn(presets,kind)||Object.is(value,-0)||
          !presets[kind].includes(value))throw Error('shape')
      const next=JSON.parse(draft)
      const at=String(hour).padStart(2,'0')+(kind==='minute'?':05':':00')
      const short=kind==='one_minute_mode'||tomorrow
      next.minutes=kind==='duration'?value:short?1:15
      if(kind==='day_mode'||kind==='interval'||short){
        const delayed=kind==='interval'||tomorrow
        if(comparison){
          // A remembered delay has no first date. Never turn it into a
          // dated Cyclic draft, or move a missed start to a later day.
          if(delayed?value!==3:passed)throw Error('window')
          if(delayed){
            const next=Plan.dates({zone,days:[0,1,2,3,4,5,6],at,minutes:15,now:weekly.utc,count:1})[0]
            if(!next||next.reason||next.utc-weekly.utc!==86400000)throw Error('window')
          }
          const delay=delayed?'Delay 1 day':'Delay 0 days'
          return {label:delay+' · Cyclic every 3 days · '+next.minutes+' min',
            text:'Cyclic · Every 3 days · '+delay+' · '+at+' · '+next.minutes+' min · '+zone,
            request:pair({hour,delay:Number(delayed),options:short?{one_minute_mode:1}:{day_mode:1}})}
        }
        next.mode='cyclic'
        next.plan={first:Plan.firstDay(zone,now,delayed?1:0),at,unit:'days',every:delayed?value:3}
      }else{
        if(comparison&&at!==weekly.at)weekly.resolve(at)
        const mask=kind==='weekdays'?value:127
        next.mode='weekly'
        next.plan={days:[0,1,2,3,4,5,6].filter(i=>mask&(1<<i)),starts:[null,null,null,at]}
      }
      const encoded=GardenDraft.encode(next,Plan,now),shape=programShape(next,now,undefined,tomorrow)
      if(encoded===draft)return {match:true}
      // The collapsed select can clip a long date on phones. Put the distinguishing
      // part first and keep the complete, independently checked review beneath it.
      const label=next.mode==='cyclic'?
        (shape.delay?'Tomorrow':'Today')+' · Cyclic every '+next.plan.every+' days · '+next.minutes+' min':
        'Weekly · '+(next.plan.days.length===7?at+' · '+next.minutes+' min':
          next.plan.days.map(i=>days[i].slice(0,3)).join(', '))
      const item={label,text:shape.text,request:pair(shape),...(comparison?{}:{encoded})}
      if(item.request.field==='short_next_cycle'||item.request.field==='short_delay'){
        // Loading the alternative retires the copy. Keep a one-use comparison
        // scoped to this observation, chosen date and exact encoded target.
        if(comparison||!source.copiedForDirect)throw Error('shape')
        programWindow(data,reviewLead)
        let used=false
        item.nextChange=()=>{
          if(used||source!==observedProgram||files.encode()!==encoded)throw Error('stale')
          used=true
          return changePair(record,started,true)
        }
      }
      return item
    }
    return Object.freeze({date,hour,zone,current,project,comparison})
  }
  function interruptedStored(){
    area?.clearMatch()
    observedProgram=undefined
    for(const type of ['weekly','cyclic']){
      comparisons[type].set('Stored',{interrupted:true})
    }
    example(true)
  }
  function showDifference(key,timing){
    const warnings=Array.from(comparisons[mode],([origin,item])=>{
      if(item.refusal)return 'The latest check could not confirm the program. Compare this draft with the timer again.'
      if(item.interrupted)return 'The stored program check closed before comparison. Read the program again.'
      if(item.focused)return 'A newer timer reading suggests a different program type. Compare this draft with the timer again.'
      if(item.pattern){
        if(item.pattern!==mode)return 'The stored pattern differs from this draft type. Check the timer before using rain advice.'
        if(item.changed||item.zoneChanged||timing!==item.matched||(item.cycleKey&&item.cycleKey!==key)){
          item.changed=true
          return 'The stored pattern and this draft need a new comparison. Read the program again.'
        }
        return ''
      }
      if(item.cycleKey&&(item.changed||item.cycleKey!==key)){
        item.changed=true
        return origin+' estimate belongs to an earlier Cyclic preview. Compare all four fields again.'
      }
      if(item.text)return item.key===key?item.text:
        origin+' estimate differed from an earlier draft. Compare again for this plan.'
      if(item.zoneChanged)return origin+' estimate reviewed before a time zone change. Check the timer’s time zone and compare again.'
      if(!item.changed&&timing===item.matched){
        item.fromCycle=false
        return ''
      }
      // Restoring an earlier form cannot silently reinstate rain advice.
      item.changed=true
      if(item.fromCycle)return origin+' estimate reviewed in Cyclic. Compare again in Weekly for this plan.'
      return origin+' estimate matched an earlier draft. Compare again for this plan.'
    })
    if(rainAlert)warnings.unshift(rainAlert)
    const message=warnings.filter(Boolean).join(' ')
    $('differenceHelp').hidden=!!rainAlert
    $('discardCheck').hidden=!!rainAlert
    $('programDifference').hidden=!message
    if($('differenceText').textContent!==message)$('differenceText').textContent=message
    return !!message
  }
  $('discardCheck').onclick=()=>{
    if(reading||rainAlert)return
    comparisons[mode].clear()
    clearReview()
    example(true)
  }
  let review=null,revision=0,reader=null,reading=false,readButton,daysButton,daysConfirmed=false
  function clearReview(message=''){
    revision++
    review=null
    clearMatch()
    clearCycleMatch()
    resetDays()
    $('estimateReview').hidden=true
    $('confirmEstimate').checked=false
    $('useEstimate').disabled=true
    $('estimateMessage').textContent=message
    $('estimateDays').textContent=$('estimateWhen').textContent=''
    pastedCycle=undefined
    $('cyclePasteMessage').textContent=''
  }
  let renderedDraft,reviewedScenario,reviewedRain=false
  const example=(clockTick=false,from=Date.now())=>{
    if(!clockTick)clearReview()
    else reconcileDays()
    const zone=$('planZone').value,scenario=$('planScenario').value,minutes=planLength()
    if(!clockTick)reviewedScenario=scenario
    else if(scenario!==reviewedScenario)reviewedScenario=undefined
    if(observedProgram&&zone!==observedProgram.zone)observedProgram=undefined
    // A stored delay cannot establish a calendar date. Retire a comparison
    // across a garden midnight or a zone change, even while editing Weekly.
    for(const cycleCheck of comparisons.cyclic.values()){
      if(!cycleCheck.cycleKey)continue
      let sameDay=false
      try{sameDay=zone===cycleCheck.zone&&Plan.localDate(zone,from)===cycleCheck.day}catch{}
      if(!sameDay&&!cycleCheck.changed){
        cycleCheck.changed=true
        if(mode==='cyclic')resetDays()
      }
    }
    for(const item of comparisons.weekly.values()){
      if(item.zone&&item.zone!==zone)item.zoneChanged=true
    }
    $('planAsOf').textContent=''
    let planned=[]
    const enabled=$('rainOpt').checked
    $('rainSettings').hidden=!enabled
    if(!enabled&&forecastSource&&forecastSource!==chooseForecast)selectForecast(chooseForecast)
    area?.review()
    const elapsed=performance.now()
    const latest=observedTime(from,elapsed,forecastSource?.began,forecastSource?.tick)
    const forecastAge=showForecast(from,elapsed,latest)
    const chance=parseInt($('chance').value,10),minimum=parseInt($('amount').value,10)
    const samples=new Map()
    const conditions=row=>({enabled:true,zone,synced:scenario!=='clock',at:row.utc+(scenario==='late'?60000:1200),
      observed:row.utc+(scenario==='stale'?-4000:500),seen:scenario==='duplicate',conflicts:scenario==='conflict',
      rainHold:scenario==='rain',ready:scenario!=='offline',mode:scenario==='busy'?'manual':'idle',seconds:scenario==='busy'?50:0})
    let conflict=false,restored=false,key
    const rainFor=(row,ctx=conditions(row))=>enabled&&row.utc<=latest?{decision:'review',reason:'started'}:
      enabled&&conflict?{decision:'review',reason:'program'}:
      restored&&(enabled?(!forecastSource||forecastSource.data):reviewedRain)?{decision:'review',reason:'preview'}:
      assessRain(row,samples,from,enabled,chance,minimum,ctx,forecastAge)
    const starts=times.map((_,i)=>{
      const active=$('enable'+i).checked
      $(timeId(i)).disabled=!active
      return active?$(timeId(i)).value:null
    })
    $('interval').max=$('unit').value==='hours'?24:30
    if(mode==='cyclic')renderCycle(zone,from,clockTick)
    // An invalid preview can still change a compared field. Remember the
    // edit even if the owner restores the original setting before the next
    // valid preview. Pasted day counts cover only the repeat interval.
    const plan=mode==='weekly'?{days:Array.from(chosen).sort(),starts}:cyclePlan()
    const timing=comparedTiming(plan,minutes)
    try{
      if(mode==='cyclic'&&(!$('cycleRepeats').checked||!$('startAtEnabled').checked))throw Error('disabled')
      const shared={zone,minutes,now:from}
      planned=Plan[mode]({...shared,...plan})
      key=planKey({mode,zone,plan,minutes})
      conflict=showDifference(key,timing)
      if(samplePlan?.key!==key||samplePlan.start===undefined){
        samplePlan=sampleWeather(key,planned,{...shared,...plan})
      }
      const advice=enabled&&scenario==='good'
      const held=forecastSource===settingsHold
      // The same reviewed controls must govern individual starts and the whole pause.
      restored=clockTick&&!previewMatches(currentDraft())
      showPause({mode,plan,minutes,zone,rain:{enabled:advice}},from,advice&&(!forecastSource||forecastSource.data)?
        {source:forecastSource?.online?'Open-Meteo check':forecastSource?'Forecast file':'Sample weather',real:!!forecastSource,check:rainFor}:null,
        latest,conflict||held||restored,area?.leadMinutes())
      if(rainAlert&&$('pauseCheck').open)$('pauseNote').textContent=rainAlert
      else if(held&&$('pauseCheck').open)$('pauseNote').textContent=settingsHold.message
      else if(restored&&!conflict&&$('pauseCheck').open)
        $('pauseNote').textContent='Review the draft and choose Refresh under Next three times before comparing a pause.'
      summarize(planned,minutes,starts,from,clockTick,restored)
    }catch(e){
      renderedDraft=undefined
      area?.refresh()
      showHours()
      showDifference(null,timing)
      resetDays()
      // A partial edit invalidates the comparison, but a typed end still
      // belongs to this zone until the owner selects a different one.
      showPause({zone},from)
      $('examplePlay').disabled=true
      idleMinutes=0
      end('Check your plan')
      summarize([],minutes,starts,from)
      const messages={overlap:mode==='weekly'?'Run times overlap. Move a start or shorten the duration.':'Runs overlap or touch. Choose a duration shorter than the repeat interval.',
        starts:'Enable at least one start and choose its time.',days:'Choose at least one day.',
        disabled:'An option is off. Enable both Repeat every and Start at to preview or store a cyclic draft.',
        minutes:'Enter a duration from 00:01 through 23:59.',
        interval:'Choose a whole number from 1 to '+$('interval').max+'.',anchor:'Choose a valid first day and start time.'}
      $('occurrences').textContent=messages[e.message]||'Check the time and time zone.'
      $('planWhy').textContent='No schedule will run.'
      return
    }finally{
      // Tab, weekday and sample buttons need not emit a form event.
      // Check on passive repaints too, including silent form restoration.
      if(rainNotice&&!rainNotice.current(from,elapsed,latest))rainNotice.dismiss()
      if(typeof forecastCredit==='function'){
        const imported=enabled&&scenario==='good'&&!!forecastSource?.data
        forecastCredit($('weekCredit'),imported&&planned.length>0)
        forecastCredit($('pauseCredit'),imported&&$('pauseCheck').open&&!!$('pauseRain').textContent)
      }
      watchPreview(from,zone,planned[0],forecastAge,latest)
    }
    $('examplePlay').disabled=false
    if(!until&&(!clockTick||(idleMinutes!==null&&idleMinutes!==minutes))){
      idleMinutes=minutes
      paint(60*minutes,'Sample countdown')
    }
    const describe=choices.find(([key])=>key===scenario)[2]
    $('planAsOf').textContent='Calculated at '+new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit'}).format(from)+' · '+zone.replaceAll('_',' ')
    const covered=[],rawHours=[]
    $('occurrences').innerHTML=planned.map(row=>{
      const ctx=conditions(row)
      const forecast=rainFor(row,ctx)
      let r=Plan.assess(row,ctx)
      if(r==='example'&&scenario==='good'&&forecastSource?.data){
        // Keep verified hourly weather visible while withholding all
        // recommendations. Raw hours never enter a stored-program match.
        if(rainAlert&&enabled&&!restored&&row.utc>latest){
          const raw=assessRain(row,samples,from,enabled,chance,minimum,ctx,forecastAge)
          if(['skip','clear'].includes(raw.decision))rawHours.push({...row,forecast:raw})
        }else if(['skip','clear'].includes(forecast.decision))covered.push({...row,forecast})
      }
      let hint=r==='example'&&(enabled||forecast.reason==='preview')?(forecast.decision==='review'?
        forecastIssues[forecast.reason]||'Forecast unavailable':forecast.peak+'% peak · '+forecast.mm+' mm counted'):''
      if(hint&&!forecastSource&&(forecast.decision!=='review'||forecast.reason==='stale'))hint='Sample weather · '+hint
      if(hint&&forecast.refreshBeforeStart)hint+=' · Forecast expires before this start. '+
        (forecastSource?.online?'Check again':'Open a new file')+' within two hours of the start.'
      if(r==='example'&&forecast.decision==='review')r='review'
      if(r==='example'&&forecast.refreshBeforeStart)r='recheck'
      if(r==='example'&&forecast.decision==='skip')r='rain-skip'
      if(r==='rain-skip'){
        if(forecastSource)hint=(forecastSource.online?'One-time forecast':'Forecast file')+' · '+hint
        hint+='. Garden sent no pause.'
      }
      const when=label.format(new Date(row.date+'T12:00:00Z'))
      const ok=r==='example'
      const end=ok?' – '+row.finish+(row.nextDay?' (+1)':''):''
      return '<div class="planRow"><b>'+toText(when)+(row.number?'<em>Start '+row.number+'</em>':'')+'</b><span>'+row.at+end+'</span><small class="'+(ok?'':'skip')+'">'+(ok?'Preview':r==='recheck'?'Recheck':r==='review'?'Review':r==='rain-skip'?'Threshold met':'Skip')+'</small></div>'+
        (hint?'<div class="hint">'+toText(hint)+'</div>':'')+
        (reasons[r]?'<p class="sub">'+reasons[r]+'. This slot is skipped.</p>':'')
    }).join('')
    showHours(rainAlert?rawHours:covered,key,chance,minimum)
    $('planWhy').textContent=(enabled&&scenario==='good'?'Only hours with at least '+chance+'% chance count toward '+minimum+' mm. Incomplete or outdated forecasts need review.':describe)+' No automation is created.'
    const shown=JSON.stringify(currentDraft())
    if(!clockTick){
      // Discard a forecast as soon as rain is off. A silent opt-out still
      // needs a review before showing an ordinary start and finish time.
      renderedDraft=shown
      reviewedRain=enabled
    }
    else if(shown!==renderedDraft)renderedDraft=undefined
    // Share the exact decision already shown for this row, including
    // every warning and age check above. No sample data enters covered.
    const first=!conflict&&!restored&&covered.length&&covered[0].utc===planned[0].utc?
      {...covered[0],chance,minimum}:undefined
    area?.refresh({first})
    return first
  }
  days.forEach((day,i)=>$('day'+i).onclick=()=>{
    planEdits++
    if(chosen.has(i))chosen.delete(i);else chosen.add(i)
    $('day'+i).setAttribute('aria-pressed',String(chosen.has(i)));example()
  })
  function selectMode(current){
    planEdits++
    if(mode!==current&&until)end('Sample countdown')
    // A fresh cycle inherits the weekly duration and today's date only once.
    if(current==='cyclic'&&!cycleOpened){
      resetCycle(Number($('planMinutes').value))
      $('anchor').value=Plan.localDate($('planZone').value,Date.now())
      cycleOpened=true
    }
    mode=current
    $('weekPane').hidden=mode!=='weekly'
    $('cyclePane').hidden=mode!=='cyclic'
    $('weekCompare').hidden=mode!=='weekly'
    $('cycleCompare').hidden=mode!=='cyclic'
    $('weekDuration').hidden=mode==='cyclic'
    for(const item of ['weekly','cyclic'])$(item+'Mode').setAttribute('aria-pressed',String(mode===item))
    example()
  }
  for(const current of ['weekly','cyclic'])$(current+'Mode').onclick=()=>selectMode(current)
  $('recalculate').onclick=()=>example()
  for(const input of $('page').querySelectorAll('input:not([type=file]), select')){
    if(input.id==='pauseHours'||input.id==='pauseUntil')continue
    input.oninput=()=>{
      planEdits++
      if(input.id==='startIn'){
        const n=input.value
        try{
          $('anchor').value=/^[0-6]$/.test(n)?Plan.firstDay($('planZone').value,Date.now(),Number(n)):''
        }catch{$('anchor').value=''}
      }
      if((input.id==='planMinutes'||input.id==='cycleDuration')&&until)end('Sample countdown')
      example()
    }
  }
  function previewMatches(draft){
    return renderedDraft===JSON.stringify(draft)&&(mode!=='cyclic'||$('startIn').value===displayedDelay)
  }
  function currentDraft({forSave=false}={}){
    const plan=mode==='weekly'?{
      days:Array.from(chosen).sort(),
      starts:times.map((_,i)=>$('enable'+i).checked?$(timeId(i)).value:null)
    }:cyclePlan()
    const draft={version:1,mode,zone:$('planZone').value,minutes:planLength(),plan,
      rain:{enabled:$('rainOpt').checked,chance:parseInt($('chance').value,10),minimum:parseInt($('amount').value,10)}}
    // Restoring form controls may skip input events. A passive clock tick
    // cannot approve an unseen change for either the host or a local file.
    if(forSave&&!previewMatches(draft)){
      GardenDraft.encode(draft,Plan,Date.now())
      throw Error('preview-changed')
    }
    return draft
  }
  const files=draftTools(currentDraft,(value,original)=>{
    // Loading any draft or remembered alternative retires a previous copy.
    if(observedProgram)observedProgram.copiedForDirect=false
    if(!addZone(value.zone))throw Error('zone')
    const {plan,rain}=value
    // The restricted inline editor has no picker and supports examples only.
    selectForecast(fullEditor?chooseForecast:null)
    samplePlan=undefined
    end('Sample countdown')
    $('planZone').value=value.zone
    $('planMinutes').value=String(value.minutes<=180?value.minutes:selectedMinutes)
    resetCycle(value.minutes)
    $('rainOpt').checked=rain.enabled
    $('chance').value=rain.chance+'%'
    $('amount').value=rain.minimum+' mm'
    $('sky').value='mixed'
    $('planScenario').value='good'
    // Opening a draft replaces the entire preview. Tab switches alone retain edits.
    const isWeek=value.mode==='weekly'
    cycleOpened=!isWeek
    const week=isWeek?plan:{days:defaultDays,starts:[times[0],null,null,null]}
    const cycle=isWeek?defaultCycle:plan
    chosen.clear()
    for(const day of week.days)chosen.add(day)
    days.forEach((d,i)=>$('day'+i).setAttribute('aria-pressed',String(chosen.has(i))))
    week.starts.forEach((v,i)=>{
      $('enable'+i).checked=v!==null
      $(timeId(i)).value=v??times[i]
    })
    if(!isWeek)$('anchor').value=cycle.first
    $('cycleTime').value=cycle.at
    $('interval').value=String(cycle.every)
    $('unit').value=cycle.unit
    if(original){
      if(isWeek)reference=weekSummary(original)
      else cycleReference=cycleSummary(original)
    }
    selectMode(value.mode)
  },cancel=>{cancelDraft=cancel},()=>{
    clearProposal()
    clearCycleReview()
    area?.release()
    if(forecastSource?.data||forecastSource?.loading){
      forecastSource.replaced=true
      forecastRevision++
      example(true)
    }
    if(reading)clearReview('Opening a draft. Any outstanding timer result will be ignored.')
  },{
    encode(requested){
      if(requested==='cyclic'){
        if($('cycleProposal').hidden)throw Error('stale')
        const now=Date.now()
        reviewCycle(now)
        if($('cycleProposal').hidden)throw Error('stale')
        return GardenDraft.encodeCyclicPair(cycleReference.draft,currentDraft({forSave:true}),Plan,now)
      }
      if(!stillCurrent())throw Error('stale')
      return GardenDraft.encodeWeeklyPair(reference.draft,currentDraft({forSave:true}),Plan,Date.now())
    },
    guard(requested=mode){
      // The forecast selected earlier can finish in either order. It may
      // redraw the panel but only a new selection cancels this import.
      const pinned=()=>requested==='weekly'?reference:cycleReference
      // A date can move from tomorrow to today while a file is opening.
      // Allow that calendar tick, but refuse a silently restored shortcut.
      const consistent=()=>requested==='weekly'||$('startIn').value===displayedDelay
      const pin=pinned(),stamp=planEdits,ready=consistent(),shown=renderedDraft
      // A passive redraw can invalidate a draft even if the browser later
      // restores the exact same values before the import finishes.
      return ()=>ready&&mode===requested&&pinned()===pin&&planEdits===stamp&&
        shown===renderedDraft&&consistent()
    }
  })
  const pending=()=>files.pending()||forecastSource?.loading===true
  const pendingMessage=action=>forecastSource?.online&&forecastSource.loading?
    'Wait for the forecast or choose Cancel under “Check weather here”.':
    'Wait for the file to open'+(action?' '+action:'')+'.'
  // Both sources are untrusted. Require a visual check before replacing
  // even the in-memory draft. The host still has its own Store and Apply flow.
  const line=$('estimateText')
  const cycleText=$('cycleText')
  cycleText.oninput=()=>clearReview()
  $('compareEstimate').onclick=()=>{
    if(reading)return
    clearReview()
    const out=$('cyclePasteMessage')
    if(pending())return void(out.textContent=pendingMessage('and compare again'))
    if(!supportsDays())return void(out.textContent='Turn on Start at and choose Repeat every 3, 4 or 6 Days.')
    const match=/^Garden Cyclic estimate \| ([346]) days(?:\r?\n)?$/.exec(cycleText.value)
    if(!match)return void(out.textContent='Paste the complete Garden Cyclic estimate line for 3, 4 or 6 days.')
    let count
    try{count=JSON.parse(files.encode()).plan.every}
    catch{return void(out.textContent='Refresh and check the Cyclic preview before comparing.')}
    const same=Number(match[1])===count
    const details=match[1]+' days · Draft '+count+' days.'
    const proposal=reviewedCycle
    compareEstimate(null,same?'':details)
    matchInterval(proposal,Number(match[1]),'Pasted')
    pastedCycle=cycleText.value
    out.textContent='Pasted estimate '+details+' '+(same?'Only the count matches.':'Day counts differ.')+
      ' Check the unit, duration and first start in Galcon BT.'
  }
  const candidate=text=>GardenDraft.estimate(text,$('planZone').value,Plan,Date.now())
  line.oninput=()=>clearReview()
  $('reviewEstimate').onclick=()=>showEstimate(line.value,null,reviewedPair)
  function matchWeekly(proposal,estimate,source){
    if(!proposal||proposal!==reviewedPair||!stillCurrent())return
    const [before,after]=JSON.parse(proposal.key)
    // Compare exactly what the reader can report. The selected zone and
    // rain policy belong to the draft and are not part of the estimate.
    const matches=({plan,minutes})=>minutes===estimate.minutes&&
      String([...plan.days].sort())===String(estimate.plan.days)&&
      plan.starts.every((time,i)=>time===estimate.plan.starts[i])
    const same=matches(after)
    const result=same?'Matches the preview':matches(before)?'Matches the reference':'Matches neither plan'
    $('estimateReview').setAttribute('data-diff',String(!same))
    $('weeklyMatch').textContent=result+' · '+(source?'Timer estimate':'Pasted estimate')
    $('weeklyMatch').hidden=false
  }
  function showEstimate(text,source,proposal,reviewId){
    if(files.pending())return clearReview('Wait for the draft to open, then review the estimate again.')
    clearReview()
    try{
      const encoded=candidate(text)
      const {plan,minutes,zone}=JSON.parse(encoded)
      const slot=plan.starts.findIndex(at=>at!==null)
      review={encoded,original:files.encode(),revision:forecastRevision,source,text,pasted:line.value,reviewId}
      if(mode==='weekly'){
        const draft=currentDraft(),changed=[]
        if(String(draft.plan.days)!==String(plan.days))changed.push('weekdays')
        if(draft.plan.starts.some((at,i)=>at!==plan.starts[i]))changed.push('start rows or times')
        if(draft.minutes!==minutes)changed.push('duration')
        compareEstimate(source,changed.length?'differs from the draft in '+changed.join(', ')+'.':'')
        matchWeekly(proposal,{plan,minutes},source)
      }else rememberWeekly(source,plan,minutes,zone)
      if(source)$('estimateMessage').textContent='Estimate from the timer. Check the program and time zone before using it.'
      $('estimateWhen').textContent='Start '+(slot+1)+' at '+plan.starts[slot]+' · '+zone
      $('estimateDays').textContent=plan.days.map(i=>days[i].slice(0,3)).join(', ')+' · '+minutesLabel(minutes)+' per start'
      $('estimateReview').hidden=false
    }catch{
      // An unreadable response from the saved timer invalidates the
      // comparison. Mistyping a pasted example carries no timer evidence.
      if(source)holdAdvice()
      clearReview('Check the current preview, time zone and complete Garden Weekly estimate line. Only one start and 1–59 minutes are supported.')
    }
  }
  $('confirmEstimate').oninput=()=>{
    if(reading&&review?.source)return clearReview('Confirmation changed. Read the timer again if needed.')
    $('useEstimate').disabled=!review||!$('confirmEstimate').checked
  }
  $('useEstimate').onclick=async()=>{
    const selected=review,started=revision
    if(reading&&selected?.source)return
    if(files.pending())return clearReview('Wait for the draft to open, then review the estimate again.')
    const current=()=>selected&&selected===review&&revision===started&&$('confirmEstimate').checked&&
      line.value===selected.pasted&&(!selected.source||(selected.source===reader&&reader.ready()&&
        !pending()&&line.isConnected!==false&&line===$('estimateText')))&&
      candidate(selected.text)===selected.encoded&&files.encode()===selected.original&&forecastRevision===selected.revision
    try{
      if(!current())throw Error('changed')
      if(selected.source){
        busyReader(true)
        $('useEstimate').disabled=true
        $('estimateMessage').textContent='Checking saved settings…'
        let result
        try{result=await selected.source.confirm(current,selected.reviewId)}
        finally{busyReader(false)}
        if(review!==selected||revision!==started)return
        if(result?.state==='expired')return clearReview('No settings reply within 10 seconds. The preview is unchanged.')
        if(result?.state!=='current')return clearReview('Settings changed or could not be verified. Close without saving and reopen Plugin Config.')
        if(!current())throw Error('changed')
      }
      files.load(selected.encoded)
      compareEstimate(selected.source,'')
      if(!selected.source)line.value=''
      clearReview('Weekly preview loaded. Rain advice is off. No settings saved.')
    }catch{
      if(review===selected)clearReview('Review the estimate again. Check the program and time zone before using it.')
    }
  }
  function statusOption(id,label){
    return '<details id="'+id+'Option"><summary>Request status first</summary>'+
      '<p id="'+id+'Hint">If status is missing or old, this button requests it with one Bluetooth write. Garden reads the program twice only if the timer reports idle. The estimate can still be old. No watering or program changes.</p>'+
      '<div class="weekActions"><button type="button" id="'+id+'" aria-describedby="'+id+'Hint">'+label+'</button></div></details>'
  }
  function setWeeklyReader(next){
    if(reader===next)return
    observedProgram=undefined
    if(!readButton&&next){
      $('estimateMessage').insertAdjacentHTML('beforebegin','<div id="weeklyRead">'+
        '<p class="sub" id="weeklyReadHint">On Linux with Homebridge UI X, check that the timer is idle and other apps are disconnected. Read Weekly uses one Bluetooth connection. If cached status shows idle, it reads the program twice. No status write.</p>'+
        '<div class="weekActions"><button type="button" id="readWeekly" aria-describedby="weeklyReadHint">Read Weekly from timer</button></div>'+
        statusOption('refreshWeekly','Refresh status and read Weekly')+'</div>')
      readButton=$('readWeekly')
      readButton.onclick=()=>readWeekly(false)
      $('refreshWeekly').onclick=()=>readWeekly(true)
    }
    if(!daysButton&&next?.readDays){
      $('cycleNote').insertAdjacentHTML('afterend','<details id="cycleRead">'+
        '<summary>Check day interval on timer</summary>'+
        '<p id="cycleReadHint">Choose 3, 4 or 6 days. Check that the timer is idle and disconnect other apps. Read day interval uses cached status and reads the program twice if idle, with no writes.</p>'+
        '<label class="check"><input type="checkbox" id="confirmCycleDays">I checked that Galcon BT shows Cyclic and Days, then disconnected the app.</label>'+
        '<div class="weekActions"><button id="readCycleDays" type="button" aria-describedby="cycleReadHint" disabled>Read day interval</button></div>'+
        statusOption('refreshCycleDays','Refresh status and read days')+
        '<div role="status"><p id="cycleReadMessage"></p><section hidden id="cycleReadResult"><b id="cycleReadTitle"></b>'+
        '<p id="cycleReadValue"></p><table id="cycleReadTable" hidden></table>'+
        '<p>The timer may return old data. Start in is a stored value. Check the actual next run in Galcon BT. Your draft is unchanged.</p></section></div></details>')
      daysButton=$('readCycleDays')
      daysButton.onclick=()=>readDays(false)
      $('refreshCycleDays').onclick=()=>readDays(true)
      $('confirmCycleDays').oninput=()=>{
        if($('confirmCycleDays').disabled||reading)return
        const checked=$('confirmCycleDays').checked
        clearReview()
        daysConfirmed=checked
        $('confirmCycleDays').checked=checked
        updateDaysButton()
      }
    }
    if(reading||review?.source)clearReview()
    // This editor stays bound to one timer. Toggling read access cancels
    // pending consent but cannot resolve an observed disagreement.
    reader=next
    if(readButton){
      $('weeklyRead').hidden=!reader
      $('refreshWeeklyOption').hidden=!reader?.readWithStatus
      $('refreshWeeklyOption').open=false
    }
    if(daysButton){
      $('cycleRead').hidden=!reader?.readDays
      $('refreshCycleDaysOption').hidden=!reader?.readDaysWithStatus
      $('refreshCycleDaysOption').open=false
      resetDays()
    }
  }
  function supportsDays(){
    return mode==='cyclic'&&$('cycleRepeats').checked&&$('startAtEnabled').checked&&
      $('unit').value==='days'&&[3,4,6].includes(Number($('interval').value))
  }
  function updateDaysButton(){
    if(!daysButton)return
    const disabled=reading||!reader?.readDays||!supportsDays()
    if(disabled||!$('confirmCycleDays').checked)daysConfirmed=false
    if(!daysConfirmed)$('confirmCycleDays').checked=false
    $('confirmCycleDays').disabled=!!disabled
    daysButton.disabled=disabled||!daysConfirmed
    $('refreshCycleDays').disabled=daysButton.disabled
  }
  // Browsers can silently restore form controls when returning to this page.
  // A saved checkmark is neither a new confirmation nor evidence of the draft.
  function reconcileDays(){
    if(reader&&!reader.ready())retireTimerReview()
    if(review){
      let current=false
      try{current=line.value===review.pasted&&files.encode()===review.original&&forecastRevision===review.revision}catch{}
      if(!current)clearReview('The preview changed. Review the estimate again.')
    }
    if(pastedCycle||(daysButton&&(daysConfirmed||!$('cycleReadResult').hidden))){
      let same=false
      try{same=supportsDays()&&$('startIn').value===displayedDelay&&renderedDraft===JSON.stringify(currentDraft())}catch{}
      if(!same||pastedCycle!==cycleText.value){
        if(cycleMatchOrigin==='Pasted')clearCycleMatch()
        pastedCycle=undefined
        $('cyclePasteMessage').textContent=''
      }
      if(!same)return resetDays()
    }
    updateDaysButton()
  }
  function retireTimerReview(){
    area?.clearMatch()
    observedProgram=undefined
    // A pasted line is independent of the bridge. Neither source's warning
    // about a conflicting program should be cleared by a loss of access.
    if(review?.source)clearReview('Timer access changed or could not be confirmed. Check the saved settings.')
    else resetDays()
  }
  function resetDays(){
    if(cycleMatchOrigin==='Timer')clearCycleMatch()
    if(!daysButton)return
    daysConfirmed=false
    $('confirmCycleDays').checked=false
    $('cycleReadTitle').textContent=$('cycleReadValue').textContent=''
    $('cycleReadTable').innerHTML=''
    $('cycleReadTable').hidden=true
    $('cycleReadResult').hidden=true
    $('cycleReadMessage').textContent=supportsDays()?'':'Turn on Start at and choose Repeat every 3, 4 or 6 Days.'
    updateDaysButton()
  }
  function busyReader(busy){
    if(busy)area?.clearMatch()
    reading=readButton.disabled=$('refreshWeekly').disabled=busy
    $('compareEstimate').disabled=$('discardCheck').disabled=busy
    updateDaysButton()
  }
  function compareCycleSettings(reply,draft,delay,day){
    const dayText=n=>n+' '+(n===1?'day':'days')
    const rows=[
      ['Repeat every',dayText(reply.days),dayText(draft.plan.every)],
      ['Start in',dayText(reply.delay),delay<0||delay>6?'Custom date':dayText(delay)],
      ['Start at',reply.at,draft.plan.at],
      ['Duration',durationText(reply.minutes),durationText(draft.minutes)]
    ]
    const differences=rows.filter(([,left,right])=>left!==right).map(([field])=>field)
    const differs=differences.length>0
    const note=differs?'differs from the draft in '+differences.join(', ')+'.':''
    if(!compareEstimate(reader,note,day)||Plan.localDate(draft.zone,Date.now())!==day)return false
    $('cycleReadTitle').textContent=differs?'Check '+differences.join(', '):'All four settings match'
    $('cycleReadTable').innerHTML='<thead><tr><th scope="col">Setting</th><th scope="col">Timer estimate</th>'+
      '<th scope="col">Draft</th></tr></thead><tbody>'+rows.map(row=>comparisonRow(...row)).join('')+'</tbody>'
    $('cycleReadTable').hidden=false
    $('cycleReadResult').setAttribute('data-diff',String(differs))
    return true
  }
  async function readDays(refresh){
    const source=reader
    if(reading||!source?.readDays||!source.ready()||!daysConfirmed||!$('confirmCycleDays').checked)return
    if(refresh&&(!source.readDaysWithStatus||!$('refreshCycleDaysOption').open))return
    clearReview()
    const message=$('cycleReadMessage')
    // A suspended tab can wake up with a different garden date or new form
    // values. Immediately retire advice for the superseded draft on refusal.
    const redraw=note=>{
      example(true)
      message.textContent=note
    }
    if(!supportsDays()||$('startIn').value!==displayedDelay)
      return redraw('Recalculate the preview before checking the interval.')
    if(pending())return void(message.textContent=pendingMessage('before reading the timer'))
    let draft
    try{draft=files.encode()}catch{return redraw('Check the Cyclic preview and time zone before reading.')}
    const preview=JSON.parse(draft),now=Date.now()
    const day=Plan.localDate(preview.zone,now)
    const delay=Plan.startInDays(preview.zone,now,preview.plan.first)
    const dateChanged='The garden date changed. Review the updated preview before checking the timer.'
    if(displayedDelay!==(delay>=0&&delay<=6?String(delay):'calendar'))return redraw(dateChanged)
    const started=revision,weather=forecastRevision,button=daysButton,proposal=reviewedCycle
    const attached=()=>started===revision&&reader===source&&source.ready()&&button.isConnected!==false&&
      button===$('readCycleDays')&&message===$('cycleReadMessage')
    const current=()=>{
      if(!attached()||!supportsDays()||$('startIn').value!==displayedDelay||pending()||forecastRevision!==weather)return false
      try{return files.encode()===draft&&Plan.localDate(preview.zone,Date.now())===day}catch{return false}
    }
    const failures={
      'check-rain':rainCheck,
      busy:'The timer reader is busy. Wait for the other check to finish.',
      unsupported:'The timer reader is unavailable on this host.',
      configuration:'Check the saved settings. Close without saving and reopen Plugin Config.',
      changed:'Settings changed. Review them before reading again.',
      expired:'The check expired or the clock changed. The limit is 55 seconds. Check the interval in Galcon BT.'
    }
    message.textContent=refresh?'Requesting status and checking the day interval… Allow up to 55 seconds.':
      'Checking the day interval… Allow up to 55 seconds.'
    busyReader(true)
    try{
      const reply=refresh?await source.readDaysWithStatus(current):await source.readDays(current)
      if(!attached())return
      if(Plan.localDate(preview.zone,Date.now())!==day)return redraw(dateChanged)
      if(!current())return redraw('The preview changed. Check the interval again if needed.')
      if(reply?.state!=='interval'||![3,4,6].includes(reply.days)){
        message.textContent=failures[reply?.state]||'No supported day interval returned. Check Cyclic in Galcon BT.'
        return
      }
      const count=preview.plan.every
      message.textContent=''
      if(reply.delay!==undefined){
        if(!compareCycleSettings(reply,preview,delay,day))return redraw(dateChanged)
      }else{
        // A count from an older reader cannot clear a detailed disagreement.
        const prior=comparisons.cyclic.get('Timer')
        if(prior?.cycleKey){
          if(reply.days!==count){
            prior.changed=true
            example(true)
          }
          return void(message.textContent='Only a day count was available. Check all four settings again.')
        }
        compareEstimate(source,reply.days===count?'':reply.days+' days · Draft '+count+' days.')
        $('cycleReadTitle').textContent=reply.days===count?'Day count matches':'Day counts differ'
        $('cycleReadValue').textContent='Timer estimate '+reply.days+' days · Draft '+count+' days'
        $('cycleReadResult').setAttribute('data-diff',String(reply.days!==count))
      }
      matchInterval(proposal,reply.days,'Timer')
      $('cycleReadResult').hidden=false
    }catch{
      if(attached())message.textContent='Could not check the interval. Review it in Galcon BT.'
    }finally{busyReader(false)}
  }
  async function readWeekly(refresh){
    const source=reader
    if(reading||!source?.ready())return
    if(refresh&&(!source.readWithStatus||!$('refreshWeeklyOption').open))return
    if(pending())return clearReview(pendingMessage('before reading the timer'))
    let original
    try{original=files.encode()}catch{return clearReview('Check the preview and time zone before reading the timer.')}
    clearReview(refresh?'Requesting status and reading Weekly… Allow up to 55 seconds.':
      'Checking settings and reading Weekly… Allow up to 55 seconds.')
    const started=revision,pasted=line.value,weather=forecastRevision,proposal=reviewedPair
    const current=()=>{
      if(source!==reader||revision!==started||line.value!==pasted||weather!==forecastRevision||
          !source.ready()||pending()||line.isConnected===false||line!==$('estimateText'))return false
      try{return files.encode()===original}catch{return false}
    }
    busyReader(true)
    const issues={
      'check-rain':rainCheck,
      busy:'The timer reader is busy. Wait for the other check to finish.',
      unsupported:'The timer reader is unavailable on this host. You can still paste a Weekly estimate.',
      configuration:'Settings changed or could not be verified. Close without saving and reopen Plugin Config.',
      changed:'The settings changed during this check. Review them before reading again.',
      expired:'The check expired or the clock changed. The limit is 55 seconds. Check the timer before trying again.'
    }
    try{
      const reply=refresh?await source.readWithStatus(current):await source.read(current)
      if(revision!==started||source!==reader||!source.ready())return
      if(!current())return clearReview('The preview changed. Read the timer again if needed.')
      if(reply?.state==='estimate')return showEstimate(reply.line,source,proposal,reply.reviewId)
      clearReview(issues[reply?.state]||'No Weekly estimate available. Check the timer in Galcon BT.')
    }catch{
      if(revision===started&&source===reader&&source.ready())clearReview('Could not read the timer. Check the saved settings and try again.')
    }finally{
      busyReader(false)
    }
  }
  // The restricted inline editor omits the file tools and has no UI X endpoint.
  const fullEditor=typeof forecastTools==='function'
  if(fullEditor){
    forecastTools(()=>forecastSource,selectForecast,()=>{
      // A forecast arriving (or failing) is not a review of schedule edits.
      clearReview()
      example(true)
    })
    // Add the selector after the draft input handlers. Looking at a
    // different start cannot edit the draft or confirm a timer review.
    $('occurrences').insertAdjacentHTML('afterend','<details id="rainBreakdown" hidden>'+
      '<summary>Hourly rain by start</summary>'+
      '<label>Draft start<select id="rainStart" autocomplete="off"></select></label>'+
      '<p id="rainRule" role="status"></p>'+
      '<table aria-describedby="rainRule"><caption id="rainCaption"></caption><thead><tr>'+
      '<th scope="col">Hour from</th><th scope="col">Rain (mm)</th><th scope="col">Chance</th>'+
      '<th scope="col">Counts</th></tr></thead><tbody id="rainHours"></tbody></table></details>')
    const box=$('rainBreakdown')
    box.ontoggle=()=>{if(box.open&&box===$('rainBreakdown'))example(true)}
    $('rainStart').onchange=()=>example(true)
  }
  function enableWeather(available,timer){
    if(area||!fullEditor||typeof areaTools!=='function')return
    // Keep timer records in the planner. The area check learns only
    // whether this particular request can proceed.
    const linked=timer&&{
      manual:timer.manual,capture:timer.capture,saved:timer.saved,
      async match(current){
        const started=Date.now()
        const record=await timer.read(current)
        if(record?.state!=='program')return false
        try{
          if(current()&&!rainAlert)return observeStored(record,started,null,false,{weatherOnly:true})
        }catch{}
        interruptedStored()
        return false
      }
    }
    area=areaTools({linked,rainNotice:()=>rainAlert,
      ready:()=>!rainAlert&&available()&&!reading&&!files.pending()&&forecastSource!==settingsHold&&
        (!forecastSource?.loading||forecastSource.online)&&$('rainOpt').checked&&
        $('planScenario').value==='good'&&$('programDifference').hidden,
      read:()=>({draft:currentDraft({forSave:true}),edits:planEdits}),
      source:()=>forecastSource,select:selectForecast,observedTime,
      refreshTiming:()=>example(true),redraw:()=>{clearReview();example(true)}
    })
  }
  if(snapshot?.source==='editor'){
    example()
    return Object.freeze(fullEditor?{...files,pending,pendingMessage,holdAdvice,setWeeklyReader,retireTimerReview,
      observeStored,interruptedStored,focusedReading,rainReview,hasRainHold:()=>Boolean(rainAlert),programZone,programChange,programDuration,programRepeat,programStart,copiedProgram,firstPlanReturn,enableWeather,
      retireWeatherMatch:()=>area?.clearMatch(),cancelWeather:()=>area?.stop()}:{...files,pending,holdAdvice})
  }
  $('bottom').innerHTML='<span class="sub">Preview only</span><button id="next" class="primary">Return to setup'+icon.next+'</button>'
  $('next').onclick=()=>{stopPreviewClock?.();clearTimer();summary.remove();welcome();window.scrollTo(0,0);$('plan').focus({preventScroll:true})}
  example()
}
