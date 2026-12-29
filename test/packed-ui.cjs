'use strict'

// Exercise the same UI X distribution used for the browser walkthrough.
// Its constructor fetches the plugin catalog and starts a timer. Use the
// unmodified discovery methods without loading the service or its dependencies.
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {existsSync, readFileSync} = require('node:fs')
const {readFile, readdir, realpath} = require('node:fs/promises')
const {dirname, join, resolve, sep} = require('node:path')
const {runInNewContext} = require('node:vm')

// The service, exported constants and browser entry point must all come
// from the same release. CI also checks the entire tarball before extraction.
const releases=[
  {version:'5.30.2',
    serviceHash:'503e1ce61d00006c66d971589699934eb8894f756d816249eeded6c4759dd10c',
    patterns:'8ba12617ed4a0f3eb528120f4b818d2909ffa078aecffcf60972b8ee715e2c4f',
    index:'151d0e62033413d37c930ac8bf6233c74cb5acf4f52e59bd034e9748ff1714b2'},
  {version:'5.31.0',
    serviceHash:'660fd3d871488fb0642d23dc1357a4aec575aed6a7a0d20039ffba22146c46cf',
    patterns:'657219da5ee640dfe3629c226ab7189e8a0c9a7b0ae856c44f574852c6f241cc',
    index:'5faa61830c0563053145bd6047af3b0fcc6f87b2429ac96e9b71cf014ee16ac9'}
]
const hash=data=>createHash('sha256').update(data).digest('hex')

function loadUi(uiRoot, tmp) {
  const index=hash(readFileSync(join(uiRoot,'public','index.html')))
  const release=releases.find(row=>row.index===index)
  assert.ok(release,'Expected a reviewed Homebridge UI X browser entry point')
  const {version}=release
  function pinned(file, sha256) {
    const data=readFileSync(join(uiRoot,'dist',file))
    assert.equal(hash(data),sha256,'Expected reviewed Homebridge UI X '+version+' '+file)
    return data.toString('utf8')
  }
  const service=pinned('modules/plugins/plugins.service.js',release.serviceHash)
  const constants=pinned('core/regex.constants.js',release.patterns)
  // Omit module imports and Nest decorators. UI X sees no host environment
  // or network client. The save fixture has its own limited file access.
  const body=service.slice(service.indexOf('let PluginsService = class'),service.indexOf('\nPluginsService = PluginsService_1 = __decorate'))
  const patterns=constants.replace(/^export /gm,'')
  const prototype=runInNewContext(patterns+'\nlet PluginsService_1;\n'+body+'\nPluginsService.prototype',{
    process:{env:{UIX_BASE_PATH:join(tmp,'absent-ui')}},
    dirname,join,resolve,sep,existsSync,readdir,realpath,
    pathExists:existsSync,pathExistsSync:existsSync,
    readJson:async file=>JSON.parse(await readFile(file,'utf8')),
    gt:(a,b)=>{assert.equal(a,b);return false},
    cpus:()=>[{}],pLimit:()=>task=>task()
  })
  return {prototype,patterns,pinned,version}
}

module.exports=async function checkUi(uiRoot, modules, name, onReopen, mark=()=>{}) {
  const tmp=dirname(modules)
  const {prototype,patterns,pinned,version}=loadUi(uiRoot,tmp)
  async function discover(customPluginPath) {
    const ui=Object.assign(Object.create(prototype),{
      configService:{customPluginPath,strictPluginResolution:true},
      installedPluginsCache:new Map(),pluginAliasCache:new Map(),getDisabledPlugins:async()=>[],
      verifiedPlugins:[],verifiedPlusPlugins:[],unmaintainedPlugins:[],
      pluginNames:{},pluginIcons:{},newScopePlugins:{},
      logger:{error:assert.fail},getPluginFromNpm(){assert.fail('Unexpected registry lookup')}
    })
    assert.deepEqual([...ui.paths],[customPluginPath])
    await ui.getInstalledPlugins()
    return ui
  }
  const dest=join(modules,name)
  // Core Homebridge accepts a direct plugin path. UI X scans its children.
  const packageRootMatches=(await discover(dest)).installedPlugins.length
  assert.equal(packageRootMatches,0)
  const ui=await discover(modules)
  const moduleDirectoryMatches=ui.installedPlugins.length
  assert.equal(moduleDirectoryMatches,1)
  const [plugin]=ui.installedPlugins
  assert.equal(plugin.name,name)
  assert.equal(plugin.installPath,modules)
  assert.equal(plugin.displayName,'Galcon Garden')
  const schema=await ui.getPluginConfigSchema(name)
  assert.equal(schema.customUi,true)
  assert.equal(schema.pluginAlias,'GalconGarden')
  assert.equal(schema.schema.properties.enabled.default,false)
  assert.equal(schema.schema.properties.enableControl.default,false)
  const {publicPath,devServer,serverPath}=await ui.getPluginUiMetadata(name)
  assert.ok(!devServer)
  assert.equal(serverPath,join(dest,'homebridge-ui','server.js'))
  assert.ok(existsSync(serverPath))
  assert.equal(publicPath,join(dest,'homebridge-ui','public'))
  assert.match(await readFile(join(publicPath,'index.html'),'utf8'),/<script src="editor\.js"><\/script>/)
  assert.ok((await readFile(join(publicPath,'editor.js'))).length)
  const options={tmp,ui,name,schema,publicPath,patterns,pinned,onReopen,version}
  mark('settings draft')
  const draft=await require('./packed-ui-save.cjs')(options)
  const result={version,packageRootMatches,moduleDirectoryMatches,customUi:schema.customUi,draft}
  if(process.argv.includes('--check-dashboard')){
    result.dashboard=await require('./packed-dashboard.cjs')({...options,uiRoot,mark})
  }
  return result
}
