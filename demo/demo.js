const intro=[
  ['Local irrigation','A garden<br>in your hands.','Bring your Bluetooth timer into Apple Home with a nearby bridge.'],
  ['Nearby devices','Find the<br>right timer.','Your bridge looks for compatible timers nearby. No phone logs or cloud account needed.'],
  ['Your preferences','You decide<br>what flows.','Start with status only. Enable manual watering when you are ready.'],
  ['Apple Home','One valve.<br>One home.','Keep the regular irrigation program on the timer. Use Home for short manual runs.'],
  ['Watering preview','Every drop<br>on your terms.','Try a short countdown or stop early. Everything here runs locally in this preview.'],
  ['Program preview','A week<br>in the garden.','Try out a schedule and see which runs would be skipped. This preview has no access to your timer.']
]
let host='HOOBS',existing=false,name='Garden',duration=60,maximumDuration=300,allow=false,selected='',choiceConfirmed=false,verified=false
let rows=[],evidence,job=0,run,renderTimer
function controls(btn,callback,back,disabled=false){
  $('bottom').innerHTML=(back?'<button id="back" class="back">Back</button>':'<button id="plan">Programs &amp; rain</button>')+'<button class="primary" id="next" '+(disabled?'disabled':'')+'>'+btn+icon.next+'</button>'
  $('next').onclick=callback
  if(back)$('back').onclick=back
}
function showStep(n,title,text){
  $('planSummary')?.remove()
  document.body.dataset.step=String(n)
  $('topic').textContent=intro[n][0];$('hero').innerHTML=intro[n][1];$('intro').textContent=intro[n][2]
  $('steps').innerHTML=['Bridge','Timer','Controls','Home'].map((v,i)=>'<div '+(i===n?'aria-current="step"':'')+' class="'+(n===i?'here':n>i?'done':'')+'"><span>'+(n>i?'✓':'0'+(i+1))+'</span>'+v+'</div>').join('')
  $('view').innerHTML='<h2 tabindex="-1" id="heading">'+title+'</h2><p class="desc">'+text+'</p><div id="page"></div>'
  screenTime(clock(duration))
  if(n>0){$('heading').focus({preventScroll:true});if(innerWidth<741)window.scrollTo(0,0)}
}
function note(s){return '<div class="note">'+icon.info+'<span>'+s+'</span></div>'}
function alert(title,text,ok=false){return '<div class="callout '+(ok?'':'alert')+'">'+(ok?icon.check:icon.info)+'<div><strong>'+title+'</strong><p class="sub">'+text+'</p></div></div>'}
function welcome(){
  $('steps').hidden=false;$('scenario').disabled=false
  showStep(0,'Choose your bridge','Pick the system that will connect to your timer. The bridge needs Bluetooth LE and a spot within range.')
  function choice(h,art,caption){
    return '<button id="'+h+'" class="choice" aria-pressed="'+(host===h)+'">'+icon[art]+'<span class="radio"></span><strong>'+h+'</strong><span class="sub">'+caption+'</span></button>'
  }
  $('page').innerHTML='<div class="choices">'+choice('HOOBS','box','A dedicated HOOBS box')+choice('Homebridge','bridge','A compatible Linux host')+'</div>'+
    '<label class="check"><input type="checkbox" id="paired" '+(existing?'checked':'')+'>This bridge is already paired with Apple Home.</label>'+
    note('Try the setup with a sample GL7001A. No account, real pairing code or device access is needed.')
  for(const h of ['HOOBS','Homebridge'])$(h).onclick=()=>{
    if(host!==h){existing=false;$('paired').checked=false}
    host=h
    for(const item of ['HOOBS','Homebridge'])$(item).setAttribute('aria-pressed',String(host===item))
  }
  $('paired').onchange=e=>existing=e.target.checked
  controls('Find a timer',scan)
  $('plan').onclick=weekly
}
function clearTimer(){clearInterval(renderTimer);run?.valve.close();run=null}
function reset(){
  job++;clearTimer();name='Garden';duration=60;maximumDuration=300;allow=false;host='HOOBS';existing=false;choiceConfirmed=false;verified=false;selected='';rows=[];evidence=undefined;welcome()
}
function device(n,c){
  return {name:'GL7001A--'+n,addressType:'public',address:Array(6).fill(c).join(':'),connectable:true,services:[Setup.uuid(0x100)]}
}
function busy(label,text,then){
  const id=++job
  showStep(1,label,text)
  $('page').innerHTML='<div id="spinner">'+icon.bt+'</div><p class="center muted">Simulated Bluetooth check</p>'
  $('bottom').innerHTML='<button class="back" id="cancel">Cancel</button>'
  $('cancel').onclick=()=>{job++;welcome()}
  setTimeout(()=>{if(id===job)then()},640)
}
function fail(title,text){
  verified=false;evidence=undefined;choiceConfirmed=false;selected=''
  showStep(1,'Setup paused','No settings have been saved. The valve stays off.')
  $('page').innerHTML=alert(title,text)+note('This is a simulated issue. Try normal setup to continue with the sample timer.')
  controls('Try normal setup',()=>{$('scenario').value='good';scan()},welcome)
}
function scan(){
  allow=false;maximumDuration=300;duration=60
  selected='';verified=false;evidence=undefined;choiceConfirmed=false
  busy('Looking for timers…','Checking the simulated adapter on '+host+' and matching the advertised model and service.',()=>{
    const scenario=$('scenario').value
    if(scenario==='access')return fail('Bluetooth unavailable','Check that the host has a working Linux Bluetooth LE adapter and permission for discovery. Leave valve control disabled.')
    rows=scenario==='missing'?[]:[device('DE0A321','C3')]
    if(scenario==='two'||scenario==='ambiguous')rows.push(device(scenario==='two'?'DE0B187':'DE0A321','F1'))
    const result=Setup.discover(rows)
    if(result.ambiguous)return fail('Two devices share an identifier','Bring only the intended timer into range and verify its label. The strongest signal alone cannot identify a valve.')
    if(!result.choices.length)return fail('No compatible timer found','Close the Galcon app and other Bluetooth apps. Check the batteries and move the bridge closer, out of spray.')
    choose(result.choices)
  })
}
function choose(options){
  showStep(1,options.length===1?'One timer found':'Choose the right timer','Match the identifier with your Galcon device. This step checks the profile and status without opening the valve.')
  let list=''
  options.forEach((d,i)=>{list+='<button class="found" id="timer'+i+'" aria-pressed="false">'+icon.timer+'<div><strong>Galcon GL7001A</strong><span class="code">'+d.name+'</span></div><span class="radio"></span></button>'})
  $('page').innerHTML='<div style="margin-top:22px">'+list+'</div><label class="check"><input type="checkbox" id="confirm" disabled>I recognize this sample timer.</label><p class="sub">For this demo, select the identifier ending in A321.</p>'
  controls('Check status',verify,welcome,true)
  options.forEach((d,i)=>{$('timer'+i).onclick=()=>{
    selected=d.name;choiceConfirmed=false;$('confirm').checked=false;$('confirm').disabled=false;$('next').disabled=true
    options.forEach((v,k)=>$('timer'+k).setAttribute('aria-pressed',String(k===i)))
  }})
  $('confirm').onchange=e=>{choiceConfirmed=e.target.checked;$('next').disabled=!choiceConfirmed}
}
function verify(){
  const row=rows.find(r=>r.name===selected)
  if(!row||!choiceConfirmed)return
  if(!selected.endsWith('A321'))return fail('Identifier mismatch','This is the other sample timer. Select the one ending in A321. No connection was attempted.')
  busy('Checking the timer…','Verifying the four services and ten characteristics, then requesting a fresh status.',()=>{
    const services=Setup.profile()
    if($('scenario').value==='profile')services[1].characteristics.shift()
    evidence={address:row.address,addressType:row.addressType,services,mode:$('scenario').value==='busy'?'program':'idle',refreshed:true,remaining:0}
    try{Setup.configure({selected,confirmed:choiceConfirmed,rows,evidence,name:'Garden',duration:60})}
    catch(e){return fail(e.message==='profile'?'This model is not supported':'Idle status required',e.message==='profile'?'This device has a different Bluetooth layout. Leave it unconfigured until that model is supported.':'The sample controller is running a program. Let it finish, then check again. Setup never interrupts a scheduled run.')}
    verified=true;settings()
  })
}
function settings(){
  if(!verified)return scan()
  showStep(2,'Make it yours','Name the valve as you want it to appear in Home. You can start with status only.')
  $('page').innerHTML='<div class="mode"><div><strong>Galcon GL7001A</strong><span class="sub">Profile verified · Sample '+selected.slice(-4)+'</span></div><span class="pill">Idle</span></div>'+
    '<label class="field" for="valveName">Valve name</label><input id="valveName" type="text" maxlength="48" autocomplete="off" spellcheck="false">'+
    '<label class="check"><input type="checkbox" id="permission" '+(allow?'checked':'')+'><span><b>Allow manual watering</b><br><span class="sub">Optional. This lets Home control a real valve after installation.</span></span></label>'+
    '<section id="length" style="margin-bottom:18px"><label for="cap" class="row field">Maximum per run<select id="cap" style="margin-left:9px">'+allMinutes.map(m=>'<option value="'+m*60+'" '+(maximumDuration===60*m?'selected':'')+'>'+minutesLabel(m)+'</option>').join('')+'</select></label><div class="field">Default duration</div><div class="minutes">'+[1,2,3,4,5].map(m=>'<button id="minute'+m+'" aria-pressed="'+(duration===60*m)+'">'+m+' min</button>').join('')+'</div><label class="row field" id="customRow" hidden>Choose any duration<select id="customTime"></select></label><p class="sub" id="limitInfo">The timer owns the countdown. One tap starts one timed run.</p></section>'
  $('valveName').value=name
  controls('Review setup',review,scan,!name.trim())
  $('valveName').oninput=e=>{name=e.target.value;$('next').disabled=!name.trim()}
  $('length').hidden=!allow
  $('permission').onchange=e=>{allow=e.target.checked;$('length').hidden=!allow}
  function updateCap(){
    maximumDuration=Number($('cap').value)
    duration=Math.min(duration,maximumDuration)
    $('customRow').hidden=maximumDuration<=300
    $('customTime').replaceChildren(...allMinutes.filter(m=>m*60<=maximumDuration).map(m=>new Option(minutesLabel(m),String(m*60))))
    $('customTime').value=String(duration)
    $('limitInfo').textContent=maximumDuration>300?'Longer runs are experimental. This preview only simulates the countdown.':'The timer owns the countdown. One tap starts one timed run.'
    for(let i=1;i<=5;i++){
      $('minute'+i).disabled=i*60>maximumDuration
      $('minute'+i).setAttribute('aria-pressed',String(duration===i*60))
    }
    screenTime(clock(duration))
  }
  $('customTime').onchange=()=>{duration=Number($('customTime').value);updateCap()}
  $('cap').onchange=updateCap
  updateCap()
  for(let m=1;m<=5;m++)$('minute'+m).onclick=()=>{
    duration=m*60;screenTime(clock(duration));$('customTime').value=String(duration)
    for(let j=1;j<=5;j++)$('minute'+j).setAttribute('aria-pressed',String(m===j))
  }
}
function config(){return Setup.configure({selected,rows,evidence,confirmed:choiceConfirmed,name,duration,maximumDuration,allow})}
function review(){
  let cfg
  try{cfg=config()}catch(e){return fail('Check your choices','Select the verified device and enter a short valve name.')}
  showStep(3,'Ready for Apple Home','These are the steps a real installation would take. This preview saves nothing.')
  const sequence=[
    host==='HOOBS'?'Save in HOOBS and allow the selected bridge to restart.':'Save in Homebridge and restart the selected bridge.',
    existing?'Keep your existing pairing. Look for the new valve in your current Home.':'In Home, choose Add Accessory and scan the bridge’s private pairing code once.',
    allow?'Assign a room. Check Off and the duration before the first supervised run.':'Assign a room. Only status is enabled. Keep watering controls off until you are ready.'
  ]
  $('page').innerHTML='<div class="mode"><div style="min-width:0;overflow-wrap:anywhere"><strong>'+toText(cfg.name)+'</strong><span class="sub">'+host+' · Galcon GL7001A</span></div><span class="pill">'+(allow?minutesLabel(duration/60)+' default':'Status only')+'</span></div>'+sequence.map((v,i)=>'<div class="line"><span class="number">'+(i+1)+'</span><span>'+v+'</span></div>').join('')
  controls('Preview the valve',demo,settings)
}
function demo(){
  clearTimer()
  const cfg=config()
  const state={end:0,offset:0,seq:0,updating:false,live:false}
  run=state
  const now=()=>performance.now()+state.offset
  const io={
    localCountdown:true,
    confirmsManualLimit:(_signal,limit)=>cfg.enableControl===true && limit===cfg.maximumDuration,
    async sample(){
      const at=now()
      const seconds=Math.max(0,Math.ceil((state.end-at)/1000))
      return {verified:true,sequence:++state.seq,seconds,active:seconds>0,mode:seconds?'manual':'idle',at}
    },
    async request(op){
      if(!cfg.enableControl)throw Error('disabled')
      state.end=op.action==='start'?now()+op.seconds*1000:0
    }
  }
  state.valve=new GardenValve(io,cfg.duration,()=>{},now,8500,cfg.maximumDuration)
  showStep(4,'Try your garden',cfg.enableControl?'Everything here is simulated. Start the timer, skip ahead or stop early.':'Status only is selected. You can review the sample state or edit your choices to try a countdown.')
  $('page').innerHTML='<div class="demo-card"><div class="dial" id="ring"><div><strong id="time">00:00</strong><span class="sub">remaining</span></div></div><div class="info"><strong>'+toText(cfg.name)+'</strong><span class="sub" id="sampleStatus" role="status">Checking</span></div></div>'+
    '<div id="demoControl"><button class="primary" id="toggle" disabled>Start demo</button><button class="secondary" id="advance" disabled>Skip 10 s</button></div>'+
    '<details><summary>Where is my schedule?</summary><p>Keep weekly and repeating programs in Galcon BT. A manual run has its own duration. The bridge leaves programmed watering alone.</p><button id="tryWeekly">Programs &amp; rain</button></details>'+
    '<details><summary>What does the countdown mean?</summary><p>It shows the remaining time reported by the simulated timer. On a real device, confirm actual flow separately. A communication failure means the state is unknown.</p></details>'
  $('bottom').innerHTML='<button class="back" id="back">Edit controls</button><button class="primary" id="next">Finish preview'+icon.check+'</button>'
  $('back').onclick=()=>{clearTimer();settings()}
  $('next').onclick=()=>$('reset').click()
  const paint=(x,msg)=>{
    state.live=!!x?.active
    $('ring').style.setProperty('--prog',(x?100*x.seconds/cfg.duration:0)+'%')
    const value=x?clock(x.seconds):'–:––'
    $('time').textContent=value
    $('time').classList.toggle('longValue',value.length>5)
    screenTime(value)
    $('advance').textContent=x?.seconds>600?'Skip 10 min':'Skip 10 s'
    if(msg&&$('sampleStatus').textContent!==msg)$('sampleStatus').textContent=msg
    $('toggle').classList.toggle('stop',state.live)
    $('toggle').textContent=state.live?'Stop early':'Start demo'
    $('toggle').disabled=!cfg.enableControl||!x
    $('advance').disabled=!state.live
  }
  async function frame(action){
    if(run!==state||state.updating)return
    state.updating=true
    try{
      if(action==='skip'&&state.live)state.offset+=state.end-now()>600000?600000:10000
      const x=action==='toggle'&&cfg.enableControl
        ?await state.valve.setActive(state.live?0:1)
        :await state.valve.read()
      if(run!==state)return
      const msg=x.active?'Manual · Simulated':state.live?(action==='toggle'?'Off · Stopped early':'Off · Timer finished'):action==='initial'?(cfg.enableControl?'Off · '+minutesLabel(cfg.duration/60)+' selected':'Off · Status only'):''
      paint(x,msg)
    }catch{if(run===state)paint(null,'Status unknown')}
    finally{state.updating=false}
  }
  $('tryWeekly').onclick=weekly
  $('toggle').onclick=()=>frame('toggle')
  $('advance').onclick=()=>frame('skip')
  frame('initial')
  renderTimer=setInterval(()=>frame('tick'),250)
}
$('reset').onclick=()=>{$('scenario').value='good';reset()}
$('scenario').onchange=reset
welcome()
