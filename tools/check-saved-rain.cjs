'use strict'
const {join}=require('node:path')
const {createInterface}=require('node:readline/promises')
const {credit}=require('./forecast-client')
const {savedCheck}=require('./saved-rain.cjs')
const {localReader}=require('./rain-reader.cjs')
const help=[
  'Run in your Homebridge storage directory as its ordinary Linux user.',
  'node /path/to/source/tools/check-saved-rain.cjs --saved-once /path/to/node_modules/homebridge-galcon-garden',
  'Requires the matching installed package, Status only, a linked rain history,',
  'and one saved start later today. This check cannot change watering.'
].join('\n')

function parseArea(line){
  const parts=line.split(',').map(v=>v.trim())
  if(parts.length!==2||!parts.every(v=>/^[+-]?\d{1,3}(?:\.\d)?$/.test(v)))throw Error()
  return {latitude:Number(parts[0]),longitude:Number(parts[1])}
}

function show(p){
  const time=new Intl.DateTimeFormat('en-GB',{timeZone:p.zone,hourCycle:'h23',
    hour:'numeric',minute:'2-digit',second:'2-digit',day:'numeric',month:'short'})
  return [
    'Saved '+p.mode+' plan · timer ending '+p.ending+' · '+p.zone,
    'Start '+time.format(p.slot)+' · '+p.minutes+' min',
    'Check '+time.format(p.due)+' · '+p.minimum+' mm at '+p.chance+'% or higher',
    'Once only. Garden will compare the timer, then send the area '+p.area+' to Open-Meteo.',
    'The provider sees your IP address. No timer or plan is sent. Personal use only.',
    'This is advice only. Check the plan and time zone. Keep Galcon BT closed.',
    'Type CHECK ONCE within one minute to agree, or press Return to cancel > '
  ].join('\n')
}

function describe(result){
  if(result.state==='advice'){
    return [(result.wet?'Rain threshold reached. Check Rain off and Status → Next irrigation in Galcon BT. A pause can affect multiple starts.':
      'Forecast below your rain threshold.'),
      result.mm+' mm counted · peak chance '+result.peak+'% · 12 full hours',
      credit].join('\n')
  }
  const message={
    setup:'Check the matching installation, saved plan, linked rain history and Status only. Allow at least five minutes before a start today.',
    unsupported:'Choose a single weekly start or a three-day cycle starting today on the hour. Duration must be 1–59 minutes.',
    approval:'Approval expired or the saved settings changed.',
    timing:'The check missed its window or the local state changed.',
    plan:'The saved plan could not be confirmed again.',
    timer:'The timer or its saved program could not be verified.',
    forecast:'No usable forecast. Check your settings before deciding.'
  }[result.phase]
  const why=result.state==='possible-pause'?'A pause may be active. Check Rain off in Galcon BT.':
    result.state==='cancelled'?'Check cancelled.':message
  return why+(result.sent?' The forecast request may already have left this host.':' No forecast request sent.')
}

async function main(args){
  if(!args.length||args.length!==2||args[0]!=='--saved-once'){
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
    const input=await terminal.question('Nearby city latitude, longitude (one decimal place) > ',{signal})
    const result=await savedCheck({file,signal,...parseArea(input),
      readerOptions:localReader(args[1],file,signal),
      async confirm(plan){
        const prompt=AbortSignal.any([signal,AbortSignal.timeout(60000)])
        const yes=await terminal.question(show(plan),{signal:prompt})==='CHECK ONCE'
        if(yes)console.log('Leave this terminal open. Plugin Config can stay closed. Control+C cancels a pending check.')
        return yes
      }})
    console.log(describe(result))
    return result.state==='advice'?0:1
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

module.exports={parseArea,show,describe}
