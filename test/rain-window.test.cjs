'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const fs=require('node:fs')
const {join}=require('node:path')
const Draft=require('../demo/draft'),Plan=require('../demo/planner'),Rain=require('../demo/rain')
const Provider=require('../tools/forecast-client')
const Window=require('../demo/rain-window')(Plan,Draft,Rain,Provider)
const now=Date.UTC(2026,0,1,5)
test('both area checkboxes describe sharing and retention before consent',()=>{
  for(const [file,policy,control,area] of [
    ['demo/Galcon-Rain-Check.html','privacy','consent','rounded'],
    ['homebridge-ui/public/index.html','areaPrivacy','areaConsent','areaStatus']
  ]){
    const page=fs.readFileSync(join(__dirname,'..',file),'utf8')
    const notice=page.match(new RegExp('<p[^>]* id="'+policy+'">([^<]+)</p>'))
    a.ok(notice,file)
    a.match(notice[1],/Open-Meteo.*rounded.*IP address.*logs.*coordinates.*90 days/i)
    const consent=page.match(new RegExp('<input id="'+control+'"[^>]+>'))
    a.ok(consent&&consent.index>notice.index,file)
    a.ok(consent[0].includes('aria-describedby="'+policy+' '+area+'"'),file)
  }
})
test('the full editors carry the exact sample Rain check file without activating it',()=>{
  const expected=fs.readFileSync(join(__dirname,'../demo/Galcon-Rain-Check.html'))
  for(const file of ['demo/Galcon-Plugin-Config.html','demo/Galcon-Setup-Preview.html','homebridge-ui/public/index.html']){
    const page=fs.readFileSync(join(__dirname,'..',file),'utf8')
    const data=[...page.matchAll(/const rainCheckFile='([A-Za-z0-9+/]+=*)'/g)]
    a.equal(data.length,1,file)
    a.ok(data[0][1]===expected.toString('base64'),file)
    a.equal(page.split('id="getRainCheck"').length,2)
    if(file.startsWith('homebridge-ui/')){
      const [match,...extra]=page.matchAll(/^      frame\.srcdoc=(.+)$/gm)
      a.ok(match)
      a.equal(extra.length,0)
      const frame=JSON.parse(match[1])
      const body=frame.match(/<script>([\s\S]+)<\/script>/)[1]
      const digest=require('node:crypto').createHash('sha256').update(body).digest('base64')
      a.ok(frame.includes("default-src 'none'; connect-src https://api.open-meteo.com; "+
        "script-src 'sha256-"+digest+"'; base-uri 'none'; form-action 'none'"))
      a.equal(body,fs.readFileSync(join(__dirname,'../demo/area-provider.js'),'utf8')
        .replace('__PROVIDER__',fs.readFileSync(join(__dirname,'../tools/forecast-client.js'),'utf8')))
      a.match(page,/setAttribute\('sandbox','allow-scripts'\)/)
      a.doesNotMatch(page.replace(match[0],''),/api\.open-meteo\.com|\b(fetch|WebSocket|XMLHttpRequest|sendBeacon|eval)\b|window\.open\s*\(|\bsrcdoc\s*=/)
    }else{
      a.doesNotMatch(page,/areaConsent|areaPanel|api\.open-meteo\.com|\b(?:fetch|eval|window\.open)\s*\(|\bsrcdoc\s*=/,file)
    }
  }
})
function plan(){
  return {version:1,mode:'weekly',zone:'UTC',minutes:10,plan:{days:[0,1,2,3,4,5,6],starts:['07:30',null,null,null]},
    rain:{enabled:true,minimum:2,chance:60}}
}
const options=()=>({draft:plan(),now,area:' 52.52, 13.41 ',consent:true,later:true})

test('rain page rejects missing consent, invalid areas, disabled advice and overlapping starts',()=>{
  for(const area of ['','0','1,','x,-73','90.01,0','0,180.01','0,-180.001','6e1,7','80,11?name=demo','52, 13, 6','x'.repeat(45),undefined]) {
    a.equal(Window.coordinates(area),null)
    a.throws(()=>Window.start({...options(),area}))
  }
  const opts=options()
  for(const consent of [undefined,false,'true',1])a.throws(()=>Window.start({...opts,consent}))
  opts.draft.rain.enabled=false
  a.throws(()=>Window.start(opts))
  opts.draft.rain.enabled=true
  opts.draft.plan.starts[2]='07:35'
  a.throws(()=>Window.start(opts))
})

test('the forecast URL has only a rounded location and fixed public forecast fields',()=>{
  const job=Window.start(options())
  a.ok(Object.isFrozen(job))
  const url=new URL(job.url)
  a.equal(url.origin,'https://api.open-meteo.com')
  a.equal(url.pathname,'/v1/forecast')
  a.deepEqual([...url.searchParams],[
    ['latitude','52.5'],['longitude','13.4'],['forecast_days','7'],['timeformat','unixtime'],
    ['timezone','GMT'],['hourly','precipitation_probability,rain,showers'],['precipitation_unit','mm']])
  a.equal(Window.start({...options(),later:false}).at,now)
})
test('selecting a forecast lead changes only the alarm, with the same start, area and one-minute window',()=>{
  const values=[5,10,15,30,45,60,90]
  a.deepEqual(Window.leads,values)
  a.ok(Object.isFrozen(Window.leads))
  const opts=options(),original=Window.start(opts)
  for(const lead of values){
    a.equal(Window.leadMinutes(String(lead)),lead)
    const job=Window.start({...opts,lead})
    a.equal(original.slot,job.slot)
    a.equal(original.url,job.url)
    a.equal(job.at,job.slot-lead*60000)
    a.equal(Window.permitted(job,opts.draft,job.at-1),false)
    a.ok(Window.permitted(job,opts.draft,job.at))
    a.ok(Window.permitted(job,opts.draft,job.at+59999))
    a.equal(Window.permitted(job,opts.draft,job.at+60000),false)
    a.throws(()=>Window.start({...opts,lead,now:job.at+1}),/window/)
    a.equal(Window.start({...opts,lead,later:false}).at,now)
  }
  for(const raw of [undefined,null,true,false,{},5,'05','5 ','5.0','5e0','','30\n','-5','60m','120']){
    a.equal(Window.leadMinutes(raw),null)
  }
  for(const lead of [null,'30',{},[5],true,NaN,Infinity,5.1,0,-5,4,55,91,120])
    a.throws(()=>Window.start({...opts,lead}),/lead/)
})
test('a Cyclic delay across midnight can be armed at most 24 elapsed hours ahead',()=>{
  const opts=options()
  opts.draft.mode='cyclic'
  opts.draft.plan={first:'2026-01-02',at:'00:20',unit:'days',every:3}
  const at=Date.UTC(2026,0,1,22,50)
  a.equal(Window.start({...opts,lead:90,now:at-86400000}).at,at)
  a.throws(()=>Window.start({...opts,lead:90,now:at-86400001}),/window/)
  a.throws(()=>Window.start({...opts,lead:15,now:at-86400000}),/window/)
})
test('one delayed check is bound to a single upcoming slot and expires after a minute',()=>{
  const opts=options(),job=Window.start(opts)
  a.equal(job.at,now+7200000)
  a.equal(job.slot,job.at+1800000)
  for(const d of [-7200000,-1,0,32000,59999,60000,1800000,86400000])
    a.equal(Window.permitted(job,opts.draft,job.at+d),d>=0&&d<60000)
  const changed=plan()
  changed.plan.starts[0]='07:31'
  a.equal(Window.permitted(job,changed,job.at),false)
  changed.rain.enabled=false
  a.equal(Window.permitted(job,changed,job.at),false)
  a.throws(()=>Window.start({...opts,now:job.at+1}))
  opts.draft.plan.days=[6]
  a.throws(()=>Window.start(opts))
})
test('elapsed time prevents wall clock rollback and requests cannot exceed seven UTC dates',()=>{
  a.ok(Window.clockOK(now,100,now+3600000,3600100))
  a.equal(Window.clockOK(now,100,now+3600000,7200100),false)
  a.equal(Window.clockOK(now,100,now-1,101),false)
  const end=Date.UTC(2026,0,7,11,0)
  a.equal(Window.covered({utc:end},now),true)
  a.equal(Window.covered({utc:end+1},now),false)
  const opts=options()
  opts.draft.mode='cyclic'
  opts.draft.plan={first:'2026-01-30',at:'07:30',unit:'days',every:30}
  a.throws(()=>Window.start({...opts,later:false}),/coverage/)
})
test('no scheduled check at a missing, repeated or shifting local clock time',()=>{
  for(const [date,at] of [['2026-03-29','02:10'],['2026-10-25','02:45'],['2026-03-29','01:55']]){
    const opts=options()
    opts.now=Date.parse(date+'T00:00:00Z')-3*3600000
    opts.draft.zone='Europe/Berlin'
    opts.draft.plan.starts[0]=at
    a.throws(()=>Window.start(opts),/clock/)
    const [row]=Window.report(opts.draft,opts.now,null)
    a.equal(row.decision,'review')
    a.equal(row.bars,undefined)
  }
})
test('sample, real and expired advice use the same full-hour thresholds',()=>{
  const opts=options()
  const rows=Window.report(opts.draft,now,null)
  a.deepEqual(rows.map(r=>r.decision),['skip','clear','clear'])
  a.equal(rows[0].bars.length,12)
  a.equal(rows[0].bars[0].from,Date.UTC(2026,0,1,8))
  const t=Date.UTC(2026,0,1,7)
  const data=Rain.example(rows[0].utc,'rain')
  const h=data.payload.hourly
  h.time.unshift(t/1000+3600)
  for(const key of ['rain','showers','precipitation_probability']) h[key].unshift(99)
  const file=Rain.encodeForecast({...data,received:t})
  const [first,next]=Window.report(opts.draft,t,file)
  a.equal(first.mm,3.2)
  a.equal(first.decision,'skip')
  a.equal(next.decision,'review')
  a.equal(next.reason,'coverage')
  opts.draft.rain.chance=90
  a.equal(Window.report(opts.draft,t,file)[0].decision,'clear')
  a.throws(()=>Window.report(opts.draft,t+Rain.maxAge+1,file),/stale/)
  a.throws(()=>Window.report(opts.draft,t-1,file),/stale/)
})
// Hour-ending labels in UTC, including the first hour of the next day.
function chartFile(lastHour=25){
  const {payload}=Rain.example(now,'dry')
  const ends=Array.from({length:lastHour-5},(_,i)=>i+6)
  const data={7:[100,10,0],8:[60,1.25,0.75],11:[59,50,1],19:[80,0.75,0.25],
    22:[90,0.5,0.25],25:[95,0,1.25]}
  const series=index=>ends.map(t=>data[t]?.[index]??0)
  payload.hourly={time:ends.map(t=>Date.UTC(2026,0,1,t)/1000),
    precipitation_probability:series(0),rain:series(1),showers:series(2)}
  return Rain.encodeForecast({received:now,payload})
}
test('each cyclic chart uses its own twelve full hours including starts needing a later refresh',()=>{
  const draft={...plan(),mode:'cyclic',plan:{first:'2026-01-01',at:'07:00',every:3,unit:'hours'}}
  const rows=Window.report(draft,now,chartFile())
  a.deepEqual(rows.map(r=>[r.at,r.decision,r.mm,r.peak,!!r.refreshBeforeStart]),[
    ['07:00','skip',3,80,false],['10:00','clear',1.75,90,true],['13:00','skip',3,95,true]])
  for(const [i,row] of rows.entries()){
    a.equal(row.bars?.length,12,row.at)
    a.deepEqual(row.bars.map(b=>b.from),Array.from({length:12},(_,h)=>Date.UTC(2026,0,1,7+i*3+h)))
    a.equal(row.bars.reduce((n,b)=>n+(b.chance>=60?b.mm:0),0),row.mm)
    a.equal(Math.max(...row.bars.map(b=>b.chance)),row.peak)
  }
  a.deepEqual(rows[0].bars[0],{from:Date.UTC(2026,0,1,7),mm:2,chance:60})
  a.deepEqual(rows[1].bars[0],{from:Date.UTC(2026,0,1,10),mm:51,chance:59})
  a.deepEqual(rows[2].bars[11],{from:Date.UTC(2026,0,2,0),mm:1.25,chance:95})
})
test('weekly starts sharing a window have matching charts for both sample and supplied weather',()=>{
  const draft=plan()
  draft.plan.starts=['07:00','06:05',null,'06:40']
  for(const forecast of [null,chartFile()]){
    const rows=Window.report(draft,now,forecast)
    a.deepEqual(rows.map(r=>r.number),[2,4,1])
    a.equal(rows[0].bars.length,12)
    a.equal(rows[0].bars[0].from,Date.UTC(2026,0,1,7))
    for(const row of rows.slice(1))a.deepEqual(row.bars,rows[0].bars)
  }
})
test('overlapping sample windows agree hour by hour and the selected forecast survives midnight',()=>{
  const draft={...plan(),minutes:10,plan:{days:[0,1,2,3,4,5,6],starts:['23:50','00:30',null,null]}}
  const before=Date.UTC(2027,0,1,23,49),after=Date.UTC(2027,0,2,0,3)
  const [first,second]=Window.report(draft,before,null)
  a.equal(first.at,'23:50')
  a.equal(second.at,'00:30')
  a.deepEqual(first.bars.slice(1),second.bars.slice(0,11))
  a.deepEqual(Window.report(draft,after,null)[0],second)
  draft.rain.chance=90
  const [changed]=Window.report(draft,after,null)
  a.deepEqual(changed.bars,second.bars)
  a.equal(changed.mm,0)
})
test('an incomplete last hour or disabled advice cannot inherit another start’s bars',()=>{
  const draft=plan()
  draft.plan.starts=['07:00','10:00','13:00',null]
  const rows=Window.report(draft,now,chartFile(24))
  a.equal(rows[2].reason,'coverage')
  a.deepEqual(rows.map(r=>[r.decision,r.bars?.length]),[['skip',12],['clear',12],['review',undefined]])
  draft.rain.enabled=false
  for(const row of Window.report(draft,now,chartFile())){
    a.equal(row.decision,'off')
    a.equal(row.bars,undefined)
  }
})
test('cyclic draft retains the original calendar anchor and skips no cycles on the device',()=>{
  const opts=options()
  opts.draft.mode='cyclic'
  opts.draft.plan={first:'2025-12-29',at:'07:30',unit:'days',every:3}
  const first=Window.start(opts)
  a.equal(first.at,Date.UTC(2026,0,1,7))
  a.deepEqual(Window.report(opts.draft,now,null).map(r=>r.date),['2026-01-01','2026-01-04','2026-01-07'])
})
test('weather reader refuses wrong MIME types, malformed UTF-8, oversize chunks and aborted reads',async()=>{
  const args=[Window.start(options()).url]
  for(const [body,type] of [[new Uint8Array(65537)],['{}','application/jsonp'],[Uint8Array.from([34,255,34])],['{"x":1,"\\u0078":2}']]){
    const response=new Response(body,{headers:{'Content-Type':type||'application/json'}})
    await a.rejects(Provider.download(...args,async()=>response))
  }
  const ac=new AbortController()
  const get=async(url,opts)=>{
    a.equal(opts.credentials,'omit')
    a.equal(opts.redirect,'error')
    a.equal(opts.referrerPolicy,'no-referrer')
    a.equal(opts.cache,'no-store')
    ac.abort()
    return Response.json({})
  }
  await a.rejects(Provider.download(...args,get,ac.signal))
})
test('only the separate opt-in page allows weather requests',()=>{
  for(const name of ['Galcon-Plugin-Config','Galcon-Setup-Preview','Galcon-Rain-Check']){
    const html=fs.readFileSync(join(__dirname,'../demo/'+name+'.html'),'utf8')
    if(name==='Galcon-Rain-Check'){
      const footer=html.match(/<footer>(.*?)<\/footer>/s)[1]
      for(const url of ['https://open-meteo.com/','https://creativecommons.org/licenses/by/4.0/']){
        a.ok(footer.includes('href="'+url+'" rel="noreferrer"'))
      }
      a.match(footer,/Garden calculates/)
      a.match(html,/connect-src https:\/\/api\.open-meteo\.com;/)
      a.doesNotMatch(html,/navigator\.|localStorage|sessionStorage|new WebSocket|window\.homebridge|\bsrc=/)
    }else{
      a.match(html,/connect-src 'none'/)
      a.doesNotMatch(html,/window\.fetch/)
    }
  }
})
