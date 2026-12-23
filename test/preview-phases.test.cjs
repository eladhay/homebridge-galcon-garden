'use strict'

const {test}=require('node:test')
const assert=require('node:assert/strict')
const {spawnSync}=require('node:child_process')
const {resolve}=require('node:path')

// Exercise the real command in a separate process. Replace only the renderer
// and the inline check. No browser, Homebridge installation or timer is used.
const exercise=String.raw`
  const fail=process.argv[1]
  const failure=Object.assign(Error('fixture'),{exitCode:99})
  const timeout=Object.assign(Error('fixture'),{name:'TimeoutError'})
  process.argv.length=2
  if(fail==='helper')process.argv.push('package.json')
  const fs=require('node:fs')
  if(fail==='setup')fs.mkdtempSync=()=>{throw failure}
  if(fail==='cleanup'){
    const remove=fs.rmSync
    fs.rmSync=(...args)=>{remove(...args);throw failure}
  }
  const capture=require('./tools/capture-config.cjs')
  capture.browser=async function({html,png}){
    if(fail==='timeout')throw timeout
    if(fail==='wrapped')throw Error('wrapped',{cause:timeout})
    if(fail==='cleanup'||fail==='main'||html.endsWith(fail+'.html'))throw failure
    return png?'<body data-bounds="ok">':'<body data-step="passed">'
  }
  const inline=require.resolve('./tools/check-inline-editor.cjs')
  require(inline)
  require.cache[inline].exports=async()=>{if(fail==='inline')throw failure}
  require('./tools/check-config-preview.cjs')
`
for(const [stage,expected] of [
  ['success',0],['setup',70],['main',71],['weekly-reader',72],['mode-compare',73],
  ['weekly-view',74],['stored-program',75],['inline',76],['helper',77],['cleanup',78],
  ['timeout',81],['wrapped',81]
]){
  test('Plugin Config walkthrough exit code for '+stage,()=>{
    const child=spawnSync(process.execPath,['-e',exercise,stage],{
      cwd:resolve(__dirname,'..'),timeout:15000,encoding:'utf8'
    })
    assert.ifError(child.error)
    assert.equal(child.signal,null)
    assert.equal(child.status,expected)
    if(!expected)assert.equal(child.stderr,'')
  })
}
