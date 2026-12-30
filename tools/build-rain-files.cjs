'use strict'
// Development only. Regenerate after reviewing changes to installed code.
// Never run from a package installation or as an installation hook.
const fs=require('node:fs')
const {createHash}=require('node:crypto')
const {dirname,join}=require('node:path')
const root=dirname(__dirname)
const target='tools/rain-files.json'
const {files}=require('../package.json')
const entries={}
for(const name of [...files,'package.json'].sort()){
  if(name===target||/\.(?:md|png)$/.test(name))continue
  const path=join(root,name)
  if(!fs.lstatSync(path).isFile()||!path.startsWith(root+'/'))throw Error('Expected a package file')
  entries[name]=createHash('sha256').update(fs.readFileSync(path)).digest('hex')
}
fs.writeFileSync(join(root,target),JSON.stringify(entries,null,2)+'\n')
