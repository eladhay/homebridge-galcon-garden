'use strict'

// Called only after the offline installer has checked the bytes in its test site.
// The parent owns the temporary tree. Each boot starts without a module cache.
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const diagnostics = require('./diagnostics.cjs')

module.exports = function rehearsal(dir,host) {
  dir=fs.realpathSync(dir)
  host=fs.realpathSync(host)
  const hb=JSON.parse(fs.readFileSync(path.join(host,'package.json'),'utf8'))
  assert.equal(hb.name,'homebridge')
  assert.ok(require('./host.cjs')(hb.version,process.versions.node),'Unsupported paired host fixture')
  assert.equal(fs.statSync(dir).mode&0o077,0)
  const home=fs.mkdtempSync(path.join(dir,'test-garden-'))
  const args=[]
  if (Number(process.versions.node.split('.')[0])>=26) {
    args.push('--permission','--allow-net','--allow-fs-read='+__dirname,
      '--allow-fs-read='+path.dirname(host),'--allow-fs-read='+path.join(dir,'host'),
      '--allow-fs-read='+home,'--allow-fs-write='+home)
  }
  const order=['initial','upgrade','rollback']
  let boots=0
  return stage=>{
    assert.equal(stage,order.shift())
    const steps=stage==='upgrade'?['upgrade','restart','disabled','status','recovery']:[stage]
    for(const step of steps) {
      const result=spawnSync(process.execPath,[...args,path.join(__dirname,'restart-host.cjs'),step],{
        cwd:home,encoding:'utf8',timeout:30000,env:{HOME:home,TMPDIR:home,HOMEBRIDGE_ROOT:host}
      })
      if(result.error || result.signal || result.status!==0) {
        const line=result.stderr?.match(/^restart-test ([a-z]+) (\d+)$/m)
        throw Error('Restart failed during '+step+' at '+(line?line[1]+' line '+line[2]:'startup')+
          ' ('+(result.error?.code || result.signal || result.status)+')')
      }
      diagnostics(result.stderr,step,hb)
      assert.ok(result.stdout==='checked\n','Unexpected restart output')
      boots++
    }
    if(stage==='rollback')assert.equal(boots,7)
  }
}
