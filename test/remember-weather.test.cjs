'use strict'
// Synthetic timer selections in a local editor, no device or forecast requests.
const test=require('node:test')
const a=require('node:assert/strict')
const {open}=require('./weekly-editor-fixture.cjs')
const started=Date.UTC(2027,0,1)
const weekly={state:'program',pattern:'weekly',line:'Garden Weekly estimate | Sun Mon Tue Wed Thu Fri Sat | Start 4 | 07:00 | 15 min'}
const cyclic={state:'program',pattern:'cyclic',days:4,delay:1,at:'07:00',minutes:15}
const setup=()=>open({integrated:true,weather:true})

for(const record of [weekly,cyclic]){
  test(record.pattern+' Remember permits a deliberate draft without granting rain advice',async()=>{
    const {panel,$,state}=await setup()
    let consulted=0
    const copy=panel.observeStored(record,started,()=>{consulted++;return true},true)
    a.equal(consulted,0)
    a.equal(copy.rain,undefined)
    a.equal(copy.current(),true)
    a.equal($('planMinutes').value,'1')
    a.match($('differenceText').textContent,/Read stored program/)
    copy.replace()
    a.equal($('rainOpt').checked,false)
    a.equal($('discardCheck').hidden,true)
    a.match($('differenceText').textContent,/Read stored program/)
    const minutes=$(record===weekly?'planMinutes':'cycleDuration')
    a.equal(minutes.value,record===weekly?'15':'00:15')
    minutes.value=record===weekly?'14':'00:14'
    if(record===weekly)minutes.oninput()
    else $('cycleTime').oninput()
    const pair=panel.programDuration(record,started)
    a.equal(pair.current(),true)
    a.equal(pair.request.proposed,record===weekly?14:414)
    a.equal(pair.request.current,record===weekly?15:415)
    a.equal(state.writes,0)
    a.deepEqual(state.calls,[])
  })
}

test('Remember and Replace preserve explicit Rain off warnings across drafts and need a full fresh comparison',async()=>{
  const {panel,$}=await setup()
  panel.focusedReading(null,'rain-indicator')
  for(const record of [cyclic,weekly]){
    const offer=panel.observeStored(record,started,()=>true,true)
    a.equal(offer.rain,undefined)
    offer.replace()
    $('discardCheck').onclick()
    a.match($('differenceText').textContent,/A pause may be active/)
  }
  panel.observeStored(weekly,started,()=>false)
  a.match($('differenceText').textContent,/A pause may be active/)
  panel.observeStored(weekly,started,panel.rainReview())
  a.doesNotMatch($('differenceText').textContent,/A pause may be active|Read stored program/)
})

test('a later refusal takes priority and a newer observation invalidates an unconsumed offer',async()=>{
  const {panel,$}=await setup()
  const offer=panel.observeStored(weekly,started,undefined,true)
  panel.focusedReading(null,'check-rain')
  a.match($('differenceText').textContent,/Could not confirm idle/)
  panel.observeStored(cyclic,started,()=>false)
  a.equal(offer.current(),false)
  a.throws(()=>offer.replace(),/changed/)
  a.match($('differenceText').textContent,/Could not confirm idle/)
})

test('a remembered plan cannot discard a stored mismatch or silently grant fresh evidence',async()=>{
  const {panel,$}=await setup()
  panel.observeStored(cyclic,started)
  a.match($('differenceText').textContent,/stored pattern differs/)
  const offer=panel.observeStored(weekly,started,undefined,true)
  offer.replace()
  a.match($('differenceText').textContent,/stored pattern differs/)
  panel.focusedReading('weekly')
  a.match($('differenceText').textContent,/Read stored program/)
  panel.observeStored(weekly,started,panel.rainReview())
  a.equal($('programDifference').hidden,true)
})
