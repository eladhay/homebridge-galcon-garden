'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const G=require('./setup')
const n='GL7001A--'+'D'.repeat(7)
const a={address:Array(6).fill('C3').join(':'),addressType:'public',name:n,services:[G.uuid(256)],connectable:true}
const b={...a,address:Array(6).fill('F1').join(':'),name:'GL7001A--'+'A'.repeat(7)}
const seen=patch=>G.discover([{...a,...patch}]).choices.length
function form(){
 return {rows:[a],selected:n,evidence:{services:G.profile(),...{address:a.address,addressType:a.addressType},refreshed:true,mode:'idle',remaining:0},name:'Vegetable beds',duration:60,confirmed:true}
}
test('require the supported model, advertised service, connectability and stable address',()=>{
 assert.equal(seen({}),1)
 assert.equal(seen({addressType:'random'}),1)
 for(const p of [{addressType:'unknown'},{addressType:'random',address:Array(6).fill('34').join(':')},{address:'*'},{services:[]},{name:'GL7001A'},{name:n.replace('7001','9001')},{connectable:false}])assert.equal(seen(p),0)
})
test('deduplicate sightings, require selection, and never pick an ambiguous radio by signal strength',()=>{
 assert.equal(G.discover([a,a]).choices.length,1)
 assert.equal(G.discover([a,b]).choices.length,2)
 assert.deepEqual(G.discover([a,{...b,name:n,connectable:false}]),{choices:[],ambiguous:true})
 assert.deepEqual(G.discover([a,{...b,name:n}]),{choices:[],ambiguous:true})
 assert.deepEqual(G.discover([a,{...a,name:b.name}]),{choices:[],ambiguous:true})
 assert.throws(()=>G.configure({...form(),rows:[a,{...b,name:n}]}),/selection/)
 assert.throws(()=>G.configure({...form(),confirmed:false}),/selection/)
})
test('all ten properties on all four vendor services must match',()=>{
 const s=G.profile()
 assert.equal(s.length,4)
 assert.equal(s.flatMap(x=>x.characteristics).length,10)
 for(const v of s)for(const ch of v.characteristics){
   ch.flags^=1;assert.throws(()=>G.checkProfile(s));ch.flags^=1
 }
 assert.throws(()=>G.checkProfile(s.slice(1)))
 assert.throws(()=>G.checkProfile([s[0],...s.slice(0,3)]))
 assert.ok(G.checkProfile(s.reverse()))
})
test('fresh verified idle and same-device proof required before onboarding',()=>{
 const f=form()
 for(const patch of [{mode:'program'},{mode:'manual'},{mode:'unknown'},{remaining:1},{refreshed:false},{address:b.address},{addressType:'random'},{services:[]}]){
   assert.throws(()=>G.configure({...f,evidence:{...f.evidence,...patch}}))
 }
})
test('manual control opt-in, 1 to 5 whole minutes, and short user-selected names',()=>{
 const f=form()
 assert.equal(G.configure(f).enableControl,false)
 for(const allow of [1,'true',null])assert.throws(()=>G.configure({...f,allow}))
 for(const duration of [60,120,180,240,300])assert.equal(G.configure({...f,duration,allow:true}).enableControl,true)
 for(const duration of [0,1,61,360,'60',null])assert.throws(()=>G.configure({...f,duration}))
 for(const name of ['', '  ', 'a'.repeat(49),'one\ntwo'])assert.throws(()=>G.configure({...f,name}))
 assert.deepEqual(Object.keys(G.configure(f)).sort(),['address','addressType','duration','enableControl','enabled','maximumDuration','name','platform'])
})
test('a configured limit never exceeds three hours and never silently raises the default',()=>{
 const input=form()
 for(const maximumDuration of [0,1,120.5,10860,'120',null])assert.throws(()=>G.configure({...input,maximumDuration}))
 assert.throws(()=>G.configure({...input,duration:180,maximumDuration:120}))
 assert.equal(G.configure({...input,duration:120,maximumDuration:120}).maximumDuration,120)
})
