'use strict'
const {forecastUrl,lookup}=require('../tools/rain-advice.cjs')
const {example}=require('../demo/rain')
const test=require('node:test')
const a=require('node:assert/strict')
const area={latitude:52.52,longitude:13.41,consent:true}
test('forecast is opt-in and sends only rounded area, requested fields and time options',async()=>{
 let calls=0
 const now=Date.UTC(2030,0,1)
 const get=async(url,opts)=>{
   calls++
   a.equal(url.origin,'https://api.open-meteo.com')
   a.equal(url.searchParams.get('latitude'),'52.5')
   a.equal(url.searchParams.get('longitude'),'13.4')
   a.equal(url.searchParams.get('hourly'),'precipitation_probability,rain,showers')
   a.equal(opts.redirect,'error')
   a.equal(opts.credentials,'omit')
   a.equal(opts.signal.aborted,false)
   return Response.json({...example(now,'rain').payload,latitude:52.49,longitude:13.41})
 }
 for(const param of [{consent:false},{consent:1},{latitude:NaN},{longitude:-181},{latitude:91}]){
   a.throws(()=>forecastUrl({...area,...param}))
   await a.rejects(lookup({...area,...param},get))
 }
 a.equal(calls,0)
 a.equal((await lookup(area,get,()=>now)).decision,'skip')
 a.equal(calls,1)
})
test('the 25 km forecast limit uses the rounded request and wraps across the dateline',async()=>{
 const now=Date.UTC(2030,0,1)
 const check=async(latitude,longitude,lat,lon)=>{
   const get=async()=>Response.json({...example(now,'rain').payload,latitude:lat,longitude:lon})
   return (await lookup({latitude,longitude,consent:true},get,()=>now)).decision
 }
 const degrees=km=>km/6371*180/Math.PI
 // The sent latitude is zero. Comparing the original 0.049 reverses both answers.
 a.equal(await check(0.049,0,-degrees(24.99),0),'skip')
 a.equal(await check(0.049,0,degrees(25.01),0),'review')
 a.equal(await check(0,0,degrees(25),0),'skip')
 a.equal(await check(0,179.9,0,-179.9),'skip')
 a.equal(await check(0,179.9,0,-179.8),'review')
 a.equal(await check(89.9,0,89.9,180),'skip')
 a.equal(await check(0,0,0.17,0.17),'review')
 for(const [lat,lon] of [[0,undefined],[undefined,0],[null,0],[0,'0'],[false,0],[[],0]])
   a.equal(await check(0,0,lat,lon),'review')
 a.equal(await check(90,180,90.01,180),'review')
 a.equal(await check(-90,-180,-90,-180.01),'review')
})
test('bad responses, redirects, overlarge bodies and service errors require review',async()=>{
 for(const get of [async()=>Response.redirect('https://example.org/'),async()=>new Response('information'),
   async()=>Response.json(' '.repeat(66000)),async()=>Response.json({}),async()=>{throw Error('lost network')}])
   a.equal((await lookup(area,get)).decision,'review')
})
