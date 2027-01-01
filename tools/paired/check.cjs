'use strict'

// Make one disposable pairing. Every case boots in its own empty process
// with a private copy. Never relay raw HomeKit logs to a CI job.
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const elapsed = process.argv[2] === '--elapsed'
const controlsOnly = process.argv[2] === '--controls'
const repo = path.resolve(__dirname,'../..')

// The quiet workflow exposes the parent exit code only. Keep those codes
// independent of child exit values, paths, line numbers and raw diagnostics.
let code=20
const warningCode={'pairing-length':41,events:42,characteristic:43,runtime:44,unclassified:45}
const scenarioCode={
  setup:22,controls:51,pending:52,'pending-listener':53,'pending-event':54,
  'pending-recovery':55,'pending-second':56,race:57,late:58,resident:59,
  'resident-manual':60,returning:61,monitor:62,'shared-overview':63,
  'separate-overview':64,'shared-full':65,'separate-full':66,'fault-return':67,'pending-reader':68,'ordinary-reader':69,
  'lost-idle':70,'lost-manual':71
}

const cases = []
if (!elapsed && process.argv[2]!=='--pending') cases.push(['controls',false])
if (!elapsed && !controlsOnly) cases.push(['pending',true],['pending-listener',true],['pending-event',true],['pending-recovery',true],['pending-second',true])
if (!controlsOnly && process.argv[2]!=='--pending') {
  if (!elapsed) cases.push(['race',true])
  cases.push(['late',true],['resident',true],['resident-manual',true],['returning',true],['monitor',true])
  for (const overviewOnly of [true,false]) {
    for (const mode of ['shared','separate']) cases.push([mode,overviewOnly])
  }
  cases.push(['fault-return',false])
}
if (!elapsed && !controlsOnly) cases.push(['pending-reader',true],['ordinary-reader',true],
  ['lost-idle',true],['lost-manual',true])
function runChild({host,hb,warnings,records},mode,overviewOnly) {
  const view=mode==='shared' || mode==='separate'
  const scenario=view ? mode+(overviewOnly?'-overview':'-full') : mode
  code=21
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'test-garden-'))
  try {
    assert.equal(fs.statSync(dir).mode & 0o077,0)
    code=23
    for (const [name,data] of records) fs.writeFileSync(path.join(dir,name),data,{mode:0o600,flag:'wx'})
    assert.ok(Object.hasOwn(scenarioCode,scenario))
    code=scenarioCode[scenario]
    const args = []
    if (Number(process.versions.node.split('.')[0]) >= 26) {
      args.push('--permission','--allow-net',
        '--allow-fs-read='+repo,'--allow-fs-read='+path.dirname(host),
        '--allow-fs-read='+dir,'--allow-fs-write='+dir)
    }
    const result = spawnSync(process.execPath,[...args,path.join(__dirname,'client.cjs')],{
      cwd:dir, encoding:'utf8', timeout:elapsed ? 100000 : 40000,
      env:{HOME:dir, TMPDIR:dir, HOMEBRIDGE_ROOT:host, SOCKET_MODE:mode,
        OVERVIEW_ONLY:overviewOnly?'yes':'no', TIMING:elapsed?'elapsed':'short'}
    })
    if (result.error || result.signal || result.status !== 0) throw Error('Child failed')
    try { warnings(result.stderr,scenario,hb) }
    catch (error) {
      code=Object.hasOwn(warningCode,error.category)?warningCode[error.category]:45
      throw error
    }
    code=24
    assert.ok(result.stdout === 'checked\n','Unexpected test output')
    if (mode==='setup') {
      // Copy only the pairing records. Never inherit another test's
      // accessory cache, timer state, subscriptions or live connection.
      code=23
      const names=fs.readdirSync(dir).filter(name=>name==='controller.json' ||
        /^AccessoryInfo\.02[A-F0-9]{10}\.json$/.test(name))
      assert.ok(names.length===2 && names.includes('controller.json'))
      for(const name of names){
        const file=path.join(dir,name), stat=fs.lstatSync(file)
        assert.ok(stat.isFile() && stat.nlink===1 && (stat.mode&0o077)===0 && stat.size>0 && stat.size<=16384)
        records.push([name,fs.readFileSync(file)])
      }
    }
  } finally {
    try { fs.rmSync(dir,{recursive:true,force:true}) }
    catch (error) { code=26; throw error }
  }
}

function run() {
  const host = fs.realpathSync(process.env.HOMEBRIDGE_ROOT || '/usr/local/lib/node_modules/homebridge')
  const hb = JSON.parse(fs.readFileSync(path.join(host,'package.json'),'utf8'))
  assert.equal(hb.name,'homebridge')
  assert.ok(require('./host.cjs')(hb.version,process.versions.node),'Unsupported paired host fixture')
  assert.ok(process.argv.length === 2 || (process.argv.length === 3 && ['--elapsed','--controls','--pending'].includes(process.argv[2])))
  const records=[]
  const context={host,hb,records,warnings:require('./diagnostics.cjs')}
  try {
    runChild(context,'setup',false)
    for (const [mode,overviewOnly] of cases) {
      runChild(context,mode,overviewOnly)
      report(mode,overviewOnly)
    }
  } finally {
    for (const [,data] of records) data.fill(0)
  }

  function report(mode,overviewOnly) {
    // Only report a passed scenario once its private directory has been removed.
    if (mode==='controls') console.log('Homebridge '+hb.version+' · paired controls · both field orders, lost acknowledgments and expiry without a client read passed with a simulated timer')
    else if (mode==='pending' || mode==='pending-listener') console.log('Homebridge '+hb.version+
      ' · pending connection lost at '+(mode==='pending'?2:3.6)+' s · one paired GET received a fresh simulated countdown · 3 expected slow-read warnings · no commands')
    else if (mode==='pending-second') console.log('Homebridge '+hb.version+' · subscribed second GET recovered a simulated countdown after the first opening failed · 3 expected slow-read warnings · no commands')
    else if (mode==='pending-recovery') console.log('Homebridge '+hb.version+' · two failed openings · later GET and events confirmed simulated idle on the same connection · 3 expected slow-read warnings · no commands')
    else if (mode==='pending-event' || mode==='pending-reader' || mode==='ordinary-reader') console.log('Homebridge '+hb.version+
      ' · '+(mode==='ordinary-reader'?'ordinary':'pending')+' connection lost at '+(mode==='pending-event'?3.6:5.4)+' s · paired listener received the simulated countdown after a failed GET · 3 expected slow-read warnings · no commands')
    else if (mode==='lost-idle' || mode==='lost-manual') console.log('Homebridge '+hb.version+
      ' · pending loss after timeout · subscribed overview received simulated '+(mode==='lost-idle'?'idle':'countdown')+
      ' without a second GET · 3 expected slow-read warnings · no commands')
    else if (mode==='race') console.log('Homebridge '+hb.version+' · two overlapping connections · three idle fields recovered · simulated time · no commands')
    else if (mode==='fault-return') console.log('Homebridge '+hb.version+' · late reader received four fields including fault clearance · '+
      (elapsed ? 4 : 0)+' expected slow-read warnings · no commands')
    else if (mode==='returning') console.log('Homebridge '+hb.version+' · returning reader recovered Active after a subscription gap · '+
      (elapsed ? 3 : 0)+' expected slow-read warnings · no commands')
    else if (mode==='monitor') console.log('Homebridge '+hb.version+' · delayed reader received three fields on the next verified idle only · '+
      (elapsed ? 3 : 0)+' expected slow-read warnings · no commands')
    else if (mode==='resident-manual') console.log('Homebridge '+hb.version+' · existing listener received 58 s and late reader 57 s · '+
      (elapsed ? 3 : 0)+' expected slow-read warnings · no commands')
    else if (mode==='resident') console.log('Homebridge '+hb.version+' · existing listener and late reader each received all three fields once · '+
      (elapsed ? 3 : 0)+' expected slow-read warnings · no commands')
    else if (mode==='late') console.log('Homebridge '+hb.version+' · first subscription after verified idle · three fields recovered without another read · '+
      (elapsed ? 3 : 0)+' expected slow-read warnings · no commands')
    else if (overviewOnly) console.log('Homebridge '+hb.version+' · '+mode+' connection · 3 cold visits without fault subscription or second read · '+
      (elapsed ? 9 : 0)+' expected slow-read warnings · no commands')
    else console.log('Homebridge '+hb.version+' · '+mode+' connection · 8 paired visits passed · '+
      (elapsed ? 21 : 0)+' expected slow-read warnings · no commands')
  }
}

try { run() }
catch {
  process.exitCode=code
  console.error('Paired check failed with code '+code)
}
