// A list of draft starts is useful even when the timer gives no release time.
// Do not attach a weather decision to any later start in this list.
function showDraftCalendar(container,Plan,value,now,latest){
  container.replaceChildren()
  let days
  try{days=Plan.draftCalendar(value,now,latest).days}catch{}
  container.hidden=false
  if(!days){
    const warning=document.createElement('div')
    warning.textContent='Check both dates in Galcon BT. Garden cannot confirm the timing of every draft start.'
    container.append(warning)
    return
  }
  days.forEach(({date,times},index)=>{
    const label=document.createElement('strong'),row=document.createElement('div')
    label.textContent=(index?'Tomorrow':'Today')+' · '+date
    row.textContent=times.length?times.length+(times.length===1?' start':' starts')+' · '+times.join(' · '):
      index?'No draft starts':'No draft starts left today'
    container.append(label)
    container.append(row)
  })
}

// Use only a local calendar and the page's existing weather assessment.
// The length is a viewing preference, never a timer setting.
function pausePanel($,Plan,Rain,refresh){
  const box=$('pauseCheck')
  const daysLabel='Days or date · no time'
  box.innerHTML='<summary>Check pause coverage</summary>'+
    '<p>See which starts a pause from now could affect. This uses your draft only. No timer settings change.</p>'+
    '<label>Pause length<select id="pauseHours" autocomplete="off" aria-describedby="pauseHelp">'+
    [6,12,24,48,72].map(n=>'<option value="'+n+'"'+(n===24?' selected':'')+'>'+n+' hours</option>').join('')+
    '<option value="until">Exact end time</option><option value="days">'+daysLabel+'</option></select></label>'+
    '<div id="pauseExact" hidden><label>End in <span id="pauseZone"></span>'+
    '<input type="datetime-local" id="pauseUntil" step="60" autocomplete="off" aria-describedby="pauseHelp"></label></div>'+
    '<p id="pauseWindow"></p>'+
    '<div class="pauseBox"><strong id="pauseSummary" role="status"></strong>'+
    '<p id="pauseRain"></p><p id="pauseNote"></p>'+
    '<p role="status"><b id="pauseTiming"></b> <span id="pauseWhen"></span></p>'+
    '<div id="pauseCalendar" class="draftCalendar" hidden></div>'+
    '<div id="pauseDays"></div><p id="pauseNext"></p></div>'+
    '<div id="pauseCompare" hidden><p id="pauseOffer"></p>'+
    '<button type="button" id="pauseFirst" aria-describedby="pauseOffer">Compare first start only</button></div>'+
    '<p id="pauseHelp">Check Galcon BT for the available options and when watering would resume.</p>'
  box.ontoggle=refresh
  $('pauseHours').onchange=refresh
  let lastZone,offered,generated
  const endInput=$('pauseUntil')
  endInput.oninput=endInput.onchange=()=>{
    generated=undefined
    refresh()
  }
  function offerFirst(value,result,fmt,planKey){
    const until=Plan.firstPauseEnd(value,result)
    const [first,second]=result.rows
    $('pauseCompare').hidden=false
    $('pauseFirst').hidden=!until
    if(!until){
      $('pauseOffer').textContent='Cannot confirm a clear minute after the first run. Check the times in Galcon BT.'
      return
    }
    const end=first.utc+(value.minutes+1)*60000
    $('pauseOffer').textContent='Try ending on '+fmt.format(end)+' ('+value.zone+
      '), one minute after the first run finishes. The next start on '+fmt.format(second.utc)+' stays outside the pause.'
    const key=JSON.stringify([planKey,$('pauseHours').value,endInput.value,first.utc,second.utc,until])
    offered=key
    $('pauseFirst').onclick=()=>{
      // A sleeping tab may wake on a different occurrence. Recompute the
      // displayed plan and both clocks before accepting the original choice.
      if(offered!==key)return
      refresh()
      if(offered!==key)return
      generated={planKey,until,previous:endInput.value}
      $('pauseHours').value='until'
      endInput.value=until
      refresh()
      endInput.focus?.()
    }
  }
  function review(message){
    $('pauseSummary').textContent='Review the timing'
    $('pauseNote').textContent=message
  }
  // Galcon BT can show days or a date without a release time. Show only the draft
  // calendar and look back one run length so an active start cannot disappear.
  function daysOnly(value,now,latest){
    let rows
    try{
      const {mode,plan,zone,minutes}=value
      if(!['weekly','cyclic'].includes(mode))throw Error('draft')
      rows=Plan[mode]({...plan,zone,minutes,now:now-minutes*60000,count:2})
    }catch{return review('Check the draft and its time zone before comparing starts.')}
    const [first,next]=rows
    if(!Number.isSafeInteger(latest)||latest<now||first?.reason||!Number.isSafeInteger(first?.utc))
      return review('Check the clock and the next start in Galcon BT.')
    if(first.utc<=latest)return review('A draft run may already be in progress. Check the timer in Galcon BT.')
    const label=row=>row.date+' at '+row.at
    const following=next&&!next.reason&&next.utc>first.utc
    showDraftCalendar($('pauseCalendar'),Plan,value,now,latest)
    $('pauseSummary').textContent='Suspension end unknown'
    $('pauseNote').textContent='A day count or an “Until” date without a time cannot tell you which draft starts Rain off would skip.'
    $('pauseNext').textContent='Next draft start · '+label(first)+
      (following?' · Following draft start · '+label(next):'')+' · '+value.zone
  }
  // Waiting also moves the end of a pause. Stop before it touches the
  // following start, even when a forecast would still be fresh.
  function windowEnd(value,{rows,next,start},hours){
    if(next.reason||!Number.isSafeInteger(next.utc))return
    // An exact end cannot drift into the following start as we wait.
    if(typeof hours==='string')return rows[0].utc
    const limit=Math.min(rows[0].utc,next.utc-hours*3600000)
    const sameStarts=at=>{
      const future=Plan.pauseImpact(value,at,hours)
      return future.next?.utc===next.utc&&!future.next.reason&&future.rows.length===rows.length&&
        future.rows.every((row,i)=>row.utc===rows[i].utc)
    }
    if(sameStarts(limit-1))return limit
    // The moving end can cross a clock change first. The current pause
    // passed the calendar check. Find the first minute that no longer does.
    let low=Math.floor(start/60000),high=limit/60000
    while(high-low>1){
      const mid=Math.floor((low+high)/2)
      if(sameStarts(mid*60000))low=mid
      else high=mid
    }
    return high*60000
  }
  function timing(value,result,hours,fmt,fresh,lead,latest){
    const {rows,next,start:now}=result,{zone}=value
    const first=rows[0].utc,earliest=rows.at(-1).utc-Rain.maxAge
    if(earliest>=first){
      $('pauseTiming').textContent='One forecast cannot cover these starts.'
      $('pauseWhen').textContent='The first and last starts are at least two hours apart. A single forecast would expire too early.'
      return
    }
    let deadline
    try{deadline=windowEnd(value,result,hours)}catch{}
    if(!Number.isSafeInteger(deadline)){
      $('pauseTiming').textContent='Review the next start.'
      $('pauseWhen').textContent='Check the local times in Galcon BT before relying on this pause.'
      return
    }
    const change=deadline===first?'':deadline===next.utc-hours*3600000?
      'the pause reaches the next start at '+fmt.format(next.utc)+'.':'the pause spans a clock change.'
    const warning=change?' From '+fmt.format(deadline)+', '+change:''
    if(earliest>=deadline){
      $('pauseTiming').textContent='No forecast window for this pause.'
      $('pauseWhen').textContent='A forecast must arrive on or after '+fmt.format(earliest)+' · '+zone+'.'+
        warning+' Review each start separately.'
      return
    }
    if(fresh){
      $('pauseTiming').textContent='Forecast received in time.'
      $('pauseWhen').textContent='It meets the two-hour limit through '+fmt.format(rows.at(-1).utc)+' · '+zone+'.'+warning
      return
    }
    $('pauseTiming').textContent=now>=earliest?'The forecast window is open now.':'Request a forecast from '+fmt.format(earliest)+'.'
    // A suggestion changes neither the chosen time nor a pending request.
    // The offline editor has no request controls of its own.
    const minutes=lead===undefined?30:lead
    const preset=first-minutes*60000
    const problem=minutes===null?'':preset>=deadline?'late':
      now<earliest&&preset<earliest?'early':''
    let hint=''
    if(problem&&lead!==undefined){
      // Prefer the closest available option inside both the forecast
      // window and the one-day alarm limit. The deadline is exclusive.
      const options=Rain.leads.filter(m=>{
        const at=first-m*60000
        return at>latest&&at-now<=86400000&&at>=earliest&&at<deadline
      })
      const fit=problem==='early'?options.at(-1):options[0]
      if(fit)hint=' Try '+fit+' minutes before start ('+fmt.format(first-fit*60000)+').'
    }
    $('pauseWhen').textContent='The forecast must arrive before '+fmt.format(deadline)+' · '+zone+'.'+
      (change?' At that time, '+change:'')+
      (problem?' Checking '+minutes+' minutes before the first start is too '+problem+'.':'')+hint+
      (now<earliest?' Recheck the listed starts if you wait.':'')
  }
  return (value,now,weather,latest=now,conflict=false,lead)=>{
    $('pauseRain').textContent=$('pauseNext').textContent=$('pauseWindow').textContent=''
    $('pauseTiming').textContent=$('pauseWhen').textContent=''
    $('pauseDays').replaceChildren()
    $('pauseCalendar').hidden=true
    $('pauseCalendar').replaceChildren()
    offered=undefined
    $('pauseCompare').hidden=true
    $('pauseOffer').textContent=''
    const planKey=value&&JSON.stringify([value.mode,value.zone,value.minutes,value.plan])
    const exact=$('pauseHours').value==='until',unknown=$('pauseHours').value==='days'
    // Restore the owner's typed end on leaving the comparison. A manual
    // edit of the suggested minute replaces that earlier choice instead.
    if(generated&&(!exact||generated.planKey!==planKey)){
      if(endInput.value===generated.until)endInput.value=generated.previous
      generated=undefined
    }
    $('pauseExact').hidden=!exact
    if(lastZone!==value?.zone)$('pauseUntil').value=''
    lastZone=value?.zone
    $('pauseZone').textContent=lastZone||'draft time zone'
    $('pauseHelp').textContent=unknown?
      'In Galcon BT, check Status → Next irrigation. If you end an active pause with Cancel Rain Off, check Status again.':exact?
      'Use the time zone shown above. For a day count or an “Until” date without a time, choose '+daysLabel+'.':
      'These examples use elapsed hours. If Galcon BT shows only days or a date, choose '+daysLabel+'.'
    if(!box.open){
      $('pauseSummary').textContent=$('pauseNote').textContent=''
      return
    }
    if(conflict)return review('Recheck the estimate against this draft. Confirm the program and next irrigation in Galcon BT before planning a pause.')
    if(unknown)return daysOnly(value,now,latest)
    const hours=exact?$('pauseUntil').value:Number($('pauseHours').value)
    let result,reason,reached=false
    const crossedMinute=Math.floor(latest/60000)>Math.floor(now/60000)
    try{
      result=Plan.pauseImpact(value,now,hours)
      reason=result.reason
      // A pause starts now, so elapsed time moves its end too. Draft starts
      // and changes of UTC offset are checked at minute boundaries.
      if(crossedMinute&&(!reason||reason==='boundary')){
        const projected=Plan.pauseImpact(value,latest,hours)
        reached=projected.reason==='underway'
        // The planner reports an underway run first. Check the following
        // start independently in case both ends have reached a start.
        if(projected.reason==='clock'||projected.reason==='expiry')reason=projected.reason
        else if(projected.reason==='boundary'||(!exact&&result.next?.utc<=result.end+(latest-now)))reason='boundary'
      }
    }catch{return review('Check the draft and its time zone before comparing starts.')}
    const {zone}=value
    const fmt=new Intl.DateTimeFormat('en-GB',{timeZone:zone,day:'numeric',month:'short',
      hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
    if(reason==='expiry')return review('Choose a unique future date and time within 72 hours in '+zone+'.')
    if(!crossedMinute&&(!exact||!reason)){
      const end=exact?result.end:now+hours*3600000
      $('pauseWindow').textContent=fmt.format(now)+' – '+fmt.format(end)+' · '+zone
    }
    const issue={
      underway:'A draft run may already be in progress. Check the timer before relying on a pause.',
      boundary:'A start falls in the minute the pause ends. Check that start in Galcon BT.',
      clock:'The local clock changes near this window. Check the times in Galcon BT.'
    }[reason]
    const {rows,totalMinutes,next}=result
    reached=reached||rows?.[0]?.utc<=latest
    const startWarning='A start may already have passed. '
    if(issue&&(!reached||!rows))return review((reached?startWarning:'')+issue)
    const days=new Map(),counts={skip:0,clear:0,review:0}
    for(const row of rows){
      if(!days.has(row.date))days.set(row.date,[])
      let state
      if(weather){
        // Budget a separate 12-hour window for every occurrence, even when
        // the pause covers more starts than the three in the main preview.
        const answer=weather.check(row)
        if(answer.reason==='started')reached=true
        state=answer.refreshBeforeStart||!['skip','clear'].includes(answer.decision)?'review':answer.decision
        counts[state]++
      }
      days.get(row.date).push({at:row.at,state})
    }
    for(const [date,times] of days){
      const group=document.createElement('div')
      const day=document.createElement('b'),list=document.createElement('span')
      day.textContent=date
      if(weather){
        list.className='pauseTimes'
        for(const {at,state} of times){
          const time=document.createElement('span')
          time.className='pauseTime '+state
          time.textContent=at+' · '+({skip:'Threshold met',clear:'Below threshold',review:'Review'})[state]
          list.append(time)
        }
      }else list.textContent=times.map(t=>t.at).join(' · ')
      group.append(day)
      group.append(list)
      $('pauseDays').append(group)
    }
    // Keep the first-start warning if both ends are uncertain, but never
    // total an incomplete list or label the next start unaffected.
    if(issue||reached){
      $('pauseRain').textContent=weather?.source||''
      $('pauseWindow').textContent=''
      return review(startWarning+(issue||'Check Galcon BT before relying on a pause.'))
    }
    // Match the whole-pause check. The last run can start inside the
    // window and finish outside it. Use the earlier end if clocks differ.
    if(rows.length){
      const finish=rows[rows.length-1].utc+value.minutes*60000
      if(finish>result.end){
        $('pauseRain').textContent=weather?.source||''
        return review('The pause would end on '+fmt.format(result.end)+
          ', before the last planned run finishes on '+fmt.format(finish)+' · '+zone+
          '. A longer pause could affect more starts. Check Galcon BT.')
      }
    }
    const label=next.date+' at '+next.at
    const warning={gap:'missing local time',repeat:'repeated local time',shift:'clock change during this run'}
    $('pauseNext').textContent=next.reason?'Review the next draft time · '+label+' · '+warning[next.reason]:
      'First start after this example pause · '+label
    // The whole-pause check also needs an unambiguous following run.
    // Keep the individual weather results without implying the pause is clear.
    if(rows.length&&next.reason){
      $('pauseRain').textContent=weather?.source||''
      return review('A clock change affects the next run after the pause. Check when watering would resume in Galcon BT.')
    }
    $('pauseSummary').textContent=rows.length+(rows.length===1?' start':' starts')+' · '+totalMinutes+' min'
    $('pauseNote').textContent=rows.length>1?'More than one start falls inside, even if rain advice covers only one.':
      rows.length?'Only the next start falls inside.':'The pause would end before the next start.'
    if(weather&&rows.length){
      const {skip,clear,review}=counts
      $('pauseRain').textContent=weather.source+' · '+skip+' at threshold · '+clear+' below · '+review+' to review'
      $('pauseNote').textContent=review?'Review includes missing data and forecasts that expire before a start.':
        clear&&skip?'A pause this long would also cover starts below your rain threshold.':
        clear?'No start in this window meets your rain threshold.':
        weather.real?'Every start shown meets your rain threshold. Garden sent no pause.':
        'Sample weather meets the threshold at every start. Garden sent no pause.'
    }
    if(!exact&&rows.length>1)offerFirst(value,result,fmt,planKey)
    if(rows.length&&value.rain?.enabled)timing(value,result,hours,fmt,weather?.real&&!counts.review,lead,latest)
  }
}
