// Installed UI X only. The saved-plan adapter accepts explicit actions
// and opaque visit IDs. No coordinates go through that adapter.
function areaTools({linked,rainNotice,ready,read,source,select,redraw,refreshTiming,observedTime}){
  const helpers=(()=>{
    const module={exports:{}}
__RAIN_WINDOW__
    return module.exports(Plan,GardenDraft,Rain)
  })()
  $('forecastMessage').insertAdjacentHTML('afterend',
    '<details id="areaPanel"><summary>Check weather here</summary><div>'+
    '<p id="areaPrivacy">For personal use, choose a nearby town. Open-Meteo receives the rounded area below and sees your IP address. Its logs may include these coordinates for 90 days. Your schedule and timer details stay here.</p>'+
    '<div class="areaInputs"><label>Latitude<input type="text" id="areaLat" autocomplete="off" maxlength="20" spellcheck="false" placeholder="−90 to 90"></label>'+
    '<label>Longitude<input type="text" id="areaLon" autocomplete="off" maxlength="20" spellcheck="false" placeholder="−180 to 180"></label></div>'+
    '<label class="check"><input id="areaLater" type="checkbox" autocomplete="off" aria-describedby="areaTiming">'+
    '<span>Check before the next start</span></label>'+
    '<label id="areaLeadField" for="areaLead" hidden>Minutes before start'+
    '<select id="areaLead" autocomplete="off" aria-describedby="areaTiming" disabled></select></label>'+
    '<p id="areaTiming" class="sub">Leave this editor open and the computer awake for a delayed check. Closing the panel cancels it.</p>'+
    '<p id="areaStatus" role="status"></p>'+
    '<div id="areaResult" role="status" aria-atomic="true" hidden>'+
    '<div id="areaBasis"></div><strong id="areaVerdict"></strong>'+
    '<div id="areaStart"></div><div id="areaDetail"></div><div id="areaGuide"></div></div>'+
    '<details id="areaDates" hidden><summary>Draft starts today and tomorrow</summary>'+
    '<div id="areaCalendar" class="draftCalendar"></div>'+
    '<p class="sub">The rain result above covers the first start only. Check Galcon BT for the end of a pause.</p></details>'+
    '<label class="check"><input id="areaConsent" type="checkbox" autocomplete="off" disabled aria-describedby="areaPrivacy areaStatus">'+
    '<span>Share this rounded area once with Open-Meteo.</span></label>'+
    '<div class="areaActions"><button type="button" id="areaCheck" disabled>Check now</button>'+
    '<button type="button" id="areaLinked" aria-describedby="areaLinkedHelp" hidden disabled>Check timer, then weather</button></div>'+
    '<p id="areaLinkedHelp" class="sub" hidden></p>'+
    '<button type="button" id="areaCancel" hidden>Cancel</button>'+
    '<p class="sub">Garden keeps only the rounded area while waiting. The forecast is for this preview only. Your timer keeps its program.</p></div></details>')
  const panel=$('areaPanel'),lat=$('areaLat'),lon=$('areaLon'),status=$('areaStatus')
  const consent=$('areaConsent'),check=$('areaCheck'),cancel=$('areaCancel')
  const guard=$('areaLinked'),hint=$('areaLinkedHelp')
  const explanation='Check the linked timer first. Close Galcon BT. Allow up to 55 seconds. Share the area only if the timer reports idle and its program matches this draft. '+
    (linked?.manual?'Check now only when watering is off. Bluetooth can briefly delay Stop.':
      'For a delayed check, leave the editor visible. Bluetooth runs at the chosen time.')
  const checking='Checking the linked timer before sharing the area…'
  const withheld='No area shared. Check the timer connection, Rain off and the stored program before trying again.'
  const later=$('areaLater'),lead=$('areaLead'),leadField=$('areaLeadField')
  for(const n of helpers.leads)lead.add(new Option(String(n),String(n),n===30,n===30))
  lead.value='30'
  const leadMinutes=()=>later.checked?helpers.leadMinutes(lead.value):30
  const failed='No usable forecast. Check the area or open a recent forecast file.'
  const cancelled='Weather check cancelled. Review the current plan before checking again.'
  const expired='The scheduled check expired or the clock changed. Review the plan and choose a new check.'
  let shown,approval,active,expire
  // One extra, opt-in route for the saved plan. Coordinates stay inside
  // this closure and the existing provider frame. They never reach the host.
  function savedTools(api){
    $('areaPrivacy').insertAdjacentHTML('beforebegin',
      '<div id="savedWeather" hidden>'+
      '<strong>Weather for the saved plan</strong>'+
      '<p class="sub">Check the linked rain history on Homebridge. Then choose whether to read the timer. Neither step shares an area.</p>'+
      '<p id="savedWeatherInfo" role="status" aria-atomic="true"></p>'+
      '<button type="button" id="savedWeatherReview">Review saved plan</button>'+
      '<button type="button" id="savedWeatherRead" hidden>Check timer once</button>'+
      '<button type="button" id="savedWeatherEnd" hidden>Cancel review</button></div>')
    const box=$('savedWeather'),info=$('savedWeatherInfo'),open=$('savedWeatherReview')
    const compare=$('savedWeatherRead'),exit=$('savedWeatherEnd')
    const failed='Could not verify this plan. Check Rain history on Homebridge, the saved draft and any unfinished program change. No area shared.'
    const ended='The review expired or changed. Review the saved plan again. No area shared.'
    let item,alarm
    const shape=({zone,mode,minutes,plan,rain})=>JSON.stringify([zone,mode,minutes,
      mode==='weekly'?[plan.days,plan.starts]:[plan.first,plan.at,plan.every,plan.unit],rain.enabled,rain.minimum,rain.chance])
    function visible(){
      return panel.open&&!document.hidden&&!panel.hidden&&!panel.inert&&!panel.closest?.('[inert],[hidden]')&&
        !box.hidden&&box===$('savedWeather')&&info===$('savedWeatherInfo')&&open===$('savedWeatherReview')&&
        compare===$('savedWeatherRead')&&exit===$('savedWeatherEnd')&&consent===$('areaConsent')&&
        check===$('areaCheck')&&cancel===$('areaCancel')&&!later.checked
    }
    function alive(t,view=preview(),slack=0){
      if(!t||t!==item||t.dead||!view||view.at!==undefined||t.key!==view.key||t.slot!==view.slot||
         t.text!==info.textContent||!visible()||!t.here())return false
      const wall=Date.now(),tick=performance.now()
      const latest=Math.max(observedTime(wall,tick,t.began,t.tick),t.began+Math.ceil(tick-t.tick))
      return sameDay(t.day,view,latest+slack)&&Rain.clockOK(t.began,t.tick,wall,tick)&&
        Math.max(wall-t.began,tick-t.tick)+slack<t.limit&&
        Math.max(wall,t.began+Math.ceil(tick-t.tick))+slack<t.slot
    }
    function retire(message=''){
      const old=item
      clearTimeout(alarm)
      item=message?{dead:true,text:message}:undefined
      info.textContent=message
      if(old&&!old.spent&&!old.dead)api.cancel()
      if(old)forget()
    }
    function stage(t,step,text,limit){
      clearTimeout(alarm)
      Object.assign(t,{step,text,began:Date.now(),tick:performance.now(),limit})
      info.textContent=text
      alarm=setTimeout(()=>{if(item===t){retire(ended);refresh()}},limit)
    }
    function paint(view,notice){
      // A refused timer check can invalidate its own review during redraw.
      // Retire the approval and show the planner's recovery steps instead
      // of offering another review that cannot clear the warning.
      if(item&&notice)retire()
      const available=view&&view.at===undefined&&linked.capture()&&shape(view.draft)===shape(api.draft)
      box.hidden=!item&&(!available||!!active)
      if(item&&!item.dead&&!alive(item,view))retire(ended)
      open.hidden=!!item&&!item.dead
      open.disabled=!available||!!active
      compare.hidden=item?.step!=='ready'
      exit.hidden=!item||!!active
      return !!item
    }
    async function inspect(event){
      const view=preview(),here=linked.capture()
      if(!event.isTrusted||open.disabled||open.hidden||active||!visible()||!here||!view||
         shape(view.draft)!==shape(api.draft))return
      retire()
      forget()
      select({reason:'choose',message:'Reviewing the saved plan. No weather requested.'})
      const t=item={...view,here}
      stage(t,'opening','Checking local history…',15000)
      redraw()
      try{
        const reply=await api.request({action:'review'},()=>alive(t))
        if(!alive(t))throw Error()
        const {state,visit,ending,manual,slot,mode,zone,minutes,plan,chance,minimum}=reply
        if(state!=='ready'||typeof visit!=='string'||!/^[a-f0-9]{32}$/.test(visit)||
            ending!==api.ending||manual!==linked.manual||slot!==t.slot||
            shape({mode,zone,minutes,plan,rain:{enabled:true,minimum,chance}})!==shape(t.draft))throw Error()
        t.visit=visit
        t.summary=(mode==='weekly'?'Weekly':'Cyclic')+' · '+minutes+' min · Timer ending '+ending+
          '\nNext planned start '+t.label+'\nRain threshold '+minimum+' mm at '+chance+'% or higher.'
        stage(t,'ready',t.summary+'\nClose Galcon BT and check only while idle. '+
          (manual?'Bluetooth can briefly delay Stop. ':'')+'Review lasts up to two minutes.',115000)
      }catch{if(t===item)retire(failed)}
      refresh()
    }
    async function readTimer(event){
      const t=item
      if(!event.isTrusted||active||compare.hidden||t?.step!=='ready'||!alive(t))return
      stage(t,'reading','Checking two program readings and Rain off…',55000)
      refresh()
      try{
        const reply=await api.request({action:'compare',visit:t.visit,checkTimer:true},()=>alive(t))
        if(!alive(t))throw Error()
        if(reply.state==='no-link'){
          retire('Garden could not confirm a Bluetooth connection. No status request was sent for this comparison. Close Galcon BT and check Bluetooth range from the server. No area shared.')
        }else if(reply.state==='reader-busy'){
          retire('The timer reader is busy or unavailable. If another check is running, wait for it to finish before reviewing this plan again. No area shared.')
        }else if(reply.state==='possible-pause'){
          retire('Check Rain off in Galcon BT before proceeding. No area shared.')
        }else{
          if(reply.state!=='matched'||typeof reply.match!=='string'||!/^[a-f0-9]{32}$/.test(reply.match))throw Error()
          t.match=reply.match
          stage(t,'matched',t.summary+'\nThe stored program matched. Choose weather within 40 seconds or cancel. Watering stays unchanged.',40000)
        }
      }catch{if(t===item)retire('No fresh match. Check the timer and stored program in Galcon BT. No area shared.')}
      refresh()
    }
    open.onclick=inspect
    compare.onclick=readTimer
    exit.onclick=()=>{if(!active){retire();clearArea();refresh()}}
    return {paint,retire,busy:()=>!!item,match:()=>item?.step==='matched'?item:undefined,
      valid:(t,view,slack)=>alive(t,view,slack)&&t.step==='matched'&&check.textContent==='Check weather for this match',
      async recheck(t,current){
        if(!current())return false
        const reply=await api.request({action:'recheck',match:t.match},current)
        if(!current()||reply.state!=='current')return false
        t.spent=true
        return true
      }}
  }
  const saved=linked?.saved?savedTools(linked.saved):undefined
  function area(){
    const pair=helpers.coordinates(lat.value+','+lon.value)
    if(!pair)return
    return [pair.latitude,pair.longitude].map(n=>Number(n.toFixed(1)))
  }
  function preview(){
    try{
      if(!ready()||!panel.open||panel.isConnected===false||panel!==$('areaPanel')||
         later!==$('areaLater')||lead!==$('areaLead')||lead.isConnected===false)return
      const minutes=leadMinutes()
      if(minutes===null||later.checked&&(leadField.hidden||lead.hidden))return
      const {draft,edits}=read(),now=Date.now()
      const first=helpers.slots(draft,now)[0]
      if(!draft.rain.enabled||!helpers.covered(first,now))return
      const at=later.checked?first.utc-minutes*60000:undefined
      // Subtract elapsed minutes first. The check can fall on an earlier
      // date or on the other side of a change in the garden's UTC offset.
      const when=at===undefined?'':new Intl.DateTimeFormat('en-GB',{timeZone:draft.zone,
        day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',
        hourCycle:'h23',timeZoneName:'shortOffset'}).format(at)+' · '+draft.zone
      // Bind even the hidden selector so silent form restoration cannot
      // carry an earlier approval through a change of check time.
      return {draft,key:JSON.stringify([draft,edits,later.checked,lead.value]),slot:first.utc,at,when,minutes,
        day:draft.mode==='cyclic'?Plan.localDate(draft.zone,now):undefined,
        label:first.date+' at '+first.at+' · '+draft.zone}
    }catch{}
  }
  // Take the clock samples after any calendar work. A slow frame load,
  // suspended tab or silent form restoration cannot extend approval.
  function available(view,limit=0){
    if(!view||view.at===undefined)return !!view
    const now=Date.now()
    // A new delayed request must still be in the future on both clocks.
    // A previously scheduled check has its own dispatch window.
    return view.at>Math.max(limit,observedTime(now,performance.now()))&&view.at-now<=86400000
  }
  // The saved Cyclic delay counts from the day of the comparison. Its
  // projected start may stay the same when the delay changes overnight.
  function sameDay(day,view,latest){
    if(view.draft.mode!=='cyclic')return true
    return day===view.day&&day===Plan.localDate(view.draft.zone,latest)
  }
  function valid(item,view=preview(),slack=0){
    if(!item||!view||view.key!==item.key||view.slot!==item.slot||view.at!==item.at||item.source!==source())return false
    if(item.proof){
      if(!saved?.valid(item.proof,view,slack))return false
    }else if(item.bound&&(!item.bound()||!controlsHere()))return false
    const now=Date.now(),elapsed=performance.now()
    if(!Rain.clockOK(item.began,item.tick,now,elapsed,item.last))return false
    const latest=Math.max(observedTime(now,elapsed,item.began,item.tick),item.began+Math.ceil(elapsed-item.tick))
    item.last=now
    // An approval must still be in the future on both clocks. Only an
    // already scheduled job can use the one-minute dispatch window.
    return (!item.checking||sameDay(item.day,view,latest+slack))&&
      (item!==approval||available(view,latest))&&
      latest+slack<Math.min(item.began+item.limit,item.slot)&&
      (!item.sentAt||Math.max(now-item.sentAt,elapsed-item.sentTick)+slack<9000)
  }
  function forget(){
    clearTimeout(expire)
    approval=undefined
    consent.checked=false
    check.disabled=guard.disabled=true
  }
  function clearArea(){
    shown=undefined
    lat.value=lon.value=''
    forget()
  }
  function release(message=cancelled){
    clearMatch()
    const job=active
    active=undefined
    saved?.retire()
    clearArea()
    if(!job)return
    clearTimeout(job.timeout)
    job.port?.close()
    if(job.frame){
      job.frame.onload=null
      job.frame.remove()
    }
    job.source.loading=false
    job.source.reason='invalid'
    job.source.message=message
  }
  function displayKey(view){
    return view&&JSON.stringify([view.key,view.slot,lat.value,lon.value])
  }
  function windowMessage(minutes){
    const hours=24+Math.floor(minutes/60),rest=minutes%60
    const span=rest===30?hours+'½ hours':hours+' hours'+(rest?' '+rest+' minutes':'')
    return 'Choose a start more than '+minutes+' minutes and up to '+span+' away. Uncheck the option to check now.'
  }
  const caption=()=>later.checked?'Schedule with timer check':'Check timer, then weather'
  function controlsHere(){
    return !panel.hidden&&!panel.inert&&!panel.closest?.('[hidden],[inert]')&&
      guard.textContent===caption()&&consent===$('areaConsent')&&cancel===$('areaCancel')&&
      guard===$('areaLinked')&&hint===$('areaLinkedHelp')&&guard.isConnected!==false&&
      !guard.hidden&&!hint.hidden&&hint.textContent===explanation&&(!later.checked||!linked?.manual)
  }
  // Keep only the route and local comparison, never the request, area or
  // saved-plan ticket. A timer match describes the check that just ended.
  let result
  const card=$('areaResult'),dates=$('areaDates'),calendar=$('areaCalendar')
  // Recheck the local draft and clocks when opening the list after a wait.
  dates.ontoggle=()=>{if(dates.open)refreshTiming()}
  function clearDates(){
    dates.hidden=true
    dates.open=false
    calendar.replaceChildren()
  }
  const fields=['areaBasis','areaVerdict','areaStart','areaDetail','areaGuide']
  const draftOnly='Forecast ready · Draft only. No current timer comparison.'
  function clearMatch(){
    if(result&&result.receipt===source())status.textContent=rainNotice()||draftOnly
    result=undefined
    clearDates()
    card.hidden=true
    for(const id of fields)if($(id).textContent)$(id).textContent=''
  }
  function showMatch(view,paint){
    if(!result)return
    const {key,day,slot,here,receipt,savedPlan}=result
    const now=Date.now(),latest=observedTime(now,performance.now(),receipt.began,receipt.tick)
    if(!view||view.key!==key||view.slot!==slot||receipt!==source()||!receipt.data||
       document.hidden||!here()||latest>=slot||!sameDay(day,view,latest))return clearMatch()
    if(!paint)return
    // Never substitute a later row if this one lacks full coverage.
    const row=paint.first
    if(!row||row.utc!==slot)return clearMatch()
    const {forecast,chance,minimum}=row
    const cyclic=view.draft.mode==='cyclic'
    const start=(cyclic?'Cyclic · Assumed first start':'Weekly · Estimated start')+' · '+view.label
    let verdict,detail,guide
    if(forecast.refreshBeforeStart){
      const zone=view.draft.zone
      const when=new Intl.DateTimeFormat('en-GB',{timeZone:zone,
        day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',
        hourCycle:'h23',timeZoneName:'shortOffset'}).format(slot-Rain.maxAge)
      verdict='Check closer to the start'
      detail='This forecast expires before the planned start.'
      guide='Check again from '+when+' · '+zone+'. No pause sent.'
    }else{
      const wet=forecast.decision==='skip'
      verdict=wet?'Rain threshold met':'Below rain threshold'
      detail=forecast.mm+' mm counted at '+chance+'% or higher · Target '+minimum+' mm'
      guide=wet?'No pause sent. Check Rain off and Status → Next irrigation in Galcon BT before deciding. A pause can affect several starts.':
        'Watering settings are unchanged. Check the next irrigation in Galcon BT.'
    }
    const values=[savedPlan?'Timer matched the saved plan':'Timer matched this draft',verdict,start,detail,guide]
    fields.forEach((id,i)=>{if($(id).textContent!==values[i])$(id).textContent=values[i]})
    if(!forecast.refreshBeforeStart&&forecast.decision==='skip'){
      showDraftCalendar(calendar,Plan,view.draft,now,latest)
      dates.hidden=false
    }else clearDates()
    card.hidden=false
  }
  function refresh(paint){
    // Restored fields can change without input events. Never display a
    // previous area's forecast alongside silently replaced coordinates.
    if(source()?.online&&source().data&&(lat.value||lon.value)){
      select({reason:'choose',message:'Area changed. Approve a new check to see advice.'})
      return redraw()
    }
    leadField.hidden=!later.checked
    lead.disabled=!!active||!later.checked
    const view=preview(),coords=area()
    if(active&&!valid(active,view))return stop()
    showMatch(view,paint)
    const notice=rainNotice()
    const reviewing=saved?.paint(view,notice)
    const match=saved?.match()
    if(reviewing&&!match)forget()
    shown=displayKey(view)
    if(!available(view)||!valid(approval,view)||!consent.checked||approval.raw!==JSON.stringify([lat.value,lon.value]))forget()
    lat.disabled=lon.disabled=!!active
    later.disabled=!!active||!!reviewing
    cancel.hidden=!active
    consent.disabled=!!active||!coords||!available(view)||!!(reviewing&&!match)
    check.hidden=!!(reviewing&&!match)
    check.textContent=match?'Check weather for this match':later.checked?'Schedule one check':'Check now'
    check.disabled=consent.disabled||!approval
    const offer=active?!!active.bound:!!(approval?approval.canCheck?.():linked?.capture())
    guard.hidden=hint.hidden=!!reviewing||!offer||later.checked&&!!linked?.manual
    if(hint.textContent!==explanation)hint.textContent=explanation
    if(guard.textContent!==caption())guard.textContent=caption()
    if(!guard.hidden)check.textContent+=' · Draft only'
    guard.disabled=check.disabled||guard.hidden
    const message=active?active.source.message:notice?notice:
      leadMinutes()===null?'Choose how many minutes before the start to check.':
      !view?'Choose Ready and idle and review a valid start within the forecast window.':
      source()?.online&&source().data?(result?'Forecast ready. See Next three times below.':draftOnly):
      reviewing&&!match?'Weather sharing is off. Finish or cancel the saved plan review.':
      !available(view)?windowMessage(view.minutes):
      !coords?'Use decimal degrees with a dot. Negative values mean south or west.':
      'Area to share · '+coords.map(n=>n.toFixed(1)).join(', ')+
        (view.when?' · Check once on '+view.when:'')+' · Next draft start '+view.label
    if(status.textContent!==message)status.textContent=message
  }
  function review(){
    // Called before the calendar paints, including on file imports and resume.
    if(active&&(lat.value||lon.value||!valid(active)||active.source.replaced))release()
    if(!ready())clearArea()
  }
  function stop(){
    const pending=!!active
    release()
    if(pending)redraw()
    else refresh()
  }
  function finish(job,payload){
    if(active!==job)return
    let data
    try{
      const received=Date.now()
      const text=Rain.encodeForecast({received,payload})
      data=Rain.decodeForecast(text,Date.now())
    }catch{}
    const ok=!lat.value&&!lon.value&&valid(job)
    release()
    if(source()!==job.source)return
    if(ok&&data){
      job.source.data=data
      if(job.bound)result={key:job.key,day:job.day,slot:job.slot,here:job.bound,receipt:job.source,savedPlan:!!job.proof}
    }
    else if(ok)job.source.message=failed
    redraw()
  }
  function send(job,coords){
    if(active!==job||job.port)return
    try{
      const channel=new MessageChannel()
      job.port=channel.port1
      job.port.onmessage=event=>finish(job,event.data)
      job.port.onmessageerror=()=>finish(job)
      // Leave a full second before any deadline. The sandbox rejects
      // a queued message after that second without learning the start.
      const wall=Date.now(),mono=performance.timeOrigin+performance.now()
      if(lat.value||lon.value||!valid(job,preview(),1000))return stop()
      // A sandbox without allow-same-origin requires an opaque destination.
      // Transfer only to this fixed document, with a private reply port.
      job.frame.contentWindow.postMessage({coords,wall,mono},'*',[channel.port2])
    }catch{finish(job)}
  }
  consent.onchange=event=>{
    const view=preview()
    if(!event.isTrusted||consent.disabled||!consent.checked||!available(view)||!area()||active||shown!==displayKey(view)){
      forget()
      return refresh()
    }
    const raw=JSON.stringify([lat.value,lon.value])
    approval={...view,proof:saved?.match(),source:source(),canCheck:controlsHere()?linked?.capture():undefined,raw,began:Date.now(),tick:performance.now(),limit:60000}
    clearTimeout(expire)
    expire=setTimeout(()=>{forget();refresh()},approval.limit)
    refresh()
  }
  check.onclick=event=>start(event,false)
  guard.onclick=event=>start(event,true)
  function start(event,guarded){
    const coords=area(),item=approval
    if(!event.isTrusted||active||!coords||!consent.checked||
        item?.raw!==JSON.stringify([lat.value,lon.value])||!valid(item))return stop()
    const proof=item.proof
    if(saved?.busy()&&(!proof||proof!==saved.match()||guarded||check.hidden||check.disabled))return stop()
    const bound=proof?proof.here:guarded?item.canCheck:null
    if(guarded&&(guard.disabled||!controlsHere()||!bound?.()))return stop()
    const began=Date.now(),tick=performance.now()
    if(!available(item,began))return stop()
    clearArea()
    const message=item.when?'Scheduled for '+item.when+' · Next draft start '+item.label+'. Keep the editor open.':proof?'Rechecking the saved plan…':guarded?checking:'Checking Open-Meteo…'
    const receipt={online:true,message,reason:'loading',loading:true,began,tick}
    select(receipt)
    if(source()!==receipt)return refresh()
    // A trusted click spends the short-lived approval. A delay belongs to
    // this one start only and cannot be moved to tomorrow on tab resume.
    const limit=item.when?item.at-began+60000:Math.min(guarded?60000:9000,item.limit-Math.max(began-item.began,tick-item.tick))
    const job=active={bound,proof,source:receipt,key:item.key,slot:item.slot,began,tick,limit,at:item.at}
    redraw()
    launch(job,coords)
  }
  async function launch(job,coords){
    if(active!==job||job.frame||job.checking)return
    if(lat.value||lon.value||!valid(job,preview(),1000)){
      release(job.at!==undefined?expired:cancelled)
      return redraw()
    }
    if(job.at!==undefined){
      const remaining=job.at-Math.min(Date.now(),job.began+performance.now()-job.tick)
      if(remaining>0){
        job.timeout=setTimeout(()=>launch(job,coords),Math.ceil(remaining))
        return
      }
    }
    if(job.bound){
      // The program reader needs two observations. Do not occupy
      // Bluetooth if even four seconds of this window cannot remain.
      if(!valid(job,preview(),4000)){
        release(expired)
        return redraw()
      }
      // A delayed draft check belongs to the day we actually ask the
      // timer. A saved-plan review is bound to the earlier comparison.
      job.day=job.proof?job.proof.day:preview()?.day
      job.checking=true
      job.source.message=checking
      redraw()
      // Never fall back to the draft-only request after a refusal, a
      // cancellation or a later change. No provider frame exists yet.
      const current=()=>active===job&&!lat.value&&!lon.value&&valid(job,preview(),1000)
      let matched=false
      try{
        if(current())matched=job.proof?await saved.recheck(job.proof,current):await linked.match(current)
      }catch{}
      if(active!==job)return
      if(matched!==true||!current()){
        release(withheld)
        return redraw()
      }
    }
    if(job.bound||job.at!==undefined){
      job.source.message='Checking Open-Meteo…'
      redraw()
      if(active!==job)return
    }
    job.sentAt=Date.now()
    job.sentTick=performance.now()
    try{
      const frame=job.frame=document.createElement('iframe')
      frame.hidden=true
      frame.setAttribute('sandbox','allow-scripts')
      frame.setAttribute('referrerpolicy','no-referrer')
      frame.srcdoc=__AREA_DOCUMENT__
      frame.onload=()=>send(job,coords)
      job.timeout=setTimeout(()=>finish(job),9000)
      panel.append(frame)
    }catch{finish(job)}
  }
  later.onchange=lead.oninput=lead.onchange=()=>{
    if(active)return stop()
    forget()
    // This changes only the next lookup. Keep the current forecast and
    // let pending timer comparisons finish against the unchanged draft.
    refreshTiming()
  }
  lat.oninput=lon.oninput=()=>{
    if(active)return stop()
    forget()
    refresh()
  }
  cancel.onclick=stop
  panel.ontoggle=()=>panel.open?refresh():stop()
  window.addEventListener('pagehide',stop)
  // A browser can deliver a single toggle for a close followed by a
  // quick reopen. Revoke permission on the closing transition itself.
  if(linked&&typeof MutationObserver==='function'){
    new MutationObserver(events=>{
      if(events.some(e=>e.attributeName!=='open'||e.oldValue!==null))stop()
    }).observe(panel,{attributes:true,attributeFilter:['open','hidden','inert'],attributeOldValue:true})
  }
  document.addEventListener?.('visibilitychange',()=>{
    if(document.hidden&&(result||saved?.busy()||active?.bound||approval?.canCheck))stop()
  })
  refresh()
  function tick(){
    // A suspended tab can return before its timeout gets a turn. Release
    // invalid work without starting, moving or duplicating any request.
    if(active){
      if(lat.value||lon.value||active.source.replaced||!valid(active)){
        release(active.at===undefined?cancelled:expired)
        redraw()
      }
    }else if(panel.open)refresh()
  }
  return {review,refresh,release,stop,tick,leadMinutes,clearMatch,changeSource(){
    clearMatch()
    if(active)release()
    else forget()
  }}
}
