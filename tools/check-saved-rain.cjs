'use strict'
const {join,dirname,basename}=require('node:path')
const {createInterface}=require('node:readline/promises')
const {credit}=require('./forecast-client')
const {savedCheck,verifyRainPlan}=require('./saved-rain.cjs')
const {localReader}=require('./rain-reader.cjs')
const root=dirname(__dirname)
const installed=basename(dirname(root))==='node_modules'
const command=installed?'/path/to/node_modules/homebridge-galcon-garden/tools/check-saved-rain.cjs':
  '/path/to/source/tools/check-saved-rain.cjs'
const target=installed?'':' /path/to/node_modules/homebridge-galcon-garden'
const help=[
  'Run in your Homebridge storage directory as its ordinary Linux user.',
  'node '+command+' --saved-once'+target,
  'node '+command+' --tomorrow-once'+target,
  'Use --saved-once for today or --tomorrow-once for tomorrow in the garden time zone.',
  'Read-only rain review for today or tomorrow',
  'node '+command+' --review-once'+target,
  'node '+command+' --review-tomorrow'+target,
  'Allow at least 91 minutes. This mode checks the control field as well as the plan.',
  'Only the next saved start qualifies. Requires a matching installation, Status only',
  'and a linked rain history. Review the plan before entering a city.',
  'Press Return at either prompt to cancel. This check cannot change watering.'
].join('\n')

function parseArea(line){
  const parts=line.split(',').map(v=>v.trim())
  if(parts.length!==2||!parts.every(v=>/^[+-]?\d{1,3}(?:\.\d)?$/.test(v)))throw Error()
  return {latitude:Number(parts[0]),longitude:Number(parts[1])}
}

function localTime(p){
  return new Intl.DateTimeFormat('en-GB',{timeZone:p.zone,hourCycle:'h23',
    hour:'2-digit',minute:'2-digit',second:'2-digit',day:'numeric',month:'short'})
}

function summary(p){
  return [
    'Saved '+p.mode+' plan · timer ending '+p.ending+' · '+p.zone,
    (p.tomorrow?'Tomorrow · start ':'Start ')+localTime(p).format(p.slot)+' · '+p.minutes+' min',
    'Rain threshold '+p.minimum+' mm at '+p.chance+'% or higher'
  ]
}

function cityPrompt(p){
  return [
    ...summary(p),
    'Local review only. Garden has not checked the timer or requested weather.',
    'Choose a nearby city. This terminal may keep what you type in scrollback.',
    'The next step shows the area to share with Open-Meteo before you decide.',
    'Press Return to finish here, or enter latitude, longitude within one minute (one decimal place) > '
  ].join('\n')
}

function show(p){
  return [
    ...summary(p),
    'Check '+localTime(p).format(p.due),
    ...(p.verifyRain?[
      'Read-only review of one possible skip. Following start '+localTime(p).format(p.following)+'.',
      'Garden will also check the rain fields. If wet, two more connections will check again.',
      'Each connection can briefly delay another timer request.'
    ]:[]),
    'Once only. Garden will compare the timer, then send the area '+p.area+' to Open-Meteo.',
    'The provider sees your IP address. No timer or plan is sent. Personal use only.',
    'This is advice only. Check the plan and time zone. Keep Galcon BT closed.',
    'Type '+(p.verifyRain?'REVIEW ONCE':'CHECK ONCE')+' within one minute to agree, or press Return to cancel > '
  ].join('\n')
}

function describe(result){
  if(result.state==='reviewed'){
    const date=localTime(result)
    return [
      'Rain threshold reached for '+date.format(result.slot)+' · '+result.zone+'.',
      result.mm+' mm counted · peak chance '+result.peak+'% · 12 full hours',
      'Three stored-program comparisons matched. All rain field readings were clear.',
      'Only this start falls in both windows, through local midnight or for 24 hours. Next planned start '+date.format(result.following)+'.',
      'This cannot prove the active mode or when Rain Off would expire. Watering is unchanged.',
      credit
    ].join('\n')
  }
  if(result.state==='advice'){
    return [(result.wet?'Rain threshold reached. Check Rain off and Status → Next irrigation in Galcon BT. A pause can affect multiple starts.':
      'Forecast below your rain threshold.'),
      result.mm+' mm counted · peak chance '+result.peak+'% · 12 full hours',
      credit].join('\n')
  }
  const message={
    setup:'Check the matching installation, Status only, saved plan, Rain advice and linked rain history.',
    installation:'The installed plugin could not be confirmed. Check the installation before a new review.',
    start:'Check the next saved start in the garden time zone. Allow at least five minutes for advice or 91 minutes for the one-day review.',
    area:'City entry expired or invalid. Use latitude, longitude with at most one decimal place.',
    review:'The local review expired or the saved settings changed.',
    unsupported:'Choose a single Weekly start or a three-day cycle starting on the selected date on the hour. Duration must be 1–59 minutes.',
    approval:'Approval expired or the saved settings changed.',
    timing:'The check missed its window or the local state changed.',
    plan:'The saved plan could not be confirmed again.',
    timer:'The timer or its saved program could not be verified.',
    forecast:'No usable forecast. Check your settings before deciding.'
  }[result.phase]
  const why=result.state==='no-link'?'Garden could not confirm a Bluetooth connection. No status request was sent for this comparison. Close Galcon BT and check Bluetooth range from the server.':
    result.state==='reader-busy'?'The timer reader is busy or unavailable. If another check is running, wait for it to finish before reviewing this plan again.':
    result.state==='possible-pause'?'A pause may be active. Check Rain off in Galcon BT.':
    result.state==='cancelled'?'Check cancelled.':message
  return why+(result.sent?' The forecast request may already have left this host.':' No forecast request sent.')
}

async function main(args){
  const verifyRain=['--review-once','--review-tomorrow'].includes(args[0])
  if(args.length!==(installed?1:2)||(!verifyRain&&!['--saved-once','--tomorrow-once'].includes(args[0]))){
    console.log(help)
    return args.length?1:0
  }
  if(!process.stdin.isTTY||!process.stdout.isTTY||process.platform!=='linux'||!process.getuid()){
    console.log(help)
    return 1
  }
  const file=join(process.cwd(),'config.json'),controller=new AbortController()
  const {signal}=controller,stop=()=>controller.abort()
  const terminal=createInterface({input:process.stdin,output:process.stdout,historySize:0})
  const events=['SIGINT','SIGHUP','SIGTERM']
  for(const event of events)process.on(event,stop)
  terminal.once('SIGINT',stop).once('close',stop)
  try{
    const run=verifyRain?verifyRainPlan:savedCheck
    const result=await run({file,signal,tomorrow:['--tomorrow-once','--review-tomorrow'].includes(args[0]),
      readerOptions:localReader(installed?root:args[1],file,signal,verifyRain),
      async chooseArea(plan){
        const prompt=AbortSignal.any([signal,AbortSignal.timeout(60000)])
        const input=await terminal.question(cityPrompt(plan),{signal:prompt})
        return input.trim()===''?null:parseArea(input)
      },
      async confirm(plan){
        const prompt=AbortSignal.any([signal,AbortSignal.timeout(60000)])
        const yes=await terminal.question(show(plan),{signal:prompt})===(verifyRain?'REVIEW ONCE':'CHECK ONCE')
        if(yes)console.log('Leave this terminal open. Plugin Config can stay closed. Control+C cancels a pending check.')
        return yes
      }})
    console.log(describe(result))
    return ['advice','reviewed'].includes(result.state)?0:1
  }finally{
    stop()
    terminal.close()
    for(const event of events)process.removeListener(event,stop)
  }
}
if(require.main===module)main(process.argv.slice(2)).then(code=>{process.exitCode=code},()=>{
  console.error('Check closed. Use an interactive terminal and a city area with at most one decimal place.')
  process.exitCode=1
}).finally(()=>console.log('Garden sent no watering, pause or program changes.'))

module.exports={parseArea,cityPrompt,show,describe}
