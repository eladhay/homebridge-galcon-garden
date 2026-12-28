'use strict'
// Parse one enabled timer from the saved Homebridge profile.
const fs=require('node:fs')
const {isAbsolute}=require('node:path')
const {parseFile}=require('../weekly')
const {initial,validName}=require('../public/editor')
const name='homebridge-galcon-garden'
const aliases=['GalconGarden',name+'.GalconGarden']
const unavailable=()=>{throw Error('Saved rain settings unavailable')}
const ensure=ok=>{if(!ok)unavailable()}
const revision=s=>[s.dev,s.ino,s.ctimeNs,s.size].join('/')

function saved(file) {
  ensure(isAbsolute(file)&&fs.realpathSync(file)===file)
  const {O_RDONLY,O_NONBLOCK,O_NOFOLLOW}=fs.constants
  const fd=fs.openSync(file,O_RDONLY|O_NONBLOCK|O_NOFOLLOW)
  try{
    const stat=fs.fstatSync(fd,{bigint:true})
    ensure(stat.isFile() && stat.uid===BigInt(process.getuid()) && stat.nlink===1n &&
      !(stat.mode&0o022n) && stat.size>0n && stat.size<=4194304n)
    const bytes=Buffer.alloc(Number(stat.size))
    ensure(fs.readSync(fd,bytes,0,bytes.length,0)===bytes.length)
    const doc=parseFile(bytes)
    ensure(doc&&Object.getPrototypeOf(doc)===Object.prototype && Array.isArray(doc.platforms))
    if(Object.hasOwn(doc,'plugins'))ensure(Array.isArray(doc.plugins)&&doc.plugins.includes(name))
    if(Object.hasOwn(doc,'disabledPlugins'))
      ensure(Array.isArray(doc.disabledPlugins)&&!doc.disabledPlugins.includes(name))
    const blocks=doc.platforms.filter(block=>aliases.includes(block?.platform))
    const active=entry=>entry&&Object.getPrototypeOf(entry)===Object.prototype&&
      (!Object.hasOwn(entry,'disabled')||entry.disabled===false)
    const [b]=blocks
    ensure(blocks.length===1 && active(b) && validName(b.name) && b.enabled===true &&
      typeof b.enableControl==='boolean' && typeof b.programDraft==='string' &&
      !Object.hasOwn(b,'plugin_map') && !Object.hasOwn(b,'accessory') &&
      (!Object.hasOwn(b,'_bridge')||active(b._bridge)))
    const {known}=initial([{...b,platform:aliases[0]}])
    ensure(known && revision(fs.lstatSync(file,{bigint:true}))===revision(stat))
    return {id:revision(stat),peer:Object.freeze(known),draft:b.programDraft,manual:b.enableControl}
  }finally{fs.closeSync(fd)}
}

module.exports={saved}
