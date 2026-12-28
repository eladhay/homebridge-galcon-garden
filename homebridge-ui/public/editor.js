'use strict'
// A saved link with manual control also permits a read-only program check.
;(() => {
  const valid=(ok,reason='invalid')=>{if(!ok)throw Error(reason)}
  const defaults=Object.freeze({duration:60,maximumDuration:300})
  const limit=v=>Number.isInteger(v)&&v>=60&&v<=10800&&v%60===0
  const validName=name=>typeof name==='string'&&name.trim().length>0&&name.length<=48&&!/[\x00-\x1f\x7f]/.test(name)
  // A cross-window reply can have another realm's Object.prototype.
  // Check the data field before reading anything that could change the shape.
  function noLinkReply(reply){
    if(!reply||typeof reply!=='object'||Reflect.ownKeys(reply).length!==1)return false
    const field=Object.getOwnPropertyDescriptor(reply,'state'),proto=Object.getPrototypeOf(reply)
    return field?.enumerable&&field.value==='no-link'&&(!proto||Object.getPrototypeOf(proto)===null)
  }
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
    if(!known&&raw===''){
      // Only an explicit draft operation can create an unbound configuration.
      valid(draftAction==='store'||(draftAction==='clear'&&prior&&Object.hasOwn(prior,'programDraft')))
      valid(!enabled&&!enableControl,'status-first')
      return [{...(prior||{}),platform:'GalconGarden',name:name.trim(),
        enabled:false,enableControl:false,...saved}]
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
      enabled,enableControl,...times}]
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
    const {disableSaveButton,enableSaveButton,updatePluginConfig,request,getPluginConfig}=host??{}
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
      placement.ontoggle=()=>{
        if(!placement.open){visit++;idleReport.textContent=''}
      }
      timeButton.onclick=async()=>{
        if(reading||!timingReady()||!placement.open||placement.hidden||timeButton.disabled)return
        const token=++visit
        const attached=()=>timingReady()&&placement.open&&visit===token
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
    let programVisit=0,transfer,clearRain
    function cancelCopy(){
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
    function clearStored(){
      if(!offerStored)return
      programVisit++
      cancelCopy()
      clearRain?.()
      ui['stored-card'].hidden=ui['stored-delay-row'].hidden=true
      for(const part of ['note','kind','repeat','days','slot','time','length','delay'])ui['stored-'+part].textContent=''
    }
    // A forecast belongs to the visible visit that requested the program.
    // Losing that visit revokes only the forecast, never a manual control.
    let rainVisit=0,wakeRain
    function leaveRain(){
      rainVisit++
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
    function offerCopy(summary,result,visit,lifetime){
      if(!copyReady()||!summary.current?.())return
      const stamp=form()
      const attached=()=>programVisit===visit&&ui.stored.open&&!ui.stored.hidden&&!ui['stored-card'].hidden&&
        copyReady()&&!copy['stored-copy'].hidden
      const valid=()=>{
        try{return attached()&&stamp===form()&&lifetime.check()>0&&summary.current()}
        catch{return false}
      }
      transfer={summary,result,valid}
      copy['stored-copy'].hidden=false
    }
    if(canRead&&offerStored&&copyIds.every(id=>copy[id])){
      const review=copy['review-copy'],box=copy['copy-review'],button=copy['copy-draft'],cancel=copy['copy-cancel']
      const message=copy['copy-result']
      const changed=()=>{
        cancelCopy()
        message.textContent='The draft, clock or settings changed. Check the preview and read the program again.'
      }
      review.onclick=()=>{
        if(reading||!transfer||review.hidden)return
        if(!transfer.valid())return changed()
        const {pattern,repeat,slot,at,minutes,zone,first}=transfer.summary
        copy['copy-heading'].textContent=(pattern==='weekly'?'Weekly':'Cyclic')+' · '+minutes+' min · '+zone
        copy['copy-calendar'].textContent=repeat+' · '+slot+(first?' ':' at ')+at+
          (first?'. The preview counts from today and assumes a first day of '+first+'. Check this date in Galcon BT.':'.')
        review.hidden=true
        review.setAttribute('aria-expanded','true')
        box.hidden=button.disabled=cancel.disabled=false
        copy['copy-heading'].focus?.()
      }
      cancel.onclick=()=>{
        if(reading||!transfer||box.hidden)return
        box.hidden=true
        review.hidden=false
        review.setAttribute('aria-expanded','false')
        review.focus?.()
      }
      button.onclick=async()=>{
        if(reading||button.disabled||box.hidden||!transfer)return
        const choice=transfer
        const current=()=>choice===transfer&&!box.hidden&&choice.valid()
        if(!current())return changed()
        button.disabled=cancel.disabled=true
        message.textContent='Checking saved settings…'
        const response=await checkTimer(current,'copy-draft',choice.result)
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
        copy.programs.open=true
        draftInfo.textContent='Copied from a timer reading with rain advice turned off at import. Choose Store to keep your draft.'
        message.textContent='Loaded in Programs & rain. No changes saved.'
        render()
        message.focus?.()
      }
    }
    if(offerStored){
      if(viewOnly)ui['stored-help'].textContent='Manual watering stays enabled. Check only when idle and nobody is about to start. This check briefly uses Bluetooth. Garden requests status once and reads the program twice if idle. Closing this section hides the result while the check finishes. No copying or saving here.'
      ui.stored.ontoggle=()=>{if(!ui.stored.open)clearStored()}
      // Details can close and reopen before a single toggle is delivered.
      if(typeof MutationObserver==='function'){
        new MutationObserver(events=>{
          if(events.some(e=>e.attributeName!=='open'||e.oldValue!==null))leaveRain()
        }).observe(ui.stored,{attributes:true,attributeFilter:['open','hidden','inert'],attributeOldValue:true})
      }
      document.addEventListener?.('visibilitychange',leaveRain)
      document.defaultView?.addEventListener?.('pagehide',leaveRain)
      const checkRain=()=>wakeRain?.()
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
        const visit=programVisit,started=Date.now(),lifetime=hostDeadline(programLifetimeMs)
        const atZone=panel.programZone?.()
        const sameDraft=panel.rainReview?.()
        const attached=()=>storedReady()&&ui.stored.open&&visit===programVisit
        const note=ui['stored-note']
        note.textContent='Checking for idle, then reading twice. Allow up to 55 seconds.'
        const result=await checkTimer(attached,viewOnly?'view-program':'program-status')
        if(!attached())return
        // Ignore late failures when the requesting visit is no longer visible.
        if(result.state==='no-link'&&(forecastVisit!==rainVisit||document.hidden||ui.stored.hidden||ui.stored.inert)){
          note.textContent=''
          return
        }
        if(result.state==='program'){
          try{
            const summary=panel.observeStored(result,started,()=>forecastVisit===rainVisit&&
              !document.hidden&&!ui.stored.hidden&&!ui.stored.inert&&attached()&&atZone===panel.programZone?.()&&
              lifetime.check()>0&&sameDraft?.())
            if(!attached())return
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
            note.textContent=''
            ui['stored-card'].hidden=false
            if(forecastVisit===rainVisit)reportRain(summary,lifetime,atZone,started)
            if(canRead){
              offerCopy(summary,result,visit,lifetime)
            }
            return
          }catch{panel.holdAdvice()}
        }
        const messages={
          'no-link':'The server could not confirm a Bluetooth connection to the timer in time. No status request was sent. Disconnect Galcon BT if connected and check Bluetooth range from the server.',
          'check-rain':offerIndicator?'Could not confirm idle. Open Check Rain off below or check Rain off and Status → Next irrigation in Galcon BT.':
            'Could not confirm idle. In Galcon BT, check Rain off and Status → Next irrigation.',
          busy:'Bluetooth is busy. Wait for the other check to finish.',
          unsupported:'This check needs an ordinary Linux account.',
          configuration:'Settings changed or could not be verified. Reopen Plugin Config.',
          changed:'The page changed. Reopen Plugin Config.',
          expired:'The check expired or the clock changed. Check the program separately.'
        }
        note.textContent=messages[result.state]||'Could not confirm a supported pattern. Check the program in Galcon BT.'
      }
    }
    const accessKey=()=>JSON.stringify([$('enabled').checked,$('control').checked,
      $('control').checked?[$('length').value,$('cap').value]:null,known?'':[rawResult(),$('result').value.trim()]])
    const form=()=>JSON.stringify([revision,$('name').value,accessKey(),draftAction.value])
    // A scoped block can look valid after normalization. Check the actual
    // UI X response, including explicit access, before and after each rain check.
    function rainSettings(value){
      if(!Array.isArray(value)||value.length!==1)return false
      const saved=programFields(value[0])
      if(!saved||!['GalconGarden','homebridge-galcon-garden.GalconGarden'].includes(saved.platform)||
          Object.hasOwn(saved,'plugin_map')||Object.hasOwn(saved,'accessory')||saved.enabled!==true||
          typeof saved.enableControl!=='boolean'||saved.enableControl!==prior?.enableControl)return false
      const active=record=>record&&(!Object.hasOwn(record,'disabled')||record.disabled===false)
      return active(saved)&&(!Object.hasOwn(saved,'_bridge')||active(programFields(saved._bridge)))&&
        JSON.stringify(hostBlocks(value))===original
    }
    const rainHost=()=>current()&&hasSaveGuard()&&pasteField===$('paste')&&pasteField.dataset?.practice!=='true'&&
      disableSaveButton===host.disableSaveButton&&enableSaveButton===host.enableSaveButton&&
      updatePluginConfig===host.updatePluginConfig&&request===host.request&&getPluginConfig===host.getPluginConfig
    // A timer observation is separate from a draft or forecast. This check
    // cannot grant a permission, confirm flow or authorize a program change.
    const rainIds=['rain-check','rain-help','rain-read','rain-report','rain-title','rain-note','rain-value']
    const rainUI=Object.fromEntries(rainIds.map(id=>[id.slice(5),$(id)]))
    const offerIndicator=offerStored&&rainHost()&&rainSettings(received)&&rainIds.every(id=>rainUI[id.slice(5)])&&
      typeof panel?.focusedReading==='function'&&typeof panel?.retireTimerReview==='function'
    const rainReady=()=>offerIndicator&&rainHost()&&linkReady()&&!reopenRequired&&
      !$('planner').inert&&timerTitle===$('timer')&&
      !timerTitle.hidden&&timerTitle.textContent===timerLabel&&!timerTitle.closest?.('[hidden],[inert]')&&
      rainIds.every(id=>rainUI[id.slice(5)]===$(id))
    let rainEpoch=0,rainAlarm,recheckIndicator,rainReading=false
    function clearIndicator(){
      if(!offerIndicator)return
      rainEpoch++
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
          title.textContent='Rain status unavailable'
          note.textContent=({
            busy:'Bluetooth is busy. Let the other check finish.',
            expired:'The check expired or the clock changed. Check Rain off in Galcon BT.',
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
    const weeklyReader={
      ready,
      read:unchanged=>checkTimer(unchanged,'weekly'),
      readDays:unchanged=>checkTimer(unchanged,'days'),
      readWithStatus:unchanged=>checkTimer(unchanged,'weekly-status'),
      readDaysWithStatus:unchanged=>checkTimer(unchanged,'cycle-days-status'),
      confirm:(unchanged,id)=>checkTimer(unchanged,null,id)
    }
    const validReview=id=>typeof id==='string'&&/^[0-9a-f]{32}$/.test(id)
    async function checkTimer(unchanged,operation,review){
      const program=operation==='program-status'||operation==='view-program'
      const manualSnapshot=operation==='view-countdown'
      const countdown=manualSnapshot||operation==='countdown'
      const indicatorCheck=operation==='rain-status'||operation==='view-rain'
      const permitted=indicatorCheck?rainReady:program?storedReady:countdown?snapshotReady:ready
      if(reading||!permitted()||!unchanged())return {state:'changed'}
      // A rejected comparison can be the first sign that the saved
      // timer or access changed in another window.
      if(!program&&operation!=='copy-draft')clearStored()
      if(indicatorCheck){
        // This status can supersede an old match, even if the section is
        // dismissed before it returns. A zero cannot reinstate an old one.
        panel.cancelWeather?.()
        panel.focusedReading(null,'unavailable')
        panel.retireTimerReview()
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
          const reason=indicatorCheck&&state==='unsupported'?
            'Rain status unavailable. Use Homebridge UI X on a supported Linux server.':'Saved settings could not be confirmed.'
          const warning=reason+' Close without saving and reopen Plugin Config before applying changes.'
          $('intro').textContent=warning
          say(warning,true)
        }
        return unverified(state)
      }
      const matches=async()=>{
        try{
          if(indicatorCheck&&!rainHost())return false
          const latest=await ask(()=>host.getPluginConfig())
          if(indicatorCheck)return rainHost()&&rainSettings(latest)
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
            reply=programFields(await ask(()=>host.request('/confirm-program',
              {address:known.address,addressType:known.addressType,confirm:'copy-draft'})))
          }catch(error){return rejectSaved(error===expired?'expired':'configuration')}
          if(!reply||Object.keys(reply).length!==Object.keys(review).length||
            !Object.keys(review).every(key=>review[key]===reply[key])||!await matches())return rejectSaved()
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
        let result
        try{result=await ask(()=>host.request(path,body))}
        catch(error){if(error===expired)throw error}
        if(!mounted())return {state:'changed'}
        // Capture the reply before yielding to the host a second time.
        const noLink=timing&&noLinkReply(result)
        if(!timing)result=programFields(result)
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
           !(keys==='state'&&['expired','busy','unavailable'].includes(state)))
          return rejectSaved(keys==='state'&&state==='unsupported'?'unsupported':'configuration')
        if(state!==expected){
          if(noLink&&state==='no-link')return unverified(attached&&active()?'no-link':'changed')
          if(keys==='state'&&state==='expired')return unverified('expired')
          // A failed program check can invalidate a previous comparison even
          // if the user closed the card. A busy reply alone cannot establish a refusal.
          // A missed connection grants no fresh status or rain advice.
          const openingFailed=program&&state==='no-link'
          if(!indicatorCheck&&!timing&&!countdown&&keys==='state'&&(state==='check-rain'||state==='unavailable'||openingFailed)){
            if(mounted())panel.focusedReading(null,openingFailed?'unavailable':state)
            return {state:attached&&active()?state:'changed'}
          }
          if(keys==='state'&&['busy','unavailable'].includes(state))return {state}
          return unverified(state==='unsupported'?'unsupported':'unavailable')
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
    const confirmations=['ack','long-ack']
    let reviewedAccess,statusShown=configured,manualShown=$('control').checked
    let enteredResult=''
    const matchesReview=()=>draftAction.value===chosenDraft&&reviewedAccess===accessKey()&&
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
      const mode=manual?'Manual watering allowed':status?'Status only':'Bluetooth status off'
      const detail=manual?
        'Default '+minutes(Number($('length').value)/60)+' · Maximum per run '+minutes(cap/60)+'. Start also requires Enable Zone.':
        status?'Home can show timer status. Start and Stop are unavailable.':
          'Valve status, Start and Stop are unavailable. The timer stays linked.'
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
      }
      const validName=$('name').value.trim().length>0
      panel?.setWeeklyReader?.(ready()?weeklyReader:null)
      $('apply').disabled=sent||reading||reopenRequired||!!resultError||!validName||(unbound&&!draftChange)||
        (!$('long-note').hidden&&!$('long-ack').checked)||(!$('consent').hidden&&!$('ack').checked)
    }
    $('fields').disabled=false
    $('fields').oninput=$('fields').onchange=event=>{
      // The two pause previews change neither the draft nor bridge settings.
      // Their input bubbles through the planner before its change handler.
      // Only ignore the actual controls on the current mounted panel.
      const planner=$('planner')
      if(planner&&event?.target===planner&&mounted()){
        const source=event.composedPath?.()[0],root=planner.shadowRoot
        if(source&&root&&['pauseHours','pauseUntil'].some(id=>root.getElementById(id)===source))return
      }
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
      // This optional read can never supply a copy or an
      // authorization to water. A delayed read needs Status only access.
      let checkingWeather=false
      const canCompare=()=>rainReady()&&storedReady()&&!document.hidden&&
        !programs.hidden&&!programs.inert&&programs.open&&!programs.closest?.('[hidden],[inert]')&&
        !panel.hasRainHold()
      const timer=offerIndicator&&typeof panel.hasRainHold==='function'?{
        manual:viewOnly,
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
      clearIndicator()
      sent=true
      clearSnapshot()
      clearStored()
      disable()
      let attempted=false
      try{
        const latest=await ask(()=>host.getPluginConfig())
        if(!current())return
        if((linked?!sameSetup(latest):JSON.stringify(hostBlocks(latest))!==original)||!unchanged()){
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
        const keys=['name','address','addressType','enabled','enableControl','duration','maximumDuration','programDraft']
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
          'Ready to save. Review the change and use Save in Homebridge. Restart the selected bridge only while the water is off.')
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
