// Installed UI X only. No access to timer settings, host requests or files.
function areaTools({ready,read,source,select,redraw,refreshTiming,observedTime}){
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
    '<label class="check"><input id="areaConsent" type="checkbox" autocomplete="off" disabled aria-describedby="areaPrivacy areaStatus">'+
    '<span>Share this rounded area once with Open-Meteo.</span></label>'+
    '<button type="button" id="areaCheck" disabled>Check now</button>'+
    '<button type="button" id="areaCancel" hidden>Cancel</button>'+
    '<p class="sub">Garden keeps only the rounded area while waiting. The forecast is for this preview only. Your timer keeps its program.</p></div></details>')
  const panel=$('areaPanel'),lat=$('areaLat'),lon=$('areaLon'),status=$('areaStatus')
  const consent=$('areaConsent'),check=$('areaCheck'),cancel=$('areaCancel')
  const later=$('areaLater'),lead=$('areaLead'),leadField=$('areaLeadField')
  for(const n of helpers.leads)lead.add(new Option(String(n),String(n),n===30,n===30))
  lead.value='30'
  const leadMinutes=()=>later.checked?helpers.leadMinutes(lead.value):30
  const failed='No usable forecast. Check the area or open a recent forecast file.'
  const cancelled='Weather check cancelled. Review the current plan before checking again.'
  const expired='The scheduled check expired or the clock changed. Review the plan and choose a new check.'
  let shown,approval,active,expire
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
      return {key:JSON.stringify([draft,edits,later.checked,lead.value]),slot:first.utc,at,when,minutes,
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
  function valid(item,view=preview(),slack=0){
    if(!item||!view||view.key!==item.key||view.slot!==item.slot||view.at!==item.at||item.source!==source())return false
    const now=Date.now(),elapsed=performance.now()
    if(!Rain.clockOK(item.began,item.tick,now,elapsed,item.last))return false
    const latest=Math.max(observedTime(now,elapsed,item.began,item.tick),item.began+Math.ceil(elapsed-item.tick))
    item.last=now
    // An approval must still be in the future on both clocks. Only an
    // already scheduled job can use the one-minute dispatch window.
    return (item!==approval||available(view,latest))&&
      latest+slack<Math.min(item.began+item.limit,item.slot)&&
      (!item.sentAt||Math.max(now-item.sentAt,elapsed-item.sentTick)+slack<9000)
  }
  function forget(){
    clearTimeout(expire)
    approval=undefined
    consent.checked=false
    check.disabled=true
  }
  function clearArea(){
    shown=undefined
    lat.value=lon.value=''
    forget()
  }
  function release(message=cancelled){
    const job=active
    active=undefined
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
  function refresh(){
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
    shown=displayKey(view)
    if(!available(view)||!valid(approval,view)||!consent.checked||approval.raw!==JSON.stringify([lat.value,lon.value]))forget()
    lat.disabled=lon.disabled=later.disabled=!!active
    cancel.hidden=!active
    consent.disabled=!!active||!coords||!available(view)
    check.textContent=later.checked?'Schedule one check':'Check now'
    check.disabled=consent.disabled||!approval
    const message=active?active.source.message:
      leadMinutes()===null?'Choose how many minutes before the start to check.':
      !view?'Choose Ready and idle and review a valid start within the forecast window.':
      source()?.online&&source().data?'Forecast ready. See Next three times below.':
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
    if(ok&&data)job.source.data=data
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
    if(!event.isTrusted||!consent.checked||!available(view)||!area()||active||shown!==displayKey(view)){
      forget()
      return refresh()
    }
    const raw=JSON.stringify([lat.value,lon.value])
    approval={...view,source:source(),raw,began:Date.now(),tick:performance.now(),limit:60000}
    clearTimeout(expire)
    expire=setTimeout(()=>{forget();refresh()},approval.limit)
    refresh()
  }
  check.onclick=event=>{
    const coords=area(),item=approval
    if(!event.isTrusted||active||!coords||!consent.checked||
        item?.raw!==JSON.stringify([lat.value,lon.value])||!valid(item))return stop()
    const began=Date.now(),tick=performance.now()
    if(!available(item,began))return stop()
    clearArea()
    const message=item.when?'Scheduled for '+item.when+' · Next draft start '+item.label+'. Keep the editor open.':'Checking Open-Meteo…'
    const receipt={online:true,message,reason:'loading',loading:true,began,tick}
    select(receipt)
    if(source()!==receipt)return refresh()
    // A trusted click spends the short-lived approval. A delay belongs to
    // this one start only and cannot be moved to tomorrow on tab resume.
    const limit=item.when?item.at-began+60000:Math.min(9000,item.limit-Math.max(began-item.began,tick-item.tick))
    const job=active={source:receipt,key:item.key,slot:item.slot,began,tick,limit,at:item.at}
    redraw()
    launch(job,coords)
  }
  function launch(job,coords){
    if(active!==job||job.frame)return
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
  return {review,refresh,release,stop,tick,leadMinutes,changeSource(){if(active)release();else forget()}}
}
