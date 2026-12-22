'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {EventEmitter}=require('node:events')
const {checkTimes,together}=require('./realtime.cjs')
test('a three-hour countdown must stay on time for every event',()=>{
  const updates=Array.from({length:1081},(_,n)=>[1000+n*10000,10800-n*10])
  a.equal(checkTimes(updates,10800,10801000),10000)
  const drift=updates.map(([t,s],i)=>[t,i?s/2:s])
  a.throws(()=>checkTimes(drift,10800,10801000),/Countdown drift/)
  updates.splice(600,1)
  a.throws(()=>checkTimes(updates,10800,10801000),/gap/)
})
test('one failed simulated valve cancels its siblings and shuts down each fixture',async()=>{
  const closed=[]
  await a.rejects(together(EventEmitter,[3540,3600,3660,10800],async(api,seconds,signal)=>{
    api.once('shutdown',()=>closed.push(seconds))
    if(seconds===3600)throw Error('fixture')
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
  }),error=>error.message.startsWith('3600s')&&error.cause?.message==='fixture')
  await new Promise(resolve=>setImmediate(resolve))
  a.deepEqual(closed.sort((a,b)=>a-b),[3540,3600,3660,10800])
})
