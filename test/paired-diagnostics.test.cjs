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
  const dirs=new Set(), modes=[], output=[], errors=[], scenarios=[], copies=[]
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
    if (failAt?.index===modes.length-1) return failAt.result
    return {status:0,stdout:'checked\n',stderr:mode===failAt?notice:''}
  }
  const mockFS=Object.create(fs)
  mockFS.readFileSync=(where,...args)=>{
    const buffer=fs.readFileSync(where,...args)
    if (labels.includes(path.basename(where))) copies.push(buffer)
    return buffer
  }
  if (failAt==='temp') mockFS.mkdtempSync=()=>{throw Error(privateText)}
  if (failAt==='stage') mockFS.writeFileSync=()=>{throw Error(privateText)}
  mockFS.rmSync=(where,options)=>{
    fs.rmSync(where,options)
    if ((failAt==='cleanup' && modes.length===2) || failAt==='setup-cleanup') throw Error(privateText)
  }
  const load=name=>name==='node:fs'?mockFS:name==='node:child_process'?{spawnSync:child}:
    name==='node:os'?{tmpdir:()=>root}:local(name)
  try {
    fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'homebridge',...host}))
    const launch=require('node:vm').compileFunction(fs.readFileSync(file,'utf8'),
      ['require','__dirname','process','console'])
    const task={
      env:{HOMEBRIDGE_ROOT:root},execPath:process.execPath,versions:{node},
      argv:[process.execPath,file,...flag]
    }
    launch(load,path.dirname(file),task,{
      log:message=>output.push(message),error:message=>errors.push(message)
    })
    assert.equal(task.exitCode,expected??undefined)
    assert.deepEqual(errors,expected?['Paired check failed with code '+expected]:[])
    const setup=expected===20||expected===21?0:1
    assert.equal(modes.filter(m=>m==='setup').length,setup)
    assert.equal(modes.length,visits+setup)
    const pending=['pending-yes','pending-listener-yes','pending-event-yes','pending-recovery-yes','pending-second-yes']
    const elapsed=['late-yes','resident-yes','resident-manual-yes','returning-yes','monitor-yes',
      'shared-yes','separate-yes','shared-no','separate-no','fault-return-no']
    const matrix={'--pending':[...pending,'pending-reader-yes','ordinary-reader-yes','lost-idle-yes','lost-manual-yes'],'--elapsed':elapsed,'--controls':['controls-no'],
      default:['controls-no',...pending,'race-yes',...elapsed,'pending-reader-yes','ordinary-reader-yes','lost-idle-yes','lost-manual-yes']}
    assert.deepEqual(scenarios,setup?['setup-no',...matrix[flag[0]??'default'].slice(0,visits)]:[])
    assert.equal(output.length,expected?Math.max(0,visits-1):visits)
    if (visits || failAt==='stage' || failAt==='setup-cleanup') assert.equal(copies.length,2)
    assert.ok(copies.every(copy=>copy.every(byte=>byte===0)))
    assert.ok(output.every(line=>!line.includes(privateText)))
    assert.deepEqual(fs.readdirSync(root),['package.json'])
  } finally { fs.rmSync(root,{recursive:true,force:true}) }
}

test('one setup per invocation and a pristine private copy per scenario',()=>{
  suite(['--controls'],null,null,1,legacy,'20.20.2')
  suite(['--controls'],null,null,1,{version:'2.6.0'},'26.0.0')
  for (const [flag,count] of [[[],21],[['--controls'],1],[['--pending'],9],[['--elapsed'],10]]) {
    suite(flag,null,null,count)
  }
})

test('fixed startup and file failures clean up without retry or disclosure',()=>{
  suite([],null,20,0,{version:privateText})
  suite([],'temp',21,0)
  suite([],'missing',23,0)
  suite([],'permissions',23,0)
  suite([],'stage',23,0)
  suite([],{index:0,result:{status:0,stdout:privateText,stderr:''}},24,0)
  suite([],'setup-cleanup',26,0)
  suite([],'cleanup',26,1)
})

test('a missing Homebridge directory reports only the fixed startup code',()=>{
  const file=require.resolve('../tools/paired/check.cjs')
  const result=require('node:child_process').spawnSync(process.execPath,[file],{
    encoding:'utf8',timeout:10000,env:{HOMEBRIDGE_ROOT:require('node:path').join(file,privateText)}
  })
  assert.equal(result.status,20)
  assert.equal(result.stdout,'')
  assert.ok(result.stderr==='Paired check failed with code 20\n')
})

test('each paired child failure reports its scenario, never its own output or status',()=>{
  for (let index=0;index<=21;index++){
    const result={status:99,stdout:privateText,stderr:notice}
    suite([],{index,result},index===0?22:50+index,index)
  }
  suite([],{index:0,result:{status:null,signal:'SIGTERM',stderr:privateText}},22,0)
  suite([],{index:1,result:{status:null,error:Error(privateText)}},51,1)
  suite(['--pending'],{index:1,result:{status:1,stderr:privateText}},52,1)
  suite(['--elapsed'],{index:1,result:{status:1,stderr:privateText}},58,1)
})

test('paired check warnings stay fatal and report only a fixed category',()=>{
  suite([],'setup',41,0)
  suite([],'controls',41,1)
  const warn=(stderr,code)=>suite([],{index:0,result:{status:0,stdout:'checked\n',stderr}},code,0)
  warn('Error when sending event notifications: '+privateText,42)
  warn('HAP-NodeJS WARNING: '+privateText,43)
  warn('(node:10) DeprecationWarning: '+privateText,44)
  warn(notice+'\n'+privateText,45)
  warn('paired-test setup 1234\n'+privateText,45)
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
  // Preserve the existing stage codes even when the boot order changes.
  const stages={initial:31,upgrade:32,capped:38,restart:33,disabled:34,status:35,recovery:36,rollback:37}
  for(const [step,code] of Object.entries(stages)){
    assert.equal(restartFailure(step,{status:99,stderr:privateText}),code)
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
