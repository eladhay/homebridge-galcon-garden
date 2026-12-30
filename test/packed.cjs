'use strict'

// Install only into a disposable directory. Exercise real platform registration
// without starting a server, loading a user config, or accessing a radio.
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {existsSync, mkdtempSync, readFileSync, realpathSync, rmSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {dirname, join, normalize} = require('node:path')
const {pathToFileURL} = require('node:url')
const root = join(__dirname, '..')
const manifest = require('../package.json')
const hb = process.env.HOMEBRIDGE_ROOT || '/usr/local/lib/node_modules/homebridge'

// Keep filenames, assertion diffs, settings and command output out of failure labels.
let stage='Homebridge API'
// Limit failure output to known test steps and categories. The last step
// helps locate an interruption, including assertions raised during cleanup.
const dashboardSteps=new Set([
  'settings draft','browser startup','plugin cards','first program','saved weather',
  'dialogs','setup','rain consent','stored drafts','timer link','forecast comparison',
  'timer reads','draft calendar','Cyclic interval','Weekly return','schedule permissions','saved boots','reopen count'
])
function markDashboard(step){
  if(!dashboardSteps.has(step))throw new TypeError()
  stage='UI X '+step
}
function failureLabel(error){
  if(!stage.startsWith('UI X '))return stage
  let category='other'
  try{
    const name=error?.name
    if(name==='AssertionError')category='assertion'
    if(name==='TimeoutError')category='timeout'
    if(name==='TypeError')category='type'
  }catch{}
  return stage+' ('+category+')'
}
async function check(tmp) {
  const {HomebridgeAPI} = await import(pathToFileURL(
    ['dist/api.js','lib/api.js'].map(k=>join(hb,k)).find(existsSync)))
  assert.equal(manifest.name,'homebridge-galcon-garden')
  assert.equal(manifest.displayName,'Galcon Garden')
  const npm = (...args) => execFileSync('npm', [...args, '--offline', '--no-audit',
    '--no-fund','--ignore-scripts','--no-update-notifier'], {
    cwd:tmp, timeout:30000, encoding:'utf8',
    env:{PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,npm_config_cache:join(tmp,'cache')}
  })
  stage='archive inventory'
  const [pack] = JSON.parse(npm('pack',root,'--json'))
  assert.deepEqual(pack.files.map(f=>f.path).sort(),[...manifest.files,'package.json'].sort())
  assert.ok(!pack.files.some(f=>f.path.startsWith('pilot/')), 'Keep the Weekly rehearsal out of the plugin')
  for (const study of ['setup/compare_starts.py','diagnostics/multiple_starts.py',
    'setup/compare_hold.py','diagnostics/hold_evidence.py',
    'diagnostics/rain-window.cjs','diagnostics/rain-history.cjs','diagnostics/rain-review.cjs',
    'setup/check_profile.py','diagnostics/profile_probe.py']) {
    assert.ok(!pack.files.some(f=>f.path===study), 'Keep standalone diagnostics in the source tree only')
  }
  stage='archive privacy and npm file metadata'
  execFileSync(process.env.PYTHON||'python3',['-ISB',join(root,'tools/stage_package.py'),
    '--check',join(tmp,pack.filename)],{cwd:root,stdio:'inherit',timeout:45000})
  stage='offline installation'
  npm('install','--engine-strict','--no-save','--prefix',tmp,join(tmp,pack.filename))
  const dest=join(tmp,'node_modules',manifest.name)
  assert.equal(realpathSync(dest),join(realpathSync(tmp),'node_modules',manifest.name))
  // Use the installed files and the actual launcher's directory walk.
  // This check needs neither a Linux service account nor a device.
  stage='installed schedule directory layout'
  const entry=join(dest,'homebridge-ui/program-child.js')
  const checkedLayout=require('node:vm').compileFunction(readFileSync(entry,'utf8')+
    '\nreturn checkImportDirectories',['module','require','__dirname'])(
      {},require('node:module').createRequire(entry),dirname(entry))
  const trusted=name=>{
    const s=require('node:fs').lstatSync(name)
    assert.ok(!(s.mode&0o022))
    return s
  }
  const visited=new Set()
  checkedLayout(trusted,name=>{
    const s=trusted(name)
    assert.ok(s.isFile()&&s.nlink===1&&s.size>0&&s.size<=512*1024)
    visited.add(name)
  })
  for(const name of manifest.files.filter(n=>n==='LICENSE'||n.startsWith('tools/')||n.endsWith('.py'))){
    assert.ok(visited.has(join(dest,name)),'Installed schedule check omitted an expected file')
  }
  // Check the installed reader's imports without the interactive flag or a radio.
  const help=execFileSync(process.env.PYTHON||'python3',['-ISB',join(dest,'setup/weekly.py')],{
    encoding:'utf8',cwd:tmp,timeout:10000,stdio:['ignore','pipe','inherit']})
  assert.match(help,/No connection attempted/)
  if(process.argv.length===2){
    stage='installed schedule round trips'
    // Only the test fixtures come from the checkout. Keep them outside the
    // installation, and let isolated Python resolve all runtime imports from
    // a private copy of what npm actually installed.
    const {cpSync,copyFileSync,mkdirSync}=require('node:fs')
    const {runPythonSuite}=require('./python-suite.cjs')
    const copy=join(tmp,'schedule-fixture')
    cpSync(dest,copy,{recursive:true,errorOnExist:true,force:false})
    mkdirSync(join(copy,'test'))
    for(const name of ['test_transport','test_schedule_setup','test_schedule_dashboard',
                       'test_schedule_catalog','test_schedule_first','test_schedule_return']){
      copyFileSync(join(root,'test',name+'.py'),join(copy,'test',name+'.py'))
    }
    copyFileSync(join(root,'diagnostics','test_read.py'),join(copy,'diagnostics','test_read.py'))
    const count=runPythonSuite('test/test_schedule_return.py',{cwd:copy,env:process.env},result=>{
      assert.equal(result.trimEnd().split('\n').pop(),'OK')
    })
    assert.equal(count,6)
    console.log('Packed schedule round trips',count)
  }
  stage='settings checks'
  const weekly=await require('./packed-weekly.cjs')(tmp,dest)
  console.log('Packed settings child',weekly)
  stage='installed files and documentation'
  const links=new Set()
  for(const {path} of pack.files){
    const data=readFileSync(join(dest,path))
    assert.deepEqual(data,readFileSync(join(root,path)))
    if(!path.endsWith('.md'))continue
    for (const [,href] of data.toString().matchAll(/\]\(([^)]+)\)/g)){
      if(href.startsWith('https://'))continue
      // A heading-only link targets this Markdown file in the installed package.
      const [target]=href.split('#')
      const local=target ? normalize(join(dirname(path),target)) : path
      assert.ok(pack.files.some(f=>f.path===local),path+' missing '+local)
      links.add(local)
    }
  }
  // Resolve the installed package through Homebridge itself before testing
  // its exported entry point. Never search the host's global plugin paths.
  const schema=JSON.parse(readFileSync(join(dest,'config.schema.json'),'utf8'))
  assert.equal(schema.pluginType,'platform')
  assert.equal(schema.pluginAlias,'GalconGarden')
  assert.equal(schema.singular,true)
  // Catch packaging regressions even when the source guide still looks right.
  const installed=file=>readFileSync(join(dest,file),'utf8')
  const installedManifest=JSON.parse(installed('package.json'))
  assert.equal(installedManifest.displayName,manifest.displayName)
  assert.equal(installedManifest.private,true)
  for(const tag of ['homebridge-plugin','supports-hap'])assert.ok(installedManifest.keywords.includes(tag))
  const listing=installedManifest.description
  const panel=installed('homebridge-ui/public/index.html').split('<fieldset')[0]
  for(const notice of [listing,schema.headerDisplay,panel,installed('README.md').split('## Plugin Config')[0],
    installed('docs/INSTALL.md').split('## 1.')[0],installed('docs/CONFIG.md').split('## Practice offline')[0]]){
    for(const term of ['GL7001A','Linux','Bluetooth LE','Homebridge','HOOBS','range'])
      assert.ok(notice.includes(term),'Missing bridge requirement in installed materials: '+term)
  }
  assert.match(panel,/phone and Wi-Fi cannot relay/)
  assert.match(listing.slice(0,80),/Bluetooth LE.*Linux Homebridge/)
  assert.match(installed('docs/INSTALL.md'),/Discovery alone cannot show that a connection works/)
  assert.match(installed('docs/RELEASE.md'),/two cold Home visits/)
  stage='installed forecast help'
  const command=join(dest,'tools','check-saved-rain.cjs')
  const usage=execFileSync(process.execPath,[command],{
    encoding:'utf8',cwd:tmp,timeout:10000,stdio:['ignore','pipe','inherit']})
  for(const flag of ['--saved-once','--tomorrow-once']){
    assert.ok(usage.includes(manifest.name+'/tools/check-saved-rain.cjs '+flag+'\n'))
  }
  assert.doesNotMatch(usage,/\/path\/to\/source|timer ending|CHECK ONCE/)
  stage='plugin discovery'
  const {PluginManager}=await import(pathToFileURL(
    ['dist/pluginManager.js','lib/pluginManager.js'].map(k=>join(hb,k)).find(existsSync)))
  const app=new HomebridgeAPI()
  const local=join(tmp,'node_modules')
  const uiFlag=process.argv.indexOf('--check-ui')
  const dashboard=process.argv.includes('--check-dashboard')
  assert.ok(!dashboard||uiFlag!==-1,'--check-dashboard also requires --check-ui')
  const saved=[]
  let ui
  if(uiFlag!==-1){
    stage='UI X discovery'
    const uiRoot=process.argv[uiFlag+1]
    assert.ok(uiRoot&&!uiRoot.startsWith('--'),'Pass a reviewed UI X package directory after --check-ui')
    ui=await require('./packed-ui.cjs')(uiRoot,local,manifest.name,block=>saved.push(block),markDashboard)
    markDashboard('reopen count')
    assert.equal(saved.length,dashboard?5:2)
  }
  stage='platform registration'
  const manager=new PluginManager(app,{customPluginPath:local,strictPluginResolution:true,activePlugins:[manifest.name]})
  assert.equal(manager.strictPluginResolution,true)
  assert.deepEqual([...manager.searchPaths],[local])
  let registrations=0
  app.on('registerPlatform',name=>{assert.equal(name,schema.pluginAlias);registrations++})
  app.on('registerPlatformAccessories',()=>assert.fail('Unexpected accessory during discovery'))
  await manager.initializeInstalledPlugins()
  assert.deepEqual([...manager.searchPaths],[local])
  assert.equal(registrations,1)
  const resolved=manager.getPluginForPlatform(schema.pluginAlias)
  assert.equal(resolved.getPluginIdentifier(),manifest.name)
  assert.equal(realpathSync(resolved.getPluginPath()),realpathSync(dest))
  const Platform=resolved.getPlatformConstructor(schema.pluginAlias)
  assert.equal(resolved.getPlatformConstructor(manifest.name+'.'+schema.pluginAlias),Platform)
  const plugin=new Platform({error:()=>assert.fail('Unexpected error during discovery')},
    {platform:schema.pluginAlias,name:'Sample',enabled:false,enableControl:false},app)
  app.emit('didFinishLaunching')
  assert.equal(plugin.valve,undefined)
  app.emit('shutdown')
  const register=require(dest)
  for (const opt of [undefined,{name:'Garden',enabled:false,enableControl:false},...saved]){
    // This path has no worker stub. Only the isolated boot child may ever
    // receive a linked fixture, even on a developer's Linux workstation.
    if(opt!==undefined){
      assert.equal(opt.enabled,false)
      assert.equal(opt.enableControl,false)
      assert.ok(!('address' in opt || 'addressType' in opt))
    }
    const api=new HomebridgeAPI()
    let Platform
    api.on('registerPlatform',(name,T)=>{assert.equal(name,'GalconGarden');Platform=T})
    api.on('registerPlatformAccessories',()=>assert.fail('Unexpected accessory'))
    register(api)
    const instance=new Platform({error:()=>assert.fail('Unexpected startup error')},opt,api)
    api.emit('didFinishLaunching')
    assert.equal(instance.valve,undefined)
    api.emit('shutdown')
  }
  // Also run the status-only, manual, revoked and mismatched identity paths
  // against the installed module with an in-memory adapter.
  stage='onboarding'
  const onboarding=await require('./onboarding.cjs').exercise(require(join(dest,'platform.js')).register)
  for(const file of manifest.files.filter(path=>path.startsWith('tools/'))){
    assert.equal(require.cache[join(dest,file)],undefined,'The bridge loaded a terminal-only module')
  }
  stage='isolated boot'
  if(process.argv.includes('--check-boot'))require('./boot.cjs').checkBoot(tmp,hb)
  console.log(JSON.stringify({files:pack.files.length,linkTargets:links.size,onboarding,ui,
    offlineInstall:true,discovered:schema.pluginAlias,disabledLaunches:3+saved.length,homebridge:new HomebridgeAPI().serverVersion}))
}
const tmp=mkdtempSync(join(tmpdir(),'galcon-pack-'))
// An unfinished promise must never produce an exit-0 package verification.
process.exitCode=1
check(tmp).finally(()=>rmSync(tmp,{recursive:true,force:true})).then(()=>{process.exitCode=0}).catch(error=>{
  console.error('Package verification failed during '+failureLabel(error))
  process.exitCode=1
})
