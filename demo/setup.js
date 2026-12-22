'use strict'
// Pure setup decisions. No radio, shell, network, pairing or persistence.
const GardenSetup=(()=>{
  const base='-9c4b-11e4-b5f7-0002a5d5c51b'
  const uuid=n=>'e8680'+n.toString(16)+base
  const fields=[[0x100,[14,18,14]],[0x200,[12,18,12]],[0x300,[12,18]],[0x400,[14,18]]]
  const profile=()=>fields.map(([n,chars])=>({
    id:uuid(n),characteristics:chars.map((flags,i)=>({id:uuid(n+1+i),flags}))
  }))
  const requireMatch=(cond,msg)=>{if(!cond)throw Error(msg)}
  function eligible(a){
    if(!a||typeof a.address!=='string'||!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(a.address)||
       /^(00:){5}00$|^(ff:){5}ff$/i.test(a.address))return false
    return a.addressType==='public'||(a.addressType==='random'&&(parseInt(a.address.slice(0,2),16)&192)===192)
  }
  function discover(rows){
    const found=new Map(),ready=new Set(),rejected=new Set(),conflicts=new Set()
    for(const a of rows){
      if(!a||typeof a.address!=='string'||typeof a.name!=='string'||
         !/^GL7001A--[0-9A-F]{7}$/.test(a.name)||!Array.isArray(a.services)||
         !a.services.some(k=>String(k).toLowerCase()===uuid(0x100)))continue
      const key=a.addressType+'/'+a.address.toUpperCase()
      if(eligible(a)&&a.connectable===true)ready.add(key)
      if(found.has(key)&&found.get(key).name!==a.name){
        rejected.add(key);conflicts.add(a.name);conflicts.add(found.get(key).name);continue
      }
      found.set(key,{address:a.address.toUpperCase(),addressType:a.addressType,name:a.name})
    }
    const choices=[...found].filter(([k])=>!rejected.has(k)).map(([,value])=>value)
    for(const a of choices)if(choices.some(b=>b!==a&&b.name===a.name))conflicts.add(a.name)
    return {choices:choices.filter(a=>!conflicts.has(a.name)&&ready.has(a.addressType+'/'+a.address)),ambiguous:conflicts.size>0}
  }
  function checkProfile(services) {
    const expected=profile()
    requireMatch(Array.isArray(services)&&services.length===expected.length,'profile')
    for(const svc of expected){
      const got=services.find(x=>x&&String(x.id).toLowerCase()===svc.id)
      requireMatch(got&&Array.isArray(got.characteristics)&&got.characteristics.length===svc.characteristics.length,'profile')
      for(const ch of svc.characteristics){
        requireMatch(got.characteristics.some(v=>v&&String(v.id).toLowerCase()===ch.id&&v.flags===ch.flags),'profile')
      }
    }
    return true
  }
  function configure({selected,rows,evidence,name,duration,maximumDuration=300,allow=false,confirmed=false}){
    const result=discover(rows)
    requireMatch(!result.ambiguous,'selection')
    const device=result.choices.find(a=>a.name===selected)
    requireMatch(device&&confirmed===true,'selection')
    requireMatch(evidence && evidence.address===device.address && evidence.addressType===device.addressType,'identity')
    checkProfile(evidence.services)
    requireMatch(evidence.refreshed===true&&evidence.mode==='idle'&&evidence.remaining===0,'state')
    requireMatch(typeof name==='string'&&name.trim().length>0&&name.trim().length<=48&&
      !/[\x00-\x1f\x7f]/.test(name),'name')
    const valid=s=>Number.isInteger(s)&&s>=60&&s<=10800&&s%60===0
    requireMatch(valid(duration)&&valid(maximumDuration)&&duration<=maximumDuration,'duration')
    requireMatch(typeof allow==='boolean','consent')
    return {platform:'GalconGarden',name:name.trim(),enabled:true,enableControl:allow,duration,maximumDuration,address:device.address,addressType:device.addressType}
  }
  return Object.freeze({profile,discover,checkProfile,configure,uuid})
})()
if(typeof module!=='undefined')module.exports=GardenSetup
