'use strict'
// Schedule changes require a separate permission on a saved status-only link.
;(() => {
  const valid=(ok,reason='invalid')=>{if(!ok)throw Error(reason)}
  const defaults=Object.freeze({duration:60,maximumDuration:300})
  const limit=v=>Number.isInteger(v)&&v>=60&&v<=10800&&v%60===0
  const validName=name=>typeof name==='string'&&name.trim().length>0&&name.length<=48&&!/[\x00-\x1f\x7f]/.test(name)
  // A cross-window reply can have another realm's Object.prototype.
  // Check the data field before reading anything that could change the shape.
  function programFields(reply){
    if(!reply||typeof reply!=='object')return null
    const proto=Object.getPrototypeOf(reply)
    if(proto&&Object.getPrototypeOf(proto)!==null)return null
    const fields=Object.create(null)
    for(const key of Reflect.ownKeys(reply)){
      const field=Object.getOwnPropertyDescriptor(reply,key)
      if(typeof key!=='string'||!field?.enumerable||!Object.hasOwn(field,'value'))return null
      fields[key]=field.value
    }
    return fields
  }
  function binding(v){
    valid(v && typeof v.address==='string' && /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i.test(v.address) &&
      !/^(00:){5}00$|^(FF:){5}FF$/i.test(v.address))
    valid(v.addressType==='public'||(v.addressType==='random'&&(parseInt(v.address.slice(0,2),16)&192)===192&&
      !/^C0(:00){5}$/i.test(v.address)))
    return {address:v.address.toUpperCase(),addressType:v.addressType}
  }
  function initial(blocks){
    valid(Array.isArray(blocks)&&blocks.length<=1,'ambiguous')
    if(!blocks.length)return {prior:null,...defaults}
    const prior=blocks[0]
    valid(prior&&prior.platform==='GalconGarden'&&!prior.accessory,'platform')
    for(const key of ['enabled','enableControl']){
      valid(!Object.hasOwn(prior,key)||typeof prior[key]==='boolean')
    }
    valid(!prior.enableControl||prior.enabled)
    const known=prior.address!==undefined||prior.addressType!==undefined
    valid(known||!prior.enabled)
    const {duration=defaults.duration,maximumDuration=defaults.maximumDuration}=prior
    valid(limit(duration)&&limit(maximumDuration)&&duration<=maximumDuration)
    return {prior,known:known?binding(prior):null,maximumDuration,duration}
  }
  function readResult(raw){
    valid(typeof raw==='string' && raw.length>0 && raw.length<620)
    const v=JSON.parse(raw)
    const fields=['address','addressType','duration','enableControl','enabled','maximumDuration','name','platform']
    // The local helper prints one flat object. Reject repeated keys even
    // when the last spelling would otherwise pass JSON.parse.
    const count=raw.replace(/"(?:[^"\\]|\\.)*"/g,'').split(':').length-1
    const keys=v&&Object.keys(v).sort().join('|')
    valid(!(count===4&&keys==='address|addressType|name|seenAt'),'discovery')
    valid(count===fields.length&&keys===fields.join('|'))
    valid(v.platform==='GalconGarden'&&v.enabled===true&&v.enableControl===false&&
      v.duration===defaults.duration&&v.maximumDuration===defaults.maximumDuration&&v.name==='Garden')
    return binding(v)
  }
  function update(blocks,selection){
    const {prior,known,...saved}=initial(blocks)
    const {raw='',name,enabled,enableControl,duration,maximumDuration,ack,draftAction}=selection
    valid(validName(name))
    valid(limit(duration)&&limit(maximumDuration)&&duration<=maximumDuration)
    valid(typeof enabled==='boolean'&&typeof enableControl==='boolean')
    valid(!known||!raw)
    // UI X merges blocks. Explicitly clear an old grant, but leave settings
    // without this key untouched until the owner opts in on a saved link.
    const allow=selection.enableScheduleEdits===true
    if(allow)valid(known&&prior.enabled===true&&prior.enableControl===false&&enabled&&!enableControl&&
      !prior.disabled&&!prior._bridge?.disabled&&!Object.hasOwn(prior,'plugin_map'),'status-first')
    if(allow&&prior.enableScheduleEdits===true)valid(selection.scheduleAck===true,'consent')
    const grant=allow||Object.hasOwn(prior||{},'enableScheduleEdits')?{enableScheduleEdits:allow}:{}
    if(!known&&raw===''){
      // Only an explicit draft operation can create an unbound configuration.
      valid(draftAction==='store'||(draftAction==='clear'&&prior&&Object.hasOwn(prior,'programDraft')))
      valid(!enabled&&!enableControl,'status-first')
      return [{...(prior||{}),platform:'GalconGarden',name:name.trim(),
        enabled:false,enableControl:false,...saved,...grant}]
    }
    const timer=known||readResult(raw)
    valid(known||enabled)
    if(enableControl){
      valid(known&&prior?.enabled===true&&enabled,'status-first')
      // A previously enabled modal can outlive a revocation in another tab.
      valid(ack===true,'consent')
      if(maximumDuration>300)valid(selection.longAck===true,'consent')
    }
    // Only the visible, acknowledged manual controls can change the times.
    // A first link takes the helper defaults, even over an older draft.
    const times=enableControl?{duration,maximumDuration}:known?saved:defaults
    return [{...(prior||{}),platform:'GalconGarden',name:name.trim(),...timer,
      enabled,enableControl,...times,...grant}]
  }
  function stageDraft(next,action,panel){
    valid(next.length===1)
    if(action==='keep'||action==='discard')return next
    const record={...next[0]}
    valid(typeof panel?.encode==='function')
    if(action==='store'){
      const data=panel.encode()
      valid(typeof data==='string'&&data.length>0&&data.length<=2048)
      record.programDraft=data
    }else{
      valid(action==='clear'&&Object.hasOwn(record,'programDraft'))
      delete record.programDraft
    }
    return [record]
  }
  // Normalize Homebridge's qualified alias and HOOBS's scoped blocks only
  // at the host boundary. Pasted status results still need the exact alias.
  function hostBlocks(value){
    const blocks=JSON.parse(JSON.stringify(value))
    if(Array.isArray(blocks)&&blocks.length===1){
      const p=blocks[0]
      if(p&&typeof p==='object'&&!Array.isArray(p)&&!Object.hasOwn(p,'accessory')&&
        (p.platform==='homebridge-galcon-garden.GalconGarden'||
         (!Object.hasOwn(p,'platform')&&!Object.hasOwn(p,'plugin_map'))))p.platform='GalconGarden'
    }
    return blocks
  }
  const contract={initial,update,readResult,stageDraft,hostBlocks,validName}
  if(typeof module!=='undefined'&&module.exports){module.exports=contract;return}
  // A host can mount a new editor in the same document while it still owes
  // this one a reply. Ignore late callbacks even when the host API is reused.
  const root=document.getElementById('gg')
  if(!root)return
  const $=id=>root.querySelector('#gg-'+id)
  const fields=$('fields')
  const host=window.homebridge
  const hasSaveGuard=()=>typeof host?.disableSaveButton==='function'&&typeof host?.enableSaveButton==='function'
  let scopedHost=false
  const current=()=>window.homebridge===host&&document.getElementById('gg')===root&&$('fields')===fields
  const say=(msg,problem=false)=>{
    $('message').textContent=msg
    $('message').classList.toggle('issue',problem)
  }
  function disable(){
    $('fields').disabled=true
    $('planner').inert=true
    // Apply may replace or remove the draft. A rejected save can also
    // reveal that another window already changed the saved settings.
    if($('paste')?.dataset?.practice!=='true')$('planner').gardenPlanner?.holdAdvice?.()
  }
  function lock(msg){
    if(!current())return
    disable()
    const summary=$('rights')
    if(summary)summary.hidden=true
    if(host&&(scopedHost||!hasSaveGuard())&&$('paste')?.dataset?.practice!=='true'){
      if(!/close without saving/i.test(msg))msg+=' Close without saving.'
      msg+=' The host can overwrite settings for the whole bridge.'
    }
    $('intro').textContent=msg
    say(msg,true)
  }
  // One budget per open, Apply, check or review. During sleep some browsers suspend both
  // performance.now() and timers. Reject late replies before the next step.
  const expired=Symbol('host expired')
  function hostDeadline(budget=10000){
    const start=performance.now(),wall=Date.now()
    const remaining=()=>{
      const elapsed=Date.now()-wall
      const ms=budget-Math.max(performance.now()-start,elapsed)
      if(elapsed<0||!(ms>0&&ms<=budget))throw expired
      return ms
    }
    const ask=async request=>{
      const ms=remaining()
      let timer
      try{
        const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(expired),ms)})
        const reply=await Promise.race([request(),timeout])
        remaining()
        return reply
      }finally{clearTimeout(timer)}
    }
    ask.check=remaining
    return ask
  }
  function describeHost(reply){
    const messages={
      'check-discovery':'Bluetooth LE is on. The editor passed the local check. To test range, link your timer from the server’s final location.',
      'selection-needed':'Bluetooth LE is on. Direct discovery is unavailable to the editor. Check BlueZ support next. Range is still unknown.',
      'one-adapter-needed':'This preview needs exactly one adapter at hci0. Check the Linux guest or container as well.',
      'radio-unavailable':'Bluetooth LE is off or unsupported. Check power and LE support on the server.',
      'worker-unavailable':'The editor could not open the Bluetooth socket. Check access for the service account.',
      'inspect-unavailable':'The editor could not inspect Bluetooth. Check the adapter and local permissions in a Linux terminal.',
      'platform':'Use Linux with Python 3.8 or later on the Bluetooth host.',
      'account':'Use an ordinary account without extra capabilities. See the local terminal check in the setup guide.'
    }
    if(reply?.state==='busy')return 'The editor is busy. Wait for the current check to finish.'
    if(reply?.state==='unsupported')return 'This check needs an ordinary Linux account. Use the local terminal check in the setup guide.'
    if(reply?.state==='host'&&Object.keys(reply).sort().join('|')==='result|state'&&
       typeof reply.result==='string'&&Object.hasOwn(messages,reply.result))return messages[reply.result]
    return 'Access unknown. Use the local terminal check in the setup guide.'
  }
  function savedAccess(record){
    if(record.disabled||record._bridge?.disabled)return 'Check whether the plugin or bridge is disabled in the host.'
    if(!validName(record.name)||record.enabled===undefined||record.enableControl===undefined)
      return 'Check the saved name and permissions in the host before editing.'
    if(!record.enabled)return 'Bluetooth status is off in the saved settings. To check Apple Home again, save status only while the water is off.'
    if(record.enableControl)return 'Saved settings allow manual watering. After restoring access, check Enable Zone in Apple Home. Verify status in Home and flow at the valve. Keep access unchanged during a run.'
    return 'Saved for status only. Confirm a fresh idle reading at the bridge and check Apple Home twice before enabling manual watering.'
  }
  async function setup(){
    const guardSave=hasSaveGuard()
    const guardMethods=[host?.disableSaveButton,host?.enableSaveButton,host?.updatePluginConfig]
    const requestChange=host?.request,readBlocks=host?.getPluginConfig
    if(guardSave)host.disableSaveButton()
    if(typeof host?.getPluginConfig!=='function'||typeof host?.updatePluginConfig!=='function'){
      lock('Open these settings from Homebridge. No changes have been made.')
      return
    }
    let received
    try{
      const read=hostDeadline()
      received=await read(()=>host.getPluginConfig())
    }catch(error){
      lock((error===expired?'The host did not respond within 10 seconds. ':
        'Garden could not load settings from the host. ')+'Close without saving and reopen Plugin Config.')
      return
    }
    if(!current())return
    scopedHost=Array.isArray(received)&&received.some(p=>!p?.platform)
    const blocks=hostBlocks(received)
    const original=JSON.stringify(blocks)
    const {prior,known,duration,maximumDuration}=initial(blocks)
    const configured=!!(known&&prior?.enabled===true)
    const panel=$('planner')?.gardenPlanner
    const hasDraft=!!prior&&Object.hasOwn(prior,'programDraft')
    let draftLoaded=!hasDraft
    const draftAction=$('draftAction')
    let chosenDraft='keep'
    draftAction.value=chosenDraft
    const draftInfo=$('draftInfo')
    if(!panel){
      draftAction.disabled=true
      draftInfo.textContent='Draft editor unavailable. Existing drafts are preserved.'
    }else{
      draftAction.options[0].textContent=hasDraft?'Keep the stored draft unchanged':'Do not store a draft'
      draftAction.options[2].disabled=!hasDraft
      if(hasDraft){
        try{
          panel.load(prior.programDraft)
          draftLoaded=true
          draftInfo.textContent='The stored preview is open. Choose Store below to include changes.'
        }catch{
          draftInfo.textContent='The stored draft could not be read. A sample is shown. Keep preserves the original.'
        }
      }else draftInfo.textContent='Sample program. No draft is stored in Homebridge.'
    }
    // Compare the loaded form, not the stored JSON's whitespace or key order.
    // Incomplete edits can fail validation and still need a discard decision.
    const snapshot=()=>{try{return panel.encode()}catch{return null}}
    const originalDraft=panel?snapshot():null
    const timerTitle=$('timer'),timerLabel=known?'Saved timer ending '+known.address.slice(-5):'Plan a draft or link a timer'
    timerTitle.textContent=timerLabel
    const pasteField=$('paste'),practice=pasteField.dataset?.practice==='true'
    // HOOBS can expose request() while logging its payloads. A scoped
    // block or a host without the UI X Save controls gets settings only.
    // Never recover permission for a timer check from a normalized alias.
    const settingsOnly=!guardSave||scopedHost
    // UI X can save a draft before it has a version for its separate
    // child bridge dialog. An absent host API gives us no such signal.
    const childHint=!settingsOnly&&!practice&&!known&&!prior?._bridge&&
      host.serverEnv?.env?.homebridgeVersion===null?
      ' UI X reported no Homebridge version. If a child bridge prompt follows, close the tab without saving again. Set up the child later from the Homebridge service.':''
    const linkHelp=practice?'Choose Fill sample result above to try linking. Use sample data only.':
      'For a new timer, run node setup/status.cjs --link in the plugin folder on Linux. Paste the JSON after Idle verified.'
    $('intro').textContent=known?'Use one settings window. Reopen it if settings changed elsewhere. Confirm manual watering each time you keep it enabled.':
      'For drafts, leave the status result blank. '+linkHelp
    if(settingsOnly&&!practice){
      // The host's own Save can act without a successful Apply. This
      // panel cannot inspect a later copy of the host's bridge settings.
      $('intro').textContent+=' Save can overwrite settings for the whole bridge. If anything changed elsewhere, close without saving. After Save, reopen and check manual access.'
    }
    $('paste').hidden=!!known
    $('name').value=prior?.name||'Garden'
    const minutes=m=>m<60?m+' min':Math.floor(m/60)+' h'+(m%60?' '+m%60+' min':'')
    for(let m=1;m<=180;m++){
      const text=minutes(m)
      for(const key of ['cap','length'])$(key).add(new Option(text,String(m*60)))
    }
    $('cap').value=String(maximumDuration)
    $('length').value=String(duration)
    $('enabled').checked=configured
    $('enabled').disabled=!known
    $('control').checked=!!prior?.enableControl
    $('ack').checked=false
    $('long-ack').checked=false
    $('manual').hidden=!configured
    $('status-first').hidden=configured
    if(!known){
      $('status-first').setAttribute('role','status')
      $('result').setAttribute('aria-describedby','gg-status-first')
    }else if(settingsOnly&&!practice){
      const note=$('status-first')
      note.hidden=false
      note.textContent='This editor can’t check the timer. '+savedAccess(prior)
      $('enabled').setAttribute('aria-describedby','gg-status-first')
    }
    let sent=false,reading=false,reopenRequired=false,revision=0
    // Unsaved link results and practice data must never select a peer.
    const mounted=()=>current()&&$('planner')?.gardenPlanner===panel
    // Check this server is local. Discovery requires a separate action.
    // A cached page may still have the previous form. Keep linking usable.
    const box=$('host-check'),checkButton=$('check-host'),report=$('host-report')
    const offerHost=!settingsOnly&&!known&&!practice&&typeof panel?.setWeeklyReader==='function'&&typeof host.request==='function'&&
      !!(box&&checkButton&&report)
    const canCheck=()=>offerHost&&!linked&&hasSaveGuard()&&mounted()&&!sent&&!fields.disabled&&!$('result').value.trim()&&
      box===$('host-check')&&checkButton===$('check-host')&&report===$('host-report')
    // A new link stays in this modal until Apply. The visible paste field
    // belongs only to the terminal fallback. Keep automatic form restoration
    // from confirming an identifier or replacing a checked link.
    const identify=$('identify'),identifier=$('identifier'),findButton=$('link-timer')
    const feedback=$('link-feedback'),linkNote=$('link-note'),discard=$('link-clear')
    const linkRequest=host.request,linkRead=host.getPluginConfig,linkUpdate=host.updatePluginConfig
    const offerLink=offerHost&&identify&&identifier&&findButton&&feedback&&linkNote&&discard&&
      (!prior||(!prior.disabled&&!prior._bridge?.disabled&&prior.enabled===false&&
        prior.enableControl===false&&validName(prior.name)&&!Object.hasOwn(prior,'accessory')))
    let linked,identified='',searchReady=false,searching=false
    const linkHere=()=>offerLink&&hasSaveGuard()&&mounted()&&linkRequest===host.request&&
      linkRead===host.getPluginConfig&&linkUpdate===host.updatePluginConfig&&
      identify===$('identify')&&identifier===$('identifier')&&findButton===$('link-timer')&&
      feedback===$('link-feedback')&&linkNote===$('link-note')&&discard===$('link-clear')
    const sameSetup=value=>Array.isArray(value)&&value.every(p=>p?.platform)&&
      JSON.stringify(hostBlocks(value))===original
    const rawResult=()=>linked?.raw||$('result').value.trim()
    const checkedLink=config=>{
      const data=programFields(config)
      valid(data&&Object.values(data).every(value=>['boolean','string','number'].includes(typeof value)))
      const raw=JSON.stringify(data,Object.keys(data).sort())
      readResult(raw)
      return raw
    }
    const canFind=()=>linkHere()&&canCheck()&&!linked&&searchReady&&!identify.hidden&&!box.hidden
    const named=()=>identified!==''&&identified===identifier.value&&/^GL7001A--[A-F0-9]{7}$/i.test(identified)
    const clearName=()=>{if(offerLink)identifier.value=identified=''}
    const bluez=$('bluez-check'),support=$('check-bluez'),help=$('bluez-help'),paste=$('result')
    // Older pages described an import-only check. Only the updated form
    // offers the separate, explicit check of local service registration.
    const scanner=$('scanner-help')
    const offerBluez=offerLink&&bluez&&support&&help&&scanner
    const bluezHere=()=>offerBluez&&linkHere()&&canCheck()&&!box.hidden&&!document.hidden&&
      bluez===$('bluez-check')&&support===$('check-bluez')&&help===$('bluez-help')&&paste===$('result')&&scanner===$('scanner-help')&&
      !identifier.value&&!help.hidden&&!support.hidden
    const retry='Choose Check this server again to retry.'
    const unavailable='BlueZ support could not be confirmed. Keep existing links. '+retry
    let bluezOffer,bluezExpiry,hostVisit=0,showScanner=false
    function clearBluez(message=''){
      if(!offerBluez)return
      clearTimeout(bluezExpiry)
      bluezOffer=undefined
      bluez.hidden=support.disabled=true
      if(canCheck())report.textContent=message
    }
    if(offerBluez){
      const leave=()=>{
        hostVisit++
        if(bluezOffer)clearBluez()
        else if(reading&&!searching&&canCheck())report.textContent=''
      }
      document.addEventListener?.('visibilitychange',()=>{if(document.hidden)leave()})
      document.defaultView?.addEventListener?.('pagehide',leave)
      support.onclick=async event=>{
        if(event?.isTrusted!==true||reading||support.disabled||!bluezOffer)return
        const offer=bluezOffer
        const same=()=>offer===bluezOffer&&bluezHere()&&!bluez.hidden&&form()===offer.stamp
        if(!same())return clearBluez()
        const ask=hostDeadline()
        reading=true
        render()
        report.textContent='Checking BlueZ support…'
        let message=unavailable,alternate=false
        try{
          // The server permits one check per selection-needed reply. Recheck
          // this modal on both sides, without sending it to the Python helper.
          offer.check()
          valid(sameSetup(await ask(()=>linkRead.call(host))))
          if(!same())return
          offer.check()
          const data=programFields(await ask(()=>linkRequest.call(host,'/check-bluez',{confirm:'check-bluez-service'})))
          valid(data?.state==='bluez'&&Object.keys(data).length===2&&
            ['bluez-registered','bluez-absent','bindings-unavailable'].includes(data.result))
          if(!same())return
          valid(sameSetup(await ask(()=>linkRead.call(host))))
          offer.check()
          if(!same())return
          if(data.result!=='bluez-registered'){
            alternate=true
            message=(data.result==='bluez-absent'?
              'The Python libraries loaded, but the BlueZ service is not registered on this server. ':
              'System Python could not load the required libraries. Ask your administrator to check PyGObject (gi), Gio and GLib. ')+
              'Keep existing links. See Optional BlueZ discovery in the setup guide, then choose Check this server again.'
            return
          }
          searchReady=true
          message='The BlueZ service is registered and the Python libraries loaded. Search permission and timer range still need a check.'
        }catch{
          // Do not display untrusted host diagnostics or retry automatically.
        }finally{
          reading=false
          if(offer===bluezOffer){
            const attached=same()
            showScanner=attached&&alternate
            clearBluez(attached?message:'')
          }
          if(mounted())render()
        }
      }
    }
    const note=text=>{
      feedback.hidden=!text
      linkNote.textContent=text
      discard.hidden=!linked
    }
    if(offerLink){
      $('intro').textContent='Choose Check this server to link a timer. For a draft, leave the timer unlinked. If you used the guided terminal setup, paste its private result below.'
      clearName()
      identifier.oninput=event=>{
        identified=event?.isTrusted&&canFind()&&!reading?identifier.value:''
        if(!linked&&!reading)note('')
        findButton.disabled=reading||!canFind()||!named()
      }
      discard.onclick=event=>{
        if(!event?.isTrusted||!linked||!linkHere()||reading||sent||fields.disabled)return
        linked=undefined
        enteredResult=''
        searchReady=false
        clearName()
        note('')
        report.textContent=''
        render()
        checkButton.focus?.()
      }
      findButton.onclick=async event=>{
        if(!event?.isTrusted||reading||findButton.disabled||!canFind()||!named())return
        const name=identified.toUpperCase()
        clearName()
        const stamp=form()
        const same=()=>canFind()&&!identifier.value&&form()===stamp
        reading=searching=true
        render()
        note('Checking this timer for idle. Allow up to 90 seconds…')
        const ask=hostDeadline(95000)
        try{
          if(!sameSetup(await ask(()=>linkRead.call(host))))
            throw Error('changed')
          if(!same())return
          const reply=programFields(await ask(()=>linkRequest.call(host,'/link-timer',{name,confirm:'link-timer'})))
          if(!same())return
          if(reply&&Object.keys(reply).join('|')==='state'){
            const explanations={
              'not-found':'No unique match. Check the Bluetooth name, range and other connections.',
              'busy':'The server is busy. Wait for the current check to finish.',
              'configuration':'Settings changed or could not be verified. Close without saving and reopen Plugin Config.',
              'unverified':'Idle could not be verified. Check Bluetooth range. In Galcon BT, check Rain off and Status → Next irrigation. '+
                'Keep intentional or unfamiliar pauses in place. Disconnect the app and try again only when the timer is idle.',
              'expired':'The check expired. Check range before trying again.'
            }
            note(typeof reply.state==='string'&&Object.hasOwn(explanations,reply.state)?
              explanations[reply.state]:'Unable to link on this server. See guided terminal setup.')
            return
          }
          valid(reply&&reply.state==='verified'&&Object.keys(reply).sort().join('|')==='config|elapsedMs|linkId|state'&&
            typeof reply.linkId==='string'&&/^[0-9a-f]{32}$/.test(reply.linkId)&&
            Number.isSafeInteger(reply.elapsedMs)&&reply.elapsedMs>=0&&reply.elapsedMs<=38500)
          const raw=checkedLink(reply.config)
          const latest=await ask(()=>linkRead.call(host))
          if(!same()||!sameSetup(latest))throw Error('changed')
          linked={raw,id:reply.linkId,check:hostDeadline(300000).check}
          enteredResult=raw
          const elapsed=(reply.elapsedMs/1000).toFixed(1)
          note('Idle verified in '+elapsed+' s after discovery. '+(reply.elapsedMs>=8750?
            'A slow reply can affect Home. Check placement before enabling control. ':'')+
            'Apply within five minutes, then use Save in Homebridge.')
        }catch(error){
          if(same())note(error===expired?'The check timed out. No link was staged.':
            'Link unavailable. Close without saving and check settings or use guided terminal setup.')
        }finally{
          reading=searching=false
          if(mounted()){
            if(!linked&&!same())note('')
            render()
            if(linked)linkNote.focus?.()
          }
        }
      }
    }
    if(offerHost)checkButton.onclick=async()=>{
      if(reading||!canCheck())return
      const started=revision,visit=hostVisit,check=hostDeadline(300000).check
      const attached=()=>canCheck()&&started===revision&&visit===hostVisit
      if(offerLink){
        searchReady=showScanner=false
        clearBluez()
        clearName()
        note('')
      }
      reading=true
      render()
      report.textContent='Checking local access…'
      try{
        const reply=await hostDeadline()(()=>host.request('/check-host',{}))
        if(attached()){
          const data=programFields(reply)
          report.textContent=describeHost(data)
          if(linkHere()&&data?.state==='host'&&Object.keys(data).sort().join('|')==='result|state'){
            if(data.result==='check-discovery')searchReady=true
            if(data.result==='selection-needed'&&bluezHere()){
              const offer=bluezOffer={check,stamp:form()}
              bluezExpiry=setTimeout(()=>{if(bluezOffer===offer)clearBluez(retry)},check())
            }
          }
        }
      }catch(error){
        if(attached())report.textContent=error===expired?
          'No reply within 10 seconds. Check the server from a Linux terminal.':describeHost()
      }finally{
        reading=false
        if(mounted())render()
      }
    }
    const savedLink=configured&&validName(prior.name)&&!prior.disabled&&!prior._bridge?.disabled&&
      !Object.hasOwn(prior,'accessory')&&!settingsOnly&&!practice
    const canRead=savedLink&&prior.enableControl===false
    const viewOnly=savedLink&&prior.enableControl===true
    const linkReady=()=>hasSaveGuard()&&mounted()&&!sent&&!fields.disabled&&$('enabled').checked&&
      $('control').checked===prior.enableControl&&typeof host.request==='function'
    const ready=()=>canRead&&linkReady()
    const placement=$('placement'),timeButton=$('time-idle'),idleReport=$('idle-report'),idleHelp=$('idle-help')
    const offerTiming=canRead&&typeof host.request==='function'&&typeof panel?.setWeeklyReader==='function'&&
      !!(placement&&timeButton&&idleReport&&idleHelp)
    const timingReady=()=>offerTiming&&ready()&&placement===$('placement')&&timeButton===$('time-idle')&&
      idleReport===$('idle-report')&&idleHelp===$('idle-help')
    let visit=0
    if(offerTiming){
      const clearTiming=()=>{visit++;idleReport.textContent=''}
      placement.ontoggle=()=>{if(!placement.open)clearTiming()}
      // A close and reopen can share one toggle. Retire the earlier visit
      // even if a slow reply arrives after the panel becomes visible again.
      if(typeof MutationObserver==='function'){
        new MutationObserver(events=>{
          if(events.some(e=>e.attributeName!=='open'||e.oldValue!==null))clearTiming()
        }).observe(placement,{attributes:true,attributeFilter:['open','hidden','inert'],attributeOldValue:true})
      }
      document.addEventListener?.('visibilitychange',()=>{if(document.hidden)clearTiming()})
      document.defaultView?.addEventListener?.('pagehide',clearTiming)
      const visible=()=>timingReady()&&placement.open&&!placement.hidden&&!document.hidden&&
        !timeButton.hidden&&!timeButton.closest?.('[hidden],[inert]')
      timeButton.onclick=async()=>{
        if(reading||!visible()||timeButton.disabled)return
        const token=++visit
        const attached=()=>visible()&&visit===token
        idleReport.textContent='Waiting for the timer. Allow up to 55 seconds.'
        const result=await checkTimer(attached,'timing')
        if(!attached())return
        if(result.state==='idle'){
          const advice=result.elapsedMs>=8750?
            'This reached Garden’s 8,750 ms display limit. Try a closer spot before enabling manual watering.':
            'This was under Garden’s 8,750 ms display limit. Home can still time out. Check the overview twice before enabling manual watering.'
          idleReport.textContent='The timer reported idle. Server check took '+result.elapsedMs+' ms. '+advice
        }else{
          const messages={
            'no-reply':'Idle unconfirmed. Plugin Config received no result from the settings service. Check the Homebridge dashboard and the Garden bridge before testing Bluetooth again.',
            'no-link':'Idle unconfirmed. Bluetooth could not connect. No status request was sent. Check the server’s direct Bluetooth range and whether another app is connected to the timer.',
            busy:'Bluetooth is busy. Wait for the current check or bridge connection to finish.',
            unsupported:'Use an ordinary Linux account for this check. See the setup guide.',
            configuration:'Settings changed or could not be confirmed. Reopen Plugin Config.',
            changed:'The page changed. Reopen Plugin Config.',
            expired:'Idle unconfirmed. The check expired or the clock changed. Check the timer separately.'
          }
          idleReport.textContent=messages[result.state]||'Idle unconfirmed. Check the timer and the Bluetooth connection separately.'
        }
      }
    }
    // This is a point-in-time observation only. It never ticks, reports a
    // stopped valve, selects a draft or authorizes a watering command.
    const snapshotPanel=$('snapshot'),snapshotButton=$('read-countdown'),snapshotReport=$('countdown-report')
    const snapshotValue=$('countdown-value'),snapshotNote=$('countdown-note'),snapshotLabel=$('countdown-label')
    const snapshotHelp=$('countdown-help')
    const offerSnapshot=(canRead||viewOnly)&&typeof host.request==='function'&&typeof panel?.setWeeklyReader==='function'&&
      !!(snapshotPanel&&snapshotButton&&snapshotReport&&snapshotValue&&snapshotNote&&snapshotLabel&&snapshotHelp)
    const snapshotReady=()=>offerSnapshot&&linkReady()&&
      (!viewOnly||(!reopenRequired&&linkRequest===host.request&&linkRead===host.getPluginConfig&&
        timerTitle===$('timer')&&!timerTitle.hidden&&timerTitle.textContent===timerLabel&&
        !timerTitle.closest?.('[hidden],[inert]')))&&
      snapshotPanel===$('snapshot')&&snapshotButton===$('read-countdown')&&
      snapshotReport===$('countdown-report')&&snapshotValue===$('countdown-value')&&snapshotNote===$('countdown-note')&&
      snapshotLabel===$('countdown-label')&&snapshotHelp===$('countdown-help')
    let snapshotVisit=0,snapshotExpiry,recheckSnapshot
    function clearSnapshot(){
      if(!offerSnapshot)return
      snapshotVisit++
      clearTimeout(snapshotExpiry)
      recheckSnapshot=undefined
      snapshotReport.hidden=snapshotLabel.hidden=true
      snapshotValue.textContent=snapshotNote.textContent=''
    }
    if(offerSnapshot){
      snapshotPanel.ontoggle=()=>{if(!snapshotPanel.open)clearSnapshot()}
      // Browsers can merge a quick close and reopen into a single toggle.
      if(typeof MutationObserver==='function'){
        new MutationObserver(events=>{
          if(events.some(e=>e.attributeName!=='open'||e.oldValue!==null))clearSnapshot()
        }).observe(snapshotPanel,{attributes:true,attributeFilter:['open','hidden','inert'],attributeOldValue:true})
      }
      document.addEventListener?.('visibilitychange',()=>{if(document.hidden)clearSnapshot()})
      document.defaultView?.addEventListener?.('pagehide',clearSnapshot)
      // Waking a suspended page may advance only the wall clock. Recheck
      // locally on return without requesting another Bluetooth sample.
      const wake=()=>recheckSnapshot?.()
      document.addEventListener?.('resume',wake)
      document.defaultView?.addEventListener?.('focus',wake)
      document.defaultView?.addEventListener?.('pageshow',wake)
      const visible=()=>snapshotReady()&&snapshotPanel.open&&!snapshotPanel.hidden&&!document.hidden&&
        !snapshotButton.hidden&&!snapshotButton.closest?.('[hidden],[inert]')
      snapshotButton.onclick=async event=>{
        if((viewOnly&&event?.isTrusted!==true)||reading||snapshotButton.disabled||!visible())return
        clearSnapshot()
        const requestVisit=snapshotVisit
        const attached=()=>snapshotVisit===requestVisit&&visible()
        const lifetime=viewOnly&&hostDeadline(60000)
        snapshotReport.hidden=false
        snapshotNote.textContent=viewOnly?'Reading once. Use Stop immediately if needed.':
          'Waiting for one reading. Allow up to 55 seconds.'
        const result=await checkTimer(attached,viewOnly?'view-countdown':'countdown')
        if(snapshotVisit!==requestVisit)return
        if(!attached())return clearSnapshot()
        if(result.state==='countdown'){
          const {seconds}=result
          if(viewOnly){
            // Spend the entire request against both the one-minute display
            // limit and the reported time. Expiry never implies a stopped valve.
            const remaining=()=>lifetime.check()-Math.max(0,60000-seconds*1000)
            let left
            try{left=remaining()}catch{}
            if(!(left>0)){
              snapshotNote.textContent='The reading expired. Check flow at the valve.'
              return
            }
            const expire=()=>{
              if(snapshotVisit!==requestVisit)return
              clearTimeout(snapshotExpiry)
              try{
                const ms=remaining()
                if(attached()&&ms>0){
                  snapshotExpiry=setTimeout(expire,Math.min(ms,500))
                  return
                }
              }catch{}
              clearSnapshot()
            }
            recheckSnapshot=expire
            snapshotExpiry=setTimeout(expire,Math.min(left,500))
          }
          snapshotLabel.hidden=false
          snapshotValue.textContent=(seconds>=3600?Math.floor(seconds/3600)+' h ':'')+
            (seconds>=60?Math.floor(seconds/60)%60+' min ':'')+(seconds%60)+' s'
          snapshotNote.textContent=result.kind==='manual'?
            'The timer reported a manual run. Check actual flow separately.':
            'Possible countdown. The type of run is unconfirmed. Check the program in Galcon BT and verify flow separately.'
        }else{
          const messages={
            busy:viewOnly?'Bluetooth is busy. Use Stop immediately if needed.':'Bluetooth is busy. To stop watering, use the local shutoff now.',
            unsupported:'This check needs an ordinary Linux account.',
            configuration:'Settings changed or could not be confirmed. Reopen Plugin Config.',
            changed:'The page changed. Reopen Plugin Config.',
            expired:'Reading unavailable. The check expired or the clock changed.'
          }
          snapshotNote.textContent=messages[result.state]||'Time left unavailable. Check the timer and actual flow separately.'
        }
      }
    }
    // A read cannot edit a draft. A separate confirmation checks the same
    // saved link and program a second time without opening Bluetooth.
    const showRain=$('show-rain'),showProgram=$('show-program')
    if(showRain)showRain.hidden=true
    if(showProgram)showProgram.hidden=true
    const storedIds=['stored','read-program','stored-help','stored-report','stored-note','stored-card',
      'stored-kind','stored-repeat','stored-days','stored-slot','stored-time','stored-length','stored-delay-row','stored-delay']
    const ui=Object.fromEntries(storedIds.map(id=>[id,$(id)]))
    const offerStored=(canRead||viewOnly)&&typeof host.request==='function'&&typeof panel?.observeStored==='function'&&
      typeof panel.interruptedStored==='function'&&
      storedIds.every(id=>ui[id])
    const storedReady=()=>offerStored&&linkReady()&&storedIds.every(id=>ui[id]===$(id))
    const copyIds=['stored-copy','review-copy','copy-review','copy-heading','copy-calendar','copy-result',
      'copy-draft','copy-cancel','programs','draftInfo','draftAction','planner']
    const copy=Object.fromEntries(copyIds.map(id=>[id,$(id)]))
    const copyReady=()=>canRead&&storedReady()&&!reopenRequired&&copyIds.every(id=>copy[id]&&copy[id]===$(id))&&
      copy.planner.gardenPlanner===panel&&!copy.planner.inert
    const programLifetimeMs=5*60*1000
    let programVisit=0,transfer,clearRain,remembered,alternatives
    function cancelCopy(){
      clearTimeout(transfer?.alarm)
      transfer?.capture?.dismiss()
      transfer=undefined
      if(!copy['stored-copy'])return
      copy['stored-copy'].hidden=true
      if(copy['copy-review'])copy['copy-review'].hidden=true
      if(copy['review-copy']){
        copy['review-copy'].hidden=false
        copy['review-copy'].setAttribute('aria-expanded','false')
      }
      for(const key of ['copy-heading','copy-calendar','copy-result'])if(copy[key])copy[key].textContent=''
    }
    let counterVisible=false
    function clearStored(){
      if(!offerStored)return
      counterVisible=false
      programVisit++
      if(showRain)showRain.hidden=true
      alternatives?.clear()
      remembered?.forgetReading()
      cancelCopy()
      clearRain?.()
      ui['stored-card'].hidden=ui['stored-delay-row'].hidden=true
      for(const part of ['note','kind','repeat','days','slot','time','length','delay'])ui['stored-'+part].textContent=''
    }
    // A forecast belongs to the visible visit that requested the program.
    // Leaving revokes forecast and preview shortcuts, never a manual control.
    let rainVisit=0,wakeRain
    function retireRemember(){
      if(!transfer?.capture)return
      clearStored()
      panel.retireTimerReview()
      ui['stored-note'].textContent='The copy offer ended. Use Read stored program for a new reading.'
    }
    function leaveRain(){
      rainVisit++
      if(counterVisible)clearStored()
      panel?.retireWeatherMatch?.()
      if(showRain)showRain.hidden=true
      retireRemember()
      alternatives?.clear()
      clearRain?.()
    }
    function reportRain(summary,lifetime,atZone,started){
      const box=$('stored-rain'),when=$('stored-when'),result=$('stored-rain-result')
      if(!box||!when||!result)return
      const credit=$('stored-credit')
      function clearResult(){
        box.hidden=true
        when.textContent=result.textContent=''
        if(credit){credit.hidden=true;credit.textContent=''}
      }
      clearResult()
      const {zone}=summary
      const rain=summary.forecast??summary.rain
      if(!rain||zone!==atZone||!summary.current())return
      // An older shell may still be open during an upgrade. Only display
      // forecast data with a matching credit. Review messages need no links.
      if(rain.utc!==undefined&&(!credit||typeof rain.credit!=='function'))return
      // The displayed comparison belongs to this reading alone. Discard
      // on a hidden page, changes or expiry without affecting Copy or Stop.
      const remaining=()=>{
        const ms=lifetime.check()
        if(rain.utc===undefined)return ms
        return Math.min(ms,rain.utc-Date.now(),rain.utc-started-(programLifetimeMs-ms))
      }
      if(!(remaining()>0)||document.hidden)return
      let timer
      const dismiss=()=>{
        if(clearRain!==dismiss)return
        clearTimeout(timer)
        clearRain=wakeRain=undefined
        unwatch()
        clearResult()
      }
      // Sleep can suspend both setTimeout and the monotonic clock. Recheck
      // the original deadline locally. Never request another reading.
      function check(wake=false){
        if(clearRain!==dismiss)return
        clearTimeout(timer)
        try{
          const ms=remaining()
          if(ms>0&&!document.hidden&&ui.stored.open&&!ui.stored.hidden&&storedReady()&&rain.fresh()){
            // Restoring the pause selector can also restore other draft inputs.
            const text=rain.result,changed=result.textContent!==text
            if((wake||changed)&&!summary.current())return dismiss()
            if(changed)result.textContent=text
            timer=setTimeout(check,Math.min(500,ms))
            return
          }
        }catch{}
        dismiss()
      }
      wakeRain=()=>check(true)
      const unwatch=rain.watch(dismiss,wakeRain)
      clearRain=dismiss
      if(rain.utc!==undefined)rain.credit(credit,true)
      when.textContent=rain.when
      box.hidden=false
      check()
    }
    const shown=node=>!node.hidden&&!node.inert&&node.isConnected!==false&&!node.closest?.('[hidden],[inert]')
    function storedCard(summary){
      const weekly=summary.pattern==='weekly'
      ui['stored-kind'].textContent=weekly?'Weekly pattern':'Cyclic days pattern'
      ui['stored-repeat'].textContent=weekly?'Weekdays':'Repeat'
      ui['stored-days'].textContent=summary.repeat
      ui['stored-slot'].textContent=summary.slot
      ui['stored-time'].textContent=summary.at
      ui['stored-length'].textContent=summary.minutes+' min'
      if(!weekly){
        ui['stored-delay'].textContent=summary.delay===1?'1 day':'0 days'
        ui['stored-delay-row'].hidden=false
      }
      ui['stored-note'].textContent=''
      ui['stored-card'].hidden=false
    }
    function offerCopy(summary,result,visit,lifetime,capture){
      if(!copyReady()||!summary.current?.())return
      const stamp=form()
      const attached=()=>programVisit===visit&&ui.stored.open&&!ui.stored.hidden&&!ui['stored-card'].hidden&&
        copyReady()&&!copy['stored-copy'].hidden
      const valid=()=>{
        try{return attached()&&stamp===form()&&lifetime.check()>0&&summary.current()&&
          (!capture||capture.current()&&[ui.stored,ui['stored-card'],copy['stored-copy']].every(shown))}
        catch{return false}
      }
      const choice=transfer={summary,result,valid,capture}
      copy['stored-copy'].hidden=false
      if(capture){
        function expire(){
          if(transfer!==choice)return
          if(!valid())return retireRemember()
          try{choice.alarm=setTimeout(expire,lifetime.check())}catch{retireRemember()}
        }
        expire()
        return transfer===choice
      }
    }
    if(canRead&&offerStored&&copyIds.every(id=>copy[id])){
      const review=copy['review-copy'],box=copy['copy-review'],button=copy['copy-draft'],cancel=copy['copy-cancel']
      const message=copy['copy-result']
      const changed=()=>{
        retireRemember()
        cancelCopy()
        message.textContent='The draft, clock or settings changed. Check the preview and read the program again.'
      }
      review.onclick=event=>{
        if(reading||!transfer||review.hidden)return
        if(transfer.capture&&event?.isTrusted!==true)return
        if(transfer.capture&&(!shown(review)||review.disabled))return changed()
        if(!transfer.valid())return changed()
        const {pattern,repeat,slot,at,minutes,zone,first}=transfer.summary
        copy['copy-heading'].textContent=(pattern==='weekly'?'Weekly':'Cyclic')+' · '+minutes+' min · '+zone
        copy['copy-calendar'].textContent=repeat+' · '+slot+(first?' ':' at ')+at+
          (first?'. The preview counts from today and assumes a first day of '+first+'. Check this date in Galcon BT.':'.')
        review.hidden=true
        review.setAttribute('aria-expanded','true')
        box.hidden=button.disabled=cancel.disabled=false
        if(transfer.capture){
          const heading=copy['copy-heading'],calendar=copy['copy-calendar']
          const title=heading.textContent,body=calendar.textContent
          transfer.displayed=()=>review.hidden&&[box,button,cancel,heading,calendar].every(shown)&&
            heading.textContent===title&&calendar.textContent===body
        }
        copy['copy-heading'].focus?.()
      }
      cancel.onclick=()=>{
        if(reading||!transfer||box.hidden)return
        box.hidden=true
        transfer.displayed=undefined
        review.hidden=false
        review.setAttribute('aria-expanded','false')
        review.focus?.()
      }
      button.onclick=async event=>{
        if(reading||button.disabled||box.hidden||!transfer)return
        const choice=transfer
        if(choice.capture&&event?.isTrusted!==true)return
        const current=()=>choice===transfer&&!box.hidden&&choice.valid()&&(!choice.capture||choice.displayed?.())
        if(!current())return changed()
        button.disabled=cancel.disabled=true
        message.textContent='Checking saved settings…'
        const response=await checkTimer(current,'copy-draft',choice.result,choice.capture?.copyId)
        if(choice!==transfer||!mounted())return
        if(response.state!=='current'||!current()){
          if(!reopenRequired)return changed()
          clearStored()
          message.textContent='The program could not be confirmed. Reopen Plugin Config to check the saved settings.'
          return
        }
        cancelCopy()
        // A previous Store, Discard or Remove choice never applies to an import.
        draftAction.value=chosenDraft='keep'
        try{choice.summary.replace()}
        catch{
          panel.holdAdvice()
          message.textContent='Could not load this draft. Close without saving and reopen Plugin Config.'
          return
        }
        if(!copy.programs.open)copy.programs.open=true
        draftInfo.textContent='Copied from a timer reading with rain advice turned off at import. Choose Store to keep your draft.'
        message.textContent='Loaded in Programs & rain. No changes saved.'
        render()
        choice.capture?.copied()
        if(basis?.result===choice.result&&changeHere()){
          basis.copied=true
          if(writeAccess())for(const [kind,entry] of directPanels){
            if(kind==='start'){
              const {pattern,repeat,slot,at,minutes}=choice.summary
              entry.box.hidden=!(pattern==='weekly'&&minutes===1&&repeat==='Every day'&&slot==='Start 4'&&
                /^(?:0[1-9]|1\d|2[0-3]):(?:00|05)$/.test(at))
            }
            entry.check.disabled=entry.box.hidden
          }
        }
        alternatives?.offer(choice.result)
        message.focus?.()
      }
    }
    if(offerStored){
      if(viewOnly)ui['stored-help'].textContent='Manual watering stays enabled. Check only when idle and nobody is about to start. This check briefly uses Bluetooth. Garden requests status once and reads the program twice if idle. Closing this section hides the result while the check finishes. No copying or saving here.'
      ui.stored.ontoggle=()=>{if(!ui.stored.open){clearStored();remembered?.clear()}}
      // Details can close and reopen before a single toggle is delivered.
      if(typeof MutationObserver==='function'){
        new MutationObserver(events=>{
          if(events.some(e=>e.attributeName!=='open'||e.oldValue!==null))leaveRain()
        }).observe(ui.stored,{attributes:true,attributeFilter:['open','hidden','inert'],attributeOldValue:true})
      }
      document.addEventListener?.('visibilitychange',leaveRain)
      document.defaultView?.addEventListener?.('pagehide',leaveRain)
      const checkRain=()=>{
        if(transfer?.capture&&!transfer.valid())retireRemember()
        wakeRain?.()
      }
      document.addEventListener?.('resume',checkRain)
      document.defaultView?.addEventListener?.('pageshow',checkRain)
      document.defaultView?.addEventListener?.('focus',checkRain)
      ui['read-program'].onclick=async()=>{
        if(reading||!storedReady()||!ui.stored.open||ui.stored.hidden||ui['read-program'].disabled)return
        clearStored()
        // Retiring a focused review advances the draft revision. Do that
        // before taking the snapshot for this new full check.
        panel.cancelWeather?.()
        panel.retireTimerReview()
        const forecastVisit=document.hidden?undefined:rainVisit
        const visit=programVisit,started=Date.now(),tick=performance.now(),lifetime=hostDeadline(programLifetimeMs)
        const atZone=panel.programZone?.()
        const sameDraft=panel.rainReview?.()
        const attached=()=>storedReady()&&ui.stored.open&&visit===programVisit
        const note=ui['stored-note']
        note.textContent='Checking for idle, then reading twice. Allow up to 55 seconds.'
        const result=await checkTimer(attached,viewOnly?'view-program':'program-status')
        if(!attached())return
        // Keep single-visit notices out of a hidden or reopened panel.
        // A close and reopen can share one toggle.
        if((result.state==='no-link'||result.state==='cycle-counter')&&(forecastVisit!==rainVisit||document.hidden||ui.stored.hidden||ui.stored.inert)){
          note.textContent=''
          return
        }
        if(result.state==='program'){
          try{
            const summary=panel.observeStored(result,started,()=>forecastVisit===rainVisit&&
              !document.hidden&&!ui.stored.hidden&&!ui.stored.inert&&attached()&&atZone===panel.programZone?.()&&
              lifetime.check()>0&&sameDraft?.())
            if(!attached())return
            storedCard(summary)
            if(forecastVisit===rainVisit)reportRain(summary,lifetime,atZone,started)
            remembered?.observe(result,summary,atZone,lifetime)
            if(canRead){
              offerCopy(summary,result,visit,lifetime)
              offerChange(result,started,lifetime,atZone,forecastVisit,tick)
            }
            return
          }catch{panel.holdAdvice()}
        }
        const messages={
          'cycle-counter':'The stored pattern matches a one-minute Cyclic program with Start In 3. Check the interval unit and Next irrigation in Galcon BT. No date, edit or rain advice is available from this reading.',
          'no-link':'The server could not confirm a Bluetooth connection to the timer in time. No status request was sent. Disconnect Galcon BT if connected and check Bluetooth range from the server.',
          'check-rain':offerIndicator?'Could not confirm idle. Open Check Rain off below or check Status and Rain off in Galcon BT.':
            'Could not confirm idle. In Galcon BT, check Rain off and Status → Next irrigation.',
          busy:'Bluetooth is busy. Wait for the other check to finish.',
          unsupported:'This check needs an ordinary Linux account.',
          configuration:'Settings changed or could not be verified. Reopen Plugin Config.',
          changed:'The page changed. Reopen Plugin Config.',
          expired:'The check expired or the clock changed. Check the program separately.'
        }
        counterVisible=result.state==='cycle-counter'
        note.textContent=messages[result.state]||'Could not confirm a supported pattern. Check the program in Galcon BT.'
        if(showRain&&result.state==='check-rain'&&forecastVisit===rainVisit&&rainReady()&&
           !document.hidden&&!ui.stored.hidden&&!ui.stored.inert&&!rainUI.check.hidden)showRain.hidden=false
      }
    }
    const grantBox=$('schedule-grant'),grant=$('schedule-edits')
    const retain=$('schedule-retain'),grantAck=$('schedule-ack')
    const accessKey=()=>JSON.stringify([$('enabled').checked,$('control').checked,grant?.checked,
      $('control').checked?[$('length').value,$('cap').value]:null,known?'':[rawResult(),$('result').value.trim()]])
    const form=()=>JSON.stringify([revision,$('name').value,accessKey(),draftAction.value])
    // Saving Homebridge settings never enters this path. The server must
    // verify the saved link, remembered programs and exact change separately.
    const nativeIds=['change','change-check','change-review','change-title','change-zone','change-before',
      'change-after','change-alert','change-agree','change-time','change-save','change-cancel','change-note']
    const native=Object.fromEntries(nativeIds.map(key=>[key.slice(7)||'box',$(key)]))
    const learnFields=['learn','learn-task','learn-from','learn-to','learn-from-label','learn-after',
      'learn-hour','learn-zone','learn-action','learn-intro','learn-effect','learn-result','change-help',
      'learn-list','learn-list-result','first-check','first-help','first-report']
    const learn=Object.fromEntries(learnFields.map(id=>[id,$(id)]))
    // A scoped block can look valid after normalization. Check the actual
    // UI X response, including explicit access, on every scheduling request.
    function scheduleSettings(value){
      if(!Array.isArray(value)||value.length!==1)return false
      const saved=programFields(value[0])
      if(!saved||!['GalconGarden','homebridge-galcon-garden.GalconGarden'].includes(saved.platform)||
          Object.hasOwn(saved,'plugin_map')||Object.hasOwn(saved,'accessory')||saved.enabled!==true||
          typeof saved.enableControl!=='boolean'||saved.enableControl!==prior?.enableControl)return false
      const active=record=>record&&(!Object.hasOwn(record,'disabled')||record.disabled===false)
      return active(saved)&&(!Object.hasOwn(saved,'_bridge')||active(programFields(saved._bridge)))&&
        JSON.stringify(hostBlocks(value))===original
    }
    const scheduleHost=()=>{
      const marker=learn.learn?.dataset
      return marker&&Object.hasOwn(marker,'scheduleEditor')&&marker.scheduleEditor==='1'&&
        $('learn')===learn.learn&&pasteField===$('paste')&&pasteField.dataset?.practice!=='true'&&
        hasSaveGuard()&&guardMethods[0]===host.disableSaveButton&&guardMethods[1]===host.enableSaveButton&&
        guardMethods[2]===host.updatePluginConfig&&requestChange===host.request&&readBlocks===host.getPluginConfig
    }
    const scheduleEditor=offerStored&&scheduleHost()&&scheduleSettings(received)
    const canChange=canRead&&scheduleEditor&&draftLoaded&&typeof panel.programChange==='function'&&
      typeof panel.programZone==='function'&&nativeIds.every(key=>$(key))&&learnFields.every(id=>learn[id])
    const canGrant=!!(canRead&&scheduleEditor&&grantBox&&grant&&retain&&grantAck&&$('schedule-grant-help'))
    const savedGrant=canGrant&&Object.hasOwn(prior,'enableScheduleEdits')&&prior.enableScheduleEdits===true
    const grantHere=()=>canGrant&&scheduleHost()&&grantBox===$('schedule-grant')&&grant===$('schedule-edits')&&
      !grantBox.hidden&&!grant.hidden&&!grant.disabled&&!grant.closest?.('[hidden],[inert]')
    let grantChoice=savedGrant
    if(grant)grant.checked=savedGrant
    if(grantAck)grantAck.checked=false
    const renewed=()=>!savedGrant||!grantChoice||(
      retain===$('schedule-retain')&&grantAck===$('schedule-ack')&&!retain.hidden&&!grantAck.disabled&&
      grantAck.checked&&accepted.has(grantAck))
    // Keep the opening snapshot distinct from the form and from actual
    // permission to dispatch. The server still checks the saved revision.
    const rights=$('rights')
    const onOff=flag=>flag?'On':'Off'
    const atOpen=scheduleEditor&&savedLink&&{
      status:onOff(prior.enabled),
      control:onOff(prior.enableControl),
      edits:!Object.hasOwn(prior,'enableScheduleEdits')||prior.enableScheduleEdits===false?'Off':
        prior.enableScheduleEdits===true&&!prior.enableControl?'On':'Invalid'
    }
    function showPermissions(status,manual){
      if(!rights)return
      const note=$('rights-note')
      const rows=['status','control','edits']
      const proposed={status:onOff(status),control:onOff(manual),edits:onOff(grantChoice)}
      const visible=atOpen&&!reopenRequired&&scheduleHost()&&note&&
        rows.every(id=>$('was-'+id)&&$('next-'+id))
      rights.hidden=!visible
      if(!visible)return
      for(const id of rows){
        const was=$('was-'+id),next=$('next-'+id)
        if(was.textContent!==atOpen[id])was.textContent=atOpen[id]
        if(next.textContent!==proposed[id])next.textContent=proposed[id]
        next.setAttribute('data-change',atOpen[id]===proposed[id]?'no':'yes')
      }
      let text
      if(atOpen.edits==='Invalid')
        text='Check the saved edit permission. Only a status-only link with a valid permission can edit schedules.'
      else if(grantChoice&&!renewed())
        text='Schedule editing is on. Confirm below to keep it when saving these settings.'
      else if(grantChoice&&!savedGrant)
        text='Choose Apply to Homebridge, save and reopen Plugin Config. Apple Home will still show status only.'
      else if(atOpen.edits==='On'&&!grantChoice)
        text='Saving turns off schedule edits. The timer keeps its current program.'
      else if(grantChoice)
        text='Home shows status only. Schedule changes still require review and Save to timer.'
      else if(manual)
        text='Manual watering requires Enable Zone in Home. Schedule editing stays off.'
      else if(status&&atOpen.control==='On')
        text='After saving and restarting, Home will show status only. Schedule editing stays off.'
      else if(status)
        text='Home shows status only. Schedule editing is off.'
      else text='Saving turns off Bluetooth status. The timer keeps its current program.'
      if(note.textContent!==text)note.textContent=text
    }
    const writeAccess=()=>savedGrant&&grantChoice&&grant.checked&&grantHere()
    const notice=canChange&&(native.alert.textContent||'Saving replaces the program stored on the timer.')
    const changeHere=()=>canChange&&scheduleHost()&&storedReady()&&!reopenRequired&&!copy.planner?.inert&&
      learnFields.every(id=>learn[id]===$(id))&&
      $('timer')===timerTitle&&timerTitle.textContent===timerLabel&&!timerTitle.hidden&&
      !timerTitle.closest?.('[hidden],[inert]')&&
      nativeIds.every(key=>native[key.slice(7)||'box']===$(key))
    let basis,attempt,receiptWarning=false
    const directPanels=new Map()
    const stopEditing=message=>{
      reopenRequired=true
      if(mounted()){
        if(rights)rights.hidden=true
        panel.holdAdvice()
        $('intro').textContent=message+' Close without applying changes. Reopen Plugin Config to check the saved settings.'
        say($('intro').textContent,true)
      }
    }
    const unknown='Save unconfirmed. Do not repeat Save. Reopen Plugin Config and choose Find remembered plans to check the receipt. Verify the active program separately.'
    // A later check can still confirm the remembered Weekly side of a
    // switch. Only the verifier can decide what the timer actually holds.
    const calculatedField=field=>field==='short_cycle'||field==='short_next_cycle'||field==='short_delay'
    const involvesCycle=choice=>calculatedField(choice?.field)||['interval','day_mode','one_minute_mode','cycle_minutes','cycle_days','cycle_days_1','cycle_plan'].includes(choice?.field)
    const shortExplanation='Garden calculates the three-day cycle from the remembered one-minute Weekly plan. '
    const delayExplanation='Garden checks both Cyclic settings against the remembered one-minute Weekly plan. The dates are estimates from the stored delay. '
    const switchDeadline='Verify a Cyclic result on the same garden day as the save attempt. After midnight, only a verified Weekly plan can close this receipt. The first day of a cycle is uncertain.'
    const cycleDeadline=choice=>calculatedField(choice.field)?switchDeadline:
      'Verify a Cyclic result on the same garden day as the save attempt.'
    const cycleHelp=choice=>cycleDeadline(choice)+' If that day has passed, check the program and next irrigation in Galcon BT.'
    const stale='The review is no longer current. Read the program again before reviewing a new change.'
    function endChange(message='',cancel=true){
      const active=attempt
      if(active?.saving&&cancel||receiptWarning&&!active)return
      alternatives?.clear()
      attempt=basis=undefined
      if(!canChange)return
      if(active){
        reading=false
        clearTimeout(active.alarm)
        if(cancel&&active.requested){
          try{hostDeadline()(()=>requestChange.call(host,'/cancel-change',{})).catch(()=>{})}catch{}
        }
      }
      native.agree.checked=false
      for(const entry of directPanels.values())entry.box.hidden=entry.check.disabled=true
      native.save.disabled=native.review.hidden=native.check.hidden=true
      native.alert.textContent=notice
      for(const k of ['zone','before','after','time'])native[k].textContent=''
      native.note.textContent=message
      native.box.hidden=!message
      if(active&&mounted())render()
    }
    // A local diagnostic can run with manual access still enabled. It never
    // enrolls a plan or supplies a permission for a subsequent review.
    const scheduleIds=['schedule-check','schedule-hour','schedule-access','schedule-zone',
      'schedule-help','check-schedule','schedule-report']
    const schedule=Object.fromEntries(scheduleIds.map(id=>[id,$(id)]))
    let renderSchedule
    if(scheduleEditor&&draftLoaded&&typeof panel.programZone==='function'&&
        scheduleIds.every(id=>schedule[id])){
      const box=schedule['schedule-check'],hour=schedule['schedule-hour']
      const button=schedule['check-schedule'],report=schedule['schedule-report']
      const messages={
        system:'Schedule editing needs Homebridge UI X on Linux. Check the server running the plugin.',
        account:'Use an ordinary Homebridge UI X account outside the root group, with no elevated capabilities.',
        python:'Schedule editing needs Python 3.9 or later with zoneinfo on the server.',
        timezone:'The server could not load this garden time zone. Check the zone in Programs & rain and the server’s time-zone data.',
        layout:'Check the installed plugin files and the ownership and permissions of the plugin and Homebridge storage folders. See the setup guide.',
        path:'The Homebridge storage path is too long for the local schedule connection. See the setup guide before moving any data.',
        folder:'Check the permissions and ownership of the private program folder. Preserve all saved plans and receipts.',
        busy:'Another schedule check or review may be open. Finish it first. Keep any pending receipt.',
        clock:'Check the date, time and garden time zone on this device and the server.',
        'too-close':'Today’s editing window has closed for that hour. Check again earlier on another day. Keep the actual start hour.',
        offset:'A clock change affects this editing window. Keep the garden time zone and check again after the change.',
        manual:'Local checks passed. Manual watering is on. Home loses Start and Stop in Status only. If watering has stopped and you can do without those controls, clear Allow manual watering. Keep Bluetooth status on, apply, save and reopen. Use Find remembered plans to check for a pending save before editing.',
        status:'Local checks passed. Status only is saved. Use Find remembered plans to check for a pending save before reading the timer.'
      }
      const unknown='Could not verify schedule editing. Keep your access settings and reopen Plugin Config.'
      const help=$('control-help')
      if(help)help.textContent='Home can start and stop manual runs. While this is on, timer schedules are read-only. Check schedule editing before switching access.'
      schedule['schedule-access'].textContent=viewOnly?
        'Manual watering is on. Check the server before giving up Start and Stop in Home.':
        'Status only is on. Home cannot start or stop watering. Check this server before editing a plan.'
      hour.add(new Option('Choose an hour',''))
      for(let h=1;h<=23;h++)hour.add(new Option(String(h).padStart(2,'0')+':00',String(h)))
      hour.value=''
      let epoch=0,checking=false,expiry
      function dismiss(){
        epoch++
        clearTimeout(expiry)
        report.textContent=''
      }
      const available=()=>scheduleHost()&&storedReady()&&!reopenRequired&&!receiptWarning&&!attempt&&
        !$('planner').inert&&timerTitle===$('timer')&&timerTitle.textContent===timerLabel&&
        !timerTitle.hidden&&!timerTitle.closest?.('[hidden],[inert]')&&
        scheduleIds.every(id=>schedule[id]===$(id))
      const visible=()=>available()&&box.open&&!box.hidden&&!box.inert&&!button.hidden&&
        !box.closest?.('[hidden],[inert]')&&!document.hidden
      function selection(){
        const zone=panel.programZone(),h=Number(hour.value)
        if(!zone||!Number.isInteger(h)||h<1||h>23||String(h)!==hour.value)return
        try{
          const format=new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'})
          const {year,month,day}=Object.fromEntries(format.formatToParts(Date.now()).map(p=>[p.type,p.value]))
          return {confirm:'check-schedule',address:known.address,addressType:known.addressType,
            manual:viewOnly,zone,hour:h,date:[year,month,day].join('-')}
        }catch{}
      }
      renderSchedule=event=>{
        box.hidden=!available()
        if(event||box.hidden||reading&&!checking)dismiss()
        if(box.hidden)box.open=false
        schedule['schedule-zone'].textContent=(panel.programZone()||'Choose a time zone')+
          ' · Set the garden time zone in Programs & rain.'
        hour.disabled=box.hidden||reading
        button.disabled=hour.disabled||!selection()
      }
      box.ontoggle=()=>{if(!box.open)dismiss()}
      if(typeof MutationObserver==='function'){
        new MutationObserver(events=>{
          if(events.some(e=>e.attributeName!=='open'||e.oldValue!==null))dismiss()
        }).observe(box,{attributes:true,attributeFilter:['open','inert'],attributeOldValue:true})
      }
      document.addEventListener?.('visibilitychange',dismiss)
      document.defaultView?.addEventListener?.('pagehide',dismiss)
      document.defaultView?.addEventListener?.('pageshow',dismiss)
      button.onclick=async event=>{
        if(event?.isTrusted!==true||reading||button.disabled||!visible())return
        const body=selection()
        if(!body)return
        dismiss()
        clearStored()
        clearSnapshot()
        endChange()
        panel.retireTimerReview?.()
        const ask=hostDeadline(),visit=epoch,start=form(),chosen=JSON.stringify(body)
        const same=()=>visit===epoch&&visible()&&start===form()&&chosen===JSON.stringify(selection())
        const currentConfig=async()=>{
          const latest=await ask(()=>readBlocks.call(host))
          if(!scheduleSettings(latest)){
            stopEditing('The saved timer or access changed.')
            return false
          }
          return same()
        }
        reading=checking=true
        render()
        report.textContent='Checking local settings…'
        let text=unknown
        try{
          if(!same()||!await currentConfig())return
          const reply=programFields(await ask(()=>requestChange.call(host,'/check-schedule',body)))
          if(!mounted())return
          if(reply?.state==='configuration'){
            stopEditing('The saved timer or access could not be verified.')
            return
          }
          if(!await currentConfig())return
          const keys=Object.keys(reply||{}).sort().join('|')
          const code=reply?.result
          if(keys==='state'&&reply.state==='busy')text=messages.busy
          if(keys==='state'&&reply.state==='unsupported')text=messages.system
          if(keys==='result|state'&&reply.state==='schedule'&&typeof code==='string'&&
              Object.hasOwn(messages,code)&&code!==(viewOnly?'status':'manual'))text=messages[code]
        }catch{
          if(mounted()&&same())stopEditing(unknown)
        }finally{
          reading=checking=false
          if(mounted()){
            render()
            if(same()){
              report.textContent=text
              expiry=setTimeout(dismiss,60000)
            }else if(visit===epoch)dismiss()
          }
        }
      }
    }
    // A timer observation is separate from a draft or forecast. This check
    // cannot grant a permission, confirm flow or authorize a program change.
    const rainIds=['rain-check','rain-help','rain-read','rain-report','rain-title','rain-note','rain-value']
    const rainUI=Object.fromEntries(rainIds.map(id=>[id.slice(5),$(id)]))
    const offerIndicator=scheduleEditor&&rainIds.every(id=>rainUI[id.slice(5)])&&
      typeof panel?.focusedReading==='function'&&typeof panel?.retireTimerReview==='function'
    const rainReady=()=>offerIndicator&&scheduleHost()&&linkReady()&&!reopenRequired&&
      !receiptWarning&&!attempt&&!$('planner').inert&&timerTitle===$('timer')&&
      !timerTitle.hidden&&timerTitle.textContent===timerLabel&&!timerTitle.closest?.('[hidden],[inert]')&&
      rainIds.every(id=>rainUI[id.slice(5)]===$(id))
    // Keep first use separate from editing the program or asking for weather.
    // The link is always to the saved timer and configuration, never to a draft.
    const historyBox=$('history')
    let refreshHistory=()=>{},isHistoryConsent=()=>false
    if(historyBox&&offerIndicator&&hasDraft&&draftLoaded&&known){
      const button=$('history-inspect'),create=$('history-create'),cancel=$('history-cancel')
      const note=$('history-note'),section=$('history-new')
      const first=$('history-first'),link=$('history-link')
      let visit,alarm,pending,expires,created=false,unconfirmed=false
      const choices=new Set()
      const saved=JSON.parse(prior.programDraft)
      const requested=()=>!document.hidden&&historyBox.open&&!historyBox.hidden&&
        rainReady()&&!reading&&known.address.slice(-5)===timerTitle.textContent.slice(-5)&&
        historyBox===$('history')&&button===$('history-inspect')&&
        first===$('history-first')&&link===$('history-link')&&create===$('history-create')&&
        !historyBox.closest('[hidden],[inert]')
      const end=(text='',notify=false,attention=false)=>{
        const send=notify&&(visit||pending)&&scheduleHost()
        visit=pending=expires=undefined
        clearTimeout(alarm)
        section.hidden=cancel.hidden=true
        choices.clear()
        first.checked=link.checked=false
        create.disabled=true
        first.disabled=link.disabled=false
        button.hidden=false
        button.disabled=false
        note.setAttribute('data-tone',attention||unconfirmed?'attention':'neutral')
        note.textContent=unconfirmed?uncertain:text
        if(send)try{hostDeadline()(()=>requestChange.call(host,'/rain-history',{action:'cancel'})).catch(()=>{})}catch{}
      }
      const warn='History could not be verified. Check the saved plan and any unfinished schedule change. Keep the existing profile. Never repeat an uncertain request.'
      const uncertain='Setup could not be confirmed. Check saved history before doing anything else.'
      const agree=()=>choices.has(first)&&choices.has(link)&&first.checked&&link.checked&&!section.hidden&&!first.disabled&&!link.disabled
      isHistoryConsent=t=>t===first||t===link
      refreshHistory=(changed,busy)=>{
        const hidden=!rainReady()||saved?.rain?.enabled!==true
        if(hidden||changed||busy)end('',true)
        if(hidden)historyBox.open=false
        historyBox.hidden=hidden
        button.disabled=hidden||busy||!!(visit||pending)
      }
      const dismiss=()=>end('',true)
      historyBox.ontoggle=()=>{if(!historyBox.open)dismiss()}
      // A rapid close and reopen can produce just one toggle. Forget
      // both old approvals and in-flight responses when the panel closes.
      if(typeof MutationObserver==='function'){
        new MutationObserver(events=>{
          if(events.some(e=>e.attributeName!=='open'||e.oldValue!==null))dismiss()
        }).observe(historyBox,{attributes:true,attributeFilter:['open','hidden','inert'],attributeOldValue:true})
      }
      document.addEventListener('visibilitychange',()=>{if(document.hidden)dismiss()})
      document.defaultView?.addEventListener('pagehide',dismiss)
      first.onclick=link.onclick=event=>{
        const input=event.currentTarget
        choices.delete(input)
        if(event.isTrusted&&visit&&!pending&&requested()&&!input.disabled&&input.checked)choices.add(input)
        create.disabled=!visit||!agree()||!requested()
      }
      first.onchange=link.onchange=event=>{
        const input=event.currentTarget
        if(!event.isTrusted||!input.checked||!choices.has(input)){
          choices.delete(input)
          input.checked=false
        }
        create.disabled=!visit||!agree()||!requested()
      }
      cancel.onclick=()=>{
        if(pending?.writing)return
        end(visit?'Setup cancelled.':'Check cancelled.',true)
      }
      const act=async writing=>{
        if(!requested()||pending||(writing?(!visit||!agree()||create.disabled):button.disabled))return
        if(writing)try{expires.check()}catch{return end('Review expired. Check saved history again.',true)}
        const item={writing,form:form(),choice:visit}
        pending=item
        const current=()=>pending===item&&requested()&&form()===item.form&&visit===item.choice
        button.disabled=true
        cancel.hidden=writing
        if(writing)create.disabled=true
        note.setAttribute('data-tone','neutral')
        note.textContent=writing?'Checking the saved timer…':'Checking local records…'
        const ask=hostDeadline(15000)
        let sent=false
        try{
          const check=await ask(()=>readBlocks.call(host))
          if(!current()||!scheduleSettings(check)||(writing&&!agree()))throw Error()
          const body=writing?{action:'link',visit,firstUse:true,linkHistory:true}:{action:'inspect'}
          if(writing){
            expires.check()
            first.disabled=link.disabled=true
            clearTimeout(alarm)
          }
          const reply=programFields(await ask(()=>{
            if(!current())throw Error()
            sent=writing
            if(writing){expires.check();created=unconfirmed=true}
            return requestChange.call(host,'/rain-history',body)
          }))
          if(!current()||!reply)throw Error()
          if(writing){
            if(reply.state!=='created'||Object.keys(reply).length!==1)throw Error()
            created=true
            unconfirmed=false
            end('History created for this timer. Weather sharing and watering are unchanged.')
            return
          }
          if(reply.ending!==known.address.slice(-5)||reply.zone!==saved.zone||reply.mode!==saved.mode||
             reply.manual!==prior.enableControl||!['weekly','cyclic'].includes(reply.mode))throw Error()
          const which='Timer ending '+reply.ending+' · '+(reply.mode==='weekly'?'Weekly':'Cyclic')+
            ' · '+reply.zone+' · '+(reply.manual?'Manual access':'Status only')
          if(reply.state==='pending'&&Object.keys(reply).length===5){
            created=true
            unconfirmed=false
            end([
              'Rain check pending',
              'A check may still be running or its outcome may be unknown. Keep the history and do not repeat the request.',
              'After all checks end, verify Rain Off and the next irrigation in Galcon BT. Never cancel an unfamiliar pause.'
            ].join('\n'),false,true)
            return
          }
          if(reply.state==='linked'&&Object.keys(reply).length===5){
            created=true
            unconfirmed=false
            end('History linked. '+which)
            return
          }
          if(created||reply.state!=='new'||Object.keys(reply).length!==6||
            typeof reply.visit!=='string'||!/^[a-f0-9]{32}$/.test(reply.visit))throw Error()
          pending=undefined
          choices.clear()
          first.checked=link.checked=false
          visit=reply.visit
          note.textContent='No local history found. '+which
          button.hidden=true
          section.hidden=false
          expires=hostDeadline(180000)
          alarm=setTimeout(()=>end('Review expired. Check saved history again.',true),180000)
        }catch{
          if(pending===item)end(sent?uncertain:warn,true,true)
        }
      }
      button.onclick=event=>{if(event.isTrusted)act(false)}
      create.onclick=event=>{if(event.isTrusted)act(true)}
    }
    let rainEpoch=0,rainAlarm,recheckIndicator,rainReading=false
    function clearIndicator(){
      if(!offerIndicator)return
      rainEpoch++
      if(showProgram)showProgram.hidden=true
      clearTimeout(rainAlarm)
      recheckIndicator=undefined
      rainUI.report.hidden=true
      rainUI.value.hidden=true
      rainUI.title.textContent=rainUI.note.textContent=rainUI.value.textContent=''
      rainUI.report.setAttribute('data-tone','neutral')
    }
    if(offerIndicator){
      const {check,help,read,report,title,note,value}=rainUI
      const hint=viewOnly?
        'Manual control is on. Check only when nobody is watering. This can briefly delay controls. Use Stop immediately if needed.':
        'Check when watering is off. This uses Bluetooth briefly. Home cannot stop a run in Status only.'
      const instructions=hint+' Close Galcon BT first. This reads status twice without changing the timer.'
      help.textContent=instructions
      const visible=()=>rainReady()&&!document.hidden&&check.open&&!check.hidden&&!read.hidden&&
        !read.closest?.('[hidden],[inert]')&&!help.hidden&&help.textContent===instructions
      // Moving to the next check never reads the timer or releases a warning.
      // Keep the ordinary button and its access checks as the only way to run it.
      function guide(button,id,source,target,action){
        if(!button)return
        button.onclick=event=>{
          if(event?.isTrusted!==true||reading||!rainReady()||!storedReady()||document.hidden||
             button!==$(id)||button.hidden||button.disabled||!source.open||source.hidden||source.inert||
             button.closest?.('[hidden],[inert]')||target.hidden||target.inert||action.hidden||action.disabled||
             action.closest?.('[hidden],[inert]'))return
          target.open=true
          action.focus?.()
        }
      }
      guide(showRain,'show-rain',ui.stored,check,read)
      guide(showProgram,'show-program',check,ui.stored,ui['read-program'])
      check.ontoggle=()=>{if(!check.open)clearIndicator()}
      if(typeof MutationObserver==='function'){
        new MutationObserver(events=>{
          if(events.some(e=>e.attributeName!=='open'||e.oldValue!==null))clearIndicator()
        }).observe(check,{attributes:true,attributeFilter:['open','hidden','inert'],attributeOldValue:true})
      }
      document.addEventListener?.('visibilitychange',()=>{if(document.hidden)clearIndicator()})
      document.defaultView?.addEventListener?.('pagehide',clearIndicator)
      for(const [target,event] of [[document,'resume'],[document.defaultView,'focus'],[document.defaultView,'pageshow']])
        target?.addEventListener?.(event,()=>recheckIndicator?.())
      read.onclick=async event=>{
        if(event?.isTrusted!==true||reading||read.disabled||!visible())return
        clearIndicator()
        const id=rainEpoch,bound=form(),limit=hostDeadline(60000)
        const attached=()=>rainEpoch===id&&visible()&&bound===form()
        report.hidden=false
        title.textContent='Checking the timer…'
        note.textContent='Allow up to 55 seconds. You can close this section.'
        rainReading=true
        let result
        try{result=await checkTimer(attached,viewOnly?'view-rain':'rain-status')}
        finally{rainReading=false}
        if(!attached()){if(id===rainEpoch)clearIndicator();return}
        if(result.state!=='rain-indicator'){
          if(result.state==='no-link'){
            title.textContent='Bluetooth connection unavailable'
            report.setAttribute('data-tone','attention')
            note.textContent='No status request was sent. Disconnect Galcon BT if connected and check Bluetooth range from the server.'
            return
          }
          title.textContent='Rain status unavailable'
          note.textContent=({
            busy:'Bluetooth is busy. Let the other check finish.',
            expired:'The check expired or the clock changed. Check Rain off in Galcon BT.',
            unsupported:'Use Homebridge UI X on a supported Linux server.',
            changed:'This page changed. Reopen Plugin Config.'
          })[result.state]||'The two readings could not be confirmed. Check Rain off in Galcon BT.'
          return
        }
        const refresh=()=>{
          if(id!==rainEpoch)return
          clearTimeout(rainAlarm)
          if(!attached())return clearIndicator()
          try{
            rainAlarm=setTimeout(refresh,Math.min(500,limit.check()))
            return true
          }catch{
            clearIndicator()
            report.hidden=false
            title.textContent='Reading expired'
            note.textContent='Check again for a current reading.'
          }
        }
        if(!refresh())return
        recheckIndicator=refresh
        const n=result.indicator
        // The last status field cannot release a hold on either draft.
        const held=n===0&&panel.hasRainHold?.()===true
        if(showProgram&&held&&storedReady()&&!ui.stored.hidden)showProgram.hidden=false
        report.setAttribute('data-tone',n===0&&!held?'neutral':'attention')
        title.textContent=held?'Rain advice is still on hold':n===0?'No pause signal in this check':'Check Rain off in Galcon BT'
        note.textContent=held?
          'A zero alone cannot clear this hold. In Galcon BT, check Rain off and Status → Next irrigation. Keep intentional or unfamiliar pauses in place. '+
          'Disconnect the app. When idle, choose Read stored program and keep it visible until the check finishes.':n===0?
          'Both readings matched the normal pattern. Confirm the next irrigation in the app before relying on it.':
          'A pause may be active. Check the Until date and next irrigation before changing anything. Only cancel a pause you intend to end.'
        value.textContent='Two matching readings · Indicator '+n+'. This value does not confirm a number of days.'
        value.hidden=false
      }
    }
    function offerChange(result,started,lifetime,zone,visit,tick){
      if(!changeHere()||!zone||zone!==panel.programZone()||attempt)return
      basis={result,started,lifetime,zone,visit,tick}
      // Finding alternatives and previewing a draft remain available without
      // permission. Only a grant saved before this visit can enable review.
      native.check.hidden=native.check.disabled=native.box.hidden=!writeAccess()
      for(const entry of directPanels.values()){
        entry.box.hidden=native.box.hidden||entry.method==='programStart'
        entry.check.disabled=true
      }
      native.note.textContent=''
    }
    const sameModal=async ask=>{
      try{
        if(changeHere()){
          const latest=await ask(()=>readBlocks.call(host))
          if(scheduleSettings(latest)&&changeHere())return true
        }
      }catch{}
      stopEditing('Saved settings could not be verified.')
      return false
    }
    const plans=new Map([
      ['weekly',['Every day · 15 min','base',0]],
      ['weekly-14',['Every day · 14 min','duration',14]],
      ['weekly-05',['Every day · 15 min · five past','minute',5]],
      ['weekly-sun-mon-tue',['Sun, Mon, Tue · 15 min','weekdays',7]],
      ['weekly-sun-wed-thu',['Sun, Wed, Thu · 15 min','weekdays',25]],
      ['weekly-mon-wed-fri',['Mon, Wed, Fri · 15 min','weekdays',42]],
      ['weekly-mon-sat',['Mon to Sat · 15 min','weekdays',126]],
      ['today-3',['Every 3 days · today · 15 min','day_mode',1]],
      ['tomorrow-3',['Every 3 days · tomorrow · 15 min','interval',3]],
      ['tomorrow-4',['Every 4 days · tomorrow · 15 min','interval',4]],
      ['tomorrow-6',['Every 6 days · tomorrow · 15 min','interval',6]],
      // The position is the bit in an existing catalog. Never reorder.
      ['weekly-1',['Every day · 1 min','duration',1]],
      ['today-3-short',['Every 3 days · today · 1 min','one_minute_mode',1]],
      ['tomorrow-3-short',['Every 3 days · tomorrow · 1 min','capture_only',3]]
    ])
    const captureOnly='tomorrow-3-short'
    function cycleRecord(name){
      const [,kind,value]=plans.get(name)
      return {days:kind==='interval'?value:3,delay:kind==='interval'||name===captureOnly?1:0,
        minutes:kind==='one_minute_mode'||name===captureOnly?1:15}
    }
    const sameProgram=(expected,actual)=>!!actual&&Object.keys(expected).length===Object.keys(actual).length&&
      Object.keys(expected).every(key=>Object.hasOwn(actual,key)&&Object.is(expected[key],actual[key]))
    function captureProjection({name,hour}){
      const [,kind,value]=plans.get(name),clock=String(hour).padStart(2,'0')
      if(!name.startsWith('weekly'))return {state:'program',pattern:'cyclic',at:clock+':00',...cycleRecord(name)}
      const days='Sun Mon Tue Wed Thu Fri Sat'.split(' ').filter((_,i)=>kind!=='weekdays'||(value&(1<<i))).join(' ')
      const at=clock+(kind==='minute'?':05':':00'),minutes=kind==='duration'?value:15
      return {state:'program',pattern:'weekly',line:'Garden Weekly estimate | '+days+' | Start 4 | '+at+' | '+minutes+' min'}
    }
    // Both catalog views use the same preset order. The first capture
    // is a label only. It never reorders the list or selects a target.
    function rememberedPlans(result){
      valid(result&&result.state==='catalog')
      const seeded=Object.hasOwn(result,'seed')
      const fields=seeded?'after|before|mask|seed|state':'after|before|mask|state'
      const keys=Object.keys(result)
      valid(keys.length===(seeded?5:4)&&keys.sort().join('|')===fields)
      const {mask}=result,seed=seeded?result.seed:0
      valid(Number.isInteger(seed)&&seed>=(seeded?1:0)&&seed<plans.size)
      valid(Number.isInteger(mask)&&!Object.is(mask,-0)&&mask>=0&&mask<2**plans.size&&
        ((!seeded&&mask===0)||(mask&(1<<seed))))
      const names=[...plans.keys()]
      return {saved:names.filter((_,i)=>mask&(1<<i)),first:names[seed]}
    }
    // Manual access permits a comparison only. It never mounts enrollment
    // controls, creates a copy ticket or suggests a recovery direction.
    const ids=['remembered','saved-hour','saved-zone','saved-find','saved-list','saved-match']
    const view=Object.fromEntries(ids.map(id=>[id,$(id)]))
    if(viewOnly&&scheduleEditor&&typeof panel.programZone==='function'&&ids.every(id=>view[id])){
      const box=view.remembered,hour=view['saved-hour'],button=view['saved-find']
      const list=view['saved-list'],match=view['saved-match']
      hour.add(new Option('Choose an hour',''))
      for(let h=1;h<24;h++)hour.add(new Option(String(h).padStart(2,'0')+':00',String(h)))
      hour.value=''
      let sample,listing,epoch=0,expiry,readingExpiry
      const available=()=>storedReady()&&!reopenRequired&&panel.programZone()&&
        scheduleHost()&&
        timerTitle===$('timer')&&!timerTitle.hidden&&timerTitle.textContent===timerLabel&&
        !timerTitle.closest?.('[hidden],[inert]')&&!$('planner').inert&&ids.every(id=>view[id]===$(id))
      const visible=()=>available()&&ui.stored.open&&!ui.stored.hidden&&!box.hidden&&!document.hidden
      function clear(){
        epoch++
        clearTimeout(expiry)
        listing=undefined
        forgetReading()
        list.textContent=''
      }
      function forgetReading(){
        clearTimeout(readingExpiry)
        sample=undefined
        match.textContent=''
      }
      function dismiss(){clearStored();clear()}
      function invalidate(){
        const observed=!!sample
        clearStored()
        if(observed)panel.interruptedStored()
      }
      const clock=(h,m)=>String(h).padStart(2,'0')+':'+(m===5?'05':'00')
      function show(){
        match.textContent=''
        if(!sample||!listing?.keys.length)return
        try{
          sample.lifetime.check()
          listing.lifetime.check()
          if(!visible()||sample.zone!==listing.zone||listing.zone!==panel.programZone()||
              listing.hour!==Number(hour.value)||listing.form!==form())return clear()
        }catch{return clear()}
        const position=listing.keys.findIndex(name=>{
          const [,kind,value]=plans.get(name)
          const {raw,at,minutes}=sample
          if(name.startsWith('weekly')){
            if(raw.pattern!=='weekly')return false
            const days='Sun Mon Tue Wed Thu Fri Sat'.split(' ').filter((_,i)=>
              kind!=='weekdays'||(value&(1<<i))).join(' ')
            const time=clock(listing.hour,kind==='minute'?value:0)
            return raw.line==='Garden Weekly estimate | '+days+' | Start 4 | '+time+' | '+
              (kind==='duration'?value:15)+' min'
          }
          const expected=cycleRecord(name)
          return raw.pattern==='cyclic'&&raw.minutes===minutes&&minutes===expected.minutes&&
            at===clock(listing.hour,0)&&raw.days===expected.days&&raw.delay===expected.delay
        })
        match.textContent=(position<0?'No remembered plan matches the displayed fields.':
          'The displayed fields match plan '+(position+1)+'.')+
          ' Readings may be cached. Check the active program separately.'
      }
      function query(){
        const zone=panel.programZone(),h=Number(hour.value)
        if(!zone||!Number.isInteger(h)||h<1||h>23||String(h)!==hour.value)return
        const parts=new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'})
        const {year,month,day}=Object.fromEntries(parts.formatToParts(Date.now()).map(p=>[p.type,p.value]))
        return {address:known.address,addressType:known.addressType,zone,hour:h,date:[year,month,day].join('-'),
          confirm:'view-catalog'}
      }
      function renderListing(event){
        box.hidden=!available()
        if(event||box.hidden)clear()
        view['saved-zone'].textContent=panel.programZone()+' · Set the garden time zone in Programs & rain.'
        hour.disabled=reading||box.hidden
        button.disabled=true
        try{button.disabled=hour.disabled||!query()}catch{}
      }
      function observe(raw,summary,zone,lifetime){
        if(!visible()||zone!==panel.programZone())return
        const {minutes,at}=summary
        if(!hour.value&&Number(at.slice(0,2)))hour.value=String(Number(at.slice(0,2)))
        try{readingExpiry=setTimeout(forgetReading,lifetime.check())}catch{return}
        sample={raw,minutes,at,zone,lifetime}
        renderListing()
        show()
      }
      function present(result,body,lifetime){
        valid(result)
        const fields=Object.keys(result).sort().join('|')
        if(fields==='state'&&result.state==='pending'){
          invalidate()
          list.textContent='An unfinished save needs verification. Keep the receipt and use the original editor. Do not repeat Save.'
          return
        }
        const {saved:keys,first}=rememberedPlans(result)
        valid(result.before==='-'&&result.after==='-')
        listing={keys,zone:body.zone,hour:body.hour,form:form(),lifetime}
        list.textContent=keys.length?keys.map((name,i)=>{
          const cycle=!name.startsWith('weekly')&&cycleRecord(name)
          const desc=cycle?'Cyclic · Every '+cycle.days+' days · Original delay '+(cycle.delay?'1 day':'0 days')+
            ' · '+cycle.minutes+' min':'Weekly · '+plans.get(name)[0]
          return (i+1)+'. '+desc+(name===first?' · First captured':'')
        }).join('\n'):'No remembered plans found. Check the server and the original timer link.'
        show()
      }
      button.onclick=async event=>{
        if(event?.isTrusted!==true||button.disabled||button.hidden||reading||!visible())return
        let body
        try{body=query()}catch{return}
        if(!body)return
        clearSnapshot()
        const request=++epoch,ask=hostDeadline(15000),lifetime=hostDeadline(programLifetimeMs)
        const snapshot=()=>JSON.stringify([form(),query()])
        const initial=snapshot()
        const same=()=>request===epoch&&visible()&&!button.hidden&&initial===snapshot()
        const verified=async()=>{
          const latest=await ask(()=>readBlocks.call(host))
          if(!same())return false
          if(scheduleSettings(latest))return true
          stopEditing('Saved settings could not be verified.')
          return false
        }
        clearTimeout(expiry)
        listing=undefined
        match.textContent=''
        reading=true
        render()
        list.textContent='Checking remembered plans…'
        let result
        try{
          if(!same()||!await verified())return
          result=programFields(await ask(()=>requestChange.call(host,'/view-catalog',body)))
          if(!same()||!await verified())result=null
        }catch{result=null}
        finally{
          reading=false
          if(mounted()){
            render()
            if(request===epoch){
              try{
                if(!same())return dismiss()
                expiry=setTimeout(clear,lifetime.check())
                present(result,body,lifetime)
              }catch{
                invalidate()
                clear()
                list.textContent='Could not verify remembered plans. Check the original hour and time zone. Keep any receipt.'
              }
            }
          }
        }
      }
      // Some browsers merge close and reopen into a single toggle event.
      if(typeof MutationObserver==='function'){
        new MutationObserver(events=>{
          if(events.some(event=>event.oldValue!==null))dismiss()
        }).observe(ui.stored,{attributes:true,attributeFilter:['open'],attributeOldValue:true})
      }
      document.addEventListener?.('visibilitychange',()=>{if(document.hidden)dismiss()})
      document.defaultView?.addEventListener?.('pagehide',dismiss)
      // A time-left check retires the plans used for comparison. Keep any
      // unfinished-save warning visible until the owner checks again.
      remembered={clear,forgetReading,observe,render:renderListing,retireListing(){if(listing)clear()}}
    }
    // These labels are only for direct reviews or an interrupted save.
    // They never become plan names in the server's capture list.
    const repeatDays=mask=>mask===127?'Every day':
      'Sun Mon Tue Wed Thu Fri Sat'.split(' ').filter((_,i)=>mask&(1<<i)).join(', ')
    const repeatLabel=(cycle,repeat,minutes)=>(cycle?
      'Cyclic · Every '+repeat+' days · Original delay 1 day':'Weekly · '+repeatDays(repeat)+' · Start 4 only')+
      ' · '+minutes+' min'
    // Use the matched side of the reviewed change. A switch back to Weekly
    // can keep the shorter duration. Neither outcome predicts the next start.
    const weeklyStart=(hour,minute)=>{
      valid(Number.isInteger(hour)&&hour>=1&&hour<=23&&(minute===0||minute===5))
      return String(hour).padStart(2,'0')+':0'+minute
    }
    function verifiedRun({field,current,proposed,hour},side){
      if(side!=='original'&&side!=='proposed')return ''
      const value=side==='original'?current:proposed
      if(!Number.isSafeInteger(value))return ''
      if(field==='weekly_start_1')return ' Weekly · 1 min per run. Start 4 at '+weeklyStart(hour,value)+'.'
      if(field==='short_delay'){
        if(value!==0&&value!==1)return ''
        return ' Cyclic · 1 min per run. Stored delay '+(value?'1 day':'0 days')+'.'
      }
      const short=field==='one_minute_mode'||calculatedField(field)
      let cycle=false,minutes
      if(short||field==='day_mode'){
        if(value!==0&&value!==1)return ''
        cycle=value===1
        minutes=short?1:15
      }else if(['duration','weekly_minutes','cycle_minutes'].includes(field)){
        cycle=field==='cycle_minutes'
        minutes=value
      }else if(field==='weekly_plan'||field==='cycle_plan'){
        cycle=field==='cycle_plan'
        minutes=value%100
      }else if(['weekdays','minute','weekly_days','weekly_days_1','interval','cycle_days','cycle_days_1'].includes(field)){
        cycle=['interval','cycle_days','cycle_days_1'].includes(field)
        minutes=field.endsWith('_1')?1:15
      }else return ''
      if(minutes<1||minutes>59)return ''
      return ' '+(cycle?'Cyclic':'Weekly')+' · '+minutes+' min per run.'+
        (short&&!cycle?' A longer duration requires a separate change.':'')
    }
    // The receipt compares the two sides of this attempt. Either side can
    // differ from the first plan remembered for this timer.
    function verifiedReceipt(request,side){
      let run=verifiedRun(request,side)
      if(!run)return ''
      const {field,current,proposed,hour}=request
      const prior=side==='original',value=prior?current:proposed
      const combined=field==='weekly_plan'||field==='cycle_plan'
      if(['duration','weekly_minutes','cycle_minutes'].includes(field)||
         (combined&&current%100!==proposed%100)){
        const other=prior?proposed:current
        run+=(prior?' Requested':' Previous')+' duration was '+(combined?other%100:other)+' min.'
      }
      if(field==='minute')return run+' Start 4 at '+weeklyStart(hour,value)+'.'
      if(['weekdays','weekly_days','weekly_days_1','weekly_plan'].includes(field))
        return run+' '+repeatDays(field==='weekly_plan'?Math.floor(value/100):value)+'.'
      if(['interval','cycle_days','cycle_days_1','cycle_plan'].includes(field))
        return run+' Every '+(field==='cycle_plan'?Math.floor(value/100):value)+' days.'
      return run
    }
    // A composed receipt still describes one change. Reject aliases of an
    // existing direct route as well as attempts to change both settings.
    function composedChange({field,current,proposed,nextDay}){
      const cycle=field==='cycle_plan'
      valid((cycle||field==='weekly_plan')&&nextDay===cycle)
      const [from,to]=[current,proposed].map(n=>{
        const repeat=Math.floor(n/100),minutes=n%100
        valid(Number.isSafeInteger(n)&&minutes>=1&&minutes<=59&&
          (cycle?[3,4,6].includes(repeat):repeat>=1&&repeat<=127))
        return {repeat,minutes,label:repeatLabel(cycle,repeat,minutes)}
      })
      const duration=from.minutes!==to.minutes
      valid(duration?from.repeat===to.repeat&&from.repeat!==(cycle?3:127):
        from.repeat!==to.repeat&&![1,15].includes(from.minutes))
      return {cycle,from,to,kind:duration?'duration':'repeat'}
    }
    let renderEnrollment
    if(canChange){
      for(const [kind,method] of [['duration','programDuration'],['repeat','programRepeat'],['start','programStart']]){
        const box=$(kind+'-only'),check=$(kind+'-check'),help=$(kind+'-help')
        if(!hasSaveGuard()||typeof panel[method]!=='function'||!box||!check||!help)continue
        directPanels.set(kind,{box,check,help,project:panel[method],method,caption:check.textContent,advice:help.textContent})
        box.hidden=check.disabled=true
      }
      const task=learn['learn-task'],from=learn['learn-from'],to=learn['learn-to']
      const targetHour=learn['learn-hour'],button=learn['learn-action'],report=learn['learn-result']
      const effect=learn['learn-effect'],intro=learn['learn-intro']
      const lookup=learn['learn-list'],inventory=learn['learn-list-result']
      const captureIntro=intro.textContent,captureEffect=effect.textContent||''
      const describe=name=>(name.startsWith('weekly')?'Weekly · ':'Cyclic · ')+plans.get(name)[0]
      for(const select of [from,to]){
        select.add(new Option('Choose a plan',''))
        for(const id of plans.keys()){
          const option=new Option(describe(id),id)
          if(id===captureOnly&&select===to)option.disabled=option.hidden=true
          select.add(option)
        }
        select.value=''
      }
      const referenceOption=[...from.options].find(option=>option.value===captureOnly)
      targetHour.add(new Option('Choose an hour',''))
      for(let i=1;i<24;i++)targetHour.add(new Option(String(i).padStart(2,'0')+':00',String(i)))
      targetHour.value=''
      task.value='capture'
      // Direct receipt options live only for a single recovery direction.
      let interruptedDirect
      function route(a=from.value,b=to.value,operation=task.value){
        if(interruptedDirect){
          const {before,after,choice,labels}=interruptedDirect
          if(operation!=='recover'||a!==before||b!==after)return
          const expected=(select,id,text)=>{
            const option=select.options[plans.size+1]
            return select.options.length===plans.size+2&&option.value===id&&option.text===text&&
              option.label===text&&!option.disabled
          }
          if(expected(from,a,labels[0])&&expected(to,b,labels[1]))return choice
          return
        }
        if(!plans.has(a))return
        if(operation==='capture')return {name:a}
        if(operation!=='recover'||!plans.has(b)||a===b||a===captureOnly||b===captureOnly)return
        const [,first,left]=plans.get(a),[,second,right]=plans.get(b)
        const nextDay=[a,b].some(n=>n.startsWith('tomorrow-'))
        if(first==='one_minute_mode'||second==='one_minute_mode'){
          if(a!=='weekly-1'&&b!=='weekly-1')return
          return {field:'one_minute_mode',current:a==='weekly-1'?0:1,proposed:b==='weekly-1'?0:1,nextDay:false}
        }
        if(first===second)return {field:first,current:left,proposed:right,nextDay}
        if(first!=='base'&&second!=='base')return
        const other=first==='base'?b:a
        const [,kind,value]=plans.get(other)
        if(kind==='interval'&&other!=='tomorrow-3')return
        const field=kind==='interval'?'day_mode':kind
        const original={day_mode:0,weekdays:127,duration:15,minute:0}[field]
        const otherValue=field==='day_mode'?1:value
        return {field,current:a==='weekly'?original:otherValue,proposed:b==='weekly'?original:otherValue,nextDay}
      }
      function enrollmentBody(inspect=false,compare=false){
        const choice=inspect?{}:route(),zone=panel.programZone(),hour=Number(targetHour.value)
        if(!choice||!zone||!Number.isInteger(hour)||hour<1||hour>23||String(hour)!==targetHour.value)return
        const parts=new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
          hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})
        const now=Date.now()
        const {year,month,day,hour:h,minute:m,second:s}=Object.fromEntries(parts.formatToParts(now).map(v=>[v.type,v.value]))
        if((compare||!inspect&&task.value==='capture')&&((hour-h)*3600-m*60-s)*1000-now%1000<1800000)throw Error('window')
        const date=[year,month,day].join('-')
        if(!inspect&&interruptedDirect&&(interruptedDirect.zone!==zone||interruptedDirect.hour!==hour||
            interruptedDirect.date!==date||interruptedDirect.form!==form()||!hasSaveGuard()))return
        return {address:known.address,addressType:known.addressType,zone,hour,date,
          ...choice,...(calculatedField(choice.field)&&task.value==='recover'?
            {firstWeekly:interruptedDirect?.first==='weekly'}:{}),
          confirm:inspect?'catalog-program':task.value+'-program'}
      }
      const priorUnknown='The prior save is unconfirmed. Do not repeat Save. Keep the receipt. '
      const checkAgain=(choice=interruptedDirect?.choice)=>priorUnknown+(involvesCycle(choice)?cycleHelp(choice):
        'Check the garden time zone and start hour, then choose Find remembered plans again.')
      const tooClose='Try earlier in the day. Leave at least 30 minutes before the chosen hour in the garden’s time zone.'
      // Never carry a suggested pair into a new lookup, panel visit or form.
      let visit=0,suggested=false,filled
      function withdraw(target){
        leaveFirst()
        visit++
        retireRemember()
        inventory.textContent=report.textContent=''
        inventory.hidden=true
        if(interruptedDirect){
          interruptedDirect=undefined
          from.options.length=to.options.length=plans.size+1
          from.value=to.value=''
          from.disabled=to.disabled=reading
        }
        if(filled){
          if(target!==from&&from.value===filled.name)from.value=''
          if(target!==targetHour&&filled.autoHour&&targetHour.value===filled.hour)targetHour.value=''
          filled=undefined
          if(!targetHour.value)lookup.disabled=true
          button.disabled=true
        }
        if(!suggested)return
        suggested=false
        if(target!==from)from.value=''
        if(target!==to)to.value=''
        button.disabled=true
      }
      // A fast close and reopen can coalesce into one native toggle event.
      if(typeof MutationObserver==='function'){
        new MutationObserver(events=>{
          if(events.some(event=>event.oldValue!==null))withdraw()
        }).observe(learn.learn,{attributes:true,attributeFilter:['open'],attributeOldValue:true})
        new MutationObserver(()=>{captureEpoch++;retireRemember()})
          .observe(learn.learn,{attributes:true,attributeFilter:['hidden','inert','data-schedule-editor']})
      }else learn.learn.ontoggle=()=>{if(!learn.learn.open)withdraw()}
      renderEnrollment=event=>{
        const visible=changeHere(),recover=task.value==='recover'
        if(event||!visible)withdraw(event?.target)
        learn.learn.hidden=!visible
        if(!visible)learn.learn.open=false
        if(event||!visible||reading){
          clearFirst()
          report.textContent=inventory.textContent=''
          inventory.hidden=true
        }
        if(!visible)return
        referenceOption.disabled=referenceOption.hidden=recover
        if(recover&&from.value===captureOnly)from.value=''
        learn['learn-after'].hidden=!recover
        learn['learn-from-label'].textContent=recover?'Plan before this save':'Expected program'
        intro.textContent=interruptedDirect?
          'Lookup date '+interruptedDirect.date+(interruptedDirect.choice.field==='weekly_start_1'?
            ' · Original start '+weeklyStart(interruptedDirect.hour,interruptedDirect.choice.current):
            ' · Start '+String(interruptedDirect.hour).padStart(2,'0')+':00')+' · '+interruptedDirect.zone+'. '+
          'Wait nine minutes after the attempt ends. Use the original start hour and garden time zone to check the '+interruptedDirect.kind+' change shown below. '+
          'A check never repeats a save.':
          recover?'Wait nine minutes after the attempt ends. Select the plan from before this save and the requested plan, in that order. A check never repeats a save.':captureIntro
        const recovery=recover&&(interruptedDirect?.choice||route())
        if(involvesCycle(recovery))
          intro.textContent+=' '+cycleDeadline(recovery)+(calculatedField(recovery.field)?'':
            ' This includes cycles starting tomorrow. A later lookup does not extend this deadline.')
        effect.textContent=recover?'Garden checks the pending receipt against two new readings, then clears it only for a verified result.':captureEffect
        if(calculatedField(recovery?.field)){
          effect.textContent+=' Two matches to Weekly · 1 min per run can close this receipt.'
          if(interruptedDirect?.first==='weekly')
            effect.textContent+=' If you restored the first captured Weekly plan (15 min), two matches also close it. Older editors cannot read that outcome.'
        }
        if(!recover&&from.value===captureOnly)
          effect.textContent+=' This reference is for individual edits only. It cannot switch between remembered plans. Find alternatives uses a separate one-minute Weekly reference for the calculated switch. Earlier editors may be unable to reopen the saved list.'
        button.textContent=recover?'Verify without saving':'Read twice and remember'
        const zone=panel.programZone()||'Choose a time zone'
        learn['learn-zone'].textContent=zone+' · Change the zone under Programs & rain. Weekly uses only Start 4. Cyclic starts on the hour. Check the duration on each plan.'
        let ok=false
        try{ok=!!enrollmentBody()}catch(error){if(error.message==='window')report.textContent=tooClose}
        if(recover&&from.value&&to.value&&!route())report.textContent='Choose two plans that differ by one supported change.'
        for(const field of [task,from,to,targetHour])field.disabled=reading
        if(interruptedDirect)from.disabled=to.disabled=true
        if(!ok&&interruptedDirect&&!reading)report.textContent=checkAgain()
        button.disabled=reading||!ok||!!attempt
        lookup.disabled=true
        try{lookup.disabled=reading||!!attempt||!enrollmentBody(true)}catch{}
      }
      // A listing grants no permission to use a plan. The user may ask for a
      // separate verification only after seeing the recovered direction.
      function directReceipt(before,after,saved,hour){
        if(before==='st-0'||before==='st-5'){
          const current=Number(before[3]),proposed=5-current
          valid(after==='st-'+proposed&&directPanels.has('start')&&saved.includes('weekly-1'))
          const label=n=>'Weekly · Every day · Start 4 only · '+weeklyStart(hour,n)+' · 1 min'
          return {before,after,kind:'Weekly start',choice:{field:'weekly_start_1',current,proposed,nextDay:false},
            labels:[label(current),label(proposed)]}
        }
        // Delay zero still means Cyclic. Use only the lookup date for
        // verification, never turn an old delay into a new first date.
        if(before==='sd-0'||before==='sd-1'){
          const current=Number(before[3]),proposed=1-current
          valid(after==='sd-'+proposed&&saved.includes('weekly-1'))
          const label=n=>'Cyclic · Every 3 days · Delay at review '+(n?'1 day':'0 days')+' · 1 min'
          return {before,after,kind:'Cyclic delay',choice:{field:'short_delay',current,proposed,nextDay:true},
            labels:[label(current),label(proposed)]}
        }
        // A later capture of the Cyclic plan cannot change the original receipt.
        if(['sc-0','sc-1','sn-0','sn-1'].includes(before)){
          const nextDay=before.startsWith('sn-'),current=Number(before[3]),proposed=1-current
          valid(after===before.slice(0,3)+proposed&&saved.includes('weekly-1'))
          const field=nextDay?'short_next_cycle':'short_cycle'
          const labels=['Weekly · Every day · Start 4 only · 1 min',
            'Cyclic · Every 3 days · Original delay '+(nextDay?'1 day':'0 days')+' · 1 min']
          return {before,after,kind:'one-minute schedule',choice:{field,current,proposed,nextDay},
            labels:[labels[current],labels[proposed]]}
        }
        const parse=value=>typeof value==='string'&&/^(wm|ct|cn|wd|ws|cd|cs|wp|cp)-([1-9]\d{0,4})$/.exec(value)
        const a=parse(before),b=parse(after)
        valid(a&&b&&a[1]===b[1]&&before!==after)
        const [anchor,field]={
          wm:['weekly','weekly_minutes'],ct:['today-3','cycle_minutes'],cn:['tomorrow-3','cycle_minutes'],
          wd:['weekly','weekly_days'],ws:['weekly','weekly_days_1'],
          cd:['tomorrow-3','cycle_days'],cs:['tomorrow-3','cycle_days_1'],
          wp:['weekly','weekly_plan'],cp:['tomorrow-3','cycle_plan']
        }[a[1]]
        // Only the enrolled helper selects and verifies a reference. Keep the
        // canonical delay and duration labels even when only its short form exists.
        valid(saved.includes(anchor)||saved.includes(anchor==='weekly'?'weekly-1':anchor+'-short'))
        const values=[Number(a[2]),Number(b[2])],nextDay=anchor==='tomorrow-3'
        const choice={field,current:values[0],proposed:values[1],nextDay}
        if(field.endsWith('_plan')){
          const {kind,from,to}=composedChange(choice)
          valid(directPanels.has(kind))
          return {before,after,kind,choice,labels:[from.label,to.label]}
        }
        const duration=field.endsWith('_minutes'),kind=duration?'duration':'repeat'
        valid(directPanels.has(kind)&&values.every(n=>duration?n<=59:nextDay?[3,4,6].includes(n):n<=127))
        const minutes=field.endsWith('_1')?1:15
        const labels=values.map(n=>duration?describe(anchor).replace(/15 min$/,n+' min'):
          repeatLabel(nextDay,n,minutes))
        return {before,after,kind,choice,labels}
      }
      function catalog(value,hour){
        const result=programFields(value)
        const {saved,first}=rememberedPlans(result)
        const {before,after}=result
        const pending=before!=='-'||after!=='-'
        let direct
        if(pending){
          if(plans.has(before))valid(saved.includes(before)&&saved.includes(after)&&route(before,after,'recover'))
          else direct=directReceipt(before,after,saved,hour)
        }
        const label=pending?'Interrupted save\nFrom '+(direct?.labels[0]||describe(before))+
          '\nTo '+(direct?.labels[1]||describe(after))+
          '\n'+(calculatedField(direct?.choice.field)?switchDeadline:'Today and tomorrow refer to the original selections.')+
          ' Wait nine minutes after the attempt ends before verifying.':
          'No pending receipt. Read the stored program separately to check the timer.'
        const entry=name=>describe(name)+(name===first?' · First captured':'')
        const list=saved.length?'Remembered on this server\n'+saved.map(entry).join('\n'):
          'No enrollment found. If you expected one, check the server and keep your previous records.'
        return {before,after,pending,direct,saved,first,text:label+'\n\n'+list}
      }
      // Only a confirmed import can start this shortcut. A catalog can
      // filter drafts, never authorize a change or refresh the reading.
      const keys=['alternatives','alternative-find','alternative-fields','alternative-choice',
        'alternative-preview','alternative-note','alternative-limit','alternative-help','alternative-title','alternative-fill']
      const parts=keys.map($)
      if(hasSaveGuard()&&parts.every(Boolean)&&copyIds.every(id=>copy[id])&&typeof panel.copiedProgram==='function'){
        const [box,find,options,choice,preview,note,limit,help,title,fill]=parts
        const heading=title.textContent,description=help.textContent
        const backNodes=()=>[$('return'),$('return-detail'),$('return-preview')]
        const backControls=backNodes(),[backBox,backDetail,backPreview]=backControls
        const canReturn=backControls.every(Boolean)&&typeof panel.firstPlanReturn==='function'
        const backCaption=backPreview?.textContent
        const prompt=s=>s.source.comparison?'Choose a plan to compare its remembered settings.':
          'Choose a plan to check its details before previewing it.'
        const details=item=>(item.calculated==='short_delay'?delayExplanation:item.calculated?shortExplanation:'')+item.text
        let session
        function reset(){
          if(session)session.offer=session.returning=undefined
          if(canReturn){
            backBox.hidden=backPreview.disabled=backPreview.hidden=backDetail.hidden=true
            backDetail.textContent=''
          }
          fill.hidden=fill.disabled=true
          choice.options.length=0
          choice.value=''
          choice.disabled=preview.disabled=preview.hidden=options.hidden=true
          note.textContent=''
        }
        function clear(){
          clearTimeout(session?.alarm)
          session=undefined
          box.hidden=find.disabled=true
          limit.hidden=true
          limit.textContent=''
          title.textContent=heading
          help.textContent=description
          reset()
        }
        function current(s,selecting=false){
          if(!s||s!==session)return false
          try{
            const entries=[...s.items]
            if(s.basis===basis&&s.visit===rainVisit&&!attempt&&changeHere()&&copyReady()&&
                (!s.returning||returnVisible(s))&&
                (!s.source.comparison||(!basis&&preview.disabled&&!limit.hidden&&limit.textContent===s.notice&&
                  Math.abs(Date.now()-s.started-(performance.now()-s.tick))<=2000))&&
                s.form===form()&&draftAction.value==='keep'&&chosenDraft==='keep'&&
                !document.hidden&&ui.stored.open&&!ui.stored.hidden&&!ui['stored-card'].hidden&&
                copy.programs.open&&!copy.programs.hidden&&!box.hidden&&!find.hidden&&
                keys.every((key,i)=>$(key)===parts[i]&&parts[i].isConnected!==false)&&
                !box.closest?.('[hidden],[inert]')&&!note.hidden&&note.isConnected!==false&&
                choice.options.length===entries.length&&
                entries.every(([id,item],i)=>{
                  const option=choice.options[i]
                  return option.value===id&&option.text===item.label&&option.label===item.label&&!option.disabled
                })&&(!s.selected||note.textContent===details(s.items.get(s.selected)))&&
                (selecting||s.selected===choice.value)&&s.lifetime.check()>0&&s.source.current())return true
          }catch{}
          clear()
          return false
        }
        function offer(result){
          clear()
          if(filled)withdraw()
          if(!basis||basis.result!==result||basis.visit!==rainVisit||attempt)return
          let source,back
          if(canReturn&&basis.copied)try{back=panel.firstPlanReturn(result,basis.started)}catch{}
          try{source=panel.copiedProgram(result,basis.started)}catch{if(!back)return}
          const matches=[],targets=new Map()
          if(source)for(const [id,[,kind,value]] of plans){
            try{
              const item=source.project(kind,value)
              if(item.match)matches.push(id)
              else targets.set(id,item)
            }catch{ /* Not a one-field change or not a certain local time. */ }
          }
          if(source&&(matches.length!==1||(!targets.size&&matches[0]!==captureOnly)))return
          if(!source)source=back
          const {visit,lifetime,started,tick}=basis
          if(source.comparison){
            // Discard the review basis. Only the original expiry and
            // the comparison data survive, even if a button is restored.
            endChange()
            native.check.disabled=true
            const hour=String(source.hour).padStart(2,'0')+':00'
            title.textContent='Compare remembered plans'
            help.textContent='Selecting a plan leaves the draft and timer unchanged. Cyclic delays do not include a first date.'
            limit.textContent='Comparison only. Reading date '+source.date+' · '+source.zone+
              '. The cutoff for today’s '+hour+' hour has passed. Read the timer again on a new day at least 33 minutes before '+hour+'.'
            limit.hidden=false
          }
          const s=session={basis,visit,lifetime,started,tick,source,notice:limit.textContent,form:form(),
            from:matches[0],targets,back,items:new Map(),selected:''}
          box.hidden=find.disabled=false
          function watch(){if(current(s))s.alarm=setTimeout(watch,1000)}
          watch()
        }
        // A confirmed copy identifies the displayed preset, never the full
        // record. Fill empty selectors only. Capture still needs its own click.
        function canFill(s){
          if(!s.from)return false
          const h=String(s.source.hour)
          const option=(field,value,text)=>{
            const item=[...field.options].find(o=>o.value===value)
            return item&&item.text===text&&item.label===text&&!item.disabled
          }
          return !s.source.comparison&&!filled&&!suggested&&!learn.learn.hidden&&
            task.value==='capture'&&!from.value&&!to.value&&(!targetHour.value||targetHour.value===h)&&
            option(from,s.from,describe(s.from))&&option(targetHour,h,h.padStart(2,'0')+':00')
        }
        fill.onclick=event=>{
          const s=session
          if(event?.isTrusted!==true||reading||fill.hidden||fill.disabled||!current(s)||
              !s.offer||s.offer!==note.textContent||!canFill(s))return
          endChange()
          native.check.disabled=true
          withdraw()
          filled={name:s.from,hour:String(s.source.hour),autoHour:!targetHour.value,current:s.source.current}
          from.value=filled.name
          targetHour.value=filled.hour
          if(!learn.learn.open)learn.learn.open=true
          render()
          report.textContent='Check the expected program, hour and time zone. Choose Read twice and remember to check the timer. Nothing has been saved.'
          from.focus?.()
        }
        // Reuse the planner's exact one-minute shape checks in both directions.
        // The calculated switch never adds an entry to the remembered list.
        function calculatedSwitch(s,saved,nextDay){
          if(!s.basis?.copied||s.source.comparison||!saved.includes('weekly-1'))return
          // Today's captured pair keeps its original route. A remembered
          // delayed cycle is never a named switch or a substitute for Weekly.
          if(!nextDay&&saved.includes('today-3-short'))return
          const names=['weekly-1',nextDay?captureOnly:'today-3-short']
          const current=names.indexOf(s.from),proposed=1-current
          if(current<0)return
          const item=s.targets.get(names[proposed]),{date,hour,zone}=s.source
          const field=nextDay?'short_next_cycle':'one_minute_mode'
          if(!item?.encoded||!sameProgram({field,current,proposed,nextDay,date,hour,zone},item.request))return
          return {...item,calculated:nextDay?'short_next_cycle':'short_cycle',label:'Calculated · '+item.label}
        }
        function calculatedDelay(s,saved){
          if(!s.basis?.copied||s.source.comparison||!saved.includes('weekly-1'))return
          const names=['today-3-short',captureOnly]
          const current=names.indexOf(s.from)
          if(current<0)return
          const proposed=1-current,field='short_delay'
          const item=s.targets.get(names[proposed]),{date,hour,zone}=s.source
          if(!item?.encoded||typeof item.nextChange!=='function'||
              !sameProgram({field,current,proposed,nextDay:true,date,hour,zone},item.request))return
          return {...item,calculated:field,label:'Calculated · '+item.label}
        }
        // The first capture is a destination for a draft only. The companion
        // still has to verify the complete reference, live plan and receipt.
        function offerReturn(s,result){
          if(!s.back||s.source.comparison||!result.saved.includes(result.first))return
          const item=s.back.project(captureProjection({name:result.first,hour:s.source.hour}))
          if(!item||!directPanels.has(item.kind))return
          const {field,nextDay}=item.request
          const cycle=involvesCycle(item.request)
          const anchor=cycle?(nextDay?'tomorrow-3':'today-3'):'weekly'
          const short=cycle?anchor+'-short':'weekly-1'
          if(!result.saved.includes(short)&&(field==='weekly_start_1'||!result.saved.includes(anchor)))return
          const detail='On the timer · '+item.before+'\nFirst saved · '+item.after+
            (cycle?'\nThe first date is an estimate. Saving can restart the cycle.':'')+
            '\nPreview changes only the draft. Your timer stays unchanged.'
          s.returning={item,detail}
          backDetail.textContent=detail
          backBox.hidden=backDetail.hidden=backPreview.hidden=backPreview.disabled=false
        }
        function returnVisible(s){
          const back=s.returning
          return back&&back.item.current()&&backControls.every((el,i)=>el&&el===backNodes()[i]&&
            shown(el)&&el.isConnected!==false)&&backPreview.textContent===backCaption&&
            backDetail.textContent===back.detail&&!backPreview.disabled
        }
        if(canReturn)backPreview.onclick=async event=>{
          const s=session
          if(event?.isTrusted!==true||reading||!current(s)||!returnVisible(s))return
          const {item}=s.returning
          reading=true
          render()
          try{
            if(!await sameModal(hostDeadline())||!current(s)||!returnVisible(s))return
            clear()
            const pair=item.preview()
            if(!pair.current()||!sameProgram(item.request,pair.request)||
                pair.before!==item.before||pair.after!==item.after)throw expired
            // Never interpret another draft or another button as this return.
            const visit=programVisit
            basis.firstReturn={kind:item.kind,pair:{...pair,current:()=>basis===s.basis&&
              s.visit===rainVisit&&visit===programVisit&&s.form===form()&&pair.current()}}
            for(const [kind,entry] of directPanels)entry.check.disabled=kind!==item.kind||entry.box.hidden
            native.note.textContent=''
            draftInfo.textContent='First saved plan in preview. Your saved draft and timer are unchanged.'
            copy['copy-result'].textContent='First saved plan in preview. '+pair.after+'. '+(writeAccess()?
              'To review, open Change the timer program and choose Check '+item.kind+' only. ':
              'Schedule editing is off. ')+'No save requested.'
            copy['copy-result'].focus?.()
          }catch{
            endChange(stale)
            copy['copy-result'].textContent='Check the preview and read the timer again. No save requested.'
          }finally{
            if(session===s)clear()
            reading=false
            if(mounted())render()
          }
        }

        function show(s,result){
          if(!result)return note.textContent='Plans unavailable. Check the saved link and remembered plans.'
          if(result.pending)return note.textContent=calculatedField(result.direct?.choice.field)?
            'A switch is pending. Choose Find remembered plans to load the receipt. '+cycleHelp(result.direct.choice):
            'A save is pending. Use Verify an interrupted save before another change.'
          const saved=result.saved.includes(s.from)
          // Prefer the existing named route if both endpoints are captured.
          if(!saved||!s.targets.has(result.first)||!route(s.from,result.first,'recover'))offerReturn(s,result)
          if(!s.from){
            if(!s.returning)note.textContent='No single change can preview the first plan here. Check the remembered plans and the current settings.'
            return
          }
          const calculated=[false,true].map(delay=>calculatedSwitch(s,result.saved,delay)).filter(Boolean)
          const delay=calculatedDelay(s,result.saved)
          if(delay)calculated.push(delay)
          if(!saved&&!calculated.length){
            if(!canFill(s)){
              if(!s.returning)note.textContent='Remember the current plan on this server first.'
              return
            }
            s.offer='This server has no copy of the displayed plan. Use this reading to fill the expected program and start hour, then check both before remembering it.'
            note.textContent=s.offer
            fill.hidden=fill.disabled=false
            return
          }
          const items=new Map([['',{label:'Choose a plan'}]])
          if(saved)for(const id of result.saved){
            const item=s.targets.get(id),path=route(s.from,id,'recover')
            if(item&&path&&Object.keys(path).every(k=>Object.is(path[k],item.request[k])))items.set(id,item)
          }
          for(const item of calculated){
            const prefix=item.calculated==='short_delay'?'short-delay-':item.request.nextDay?'short-next-cycle-':'short-cycle-'
            items.set(prefix+item.request.proposed,item)
          }
          if(items.size===1){
            if(!s.returning)note.textContent='No compatible alternative is remembered for this reading.'
            return
          }
          if(new Set([...items.values()].map(entry=>entry.label)).size!==items.size)
            return note.textContent='The choices could not be distinguished. Check the remembered plans.'
          s.items=items
          for(const [id,item] of items)choice.add(new Option(item.label,id))
          choice.value=''
          options.hidden=preview.hidden=choice.disabled=false
          note.textContent=prompt(s)
        }
        find.onclick=async event=>{
          const s=session
          if(event?.isTrusted!==true||reading||find.disabled||!current(s))return
          reset()
          s.selected=''
          s.items.clear()
          const {zone,date,hour}=s.source
          const payload={address:known.address,addressType:known.addressType,zone,date,hour,confirm:'catalog-program'}
          const ask=hostDeadline(15000)
          find.disabled=reading=true
          note.textContent='Checking remembered plans on this server…'
          render()
          let result
          try{
            if(!await sameModal(ask)||!current(s))return
            const reply=await ask(()=>requestChange.call(host,'/catalog-program',payload))
            if(!current(s)||!await sameModal(ask)||!current(s))return
            result=catalog(reply,payload.hour)
          }catch{ /* A failed lookup cannot keep or restore an earlier choice. */ }
          finally{
            reading=false
            if(mounted())render()
            if(current(s)){
              find.disabled=false
              show(s,result)
            }
          }
        }
        choice.onchange=event=>{
          const s=session
          if(event?.isTrusted!==true||event.target!==choice||reading||choice.disabled||choice.hidden||options.hidden)return clear()
          if(!current(s,true))return
          if(!s.items.has(choice.value))return clear()
          s.selected=choice.value
          preview.disabled=s.source.comparison||!s.selected
          note.textContent=s.selected?details(s.items.get(s.selected)):prompt(s)
        }
        preview.onclick=async event=>{
          const s=session
          if(event?.isTrusted!==true||reading||!current(s)||s.source.comparison||preview.disabled||!s.selected||options.hidden||
              choice.disabled||preview.hidden||choice.hidden)return
          const item=s.items.get(s.selected)
          reading=find.disabled=preview.disabled=choice.disabled=true
          render()
          try{
            if(!await sameModal(hostDeadline())||!current(s)||options.hidden||preview.hidden||choice.hidden)return
            clear()
            panel.load(item.encoded)
            for(const entry of directPanels.values())entry.check.disabled=true
            const pair=['short_next_cycle','short_delay'].includes(item.calculated)?item.nextChange():
              panel.programChange(basis.result,basis.started)
            if(!pair.current()||pair.after!==item.text||panel.encode()!==item.encoded)throw expired
            if(item.calculated){
              if(!sameProgram(item.request,pair.request))throw expired
              // Only the selected projection can use this route. Retain the
              // planner's revision, original visit and full draft checks.
              const visit=programVisit
              basis.shortCycle={...pair,request:{...pair.request,field:item.calculated},
                current:()=>basis===s.basis&&s.visit===rainVisit&&visit===programVisit&&s.form===form()&&pair.current()}
            }
            native.note.textContent=''
            draftInfo.textContent='Alternative preview only. Your saved draft and timer are unchanged.'
            copy['copy-result'].textContent='Preview loaded. '+item.text+'. '+(writeAccess()?
              'Open Change the timer program and choose Check change on timer to review. ':
              'Schedule editing is off. ')+'No save requested.'
            copy['copy-result'].focus?.()
          }catch{
            endChange(stale)
            copy['copy-result'].textContent='Check the preview and read the timer again. No save requested.'
          }finally{
            if(session===s)clear()
            reading=false
            if(mounted())render()
          }
        }
        if(typeof MutationObserver==='function'){
          new MutationObserver(events=>{
            if(events.some(e=>e.attributeName!=='open'||e.oldValue!==null))clear()
          }).observe(copy.programs,{attributes:true,attributeFilter:['open','hidden','inert'],attributeOldValue:true})
        }
        copy.programs.addEventListener?.('toggle',()=>{if(!copy.programs.open)clear()})
        const wake=()=>current(session)
        document.addEventListener?.('resume',wake)
        document.defaultView?.addEventListener?.('focus',wake)
        document.defaultView?.addEventListener?.('pageshow',wake)
        clear()
        alternatives={choice,clear,offer}
      }
      // The first plan is the seed of this server's catalog, never the
      // selected draft or an assertion about a previously installed timer.
      const check=learn['first-check'],hint=learn['first-help'],outcome=learn['first-report']
      const caption='Check first saved plan'
      const lookupStamp=()=>JSON.stringify([form(),task.value,from.value,to.value,targetHour.value,enrollmentBody(true)])
      let offerFirst,firstAlarm
      function clearFirst(){
        clearTimeout(firstAlarm)
        offerFirst=undefined
        check.disabled=check.hidden=hint.hidden=outcome.hidden=true
        hint.textContent=outcome.textContent=''
        outcome.classList.toggle('gg-compare-match',false)
        outcome.classList.toggle('gg-compare-review',false)
      }
      function leaveFirst(){
        firstVisit++
        clearFirst()
      }
      let firstVisit=0
      clearFirst()
      document.addEventListener?.('visibilitychange',()=>{if(document.hidden)leaveFirst()})
      document.defaultView?.addEventListener?.('pagehide',leaveFirst)
      function showFirst(result,stamp,payload){
        if(!result?.saved.length||result.pending||!result.saved.includes(result.first))return
        try{if(!enrollmentBody(true,true))return}catch{
          hint.textContent='To compare the first saved plan, allow at least 30 minutes before the selected hour today.'
          hint.hidden=false
          return
        }
        const name=result.first,plan=describe(name).replace(' · five past','').replace(' · today · ',' · original delay 0 days · ')
          .replace(' · tomorrow · ',' · original delay 1 day · ')
        const target=plan+' · '+String(payload.hour).padStart(2,'0')+':'+(name==='weekly-05'?'05':'00')+' · '+payload.zone
        const text='Compare with the first plan remembered here. '+target+
          '. Close Galcon BT and wait for the timer to be idle. Two Bluetooth checks can take up to two minutes. This leaves the timer unchanged.'
        const lifetime=hostDeadline(120000)
        const page=firstVisit,opened=visit
        const current=()=>page===firstVisit&&opened===visit&&changeHere()&&learn.learn.open&&shown(learn.learn)&&
          !document.hidden&&!attempt&&lookupStamp()===stamp
        offerFirst={name,target,current,text,lifetime,listing:result.text}
        hint.textContent=text
        check.disabled=check.hidden=hint.hidden=false
        firstAlarm=setTimeout(clearFirst,lifetime.check())
      }
      check.onclick=async event=>{
        if(event?.isTrusted!==true||reading||check.disabled||!offerFirst)return
        const {name,target,current,text,lifetime,listing}=offerFirst
        let body
        try{
          if(!current()||!shown(check)||check.textContent!==caption||!shown(hint)||
              hint.textContent!==text||!shown(inventory)||
              inventory.textContent!==listing||!lifetime.check())return clearFirst()
          body={...enrollmentBody(true,true),name,confirm:'check-first-plan'}
        }catch{return clearFirst()}
        clearFirst()
        endChange()
        clearStored()
        clearSnapshot()
        panel.cancelWeather?.()
        panel.retireTimerReview()
        const ask=hostDeadline(110000)
        reading=true
        render()
        outcome.hidden=false
        outcome.textContent='Checking the complete program over two Bluetooth connections…'
        let match=false
        let message='Comparison incomplete\nKeep the existing records. Check the link, hour and time zone.'
        try{
          if(!current()||!await sameModal(ask)||!current())throw expired
          // Host settings may take time to load. Recheck the offer and
          // calendar before sending, then time only the actual comparison.
          if(check.textContent!==caption||!lifetime.check()||!enrollmentBody(true,true))throw expired
          const tick=performance.now(),wall=Date.now()
          const result=programFields(await ask(()=>requestChange.call(host,'/check-first-plan',body)))
          const elapsed=performance.now()-tick
          if(['first-match','weekly-short','different'].includes(result?.state)&&
              !(elapsed>=9500&&elapsed<=105000&&Math.abs(Date.now()-wall-elapsed)<=2000))throw expired
          if(!current()||!await sameModal(ask)||!current()||!enrollmentBody(true,true))throw expired
          if(Object.keys(result??{}).join('|')==='state'){
            if(result.state==='first-match'){
              match=true
              message='First plan confirmed\nBoth readings match all 20 bytes. '+target+
                '. This check cannot confirm the next run or water flow.'
            }
            else if(result.state==='weekly-short'&&name==='weekly')
              message='Duration still differs\nBoth readings show Weekly at 1 minute per run. The first saved plan used 15 minutes. Only the duration differs. Review duration separately to restore it.'
            else if(result.state==='different')
              message='Different program\nBoth readings agree. The stored program differs from the first plan saved here. Choose Read stored program to see the current settings.'
            else if(result.state==='pending')
              message='Save pending\nKeep the receipt. Choose Find remembered plans to review it. Do not repeat Save.'
          }
        }catch{ /* Keep the incomplete result. A lost answer never certifies a return. */ }
        finally{
          reading=false
          clearFirst()
          if(mounted()){
            render()
            let visible=false
            try{visible=current()}catch{}
            if(visible){
              outcome.classList.toggle(match?'gg-compare-match':'gg-compare-review',true)
              outcome.textContent=message+' No save requested.'
              outcome.hidden=false
              outcome.focus?.()
              firstAlarm=setTimeout(clearFirst,120000)
            }
          }
        }
      }
      lookup.onclick=async event=>{
        if(event?.isTrusted!==true||lookup.disabled||reading||attempt||!changeHere()||
           document.hidden||learn.learn.hidden||!learn.learn.open||lookup.hidden)return
        let payload
        try{payload=enrollmentBody(true)}catch{return}
        if(!payload)return
        const stamp=lookupStamp
        withdraw(targetHour)
        const first=stamp(),opened=visit,page=firstVisit
        const same=()=>page===firstVisit&&opened===visit&&changeHere()&&!document.hidden&&learn.learn.open&&!learn.learn.hidden&&!lookup.hidden&&stamp()===first
        const ask=hostDeadline(15000)
        endChange()
        clearStored()
        clearSnapshot()
        panel.cancelWeather?.()
        panel.retireTimerReview()
        reading=true
        render()
        inventory.hidden=false
        inventory.textContent='Checking remembered plans on this server…'
        let result
        try{
          if(!await sameModal(ask)||!same())throw expired
          const reply=await ask(()=>requestChange.call(host,'/catalog-program',payload))
          if(!same()||!await sameModal(ask)||!same())throw expired
          result=catalog(reply,payload.hour)
        }catch{ /* Never suggest a direction from an incomplete answer. */ }
        finally{
          reading=false
          if(mounted()){
            let current=false
            try{current=same()}catch{}
            render()
            try{current=current&&same()}catch{current=false}
            if(!current){
              inventory.textContent=''
              inventory.hidden=true
            }else{
              if(result?.pending){
                report.textContent=''
                suggested=true
                task.value='recover'
                if(result.direct){
                  const {zone,hour,date}=payload
                  interruptedDirect={...result.direct,zone,hour,date,form:form(),first:result.first}
                  from.add(new Option(result.direct.labels[0],result.before))
                  to.add(new Option(result.direct.labels[1],result.after))
                }
                from.value=result.before
                to.value=result.after
                render()
              }
              inventory.hidden=false
              inventory.textContent=result?.text||'Could not verify the saved records. Check the server, hour and time zone. Keep the existing receipt. If your first capture failed before any save, check which listed plan is on the timer.'
              showFirst(result,first,payload)
              inventory.focus?.()
            }
          }
        }
      }
      const messages={
        captured:'Program remembered on this server. The timer is unchanged.',
        pending:'A save is still pending. Use Verify an interrupted save before another change.',
        wait:'Too soon to verify. Wait nine minutes after the original attempt ends.',
        original:'Two new readings match the plan from before this save. The receipt is closed.',
        proposed:'Two new readings match the requested plan. The receipt is closed.',
        clear:'No pending receipt. Read the stored program separately to check the timer.'
      }
      // Keep the offer bound to the chosen plan and hour, including what the
      // selectors display. A restored field need not deliver a change event.
      let captureEpoch=0
      const copyPrompt=' Choose Review as draft under Program on the timer to preview a copy.'
      function selected(select,value,text){
        const options=[...select.options].filter(item=>item.value===value)
        const [item]=options
        return select.value===value&&options.length===1&&!item.hidden&&!item.disabled&&
          item.text===text&&item.label===text
      }
      function captureWindow(payload,same){
        const {name,zone,hour}=payload,started=Date.now(),tick=performance.now()
        // Include the inactive preview, disabled starts and rain controls.
        // Encoding just the active draft misses a silent browser restoration.
        const lifetime=hostDeadline(programLifetimeMs),page=rainVisit,visit=programVisit,sameDraft=panel.rainReview?.(true)
        if(!sameDraft)return null
        const epoch=captureEpoch,zoneText=learn['learn-zone'].textContent
        let wall=started,elapsed=tick
        const current=()=>{
          const now=Date.now(),next=performance.now()
          if(now<wall||next<elapsed||Math.abs(now-started-(next-tick))>2000||
             Math.max(now-started,next-tick)>=programLifetimeMs)return false
          wall=now
          elapsed=next
          return epoch===captureEpoch&&page===rainVisit&&visit===programVisit&&same()&&copyReady()&&
            [learn.learn,task,targetHour,from,button,learn['learn-zone']].every(shown)&&
            (reading||![task,targetHour,from,button].some(field=>field.disabled))&&
            button.textContent==='Read twice and remember'&&learn['learn-zone'].textContent===zoneText&&
            (!task.selectedOptions||selected(task,'capture','Remember an existing plan'))&&
            selected(from,name,describe(name))&&selected(targetHour,String(hour),String(hour).padStart(2,'0')+':00')&&
            lifetime.check()>0&&sameDraft()
        }
        return {current,present({program,copyId}){
          if(!current()||!shown(ui.stored))return false
          // A remembered program is a source for Copy only. It cannot clear
          // a rain warning, start a change review or count as fresh weather.
          const summary=panel.observeStored(program,started,undefined,true)
          if(!summary.current?.()||!current())return false
          if(!ui.stored.open)ui.stored.open=true
          storedCard(summary)
          const details=['stored-kind','stored-repeat','stored-days','stored-slot','stored-time','stored-length']
          if(program.pattern==='cyclic')details.push('stored-delay')
          const labels=details.map(id=>ui[id].textContent)
          const visible=()=>current()&&details.every((id,i)=>shown(ui[id])&&ui[id].textContent===labels[i])
          const dismiss=()=>{
            if(report.textContent===messages.captured+copyPrompt)report.textContent=messages.captured
          }
          const copied=()=>offerChange(program,started,lifetime,zone,page,tick)
          return offerCopy(summary,program,visit,lifetime,{current:visible,copyId,copied,dismiss})
        }}
      }
      button.onclick=async event=>{
        if(event?.isTrusted!==true||button.disabled||reading||attempt||!changeHere()||
           document.hidden||learn.learn.hidden||!learn.learn.open||button.hidden)return
        if(filled&&(!filled.current()||task.value!=='capture'||from.value!==filled.name||targetHour.value!==filled.hour)){
          withdraw()
          render()
          report.textContent='The reading or form changed. Read the timer again before using it.'
          return
        }
        let payload
        try{payload=enrollmentBody()}catch(error){if(error.message==='window')report.textContent=tooClose}
        if(!payload){
          if(interruptedDirect){
            button.disabled=true
            report.textContent=checkAgain()
            report.focus?.()
          }
          return
        }
        const action=task.value,stamp=form(),originalBody=JSON.stringify(payload),opened=visit
        const same=()=>opened===visit&&changeHere()&&!document.hidden&&learn.learn.open&&!learn.learn.hidden&&stamp===form()&&
          JSON.stringify(enrollmentBody())===originalBody
        const ask=hostDeadline(110000)
        endChange()
        clearStored()
        clearSnapshot()
        panel.cancelWeather?.()
        panel.retireTimerReview()
        // A plan auto-filled from an earlier copy is withdrawn after this
        // action. That path intentionally keeps the single-purpose request.
        const windowForCopy=action==='capture'&&!filled&&copyReady()?captureWindow(payload,same):null
        let offer
        reading=true
        render()
        report.textContent='Checking the saved link and the timer. Keep this window open.'
        const cycleRecovery=action==='recover'&&involvesCycle(payload)
        let resolved=false
        let message=action==='recover'?checkAgain(payload):'Check incomplete. Verify your selections and the saved link.'
        try{
          if(!await sameModal(ask)||!same())throw expired
          if(windowForCopy&&!windowForCopy.current())throw expired
          const body=windowForCopy?{...payload,offerDraft:true}:{...payload}
          const result=programFields(await ask(()=>requestChange.call(host,'/'+payload.confirm,body)))
          const program=programFields(result?.program)
          if(!same()||!await sameModal(ask)||!same())throw expired
          const stateOnly=Object.keys(result??{}).join('|')==='state'
          const short=stateOnly&&cycleRecovery&&calculatedField(payload.field)
          if(stateOnly&&action==='capture'&&result.state==='capture-busy'){
            message='Garden could not reserve Bluetooth. Wait for other timer checks to finish. No program was saved.'
          }else if(stateOnly&&action==='capture'&&['capture-link','capture-relink'].includes(result.state)){
            const stage=result.state==='capture-link'?'Garden could not connect over Bluetooth for the first reading.':
              'Garden read the plan once, but could not reconnect for the second reading.'
            message=stage+' No program was saved. Disconnect Galcon BT and check that the Homebridge server is in range of the timer.'
          }else if(short&&result.state==='cycle-pending'){
            message='Two readings match Cyclic · 1 min every 3 days. The first day is unknown. The receipt stays open. Do not repeat Save. Check the next irrigation in Galcon BT.'
          }else if(short&&payload.field==='short_delay'&&result.state==='weekly-short'){
            resolved=true
            message='Two readings match the remembered Weekly plan · 1 min per run. The receipt is closed. Restoring a longer duration requires a separate change. This check did not change the timer or confirm the interrupted save.'
          }else if(short&&result.state==='restored'&&payload.firstWeekly===true&&interruptedDirect?.first==='weekly'){
            resolved=true
            message='Two readings match the first captured Weekly plan · 15 min per run. The receipt is closed. This check did not change the timer or confirm the interrupted save. Keep this editor and its history.'
          }else if(stateOnly&&
            (action==='capture'?['pending','captured']:['original','proposed','clear','pending','wait']).includes(result.state)){
            resolved=['original','proposed','clear'].includes(result.state)
            message=messages[result.state]+verifiedReceipt(payload,result.state)+
              (cycleRecovery&&['wait','pending'].includes(result.state)?' '+cycleHelp(payload):'')
          }else if(windowForCopy&&result?.state==='captured'&&Object.keys(result).length===3&&
              validReview(result.copyId)&&sameProgram(captureProjection(payload),program)){
            offer={program,copyId:result.copyId}
            message=messages.captured
          }
          else if(action==='capture')message='Garden could not verify this plan. Check the timer connection, hour, time zone and selected plan. Leave at least 30 minutes before the hour and avoid a clock change in the next week. Choose a listed plan already on the timer.'
        }catch{message=cycleRecovery?checkAgain(payload):'Result unavailable. Reopen Plugin Config to check the timer or receipt. No save was requested.'}
        finally{
          reading=false
          if(mounted()){
            render()
            let current=false
            try{current=same()}catch{}
            if(filled||(suggested&&current&&resolved))withdraw()
            let ready=false
            if(offer&&current){
              try{ready=windowForCopy.present(offer)}catch{retireRemember()}
              message+=ready?copyPrompt:' For a draft copy, use Read stored program.'
            }
            report.textContent=current?message:cycleRecovery?'The page changed. '+checkAgain(payload):
              'The page changed. Read the timer again before continuing.'
            if(ready)copy['review-copy'].focus?.()
            else if(current)report.focus?.()
          }
        }
      }
    }
    if(canChange&&savedGrant){
      const title=native.title.textContent,label=native.save.textContent
      function impact(request){
        const {field,current,proposed}=request
        if(field==='weekly_plan'||field==='cycle_plan'){
          const {cycle,from,to,kind}=composedChange(request)
          const label=n=>cycle?'every '+n+' days':repeatDays(n)
          const effect=kind==='duration'?
            'Each run changes from '+from.minutes+' min to '+to.minutes+' min. Repeat stays '+label(to.repeat)+'. ':
            (cycle?'The interval changes':'Weekly days change')+' from '+label(from.repeat)+' to '+label(to.repeat)+
              '. Duration stays '+to.minutes+' min. '
          const caution=cycle?'The first day assumes tomorrow. Saving may reset the cycle. Verify an interrupted save on the same garden day. ':
            kind==='repeat'?'The next planned date may change. ':''
          return 'Experimental '+kind+' change. '+effect+caution+'Check the next irrigation in Galcon BT. '+notice
        }
        if(field==='weekly_start_1')
          return 'Start 4 moves five minutes '+(proposed?'later':'earlier')+' every day. Each run stays at one minute. '+
            'Earlier editors cannot reopen this change history. Verify the next irrigation in Galcon BT. '+notice
        if(field==='weekly_days'||field==='weekly_days_1')
          return 'Experimental repeat change. Weekly days change from '+repeatDays(current)+' to '+repeatDays(proposed)+
            '. The next planned date may change. Verify the next irrigation in Galcon BT. '+notice
        if(field==='cycle_days'||field==='cycle_days_1')
          return 'Experimental repeat change. The interval changes from every '+current+' days to every '+proposed+
            ' days. The first day assumes tomorrow. Saving may reset the cycle. Check the next irrigation in Galcon BT. Verify an interrupted save on the same garden day. '+notice
        if(field==='weekly_minutes'||field==='cycle_minutes')
          return 'Experimental duration change. Each run changes from '+current+' min to '+proposed+' min '+
            (field==='weekly_minutes'?'every day. ':'every 3 days. Saving may reset the first run of the cycle. Verify an interrupted save on the same garden day. ')+notice
        if(field==='duration'&&current===1)
          return 'Each daily run increases from 1 minute to '+proposed+' minutes. '+notice
        if(field==='duration'&&proposed===1)
          return 'Each daily run decreases from '+current+' minutes to 1 minute. '+notice
        if(field==='short_delay')
          return delayExplanation+(proposed===1?
            'This can postpone the first run until tomorrow. ':
            'This can bring the first run forward to today. ')+
            'The cycle stays at 1 minute every 3 days. Saving may restart the cycle. Check the next irrigation in Galcon BT. '+
            'Earlier editors cannot reopen this change history. '+cycleDeadline(request)+' '+notice
        if(field==='short_next_cycle')
          return shortExplanation+(proposed===1?
            'This replaces today’s Weekly start. The new cycle is 1 minute every 3 days with a delay of 1 day. Check the first date. ':
            'Returning to Weekly can bring the next run forward to today. The new weekly plan is 1 minute every day using only Start 4. ')+
            'Earlier editors cannot reopen this change history. '+cycleDeadline(request)+' '+notice
        if(field==='one_minute_mode'||field==='short_cycle')
          return (field==='short_cycle'?shortExplanation:'')+
            (proposed===1?'The new cycle is 1 minute every 3 days with a delay of 0 days. ':
            'The new weekly plan is 1 minute every day using only Start 4. ')+cycleDeadline(request)+' '+notice
        return involvesCycle(request)?cycleDeadline(request)+' '+notice:notice
      }
      const visible=el=>!el.hidden&&!el.inert&&el.isConnected!==false&&!el.closest?.('[hidden],[inert]')
      function directHere(kind){
        const entry=directPanels.get(kind)
        return entry&&basis?.copied&&hasSaveGuard()&&changeHere()&&panel[entry.method]===entry.project&&
          $(kind+'-only')===entry.box&&$(kind+'-check')===entry.check&&$(kind+'-help')===entry.help&&
          entry.check.textContent===entry.caption&&entry.help.textContent===entry.advice&&
          [entry.box,entry.check,entry.help].every(visible)
      }
      const displayed=run=>!run.save||(
        [native.review,native.title,native.before,native.after,native.zone,native.alert,native.agree,native.save].every(visible)&&
        native.alert.textContent===impact(run.pair.request)&&native.title.textContent===title&&native.save.textContent===label&&
        native.zone.textContent===run.save.date+' · '+run.save.zone&&
        native.before.textContent===run.pair.before&&native.after.textContent===run.pair.after)
      // Closing the review during the last host check permanently withdraws assent.
      // Once sent, reconcile the original request even if the page is hidden.
      const close=()=>{
        if(!attempt||attempt.dispatched)return
        attempt.withdrawn=true
        if(!attempt.saving)endChange('Review cancelled. No save requested.')
      }
      const interrupted=events=>events?.some(event=>event.attributeName!=='open'||event.oldValue!==null)
      let watch
      if(typeof MutationObserver==='function'){
        watch=new MutationObserver(events=>{if(interrupted(events))close()})
        watch.observe(native.box,{attributes:true,attributeFilter:['open','hidden','inert'],attributeOldValue:true})
        watch.observe(learn.learn,{attributes:true,attributeFilter:['data-schedule-editor'],attributeOldValue:true})
      }
      native.box.ontoggle=()=>{if(!native.box.open)close()}
      document.addEventListener?.('visibilitychange',()=>{if(document.hidden)close()})
      document.defaultView?.addEventListener?.('pagehide',close)
      const readyHere=()=>!document.hidden&&changeHere()&&writeAccess()&&
        native.box.open&&visible(native.box)
      function valid(run){
        try{
          if(interrupted(watch?.takeRecords?.()))run.withdrawn=true
          return run===attempt&&run.basis===basis&&!run.withdrawn&&readyHere()&&displayed(run)&&
            (!run.direct||directHere(run.direct))&&
            run.form===form()&&basis.zone===panel.programZone()&&basis.lifetime.check()>0&&run.pair.current()&&
            (!run.limit||run.limit.check()>0)
        }catch{return false}
      }
      const localWindow='Check the garden’s date and time zone. On Linux, approve at least 33 minutes before today’s selected hour. Verification must finish at least 30 minutes before that hour.'
      const problems={
        same:'The preview matches the reading. Edit one setting in Programs & rain first.',
        draft:'Refresh the draft preview and check the values before reviewing.',
        rain:'Turn rain advice off before a timer change.',
        conflict:'Resolve the earlier comparison warning before changing the timer.',
        pending:'Finish the pending draft or weather action first.',
        window:localWindow,
        shape:'Choose a supported change between remembered plans or use Galcon BT.',
        stale
      }
      native.cancel.onclick=close
      native.check.onclick=event=>{if(event?.isTrusted===true)return review()}
      for(const [kind,entry] of directPanels)entry.check.onclick=event=>{
        if(event?.isTrusted===true&&directHere(kind)&&!entry.check.disabled)return review(kind)
      }
      async function review(direct){
        if(!basis||reading||attempt||!readyHere()||native.check.hidden||native.check.disabled)return
        watch?.takeRecords?.()
        alternatives?.clear()
        let pair
        try{
          basis.lifetime.check()
          if(basis.zone!==panel.programZone())throw Error('stale')
          if(basis.firstReturn){
            if(!basis.firstReturn.pair.current())throw expired
            if(direct!==basis.firstReturn.kind){
              native.note.textContent='To review the first saved plan, choose Check '+basis.firstReturn.kind+' only.'
              return
            }
            pair=basis.firstReturn.pair
          }else if(basis.shortCycle){
            if(direct||!basis.shortCycle.current())throw expired
            pair=basis.shortCycle
          }else{
            pair=direct?directPanels.get(direct).project(basis.result,basis.started):
              panel.programChange(basis.result,basis.started)
            if(calculatedField(pair.request.field))throw expired
          }
          if(pair.request.field.endsWith('_plan')&&composedChange(pair.request).kind!==direct)throw Error('shape')
        }catch(error){
          if(error===expired||error?.message==='stale')return endChange(stale)
          native.note.textContent=direct==='start'&&error?.message==='shape'?
            'Change only Start 4 between the hour and five past. Keep the same hour, every day and one minute.':
            direct==='repeat'&&error?.message==='shape'?
            'Change only Weekly days with Start 4 alone, or the interval of a Cyclic plan starting tomorrow to 3, 4 or 6 days. Keep the same whole hour and duration of 1–59 minutes.':
            direct==='duration'&&error?.message==='shape'?
            'Change only the duration to 1–59 minutes. Keep the same whole hour, Weekly days with Start 4 alone or Cyclic interval and first day.':
            Object.hasOwn(problems,error?.message)?problems[error.message]:problems.shape
          return
        }
        clearSnapshot()
        const run=attempt={basis,pair,direct,form:form(),accepted:false,requested:false,saving:false}
        const body={address:known.address,addressType:known.addressType,...pair.request}
        const ask=hostDeadline(55000)
        reading=native.check.disabled=true
        for(const entry of directPanels.values())entry.check.disabled=true
        native.note.textContent='Checking the enrolled program and idle status. No save requested.'
        render()
        try{
          if(!await sameModal(ask)||!valid(run))throw expired
          run.requested=true
          const reply=programFields(await ask(()=>host.request('/review-change',{...body,confirm:'review-change'})))
          if(run!==attempt)return
          if(!valid(run))throw expired
          if(reply?.state==='window'&&Object.keys(reply).length===1)return endChange(localWindow+' No save requested.')
          // A pending receipt may belong to a different change. Identify it
          // from the catalog before explaining any date or program limits.
          if(reply?.state==='pending')return endChange(
            'A previous save is pending. Choose Find remembered plans to identify it. No new save requested.')
          if(reply&&Object.keys(reply).length===1){
            if(reply.state==='review-link')return endChange(
              'The server could not confirm its Bluetooth connection to the timer. Disconnect Galcon BT if connected and check Bluetooth range from the server. No save requested.')
            if(reply.state==='review-busy')return endChange(
              'The server could not confirm Bluetooth was free. Wait for any active check to finish, then choose Read stored program. No save requested.')
            if(reply.state==='review-mismatch')return endChange(
              'The timer reading differed from the expected program. Choose Read stored program and compare it with your draft. No save requested.')
            if(reply.state==='review-idle'){
              panel.focusedReading(null,'check-rain')
              return endChange(
                'Could not confirm idle. In Galcon BT, check Status and Rain off. Leave intentional or unfamiliar pauses in place. No save requested.')
            }
          }
          if(reply?.state==='blocked')return endChange(calculatedField(body.field)?
            'Review unavailable. Check the remembered one-minute Weekly plan, status-only access and the timer. No save requested.':direct?
            'Review unavailable. Check the matching remembered 1- or 15-minute plan, status-only access and the timer. No save requested.':
            'Review unavailable. Check both remembered plans, status-only access and the timer. No save requested.')
          if(reply?.state==='unavailable')return endChange('Schedule review unavailable. Check the program in Galcon BT. No save requested. '+localWindow)
          if(reply?.state!=='matched'||Object.keys(reply).sort().join('|')!=='challenge|current|field|proposed|seconds|state'||
            !['field','current','proposed'].every(k=>Object.is(reply[k],body[k]))||typeof reply.challenge!=='string'||
            !/^[0-9a-f]{48}$/.test(reply.challenge)||!Number.isInteger(reply.seconds)||reply.seconds<2||reply.seconds>65){
            stopEditing('The timer or saved settings could not be confirmed.')
            return endChange('The timer or proposed program could not be verified. No save requested.')
          }
          run.limit=hostDeadline((reply.seconds-1)*1000)
          const proposal={...body,confirm:'save-change',challenge:reply.challenge}
          if(!await sameModal(ask)||!valid(run))throw expired
          run.save=proposal
          native.zone.textContent=body.date+' · '+body.zone
          native.before.textContent=pair.before
          native.after.textContent=pair.after
          native.alert.textContent=impact(pair.request)
          native.note.textContent=''
          native.review.hidden=native.agree.checked=native.cancel.disabled=native.agree.disabled=false
          native.check.hidden=native.save.disabled=true
          native.title.focus?.()
          function expiry(){
            if(run!==attempt||run.saving)return
            if(!valid(run))return endChange(stale)
            let left
            try{left=Math.ceil(Math.min(run.limit.check(),run.basis.lifetime.check())/1000)}catch{return endChange(stale)}
            native.time.textContent='Review expires in '+left+' s'
            run.alarm=setTimeout(expiry,500)
          }
          expiry()
        }catch{
          if(run!==attempt||run.saving||run.dispatched)return
          const message='Review interrupted. No save requested.'
          stopEditing(message)
          endChange(message+' Reopen Plugin Config and choose Read stored program.')
        }
      }
      native.agree.onchange=event=>{
        const run=attempt
        if(!run||run.saving||!run.save||native.review.hidden||event?.target!==native.agree||event.isTrusted!==true)return
        if(!valid(run))return endChange(stale)
        run.accepted=native.agree.checked
        native.save.disabled=!run.accepted
      }
      native.save.onclick=async event=>{
        const run=attempt
        if(!run?.save||run.saving||!run.accepted||event?.isTrusted!==true||!native.agree.checked||native.review.hidden||native.save.disabled)return
        if(!valid(run))return endChange(stale)
        // Consume assent before yielding. Even a lost reply cannot be retried.
        run.saving=true
        run.accepted=false
        clearTimeout(run.alarm)
        native.agree.disabled=native.cancel.disabled=native.save.disabled=true
        native.time.textContent='Checking settings before Save…'
        let stored=false
        let message='Settings changed or the review expired. No save requested.'
        try{
          if(!await sameModal(hostDeadline())||!valid(run)||!native.agree.checked||native.review.hidden)return
          message=unknown
          native.time.textContent='Waiting for independent readback. Keep this window open. Do not repeat Save.'
          const result=programFields(await hostDeadline(155000)(()=>{run.dispatched=true;return host.request('/save-change',run.save)}))
          // The review deadline limits dispatch. A verified receipt may arrive later.
          if(Object.keys(result??{}).join('|')!=='state'||run!==attempt||!changeHere()||!displayed(run))return
          if(result.state==='stored'){
            if(!await sameModal(hostDeadline())||run!==attempt||!displayed(run))return
            stored=true
            message='Program stored. Two fresh connections verified the change. Homebridge settings are unchanged.'+
              verifiedRun(run.pair.request,'proposed')
            if(run.direct)message+=' For another change, read the timer again and replace the preview.'
          }
          const checkReceipt=' Do not repeat Save. Reopen Plugin Config, choose Find remembered plans and check for a receipt. Then read the stored program.'
          if(result.state==='save-link')
            message='Bluetooth could not connect for Save. No program was sent. Check bridge range and disconnect other Bluetooth apps.'+checkReceipt
          if(result.state==='save-stopped'||result.state==='interrupted')
            message='The timer helper stopped before sending the program.'+checkReceipt
          if(result.state==='unsent')
            message='Homebridge did not forward this Save approval to the timer helper.'+checkReceipt
        }catch{}finally{
          if(run.dispatched&&!stored){
            if(involvesCycle(run.pair.request))message+=' '+cycleHelp(run.pair.request)
            receiptWarning=true
            stopEditing(message)
          }
          if(mounted()){
            clearStored()
            panel.interruptedStored()
          }
          run.saving=false
          endChange(message,!run.dispatched)
          if(mounted()&&(run.dispatched||!run.withdrawn)){native.box.open=true;native.note.focus?.()}
        }
      }
    }
    const weeklyReader={
      ready,
      read:unchanged=>checkTimer(unchanged,'weekly'),
      readDays:unchanged=>checkTimer(unchanged,'days'),
      readWithStatus:unchanged=>checkTimer(unchanged,'weekly-status'),
      readDaysWithStatus:unchanged=>checkTimer(unchanged,'cycle-days-status'),
      confirm:(unchanged,id)=>checkTimer(unchanged,null,id)
    }
    const validReview=id=>typeof id==='string'&&/^[0-9a-f]{32}$/.test(id)
    async function checkTimer(unchanged,operation,review,copyId){
      const program=operation==='program-status'||operation==='view-program'
      const manualSnapshot=operation==='view-countdown'
      const countdown=manualSnapshot||operation==='countdown'
      const indicatorCheck=operation==='rain-status'||operation==='view-rain'
      const permitted=indicatorCheck?rainReady:program?storedReady:countdown?snapshotReady:ready
      if(reading||!permitted()||!unchanged())return {state:'changed'}
      // A rejected comparison can be the first sign that the saved
      // timer or access changed in another window.
      if(operation!=='copy-draft')endChange()
      if(!program&&operation!=='copy-draft')clearStored()
      if(indicatorCheck){
        // This status can supersede an old match, even if the section is
        // dismissed before it returns. A zero cannot reinstate an old one.
        panel.cancelWeather?.()
        panel.focusedReading(null,'unavailable')
      }
      if(manualSnapshot||indicatorCheck){
        remembered?.retireListing()
        panel.retireTimerReview?.()
      }
      if(!countdown)clearSnapshot()
      if(operation!=='timing'&&offerTiming)idleReport.textContent=''
      const initialForm=form()
      const active=()=>permitted()&&initialForm===form()&&unchanged()
      const confirming=operation==='copy-draft'
      const ask=hostDeadline(operation&&!confirming?55000:10000)
      const unverified=state=>{
        if(mounted()){
          panel?.holdAdvice?.()
          // A separate diagnostic can discover that the saved binding
          // changed. Never leave an old timer review ready to import.
          if(operation==='timing'||countdown)panel?.retireTimerReview?.()
        }
        return {state}
      }
      // A cached modal can pass getPluginConfig() even after this child
      // rejected the saved timer. Keep local preview and export available,
      // but never stage that modal's copy for the host to save.
      const rejectSaved=(state='configuration')=>{
        if(mounted()&&!reopenRequired){
          reopenRequired=true
          if(rights)rights.hidden=true
          const warning='Saved settings could not be confirmed. Close without saving and reopen Plugin Config before applying changes.'
          $('intro').textContent=warning
          say(warning,true)
        }
        return unverified(state)
      }
      const matches=async()=>{
        try{
          const latest=await ask(()=>host.getPluginConfig())
          if(indicatorCheck||copyId!==undefined)return scheduleSettings(latest)
          return !!latest?.[0]?.platform&&JSON.stringify(hostBlocks(latest))===original
        }catch(error){
          if(error===expired)throw error
          return false
        }
      }
      reading=true
      render()
      try{
        if(!await matches())return confirming||manualSnapshot||indicatorCheck?rejectSaved():unverified('configuration')
        if(!active())return {state:'changed'}
        // The modal can keep its original settings. Check the file again
        // in the child that supplied this specific estimate, without BLE.
        if(!operation){
          if(!validReview(review))return rejectSaved()
          let reply
          try{reply=await ask(()=>host.request('/confirm-weekly',{reviewId:review}))}
          catch(error){return rejectSaved(error===expired?'expired':'configuration')}
          if(reply?.state!=='current'||Object.keys(reply).join('|')!=='state')return rejectSaved()
          if(!active())return {state:'changed'}
          return {state:'current'}
        }
        if(confirming){
          let reply
          try{
            const body={address:known.address,addressType:known.addressType,confirm:'copy-draft'}
            if(copyId!==undefined)body.copyId=copyId
            reply=programFields(await ask(()=>host.request('/confirm-program',body)))
          }catch(error){return rejectSaved(error===expired?'expired':'configuration')}
          if(!sameProgram(review,reply)||!await matches())return rejectSaved()
          return {state:active()?'current':'changed'}
        }
        const refresh=program||operation==='weekly-status'||operation==='cycle-days-status'
        const interval=operation==='days'||operation==='cycle-days-status',timing=operation==='timing'
        const body={address:known.address,addressType:known.addressType}
        if(timing)body.confirm='idle-only'
        if(countdown)body.confirm=manualSnapshot?'view-countdown':'countdown-only'
        if(refresh||indicatorCheck)body.confirm=operation
        const path=refresh||countdown||indicatorCheck?'/'+operation:timing?'/time-idle':interval?'/cycle-days':'/weekly'
        const expected=indicatorCheck?'rain-indicator':program?'program':countdown?'countdown':timing?'idle':interval?'interval':'estimate'
        let reply,missingReply=false
        try{reply=await ask(()=>host.request(path,body))}
        catch(error){
          if(error===expired)throw error
          missingReply=true
        }
        if(!mounted())return {state:'changed'}
        // Capture all reading fields before yielding to the host a second time.
        const result=programFields(reply)
        const {state,pattern,days,delay,at,minutes,line,elapsedMs,kind,seconds,reviewId}=result??{}
        if(state==='configuration')return rejectSaved()
        const keys=Object.keys(result??{}).sort().join('|')
        const attached=active()
        // A failed read can coincide with a host edit. Conversely the
        // modal can cache its original settings, so a missing service reply
        // cannot establish that the saved timer is still the same.
        if(!await matches())return manualSnapshot||indicatorCheck?rejectSaved():unverified('configuration')
        // A lost service refusal must not leave the host's cached manual
        // permission available for Apply. Only the child can confirm the file.
        if(indicatorCheck&&state!==expected&&
           !(keys==='state'&&['expired','busy','unavailable','no-link'].includes(state)))return rejectSaved()
        if(state!==expected){
          // A rejected host request says nothing about the Bluetooth link.
          if(timing&&missingReply)return unverified(attached&&active()?'no-reply':'changed')
          if(timing&&keys==='state'&&state==='no-link')return unverified(attached&&active()?'no-link':'changed')
          if(keys==='state'&&state==='expired')return unverified('expired')
          // A failed program check can invalidate a previous comparison even
          // if the user closed the card. A busy reply alone cannot establish a refusal.
          // A failed opening is distinct only for the message. It cannot
          // clear Rain off or confirm that an old timer comparison still holds.
          if(indicatorCheck&&keys==='state'&&state==='no-link')
            return {state:attached&&active()?'no-link':'changed'}
          if(program&&keys==='state'&&state==='cycle-counter'){
            // This pair supplies no date. Retire old comparisons and keep advice on hold.
            if(mounted())panel.focusedReading(null,'unavailable')
            return {state:attached&&active()?state:'changed'}
          }
          const openingFailed=program&&state==='no-link'
          if(!indicatorCheck&&!timing&&!countdown&&keys==='state'&&(state==='check-rain'||state==='unavailable'||openingFailed)){
            if(mounted())panel.focusedReading(null,openingFailed?'unavailable':state)
            return {state:attached&&active()?state:'changed'}
          }
          if(keys==='state'&&['busy','unavailable'].includes(state))return {state}
          return unverified(state==='unsupported'&&(!timing||keys==='state')?'unsupported':'unavailable')
        }
        if(indicatorCheck){
          const indicator=result.indicator
          if(keys!=='indicator|state'||!Number.isInteger(indicator)||indicator<0||indicator>255||
             Object.is(indicator,-0))return rejectSaved()
          if(indicator!==0&&mounted())panel.focusedReading(null,'rain-indicator')
          return attached&&active()?{state,indicator}:{state:'changed'}
        }
        const completeDays=[3,4,6].includes(days)&&
          (delay===1||(delay===0&&days===3))&&typeof at==='string'&&/^(?:0[1-9]|1\d|2[0-3]):00$/.test(at)&&
          Number.isInteger(minutes)&&minutes>=1&&minutes<=59
        if(program){
          const weekly=pattern==='weekly'&&keys==='line|pattern|state'&&typeof line==='string'
          const cyclic=pattern==='cyclic'&&keys==='at|days|delay|minutes|pattern|state'&&completeDays
          if(!weekly&&!cyclic)return unverified('unavailable')
          if(!attached||!active()){
            // A valid reply can contradict the draft even if the section
            // closed during the check. Do not leave previous rain advice up.
            if(mounted())panel.interruptedStored()
            return {state:'changed'}
          }
          return weekly?{state,pattern,line}:{state,pattern,days,delay,at,minutes}
        }
        const cycleDetails=interval&&keys==='at|days|delay|minutes|state'&&completeDays
        if(countdown ? keys!=='kind|seconds|state'||!['manual','unclassified'].includes(kind)||
            !Number.isInteger(seconds)||seconds<1||seconds>10800 :
          timing ? keys!=='elapsedMs|state'||!Number.isInteger(elapsedMs)||elapsedMs<1200||elapsedMs>50000 :
          interval ? (!cycleDetails&&keys!=='days|state')||![3,4,6].includes(days) :
          keys!=='line|reviewId|state'||typeof line!=='string'||!validReview(reviewId))return unverified('unavailable')
        // Retire older advice before dropping a superseded timer reply.
        // Report only the pattern to the planner. A match still requires
        // the original draft and the complete comparison below.
        const stillActive=attached&&active()
        if(!countdown&&!timing&&mounted())panel.focusedReading(stillActive?(interval?'cyclic':'weekly'):null)
        if(!stillActive)return {state:'changed'}
        if(countdown)return {state:'countdown',kind,seconds}
        if(timing)return {state:'idle',elapsedMs}
        if(cycleDetails)return {state:'interval',days,delay,at,minutes}
        return interval?{state:'interval',days}:{state:'estimate',line,reviewId}
      }catch(error){
        if(confirming||indicatorCheck)return rejectSaved(error===expired?'expired':'configuration')
        return unverified(error===expired?'expired':'unavailable')
      }finally{
        reading=false
        if(mounted())render()
      }
    }
    // Restoring browser form values can change .checked without a user
    // action. Only a confirmation's own input/change may record assent.
    const accepted=new Set()
    // A scripted checkbox click can yield trusted input and change events.
    // Only its own trusted activation may grant or renew schedule access.
    let scheduleClick
    if(canGrant)for(const item of [grant,grantAck]){
      item.onclick=event=>{
        scheduleClick=event?.isTrusted===true&&event.target===item&&item.checked&&
          !item.disabled&&grantHere()?item:undefined
      }
    }
    const confirmations=['ack','long-ack']
    let reviewedAccess,statusShown=configured,manualShown=$('control').checked
    let enteredResult=''
    const matchesReview=()=>draftAction.value===chosenDraft&&reviewedAccess===accessKey()&&
      (!grantChoice||grantHere()&&grant.checked&&renewed())&&
      confirmations.every(id=>accepted.has($(id))===$(id).checked)
    const render=event=>{
      if(!current())return
      const raw=rawResult()
      const unbound=!known&&!raw
      if(offerLink){
        $('paste').hidden=!!linked
        if(bluezOffer&&(!unbound||event))clearBluez()
        if(offerBluez){
          bluez.hidden=!bluezOffer
          support.disabled=reading||!bluezOffer||!bluezHere()
          if(!unbound||!canCheck())showScanner=false
          scanner.hidden=!showScanner
          if(scanner.hidden)scanner.open=false
        }
        if(!unbound&&!linked){
          searchReady=false
          clearName()
          note('')
        }
        identify.hidden=!unbound||!searchReady
        identifier.disabled=searching||identify.hidden
        findButton.disabled=reading||!canFind()||!named()
      }
      if(offerHost){
        box.hidden=!unbound
        checkButton.disabled=reading||!canCheck()
        if(!unbound)report.textContent=''
      }
      const direct=item=>event?.target===item&&['input','change'].includes(event.type)&&
        !sent&&!fields.disabled&&!item.disabled
      const activated=event?.isTrusted===true&&event.target===scheduleClick
      scheduleClick=undefined
      if(direct(draftAction))chosenDraft=draftAction.value
      else if(chosenDraft!==draftAction.value)draftAction.value=chosenDraft='keep'
      const draftChange=chosenDraft==='store'||(chosenDraft==='clear'&&hasDraft)
      let resultError='',ending=''
      if(!known){
        $('enabled').checked=false
        if(!raw||(direct($('result'))&&event.type==='input'))enteredResult=raw
        if(linked&&(!linkHere()||$('result').value.trim()||identifier.value)){
          resultError='The link details changed. Discard this link and check again.'
        }else if(raw!==enteredResult){
          enteredResult=''
          resultError=practice?linkHelp:'Paste the result after Idle verified again. To save only a draft, clear this field.'
        }else if(raw){
          try{ending=readResult(raw).address.slice(-5);$('enabled').checked=true}
          catch(error){
            resultError=practice?linkHelp:error.message==='discovery'?
              'This is a discovery result. Clear this field. If you scanned on the same Linux bridge, run node setup/status.cjs --verify there. '+
              'For a second scanner, restart node setup/status.cjs --from-scanner on the bridge before a fresh scan. '+
              'Paste only the JSON printed after Idle verified.':
              'Paste the complete JSON printed after Idle verified. To save only a draft, clear this field.'
          }
        }
        $('result').setAttribute('aria-invalid',String(!!resultError))
        $('status-first').textContent=resultError||(unbound?'No timer linked. Bluetooth status and manual watering stay off.':
          'New timer ending '+ending+' · Status only. '+(linked?'':'Check the ending against the setup result before saving. ')+'Verify the valve in Home before enabling manual watering.')
        $('apply').textContent=unbound&&draftChange?
          (draftAction.value==='clear'?'Apply draft removal':'Apply draft only'):'Apply to Homebridge'
      }
      if(known&&!statusShown&&!direct($('enabled')))$('enabled').checked=false
      statusShown=$('enabled').checked
      $('control').disabled=!configured||!$('enabled').checked
      if($('control').disabled||(!manualShown&&!direct($('control'))))$('control').checked=false
      if(grantBox&&grant){
        const available=canGrant&&$('enabled').checked&&!$('control').checked
        if(!available||!grant.checked)grantChoice=false
        else if(direct(grant)&&activated&&grantHere())grantChoice=true
        grant.checked=grantChoice
        grantBox.hidden=grant.disabled=!available
      }
      // A browser can restore hidden selects even on a different timer.
      // Reopen manual controls at the saved values and discard unsaved edits
      // when the owner switches back to status only.
      if(!manualShown||!$('control').checked){
        $('cap').value=String(maximumDuration)
        $('length').value=String(duration)
      }
      const cap=Number($('cap').value)
      for(const item of $('length').options)item.disabled=Number(item.value)>cap
      if(Number($('length').value)>cap)$('length').value=String(cap)
      manualShown=$('control').checked
      $('consent').hidden=!$('control').checked
      $('durations').hidden=!$('control').checked
      $('long-note').hidden=!$('control').checked||cap<=300
      const access=accessKey()
      if(access!==reviewedAccess)accepted.clear()
      // The dashboard may still return the original modal after another tab
      // revoked permission. Never carry a saved grant into Apply implicitly.
      if(retain&&grantAck){
        const keep=savedGrant&&grantChoice
        if(!keep||!grantAck.checked)accepted.delete(grantAck)
        else if(access===reviewedAccess&&direct(grantAck)&&activated&&
          grantHere()&&!retain.hidden)accepted.add(grantAck)
        grantAck.checked=accepted.has(grantAck)
        retain.hidden=grantAck.disabled=!keep
      }
      for(const id of confirmations){
        const item=$(id)
        const visible=id==='ack'?!$('consent').hidden:!$('long-note').hidden
        if(!visible||!item.checked)accepted.delete(item)
        else if(access===reviewedAccess&&direct(item))accepted.add(item)
        item.checked=accepted.has(item)
      }
      reviewedAccess=access
      const manual=$('control').checked
      const status=$('enabled').checked
      showPermissions(status,manual)
      const mode=manual?'Manual watering allowed':status?'Status only':'Bluetooth status off'
      const detail=(manual?
        'Default '+minutes(Number($('length').value)/60)+' · Maximum per run '+minutes(cap/60)+'. Start also requires Enable Zone.':
        status?'Home can show timer status. Start and Stop are unavailable.':
          'Valve status, Start and Stop are unavailable. The timer stays linked.')+
        (grantChoice?(renewed()?' Schedule editing will be on after Save.':
          ' To apply settings, confirm that you want to keep schedule editing on or turn it off.'):
          prior?.enableScheduleEdits===true?' Saving these settings turns off schedule editing.':'')
      // Update the live region only when its message changes.
      if($('access-mode').textContent!==mode)$('access-mode').textContent=mode
      if($('access-detail').textContent!==detail)$('access-detail').textContent=detail
      $('access-warning').hidden=!prior?.enableControl||manual
      $('access').hidden=unbound||!!resultError
      if(offerTiming){
        placement.hidden=!timingReady()
        timeButton.disabled=reading||placement.hidden
        if(event||placement.hidden){
          visit++
          idleReport.textContent=''
          if(placement.hidden)placement.open=false
        }
      }
      if(offerStored){
        ui.stored.hidden=!storedReady()
        ui['read-program'].disabled=reading||ui.stored.hidden
        if(event||ui.stored.hidden){
          clearStored()
          if(ui.stored.hidden)ui.stored.open=false
        }
      }
      renderSchedule?.(event)
      renderEnrollment?.(event)
      remembered?.render(event)
      if(offerSnapshot){
        snapshotPanel.hidden=!snapshotReady()
        snapshotButton.disabled=reading||snapshotPanel.hidden
        if(event||snapshotPanel.hidden){
          clearSnapshot()
          if(snapshotPanel.hidden)snapshotPanel.open=false
        }
      }
      if(offerIndicator){
        const hidden=!rainReady()
        if(rainUI.check.hidden!==hidden)rainUI.check.hidden=hidden
        rainUI.read.disabled=reading||hidden
        if(event||hidden||(reading&&!rainReading))clearIndicator()
        if(hidden)rainUI.check.open=false
        refreshHistory(!!event,reading)
      }
      const validName=$('name').value.trim().length>0
      panel?.setWeeklyReader?.(ready()?weeklyReader:null)
      $('apply').disabled=sent||reading||reopenRequired||!!resultError||!validName||(unbound&&!draftChange)||!renewed()||
        (!$('long-note').hidden&&!$('long-ack').checked)||(!$('consent').hidden&&!$('ack').checked)
    }
    $('fields').disabled=false
    $('fields').oninput=$('fields').onchange=event=>{
      // The two pause previews change neither the draft nor bridge settings.
      // Their input bubbles through the planner before its change handler.
      // Only ignore the actual controls on the current mounted panel.
      const planner=$('planner')
      if(!attempt&&planner&&event?.target===planner&&mounted()){
        const source=event.composedPath?.()[0],root=planner.shadowRoot
        if(source&&root&&['pauseHours','pauseUntil'].some(id=>root.getElementById(id)===source))return
      }
      if(isHistoryConsent(event?.target))return
      if(canChange&&event?.target===native.agree)return
      if(alternatives&&event?.target===alternatives.choice)return
      if(attempt&&!attempt.saving)endChange(stale)
      else if(basis&&!attempt&&event?.target!==$('planner')&&event?.target!==draftAction)endChange()
      revision++
      if(event?.target!==$('planner'))panel?.cancelWeather?.()
      if(reading&&offerHost)report.textContent=''
      render(event)
    }
    render()
    // The installed dashboard is the only host with the optional browser
    // check. It never receives an area through its settings or request API.
    if(!settingsOnly&&!practice&&typeof host.request==='function'&&panel?.enableWeather){
      const programs=$('programs')
      // This optional read can never supply a copy, an edit review or an
      // authorization to water. A delayed read needs Status only access.
      let checkingWeather=false
      const canCompare=()=>rainReady()&&storedReady()&&!document.hidden&&
        !programs.hidden&&!programs.inert&&programs.open&&!programs.closest?.('[hidden],[inert]')&&
        !panel.hasRainHold()
      const timer=offerIndicator&&typeof panel.hasRainHold==='function'?{
        manual:viewOnly,
        saved:historyBox&&hasDraft&&draftLoaded&&known&&scheduleEditor&&JSON.parse(prior.programDraft)?.rain?.enabled===true?{
          draft:JSON.parse(prior.programDraft),ending:known.address.slice(-5),
          cancel(){
            if(!scheduleHost())return
            hostDeadline()(()=>requestChange.call(host,'/rain-advice',{action:'cancel'})).catch(()=>{})
          },
          async request(body,valid){
            if(reading||!canCompare()||!valid())throw Error()
            const ask=hostDeadline(body.action==='compare'?55000:body.action==='recheck'?4500:15000)
            const here=()=>canCompare()&&valid()
            const matches=async()=>here()&&scheduleSettings(await ask(()=>readBlocks.call(host)))&&here()
            checkingWeather=reading=true
            try{
              render()
              if(!await matches())throw Error()
              const reply=programFields(await ask(()=>{
                if(!here())throw Error()
                return requestChange.call(host,'/rain-advice',body)
              }))
              const keys=reply&&Object.keys(reply).sort().join('|')
              const exact=(value,expected)=>value&&Object.keys(value).sort().join('|')===expected
              const list=(value,n)=>{
                if(!Array.isArray(value)||value.length!==n||Reflect.ownKeys(value).length!==n+1)return false
                for(let i=0;i<n;i++){
                  const field=Object.getOwnPropertyDescriptor(value,String(i))
                  if(!field?.enumerable||!Object.hasOwn(field,'value'))return false
                }
                return true
              }
              if(body.action==='compare'&&mounted()){
                // A negative observation can retire older advice after the
                // panel closes. It never promotes a late reply into a match.
                if(keys==='state'&&reply.state==='possible-pause')panel.focusedReading(null,'check-rain')
                else if(keys!=='match|state'||reply.state!=='matched')panel.focusedReading(null,'unavailable')
              }
              if(!reply||!here()||!await matches())throw Error()
              if(body.action==='compare'&&keys==='state'&&['no-link','reader-busy'].includes(reply.state)){
                return {state:reply.state}
              }
              if(body.action==='review'){
                if(keys!=='chance|ending|manual|minimum|minutes|mode|plan|slot|state|visit|zone')throw Error()
                const plan=programFields(reply.plan)
                if(reply.mode==='weekly'){
                  if(!exact(plan,'days|starts')||!list(plan.starts,4)||!Array.isArray(plan.days)||
                     !(plan.days.length>=1&&plan.days.length<=7)||!list(plan.days,plan.days.length))throw Error()
                }else if(reply.mode!=='cyclic'||!exact(plan,'at|every|first|unit'))throw Error()
                reply.plan=plan
              }else if(body.action==='compare'?(keys!=='match|state'||reply.state!=='matched'):
                       body.action!=='recheck'||keys!=='state')throw Error()
              return reply
            }finally{
              reading=checkingWeather=false
              render()
            }
          }
        }:undefined,
        capture(){
          if(!canCompare()||reading)return
          // Consent itself bubbles through the planner and advances revision.
          // Bind the actual fields here. checkTimer also pins the revision
          // during the Bluetooth request and checks saved settings twice.
          const token=()=>JSON.stringify([rainVisit,$('name').value,accessKey(),draftAction.value])
          const before=token()
          return ()=>canCompare()&&token()===before
        },
        async read(current){
          if(reading||!canCompare()||!current())return
          clearStored()
          remembered?.retireListing()
          panel.retireTimerReview()
          checkingWeather=true
          try{
            return await checkTimer(current,viewOnly?'view-program':'program-status')
          }finally{checkingWeather=false}
        }
      }:undefined
      panel.enableWeather(()=>mounted()&&typeof host.request==='function'&&hasSaveGuard()&&!sent&&
        (!reading||checkingWeather)&&!fields.disabled&&!$('planner').inert&&programs?.open&&programs===$('programs'),timer)
      programs?.addEventListener?.('toggle',()=>{if(!programs.open)panel.cancelWeather()})
      if(timer&&programs&&typeof MutationObserver==='function'){
        new MutationObserver(events=>{
          if(events.some(e=>e.attributeName!=='open'||e.oldValue!==null))panel.cancelWeather()
        }).observe(programs,{attributes:true,attributeFilter:['open','hidden','inert'],attributeOldValue:true})
      }
    }
    $('apply').onclick=async()=>{
      if(!current()||sent||reading||reopenRequired||$('apply').disabled)return
      const ask=hostDeadline()
      if(linked&&(!linkHere()||$('result').value.trim()||identifier.value)){
        lock('The link changed. Close without saving and reopen Plugin Config.')
        return
      }
      if(!matchesReview()){
        accepted.clear()
        render()
        say('Settings changed. Review access, durations and the draft choice again. Nothing was staged.',true)
        return
      }
      if(panel?.pending?.()){
        $('programs').open=true
        const wait=panel.pendingMessage?.()||'Wait for the file to open.'
        say(wait+' Check the preview and apply again. Nothing was staged.',true)
        return
      }
      let staged
      try{
        staged=update(blocks,{raw:rawResult(),name:$('name').value,draftAction:draftAction.value,
          enabled:$('enabled').checked,enableControl:$('control').checked,
          enableScheduleEdits:grantChoice,scheduleAck:accepted.has(grantAck),
          duration:$('control').checked?Number($('length').value):duration,
          maximumDuration:$('control').checked?Number($('cap').value):maximumDuration,
          ack:accepted.has($('ack')),longAck:accepted.has($('long-ack'))})
      }catch{
        say('Check the status result, name, duration and confirmation. Nothing has been applied.',true)
        return
      }
      if(panel&&draftAction.value==='keep'&&(originalDraft===null||snapshot()!==originalDraft)){
        if(!Array.from(draftAction.options).some(item=>item.value==='discard')){
          draftAction.add(new Option(hasDraft?'Discard edits and keep the stored draft':'Discard edits without storing a draft','discard'))
        }
        $('programs').open=true
        say('Your draft has changed. Choose Store to save it or Discard edits to continue without those changes. Nothing was applied.',true)
        draftAction.focus()
        return
      }
      try{staged=stageDraft(staged,draftAction.value,panel)}
      catch(error){
        $('programs').open=true
        say(error?.message==='preview-changed'?
          'The controls changed. Choose Refresh and check the preview before applying again. Nothing was staged.':
          'Review your program before storing this draft. No settings were applied.',true)
        return
      }
      const reviewedForm=form()
      // A browser can restore controls inside the planner without an input
      // event. Keep compares the loaded preview, including when its encoding
      // differs from the original bytes. Discard and Clear ignore the preview.
      const reviewedDraft=draftAction.value==='store'?staged[0].programDraft:
        draftAction.value==='keep'?originalDraft:null
      const unchanged=()=>matchesReview()&&form()===reviewedForm&&
        (reviewedDraft===null||($('planner')?.gardenPlanner===panel&&snapshot()===reviewedDraft))
      const stillReviewed=()=>{
        if(!current())return false
        if(unchanged())return true
        lock('Settings changed during Apply. Changes may be staged. Close without saving and reopen Plugin Config.')
        return false
      }
      sent=true
      endChange()
      clearSnapshot()
      clearIndicator()
      clearStored()
      disable()
      let attempted=false
      try{
        const latest=await ask(()=>host.getPluginConfig())
        if(!current())return
        if((linked?!sameSetup(latest):JSON.stringify(hostBlocks(latest))!==original)||
            (grantChoice&&!scheduleSettings(latest))||!unchanged()){
          lock('Settings changed while this page was open. Reopen the editor to review the current values.')
          return
        }
        if(linked){
          // UI X can still return the original modal after another save.
          // Ask the same child to recheck the file without scanning again.
          try{
            linked.check()
            const proof=programFields(await ask(()=>linkRequest.call(host,'/confirm-link',{linkId:linked.id})))
            linked.check()
            valid(linkHere()&&unchanged()&&!identifier.value&&proof?.state==='current'&&
              Object.keys(proof).sort().join('|')==='config|state'&&checkedLink(proof.config)===linked.raw)
          }catch{
            lock('The link expired or settings changed. Close without saving and check again.')
            return
          }
        }
        // UI X merges the incoming block into its modal with Object.assign.
        // An omitted key would retain the old draft. Structured clone keeps
        // an explicit undefined and the host's JSON save drops that key.
        const next={...staged[0]}
        if(draftAction.value==='clear')next.programDraft=undefined
        let reply=await ask(()=>{
          attempted=true
          return host.updatePluginConfig([next])
        })
        if(!stillReviewed())return
        if(!Array.isArray(reply)){
          reply=await ask(()=>host.getPluginConfig())
          if(!stillReviewed())return
        }
        const {prior:record}=initial(hostBlocks(reply))
        const keys=['name','address','addressType','enabled','enableControl','enableScheduleEdits','duration','maximumDuration','programDraft']
        valid(record&&keys.every(key=>record[key]===staged[0][key]))
        // The last preview comparison also consumes the confirmation budget.
        ask.check()
        linked=undefined
        clearName()
        if(offerLink)note('')
        enteredResult=reviewedAccess=$('result').value=''
        say(!known&&!staged[0].enabled?
          'Draft change ready. Use Save in the host. No timer is linked. Bluetooth status and manual watering stay off.'+childHint:
          settingsOnly&&!practice?'Ready to save. Check that the water is off first. Save in the host can restart the bridge. Reopen settings to verify manual access.':
          'Ready to save. Review the change and use Save in Homebridge. Restart the selected bridge only while the water is off.'+
          (grantChoice===savedGrant?'':' Reopen Plugin Config after saving to verify schedule access.'))
        if(guardSave)host.enableSaveButton()
      }catch(error){
        if(error===expired){
          lock((attempted?'No confirmation within 10 seconds. Changes may be staged. ':
            'Settings check timed out after 10 seconds. Nothing was staged. ')+
            'Close without saving and reopen Plugin Config to check the settings.')
        }else lock('Homebridge could not confirm the change. Cancel and reopen the settings before trying again.')
      }
    }
  }
  setup().catch(()=>lock('This preview supports one valid Garden configuration. Check the existing configuration before continuing.'))
})()
