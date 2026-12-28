'use strict'

// The plugin's own editor and the host's installed card have different
// author and support rules. Keep all registry and directory cases in memory.
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const {join}=require('node:path')
const author='https://github.com/eladhay'
const funding=[
  {type:'paypal',url:'https://paypal.me/eladhay'},
  {type:'github',url:'https://github.com/sponsors/eladhay'},
  {type:'kofi',url:'https://ko-fi.com/eladhay'}
]

async function checkProject(project){
  assert.deepEqual(await project.allTextContents(),['Author · Elad Hayun (eladhay)','GitHub Sponsors','PayPal','Ko-fi'])
  assert.deepEqual(await project.evaluateAll(items=>items.map(a=>a.href)),
    [author,funding[1].url,funding[0].url,funding[2].url])
  for(const link of await project.all()){
    assert.ok(await link.isVisible())
    assert.ok(await link.evaluate(a=>a.target==='_blank'&&a.rel==='noopener noreferrer'&&a.referrerPolicy==='no-referrer'))
  }
}

async function publicExample(options,manifest,listed){
  // Use the host's parser on a detached copy. The real private package
  // returns before the public metadata lookup. Do not change installed files.
  const {ui,name,version}=options
  const modules=ui.installedPlugins[0].installPath
  const sample={...manifest,private:false}
  let reads=0
  const service=Object.assign(Object.create(Object.getPrototypeOf(ui)),{
    configService:{customPluginPath:modules,ui:{}},
    pluginNames:{},pluginIcons:{},newScopePlugins:{},pluginAuthors:{},
    verifiedPlugins:listed?[name]:[],verifiedPlusPlugins:[],unmaintainedPlugins:[],
    logger:{log:assert.fail},checkForBetaUpdates:async()=>{},
    npmPluginCache:{get(key){
      assert.equal(key,name)
      reads++
      return {...sample,maintainers:[{name:'eladhay'}]}
    }}
  })
  const parsed=await service.parsePackageJson(sample,modules)
  assert.equal(reads,1)
  assert.equal(parsed.publicPackage,true)
  assert.equal(parsed.author,'eladhay')
  assert.equal(parsed.links.author,version==='5.31.0'?author:undefined)
  assert.deepEqual(parsed.funding,listed?funding:undefined)
  return {...parsed,config:[]}
}

async function checkCard(page,version,scenario){
  await page.getByRole('button',{name:'Plugin Actions'}).waitFor()
  const listed=scenario==='verified-directory-example'
  const privatePreview=scenario==='private'
  const donate=page.locator('button:has(i.fa-heart)')
  assert.equal(await donate.count(),Number(listed))
  const label=page.getByText(privatePreview?'@':'@eladhay',{exact:true})
  await label.waitFor()
  const link=page.getByRole('link',{name:'@eladhay',exact:true})
  if(!privatePreview&&version==='5.31.0'){
    assert.equal(await link.getAttribute('href'),author)
  }else assert.equal(await link.count(),0)
  const result={author:(await label.innerText()).trim(),authorLink:await link.count()===1,supportLinks:0}
  if(!listed)return result
  await donate.click()
  const dialog=page.locator('ngb-modal-window')
  await dialog.getByRole('link',{name:funding[0].url,exact:true}).waitFor()
  const items=dialog.locator('li.list-group-item')
  assert.equal(await dialog.getByRole('link').count(),funding.length)
  result.supportLinks=await items.count()
  assert.equal(result.supportLinks,funding.length)
  for(const [i,entry] of funding.entries()){
    const row=items.nth(i)
    const a=row.getByRole('link',{name:entry.url,exact:true})
    assert.equal(await a.getAttribute('href'),entry.url)
    assert.ok(await a.isVisible())
    const icon=row.locator('i.fab.fa-'+(entry.type==='kofi'?'ko-fi':entry.type))
    assert.ok(await icon.isVisible())
    // A class alone can pass even when the icon stylesheet is missing.
    assert.ok(await icon.evaluate(el=>!['','none','normal','""'].includes(getComputedStyle(el,'::before').content)))
  }
  await dialog.getByText('Close',{exact:true}).click()
  await dialog.waitFor({state:'detached'})
  return result
}

async function checkCards(options,visit){
  const {ui,name,version}=options
  const privateCard=ui.installedPlugins[0]
  const file=join(privateCard.installPath,name,'package.json')
  const bytes=await fs.readFile(file)
  const manifest=JSON.parse(bytes)
  assert.equal(manifest.private,true)
  assert.equal(manifest.author.url,author)
  assert.deepEqual(manifest.funding,funding)
  assert.equal(privateCard.private,true)
  assert.equal(privateCard.author,undefined)
  assert.equal(privateCard.funding,undefined)
  const observed={}
  for(const scenario of ['private','registry-example','verified-directory-example']){
    const sample=scenario==='private'?undefined:await publicExample(options,manifest,scenario==='verified-directory-example')
    observed[scenario]=await visit(sample,page=>checkCard(page,version,scenario))
  }
  assert.deepEqual(await fs.readFile(file),bytes)
  return observed
}

module.exports={checkProject,checkCards}
