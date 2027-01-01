'use strict'
// Interactive console adapter. The dashboard's IPC-only launcher stays
// unchanged. This adapter has exactly two operations, both read-only.
const fs=require('node:fs')
const {createHash}=require('node:crypto')
const {execFile,spawn}=require('node:child_process')
const {basename,dirname,join,resolve}=require('node:path')
const {isDeepStrictEqual:same}=require('node:util')
const {pythonSpec}=require('../transport')
const {saved}=require('../homebridge-ui/rain/config.cjs')
const source=dirname(__dirname)
const pkg=require('../package.json')
const installed=basename(dirname(source))==='node_modules'
const inventoryName='tools/rain-files.json'
const members=Object.freeze(['package.json',...pkg.files])
const directories=new Set(members.flatMap(file=>{
  const parts=file.split('/')
  return parts.slice(0,-1).map((_,i)=>parts.slice(0,i+1).join('/'))
}))
const maximumRetainedBytes=2*1024*1024
// Keep the original build inventory for the whole appointment. This detects
// mixed versions and updates, not the authenticity of a downloaded package.
const inventory=Object.freeze(require('./rain-files.json'))
const encoded=Buffer.from(JSON.stringify(inventory,null,2)+'\n')
const check=v=>{if(!v)throw Error('Reader unavailable')}
const options={cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},shell:false}

// Require the ordinary Homebridge account and the exact installed build.
// Inspect the import directories before starting either Python helper.
// The installed command can only use its own plugin tree. A checkout
// additionally compares those bytes to the separate trusted source copy.
function verifyInstalled(root,file){
  inspectInstalled(root,file,null)
}

// A reader owns one private reference for the lifetime of a review. On
// the first complete visit, verify each code input against the package
// manifest. Every later visit still checks the whole tree and reads every
// code input. Compare the new bytes with the verified bytes exactly.
// Never remember a user's settings, permissions or household data here.
function inspectInstalled(root,file,previous){
  if(installed)check(root===source)
  const uid=process.getuid()
  check(process.platform==='linux'&&uid>0&&uid===process.geteuid()&&
    process.getgid()>0&&process.getgid()===process.getegid()&&!process.getgroups().includes(0))
  check(resolve(root)===root&&basename(root)===pkg.name&&basename(dirname(root))==='node_modules'&&
    resolve(file)===file&&basename(file)==='config.json'&&saved(file).manual===false)
  function trusted(path){
    const s=fs.lstatSync(path)
    check((s.uid===0||s.uid===uid)&&!(s.mode&0o022))
    return s
  }
  for(const from of [root,dirname(file)]){
    for(let p=from;;p=dirname(p)){
      const s=trusted(p)
      check(s.isDirectory()&&(p!==dirname(file)||s.uid===uid))
      if(p==='/')break
    }
  }
  const expected=new Set(members)
  const remember=previous===undefined ? new Map() : null
  let size=0
  function verify(dir=''){
    for(const name of fs.readdirSync(join(root,dir))){
      const relative=join(dir,name),path=join(root,relative),s=trusted(path)
      if(s.isDirectory()){
        check(directories.has(relative))
        verify(relative)
      }else{
        check(expected.delete(relative)&&s.isFile()&&s.nlink===1)
        // Images and prose are never executed by either helper.
        if(!/\.(?:md|png)$/.test(name)){
          check(s.size>0&&s.size<=4194304)
          const data=fs.readFileSync(path)
          if(relative===inventoryName)check(data.equals(encoded))
          else if(previous?.has(relative)){
            check(data.equals(previous.get(relative)))
          }else{
            check(createHash('sha256').update(data).digest('hex')===inventory[relative])
            if(remember&&size+data.length<=maximumRetainedBytes){
              remember.set(relative,data)
              size+=data.length
            }
          }
          if(!installed)check(data.equals(fs.readFileSync(join(source,relative))))
        }
      }
    }
  }
  verify()
  check(!expected.size)
  return remember??previous
}

function localReader(root,file,signal,verifyRain=false){
  check(typeof verifyRain==='boolean')
  const flag=verifyRain?'--rain-plan-status':'--program-status'
  let reference
  function validate(){
    signal.throwIfAborted()
    const checked=inspectInstalled(root,file,reference)
    signal.throwIfAborted()
    reference=checked
    return true
  }
  function launch(path,msg){
    check(path===file&&msg.action==='catalog')
    validate()
    // Serialize only the catalog fields. Never forward another action,
    // arbitrary command-line arguments, authorization or extra input.
    const {zone,hour,address,addressType,date,revision}=msg
    const raw=JSON.stringify({action:'catalog',zone,hour,address,addressType,date,revision})+'\n'
    check(/^[ -~]{1,1023}\n$/.test(raw)&&saved(file).id===revision)
    const spec=pythonSpec(['-ISB',join(root,'schedule','program_dashboard.py'),file])
    let child,failed=false
    function cancel(){
      failed=true
      if(child&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')
    }
    const done=new Promise(resolve=>{
      child=execFile(...spec,{...options,timeout:10000,maxBuffer:64,encoding:'latin1',killSignal:'SIGKILL'},
        (error,out,err)=>{
          const good=!failed&&!error&&!err&&!signal.aborted&&/^catalog(?:2)?:[0-9:-]{1,40}\n$/.test(out)
          resolve(good?out.slice(0,-1):'blocked')
        })
      child.stdin.on('error',cancel)
      child.stdin.end(raw)
    })
    return {done,cancel}
  }
  function start(cmd,args,optionsFromReader,permit){
    check(same([cmd,args],pythonSpec(['-ISB',join(source,'setup','editor_weekly.py'),flag])))
    validate()
    const spec=pythonSpec(['-ISB',join(root,'setup','editor_weekly.py'),flag])
    // The installed-tree comparison can take time on a slow storage card.
    check(!signal.aborted&&permit()===true)
    return spawn(...spec,
      {...options,stdio:['pipe','pipe','pipe']})
  }
  return Object.freeze({launch,start,verify:validate})
}
module.exports={localReader,verifyInstalled}
