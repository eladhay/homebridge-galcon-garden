'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {open,settle}=require('./weekly-editor-fixture.cjs')

// The editor fixture starts at midnight on a Friday.
const epoch=Date.UTC(2027,0,1)
const common={version:1,zone:'UTC',minutes:15,rain:{enabled:false,chance:60,minimum:2}}
const weekly={...common,mode:'weekly',plan:{days:[0,1,2,3,4,5,6],starts:[null,null,null,'06:00']}}
const cyclic={...common,mode:'cyclic',plan:{first:'2027-01-01',at:'06:00',every:3,unit:'days'}}
const sides=[[weekly,cyclic],[cyclic,weekly]]
const button=draft=>draft.mode==='weekly'?'Week':'Cycle'
const january=(days,time='06:00')=>days.map(day=>'2027-01-'+String(day).padStart(2,'0')+' '+time)
const starts={weekly:january([1,2,3]),cyclic:january([1,4,7])}

async function editor(t,options){
  const {$,panel,state,advance}=await open(options)
  const reads=state.reads // The host loads configuration once when opening.
  t.after(async()=>{
    await settle()
    assert.equal(state.reads,reads)
    assert.deepEqual(state.calls,[])
    assert.equal(state.writes,0)
  })
  const load=draft=>panel.load(JSON.stringify(draft))
  function pin(draft){
    load(draft)
    const item=$('pin'+button(draft))
    assert.equal(item.disabled,false)
    item.onclick()
  }
  return {$,advance,pin,load,current:()=>JSON.parse(panel.encode()),status:()=>$('modeDiffStatus').textContent}
}

// Check the order within each column so swapped sides cannot pass by merely
// containing the right six times. Expected dates are independent of the planner.
function columns($){
  assert.equal($('modeCompare').hidden,false)
  assert.equal($('modeDiffTable').hidden,false)
  const html=$('modeDiffTable').innerHTML
  assert.match(html,/Reference.*Preview/is)
  assert.doesNotMatch(html,/<(?:button|input|select|textarea|a)\b/i)
  const cells=Array.from(html.matchAll(/<tr\b[^>]*>(.*?)<\/tr>/gs),row=>
    Array.from(row[1].matchAll(/<td\b[^>]*>(.*?)<\/td>/gs),cell=>cell[1].replace(/<[^>]+>/g,' ')))
  return [0,1].map(i=>{
    const text=cells.map(row=>row[i]).join(' ')
    return {text,dates:text.match(/\d{4}-\d\d-\d\d \d\d:\d\d/g)}
  })
}

test('only an opposite reference shows the shared first start and the two different repeats',async t=>{
  for(const [source,preview] of sides){
    const {$,pin,load,status,current}=await editor(t)
    pin(source)
    assert.equal($('modeCompare').hidden,true)
    load(preview)
    const pair=columns($)
    for(const [index,draft] of [source,preview].entries()){
      assert.match(pair[index].text,new RegExp(draft.mode,'i'))
      assert.match(pair[index].text,/\b(?:15 min|00:15)\b/i)
      assert.deepEqual(pair[index].dates,starts[draft.mode])
    }
    assert.match(status(),/second|following|2nd|start 2/i)
    assert.deepEqual(current(),preview)
    const details=$('page').innerHTML.match(/<details\b[^>]*id="modeCompare"[^>]*>(.*?)<\/details>/s)
    assert.ok(details)
    assert.doesNotMatch(details[1],/<(?:button|input|select|textarea|a)\b/i)
    // Return to the pinned mode to clear it using its visible control.
    $(source.mode+'Mode').onclick()
    $('clear'+button(source)).onclick()
    $(preview.mode+'Mode').onclick()
    assert.equal($('modeCompare').hidden,true)
    assert.equal($('modeDiffTable').innerHTML,'')
    assert.equal(status(),'')
  }
})

test('a later difference and distinct per-start durations survive a matching first two starts',async t=>{
  const {$,pin,load,status}=await editor(t)
  pin({...weekly,plan:{...weekly.plan,days:[1,5,6]}})
  load({...cyclic,minutes:20,plan:{...cyclic.plan,every:1}})
  const [left,right]=columns($)
  assert.deepEqual(left.dates,january([1,2,4]))
  assert.deepEqual(right.dates,january([1,2,3]))
  assert.match(left.text,/\b(?:15 min|00:15)\b/i)
  assert.match(right.text,/\b(?:20 min|00:20)\b/i)
  assert.match(status(),/third|3rd|start 3/i)
})

test('a partial edit retires the old table but retains the opposite reference',async t=>{
  for(const [source,preview] of sides){
    const {$,pin,load,status}=await editor(t)
    pin(source)
    load(preview)
    const before=columns($)
    const control=$(preview.mode==='weekly'?'planMinutes':'interval')
    const value=control.value
    control.value='0'
    control.oninput()
    assert.equal($('modeDiffTable').innerHTML,'')
    assert.equal($('modeDiffTable').hidden,true)
    assert.doesNotMatch(status(),/match|differ/i)
    control.value=value
    control.oninput()
    assert.deepEqual(columns($),before)
  }
})

test('clearing one reference cannot reinstate a silently replaced preview',async t=>{
  for(const [source,preview] of sides)for(const restricted of [true,false])for(const reopen of [true,false]){
    const {$,pin,status}=await editor(t,{restricted})
    pin(source)
    pin(preview)
    assert.deepEqual(columns($)[1].dates,starts[preview.mode])
    const week=preview.mode==='weekly'
    $(week?'planMinutes':'interval').value=week?'14':'4'
    if(reopen){
      $('modeCompare').open=true
      $('modeCompare').ontoggle()
    }
    $('clear'+button(preview)).onclick()
    assert.equal($('modeDiffTable').innerHTML,'')
    assert.equal($('modeDiffTable').hidden,true)
    assert.match(status(),/refresh/i)
    $('recalculate').onclick()
    const [left,right]=columns($)
    assert.deepEqual(left.dates,starts[source.mode])
    if(week)assert.match(right.text,/00:14/)
    else assert.deepEqual(right.dates,january([1,5,9]))
  }
})

test('opening a silently edited comparison clears its verdict until the preview is refreshed',async t=>{
  const {$,pin,load,status}=await editor(t)
  pin(weekly)
  load(cyclic)
  assert.deepEqual(columns($)[1].dates,starts.cyclic)
  $('interval').value='4'
  $('modeCompare').open=true
  $('modeCompare').ontoggle()
  assert.equal($('modeDiffTable').hidden,true)
  assert.equal($('modeDiffTable').innerHTML,'')
  assert.match(status(),/refresh/i)
  $('recalculate').onclick()
  assert.deepEqual(columns($)[1].dates,january([1,5,9]))
})

test('the comparison includes projected starts even when sample rain would skip them',async t=>{
  const {$,pin,load}=await editor(t)
  pin(weekly)
  load({...cyclic,rain:{...common.rain,enabled:true}})
  $('useSample').onclick()
  $('sky').value='rain'
  $('sky').oninput()
  assert.match($('occurrences').innerHTML,/Threshold met/i)
  assert.deepEqual(columns($)[1].dates,starts.cyclic)
})

test('matching local times in different zones are flagged for review',async t=>{
  const {$,pin,load,status}=await editor(t)
  pin(weekly)
  load({...cyclic,zone:'America/New_York',plan:{...cyclic.plan,every:1}})
  const [left,right]=columns($)
  assert.deepEqual(left.dates,starts.weekly)
  assert.deepEqual(right.dates,starts.weekly)
  assert.match(status(),/zone/i)
  assert.doesNotMatch(status(),/starts? match|same schedule/i)
})

test('a missing or repeated local start requires clock review even in the third row',async t=>{
  const zone='America/New_York'
  for(const [start,at] of [['2027-03-12','02:15'],['2027-11-05','01:30']]){
    const {$,pin,load,advance,status}=await editor(t)
    await advance(Date.parse(start+'T05:00:00Z')-epoch)
    pin({...cyclic,zone,plan:{...cyclic.plan,first:start,at,every:1}})
    load({...weekly,zone,plan:{...weekly.plan,starts:[null,null,null,at]}})
    const [left,right]=columns($)
    const third=new Date(Date.parse(start)+2*86400000).toISOString().slice(0,10)+' '+at
    assert.equal(left.dates[2],third)
    assert.equal(right.dates[2],third)
    assert.match(status(),/clock|daylight|DST/i)
    assert.doesNotMatch(status(),/starts? match|same schedule/i)
  }
})

test('the reference advances independently while the preview is still waiting for its first start',async t=>{
  for(const [source,preview] of sides){
    const {$,pin,load,current,advance,status}=await editor(t)
    const daily=source.mode==='weekly'
    pin({...source,plan:daily?{...source.plan,starts:[null,null,null,'00:02']}:{...source.plan,at:'00:02'}})
    load(preview)
    assert.equal(columns($)[0].dates[0],'2027-01-01 00:02')
    await advance(2*60000)
    const [left,right]=columns($)
    assert.deepEqual(left.dates,january(daily?[2,3,4]:[4,7,10],'00:02'))
    assert.deepEqual(right.dates,starts[preview.mode])
    assert.match(status(),/(?:next|first) start[^.]*differ/i)
    assert.deepEqual(current(),preview)
  }
})
