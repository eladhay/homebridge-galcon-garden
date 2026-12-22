'use strict'

// UI X 5.30.2 plugin-config endpoint, below the browser and HTTP layers.
const assert=require('node:assert/strict')
const {randomBytes}=require('node:crypto')
const fs=require('node:fs/promises')
const {dirname,isAbsolute,join,normalize,resolve}=require('node:path')
const {runInNewContext}=require('node:vm')
const Draft=require('../demo/draft')
const Plan=require('../demo/planner')

async function fileStore({tmp,ui,patterns,pinned}) {
  const config=pinned('modules/config-editor/config-editor.service.js',
    'cac5f1c1c4ed71e0653bfcbe462434d47780c8e94eba54aba70d337b88e16be1')
  const store=pinned('core/fs/json-file-store.service.js',
    '01ba0dcdf671aa08783efc9fe3c0ae234e30595ab0abe97cb3b01da71205524b')
  const folder=await fs.realpath(await fs.mkdtemp(join(tmp,'ui-save-')))
  const file=path=>{assert.equal(dirname(path),folder);return path}
  const readJson=async path=>JSON.parse(await fs.readFile(file(path),'utf8'))
  // Keep the store's path checks, lock, backup, sync and rename intact.
  // Two rapid writes need distinct milliseconds for UI X's backup names.
  let tick=1700000000000
  const [Editor,Store]=runInNewContext([
    patterns,
    store.slice(store.indexOf('function assertSafeFsPath'),store.indexOf('\nJsonFileStoreService = __decorate')),
    config.slice(config.indexOf('let ConfigEditorService = class'),config.indexOf('\nConfigEditorService = __decorate')),
    '[ConfigEditorService.prototype,JsonFileStoreService]'
  ].join('\n'),{
    resolve,normalize,isAbsolute,readJson,randomBytes,pid:process.pid,
    Date:class extends Date {constructor(){super(++tick)}},
    gte:(version,floor)=>version==='2.5.1'&&floor==='1.8.0',
    copyFile:(src,dst)=>fs.copyFile(file(src),file(dst)),
    open:(path,...args)=>fs.open(file(path),...args),
    rename:(src,dst)=>fs.rename(file(src),file(dst)),
    realpath:path=>fs.realpath(file(path)),stat:path=>fs.stat(file(path)),unlink:path=>fs.unlink(file(path))
  })
  const configPath=join(folder,'config.json')
  // All-zero placeholders satisfy the file format and cannot pair a bridge.
  const bridge={name:'Fixture',port:51826,username:Array(6).fill('00').join(':'),
    pin:[3,2,3].map(n=>'0'.repeat(n)).join('-')}
  // Bypass the scheduler and runtime reload. Reopen from disk on each read.
  const session=()=>Object.assign(Object.create(Editor),{
    pluginsService:ui,jsonStore:new Store(),ready:Promise.resolve(),logger:{log(){},warn:assert.fail},
    childBridgesService:{getChildBridges:async()=>[]},
    configService:{configPath,configBackupPath:folder,homebridgeVersion:'2.5.1',parseConfig(){}}
  })
  return {configPath,folder,readJson,bridge,session,now:()=>tick}
}
module.exports=async function checkDraft(options) {
  const {name,schema,publicPath,onReopen}=options
  const {configPath,folder,readJson,bridge,session,now}=await fileStore(options)
  const childId=['02',...Array(4).fill('00'),'01'].join(':')
  const garden={platform:schema.pluginAlias,_bridge:{name:'Draft only',username:childId,port:51827}}
  const document=block=>({bridge,accessories:[{accessory:'Example'}],
    platforms:[{platform:'First'},block,{platform:'Last',values:[1,2]}]})
  await fs.writeFile(configPath,JSON.stringify(document(garden)),{flag:'wx',mode:0o600})
  const editor=require(join(publicPath,'editor.js'))
  const reopen=async()=>editor.hostBlocks(await session().getConfigForPlugin(name))
  const settings=Object.fromEntries(['name','enabled','enableControl','duration','maximumDuration']
    .map(key=>[key,schema.schema.properties[key].default]))
  const sample={version:1,mode:'weekly',zone:'UTC',minutes:10,
    plan:{days:[1,3,5],starts:['07:00',null,null,null]},rain:{enabled:false,chance:60,minimum:2}}
  const programDraft=Draft.encode(sample,Plan,now())
  const backups=new Map()
  let blocks=await reopen()
  assert.deepEqual(blocks,[garden])
  for(const draftAction of ['store','clear']){
    const before=await fs.readFile(configPath)
    const next=editor.update(blocks,{...settings,draftAction})
    const payload=editor.stageDraft(next,draftAction,{encode:()=>programDraft})
    await session().updateConfigForPlugin(name,JSON.parse(JSON.stringify(payload)))
    const expected={...garden,...settings}
    if(draftAction==='store')expected.programDraft=programDraft
    blocks=await reopen()
    assert.deepEqual(blocks,[expected])
    if(draftAction==='store')assert.deepEqual(Draft.decode(blocks[0].programDraft,Plan,now()),sample)
    else assert.equal(Object.hasOwn(blocks[0],'programDraft'),false)
    assert.equal(editor.initial(blocks).known,null)
    onReopen(structuredClone(blocks[0]))
    assert.deepEqual(await readJson(configPath),document(expected))
    assert.equal((await fs.stat(configPath)).mode&0o777,0o600)
    backups.set('config.json.'+now(),before)
  }
  assert.equal(backups.size,2)
  assert.deepEqual((await fs.readdir(folder)).sort(),['config.json',...backups.keys()])
  for(const [backup,bytes] of backups)assert.deepEqual(await fs.readFile(join(folder,backup)),bytes)
  return {stored:true,removed:true,backups:backups.size}
}
module.exports.fileStore=fileStore
