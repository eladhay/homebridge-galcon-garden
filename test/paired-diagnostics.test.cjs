'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const check=require('../tools/paired/diagnostics.cjs')

const modern={version:'2.5.1'}
const legacy={version:'1.8.4'}
const banner='(node:42) ExperimentalWarning: The flag --allow-net is under experimental phase.\n'+
  '(Use `node --trace-warnings ...` to show where the warning was created)\n'
const optional="Error importing hap-matter-bridge reason: Cannot find module 'hap-matter-bridge.node'\n"+
  "  code: 'MODULE_NOT_FOUND'\n}\n"
const notice='getA: client key length 248 is less than the recommended 256 bits'
const privateText='FICTIONAL-DO-NOT-PRINT'
function rejected(input,category,count=1,host=modern) {
  // Compare only the fixed result. Never use a raw diagnostic as the test name.
  const expected='Unexpected test host diagnostics · shared · '+category+' · lines '+count
  assert.throws(()=>check(input,'shared',host),err=>err.message===expected)
}

test('pairing length notices have a fixed label and still fail the host check',()=>{
  rejected(notice+'\n','pairing-length')
  rejected(banner+notice+'\r\n','pairing-length')
  rejected(optional+notice,'pairing-length',1,legacy)
  for(const other of [notice+privateText,privateText+notice,notice.replace('248','?'),notice+' ']){
    rejected(other,'unclassified')
  }
  rejected(notice+'\n'+privateText,'unclassified',2)
})
test('a known startup notice cannot hide later errors in a paired simulation',()=>{
  check('','shared',modern)
  check(banner,'shared',modern)
  check(banner+optional,'shared',legacy)
  rejected(optional,'unclassified',3)
  rejected(banner+optional+privateText,'unclassified',1,legacy)
  rejected('Error when sending event notifications: '+privateText,'events')
  rejected('HAP-NodeJS WARNING: '+privateText,'characteristic')
  rejected('(node:20) DeprecationWarning: '+privateText,'runtime')
})

// Exercise the real parent and temporary files with a fake child. The
// records are labels, never client data. This test opens no sockets.
// The VM mocks both the Homebridge package and process. Keep them a supported
// pair regardless of which Node version is running the outer test.
function suite(flag,failAt,expected,visits,host=modern,node='22.12.0') {
  const fs=require('node:fs'), path=require('node:path')
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'test-loopback-owner-'))
  const file=require.resolve('../tools/paired/check.cjs')
  const local=require('node:module').createRequire(file)
  const dirs=new Set(), modes=[], output=[], scenarios=[]
  const accessory='AccessoryInfo.02'+'A'.repeat(10)+'.json'
  const labels=[accessory,'controller.json']
  const child=(_exe,_args,{cwd,env})=>{
    const mode=env.SOCKET_MODE
    assert.ok(!dirs.has(cwd) && path.dirname(cwd)===fs.realpathSync(root))
    for (const prior of dirs) assert.ok(!fs.existsSync(prior))
    dirs.add(cwd)
    assert.ok(cwd===env.HOME && cwd===env.TMPDIR)
    assert.equal(fs.statSync(cwd).mode&0o077,0)
    modes.push(mode)
    scenarios.push(mode+'-'+env.OVERVIEW_ONLY)
    if (mode==='setup') {
      assert.deepEqual(fs.readdirSync(cwd),[])
      for (const name of labels) {
        if (failAt==='missing' && name===accessory) continue
        fs.writeFileSync(path.join(cwd,name),privateText,{mode:0o600})
        if (failAt==='permissions') fs.chmodSync(path.join(cwd,name),0o640)
      }
      fs.writeFileSync(path.join(cwd,'unrelated.json'),'never transfer')
    } else {
      assert.deepEqual(fs.readdirSync(cwd).sort(),labels)
      for (const name of labels) {
        const p=path.join(cwd,name)
        assert.ok((fs.statSync(p).mode&0o077)===0 && fs.readFileSync(p,'utf8')===privateText)
        fs.writeFileSync(p,'discard at shutdown')
      }
    }
    if (failAt==='startup' && mode!=='setup') return {status:1,stderr:privateText}
    return {status:0,stdout:'checked\n',stderr:mode===failAt?notice:''}
  }
  const load=name=>name==='node:child_process'?{spawnSync:child}:
    name==='node:os'?{tmpdir:()=>root}:local(name)
  try {
    fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'homebridge',...host}))
    const launch=require('node:vm').compileFunction(fs.readFileSync(file,'utf8'),
      ['require','__dirname','process','console'])
    const run=()=>launch(load,path.dirname(file),{
      env:{HOMEBRIDGE_ROOT:root},execPath:process.execPath,versions:{node},
      argv:[process.execPath,file,...flag]
    },{log:message=>output.push(message)})
    if (expected) assert.throws(run,e=>e.message===expected)
    else run()
    assert.equal(modes[0],'setup')
    assert.equal(modes.filter(m=>m==='setup').length,1)
    assert.equal(modes.length,visits+1)
    const pending=['pending-yes','pending-listener-yes','pending-event-yes','pending-recovery-yes','pending-second-yes']
    const elapsed=['late-yes','resident-yes','resident-manual-yes','returning-yes','monitor-yes',
      'shared-yes','separate-yes','shared-no','separate-no']
    const matrix={'--pending':pending,'--elapsed':elapsed,'--controls':['controls-no'],
      default:['controls-no',...pending,'race-yes',...elapsed]}
    assert.deepEqual(scenarios,['setup-no',...matrix[flag[0]??'default'].slice(0,visits)])
    assert.equal(output.length,expected?0:visits)
    assert.ok(output.every(line=>!line.includes(privateText)))
    assert.deepEqual(fs.readdirSync(root),['package.json'])
  } finally { fs.rmSync(root,{recursive:true,force:true}) }
}

test('one setup per invocation and a pristine private copy per scenario',()=>{
  suite(['--controls'],null,null,1,legacy,'20.20.2')
  suite(['--controls'],null,null,1,{version:'2.6.0'},'26.0.0')
  for (const [flag,count] of [[[],16],[['--controls'],1],[['--pending'],5],[['--elapsed'],9]]) {
    suite(flag,null,null,count)
  }
})

test('setup failures and scenario warnings clean up without retry or disclosure',()=>{
  suite([],'setup','Unexpected test host diagnostics · setup · pairing-length · lines 1',0)
  suite([],'missing','Cannot load disposable pairing',0)
  suite([],'permissions','Cannot load disposable pairing',0)
  suite([],'controls','Unexpected test host diagnostics · controls · pairing-length · lines 1',1)
  suite([],'startup','Paired test failed at controls · startup (1)',1)
})

// Execute the restart parent with real temporary files and simulated process
// results. Only its fixed numeric categories may reach the upgrade runner.
function restartFailure(fault, result) {
  const fs=require('node:fs'), path=require('node:path')
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'test-restart-'))
  const file=require.resolve('../tools/paired/restart.cjs')
  const local=require('node:module').createRequire(file)
  const calls=[], marks=[]
  const child=(_exe,args)=>{
    const step=args[args.length-1]
    calls.push(step)
    if(step===fault)return result
    return {status:0,stdout:'checked\n',stderr:''}
  }
  const load=name=>name==='node:child_process'?{spawnSync:child}:local(name)
  try {
    fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name:'homebridge',...modern}))
    const mock={}
    const launch=require('node:vm').compileFunction(fs.readFileSync(file,'utf8'),
      ['require','__dirname','module','process'])
    launch(load,path.dirname(file),mock,{versions:{node:'24.0.0'},execPath:process.execPath})
    const restart=mock.exports(dir,dir,code=>marks.push(code))
    assert.throws(()=>['initial','upgrade','rollback'].forEach(restart),
      error=>!error.message.includes(privateText))
    assert.equal(calls[calls.length-1],fault)
    return marks[marks.length-1]
  } finally {fs.rmSync(dir,{recursive:true,force:true})}
}

test('each failed paired boot stops immediately and identifies its stage',()=>{
  const steps=['initial','upgrade','restart','disabled','status','recovery','rollback']
  for(const [index,step] of steps.entries()){
    assert.equal(restartFailure(step,{status:99,stderr:privateText}),31+index)
  }
  assert.equal(restartFailure('upgrade',{status:0,stderr:'',stdout:privateText}),32)
  assert.equal(restartFailure('rollback',{status:null,signal:'SIGTERM',stderr:notice}),37)
})

test('restart warnings stay fatal and use fixed codes without forwarding child text',()=>{
  const code=stderr=>restartFailure('initial',{status:0,stdout:'checked\n',stderr})
  assert.equal(code(notice),41)
  assert.equal(code('Error when sending event notifications: '+privateText),42)
  assert.equal(code('HAP-NodeJS WARNING: '+privateText),43)
  assert.equal(code('(node:10) DeprecationWarning: '+privateText),44)
  assert.equal(code(notice+'\n'+privateText),45)
  assert.equal(code('restart-test initial 99\n'+privateText),45)
})

test('paired upgrade reports a fixed code when its private directory cannot be created',()=>{
  const {spawnSync}=require('node:child_process')
  const file=require.resolve('./upgrade.cjs')
  // A regular file cannot contain a scratch directory. No pairing or npm needed.
  const result=spawnSync(process.execPath,[file,'--paired'],{
    encoding:'utf8',timeout:10000,env:{TMPDIR:file,TEMP:file,TMP:file}
  })
  assert.equal(result.status,20)
  assert.equal(result.stdout,'')
  assert.ok(result.stderr==='Paired upgrade failed with code 20\n')
})
