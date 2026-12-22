'use strict'
// Forecast files carry numbers only. Neither the link destinations nor their labels
// depend on the forecast, location, browser history or draft.
function forecastCredit(element,visible){
  element.hidden=!visible
  if(!visible)element.textContent=''
  else if(!element.innerHTML)element.innerHTML='Weather by <a href="https://open-meteo.com/" rel="noopener noreferrer" target="_blank" referrerpolicy="no-referrer">Open-Meteo</a>'+
    ' · <a href="https://creativecommons.org/licenses/by/4.0/" rel="noopener noreferrer" target="_blank" referrerpolicy="no-referrer">CC BY 4.0</a>'+
    '<br>Garden calculates the advice. Links open externally.'
}
// The inline editor omits this whole module. Sample weather still works.
function downloadGardenFile(blob,name){
  const link=document.createElement('a')
  if(!('download' in link))throw Error('download unsupported')
  const url=URL.createObjectURL(blob)
  link.href=url
  link.download=name
  link.rel='noopener noreferrer'
  try{document.body.append(link);link.click()}
  finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
}
function forecastTools(getForecast,selectForecast,example){
  $('occurrences').insertAdjacentHTML('afterend','<div class="weatherCredit" id="weekCredit" hidden></div>')
  $('pauseRain').insertAdjacentHTML('afterend','<div class="weatherCredit" id="pauseCredit" hidden></div>')
  $('forecastSource').insertAdjacentHTML('beforeend',
    '<button type="button" id="openForecast">Open forecast</button>'+
    '<button type="button" id="useSample" hidden>Use sample</button>'+
    '<input type="file" id="forecastFile" aria-label="Choose a Garden forecast" accept=".json,application/json" hidden>'+
    '<details id="forecastHelp"><summary>How do I get a forecast?</summary>'+
    '<button type="button" id="getRainCheck" aria-describedby="rainDownloadNote">Download Rain check</button>'+
    '<p id="rainDownloadNote" role="status">This copy opens with a sample plan. It contains no personal settings. If downloads are blocked, use demo/Galcon-Rain-Check.html from the Garden source.</p><ol>'+
    '<li>Choose <b>Save draft</b> in this editor. Download Rain check above and open <b>Galcon-Rain-Check.html</b> in a browser.</li>'+
    '<li>Choose <b>Open draft</b>. Check the time zone and starts against Galcon BT. Turn on rain advice and enter a nearby town’s coordinates.</li>'+
    '<li>If you agree to share the rounded area and your IP address with Open-Meteo, select <b>Share the rounded area once</b> and <b>Check now</b>.</li>'+
    '<li>Check the area, then choose <b>Save forecast</b>. Back here, choose <b>Open forecast</b>. The file omits coordinates.</li></ol>'+
    '<p>Refresh recalculates locally. Advice cannot pause the timer.</p></details>')
  const input=$('forecastFile')
  $('getRainCheck').onclick=()=>{
    const note=$('rainDownloadNote')
    try{
      // Only the fixed sample page from this build. Never interpolate user input.
      const rainCheckFile='__GARDEN_RAIN_CHECK__'
      const bytes=Uint8Array.from(atob(rainCheckFile),c=>c.charCodeAt(0))
      downloadGardenFile(new Blob([bytes],{type:'application/octet-stream'}),'Galcon-Rain-Check.html')
      note.textContent='Download requested. Open Galcon-Rain-Check.html from your downloads. If blocked, use the same file in demo/ from the Garden source.'
    }catch{
      note.textContent='Could not request a download. Open demo/Galcon-Rain-Check.html from the Garden source.'
    }
  }
  $('openForecast').onclick=()=>input.click()
  $('useSample').onclick=()=>{selectForecast(null);example();$('sky').focus?.()}
  input.onchange=async()=>{
    const file=input.files?.[0]
    input.value=''
    if(!file||!$('rainOpt').checked||input.getRootNode?.().host?.inert)return
    // Start both clocks before the asynchronous read. An adjustment while
    // waiting must be visible on the first calculation, too.
    const job={message:'Opening forecast…',reason:'loading',loading:true,began:Date.now(),tick:performance.now()}
    selectForecast(job)
    example()
    const current=()=>job===getForecast()&&input.isConnected!==false&&input===$('forecastFile')
    try{
      if(!Number.isInteger(file.size)||file.size<1||file.size>65536)throw Error('size')
      const text=await file.text()
      if(!current()||!$('rainOpt').checked)return
      const data=Rain.decodeForecast(text,Date.now())
      // A slow read cannot make a receipt from the future valid.
      if(data.received>job.began)throw Error('stale')
      job.data=data
    }catch(e){
      job.reason=e?.message==='stale'?'stale':'invalid'
      job.message=job.reason==='stale'?'Forecast is over two hours old or dated in the future. Open a fresh file.':
        'Could not open forecast. Choose a valid Garden forecast file of 1–65,536 bytes.'
    }finally{
      job.loading=false
      // A restored checkbox may not send an input event. Let the planner
      // discard this job when disabled, leaving newer selections untouched.
      if(current())example()
    }
  }
}
// File access requires a user action. No host config or radio is connected here.
function draftTools(current,apply,onForecastChange,beforeImport,pair){
  $('page').insertAdjacentHTML('beforeend','<section class="draftTools" aria-label="Program file">'+
    '<div><button type="button" id="saveDraft">Save draft</button><button type="button" id="openDraft">Open draft</button></div>'+
    '<input type="file" id="draftFile" accept=".json,application/json" hidden>'+
    '<p id="draftMessage" class="sub" role="status">Keep this program and its rain rules on your device. Opening a file replaces the draft.</p></section>')
  const notice=message=>{$('draftMessage').textContent=message}
  function save(text,name){
    if(loading)throw Error('pending')
    downloadGardenFile(new Blob([text],{type:'application/json'}),name)
  }
  function comparisonTools(mode,section,above,decode){
    const prefix=section.toLowerCase(),field=prefix+'Pair',button=section+'Pair'
    $('clear'+section).insertAdjacentHTML('afterend',
      '<button type="button" id="open'+button+'" aria-describedby="'+field+'Hint">Open comparison</button>')
    $(above).insertAdjacentHTML('beforebegin',
      '<input type="file" id="'+field+'File" accept=".json,application/json" hidden>'+
      '<p class="sub" id="'+field+'Hint">Opening a comparison replaces both plans here and clears imported weather. It leaves your timer and saved settings alone.</p>'+
      '<p class="sub" id="'+field+'Message" role="status"></p>')
    $(prefix+'Proposal').insertAdjacentHTML('beforeend',
      '<div class="weekActions"><button type="button" id="save'+button+'">Save both plans to file</button></div>'+
      '<p class="sub" id="'+field+'Saved" role="status"></p>')
    const message=text=>{$(field+'Message').textContent=text}
    const input=$(field+'File')
    $('open'+button).onclick=()=>input.click()
    input.onchange=event=>open(event,{mode,field,decode,message})
    $('save'+button).onclick=()=>{
      const saved=$(field+'Saved')
      try{
        save(pair.encode(mode),'Garden-'+mode+'-comparison.json')
        saved.textContent='Check your downloads. Both private drafts are in one file. Open comparison brings them back.'
      }catch(error){
        saved.textContent=error?.message==='thresholds'?
          'The inactive rain thresholds differ. Match them before saving the comparison.':
          'Could not save the comparison. Review the change and check browser settings.'
      }
    }
  }
  comparisonTools('weekly','Week','weekDiff',GardenDraft.decodeWeeklyPair)
  comparisonTools('cyclic','Cycle','cycleDiffStatus',GardenDraft.decodeCyclicPair)
  $('saveDraft').onclick=()=>{
    try{
      const draft=current({forSave:true})
      save(GardenDraft.encode(draft,Plan,Date.now()),'Garden-'+draft.mode+'-draft.json')
      notice('Download requested. Check your downloads for the draft. The timer stays unchanged.')
    }catch(error){notice(error?.message==='preview-changed'?
      'The controls changed. Choose Refresh and check the preview before saving.':
      'Could not export this draft. Check the plan and browser download settings.')}
  }
  $('openDraft').onclick=()=>$('draftFile').click()
  let reading=0,loading=false,report=notice
  onForecastChange(()=>{
    if(!loading)return
    reading++
    loading=false
    report('The forecast changed during import. Open the file again to replace it.')
  })
  async function open(event,comparison){
    const panel=event.currentTarget,file=panel.files?.[0]
    panel.value=''
    if(!file||panel.getRootNode?.().host?.inert)return
    const id=comparison?comparison.field+'File':'draftFile'
    if(panel!==$(id)||panel.isConnected===false)return
    if(loading)report('')
    $('weekPairMessage').textContent=$('cyclePairMessage').textContent=''
    report=comparison?comparison.message:notice
    beforeImport()
    const unchanged=pair.guard(comparison?.mode)
    const prior=JSON.stringify(current()),job=++reading
    const active=()=>panel.isConnected!==false&&panel===$(id)&&reading===job&&!panel.getRootNode?.().host?.inert
    loading=true
    report(comparison?'Opening comparison…':'Opening draft…')
    try{
      if(!Number.isInteger(file.size)||file.size<1||file.size>2048)throw Error('size')
      const text=await file.text()
      if(!active())return
      // File.text() removes a UTF-8 BOM. The comparison format is ASCII,
      // and the source preview validates the entire original byte stream.
      if(comparison&&file.size!==text.length)throw Error('size')
      if(prior!==JSON.stringify(current())||!unchanged())
        return report('The draft changed during import. Open the file again to replace it.')
      const now=Date.now()
      const result=comparison?comparison.decode(text,Plan,now):GardenDraft.decode(text,Plan,now)
      // Applying the selected draft clears weather as part of the same edit.
      loading=false
      if(comparison){
        apply(result.preview,result.reference)
        const {mode,zone,plan}=result.preview
        report(mode==='cyclic'&&Plan.startInDays(zone,now,plan.first)<1?
          'Both plans opened with their original first date. It is no longer tomorrow. Compare the upcoming dates below.':
          'Both plans opened. Check the reference and preview below, then review the change again.')
      }else{
        apply(result)
        notice('Draft opened. Any imported forecast was cleared. Runs remain examples.')
      }
    }catch(error){
      if(active())report(!comparison?'Could not open that file. Choose a valid Garden draft.':
        error?.message==='clock'?'The garden clock changes during this comparison. Review both plans separately.':
        'Choose an unmodified Garden '+comparison.mode+' comparison file. A single draft opens with Open draft.')
    }finally{
      if(reading===job)loading=false
    }
  }
  $('draftFile').onchange=event=>open(event,false)
  return Object.freeze({
    pending:()=>loading,
    encode:()=>GardenDraft.encode(current({forSave:true}),Plan,Date.now()),
    load:text=>apply(GardenDraft.decode(text,Plan,Date.now()))
  })
}
