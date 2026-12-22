'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const Plan=require('./planner.js')
const Draft=require('./draft.js')
const now=Date.UTC(2026,5,2)
const base=JSON.parse(Draft.estimate('Garden Weekly estimate | Mon Wed Fri | Start 4 | 06:37 | 24 min','UTC',Plan,now))
const change=options=>({...base,plan:{...base.plan,...options}})
const at=time=>change({starts:[null,null,null,time]})
const format='Garden Weekly v1 | UTC | Start 4 | From Mon Wed Fri 06:37 24 min | To '
const check=(post,prior=base)=>Draft.weeklyReview(prior,post,Plan,now)

test('a Weekly comparison file keeps both complete plans in order without a host or a forecast',()=>{
  const first={...base,rain:{enabled:false,chance:90,minimum:1}}
  for(const next of [{...base,minutes:23},at('06:07'),change({days:[1,2,3,5]})]){
    const second={...next,rain:{...first.rain}}
    for(const [reference,preview] of [[first,second],[second,first]]){
      const value={format:'garden-weekly-v1',reference,preview}
      const text=Draft.encodeWeeklyPair(reference,preview,Plan,now)
      assert.equal(text,JSON.stringify(value))
      assert.deepEqual(Draft.decodeWeeklyPair(text,Plan,now),value)
      assert.throws(()=>Draft.decode(text,Plan,now))
    }
  }
})

test('comparison import accepts only the unchanged canonical format and rechecks both clocks',()=>{
  const text=Draft.encodeWeeklyPair(base,at('06:12'),Plan,now)
  for(const other of [null,12,'',JSON.stringify(base),text+text,' '.repeat(2048)+text,text+'\n',
    text.replace('v1','v2'),text.replace('06:12','06:37'),text.replace('06:12','07:12'),
    text.replace('false','true'),text.replace('60,','90,'),text.replace('24,','24.0,'),
    text.replace('UTC','GMT'),text.replace('1,3,5','3,1,5'),
    text.replace('{"format"','{"address":"device","format"'),
    text.replace('"version":1','"version":1,"version":1'),
    text.replace('{"format"','{"reference":null,"format"')])
    assert.throws(()=>Draft.decodeWeeklyPair(other,Plan,now))
  const before={...change({days:[0],starts:[null,null,null,'02:00']}),zone:'America/New_York'}
  const file=Draft.encodeWeeklyPair(before,{...before,minutes:23},Plan,Date.UTC(2027,1,15,12))
  assert.throws(()=>Draft.decodeWeeklyPair(file,Plan,Date.UTC(2027,1,22,12)),/clock/)
})

test('saving a comparison retains disabled thresholds and refuses to hide a rain setting change',()=>{
  for(const newRain of [{chance:40},{minimum:1},{enabled:true}]){
    const changed={...base,minutes:25,rain:{...base.rain,...newRain}}
    assert.throws(()=>Draft.encodeWeeklyPair(base,changed,Plan,now))
  }
  const scrambled=change({days:[5,3,1]})
  const encoded=Draft.encodeWeeklyPair(scrambled,at('06:13'),Plan,now)
  assert.deepEqual(JSON.parse(encoded).reference,base)
  assert.deepEqual(scrambled.plan.days,[5,3,1])
})

test('Weekly review describes a single field without modifying either draft',()=>{
  const before=JSON.stringify(base)
  const after={...change({days:[5,1,3]}),minutes:23}
  const other=JSON.stringify(after)
  assert.deepEqual(check(after),{field:'Duration',line:format+'Mon Wed Fri 06:37 23 min'})
  assert.deepEqual(check(change({days:[6,0]})),{field:'Weekdays',line:format+'Sun Sat 06:37 24 min'})
  assert.deepEqual(check(at('06:00')),{field:'Start 4 minute',line:format+'Mon Wed Fri 06:00 24 min'})
  assert.equal(JSON.stringify(base),before)
  assert.equal(JSON.stringify(after),other)
})

test('Weekly review refuses changes that a sorted time comparison can hide',()=>{
  for(const draft of [base,change({days:[1,3,5,1]}),change({days:[5,1,3]}),
      {...base,zone:'America/New_York'},at('07:37'),at('06:01\n'),
      change({starts:['06:37',null,null,null]}),change({starts:['10:12',null,null,'06:37']}),
      {...base,minutes:60},{...base,minutes:'23'},{...base,minutes:false},
      {...base,rain:{...base.rain,enabled:true},minutes:21},{...base,hidden:true},
      {...at('06:57'),minutes:23},{...change({days:[0,2]}),minutes:23}]){
    assert.throws(()=>check(draft))
    assert.throws(()=>check(base,draft))
  }
  const row1=change({starts:['06:37',null,null,null]})
  assert.throws(()=>check({...row1,minutes:23},row1))
})

test('Weekly review still checks three starts for one selected weekday',()=>{
  const clock=Date.UTC(2027,1,22,12) // The third Sunday is March 14.
  const a={...change({days:[0],starts:[null,null,null,'02:00']}),zone:'America/New_York'}
  const b={...a,minutes:23}
  assert.throws(()=>Draft.weeklyReview(a,b,Plan,clock),/clock/)
  assert.equal(Draft.weeklyReview(a,b,Plan,Date.UTC(2027,1,15,12)).field,'Duration')
})

test('Weekly review checks every selected weekday on both sides of a change',()=>{
  const spring=Date.UTC(2027,2,8,12),fall=Date.UTC(2027,10,1,12)
  const daily=[0,1,2,3,4,5,6],exceptSunday=daily.slice(1)
  const plan=(time,days=daily,minutes=10)=>({...change({days,starts:[null,null,null,time]}),
    zone:'America/New_York',minutes})
  // The first Sunday comes after the three cards in the regular preview.
  for(const [clock,a,b] of [
    [spring,plan('02:15',exceptSunday),plan('02:15')],
    [fall,plan('01:15',exceptSunday),plan('01:15')],
    [spring,plan('01:45'),plan('01:45',daily,20)]
  ]){
    assert.throws(()=>Draft.weeklyReview(a,b,Plan,clock),/clock/)
    assert.throws(()=>Draft.weeklyReview(b,a,Plan,clock),/clock/)
  }
  assert.equal(Draft.weeklyReview(plan('06:15',exceptSunday),plan('06:15'),Plan,spring).field,'Weekdays')
})

const cycle=(every,settings={})=>({
  version:1,mode:'cyclic',zone:'UTC',minutes:24,
  plan:{first:'2026-06-03',at:'07:00',unit:'days',every,...settings},
  rain:{enabled:false,chance:90,minimum:1}
})
const cycleFile=(reference,preview)=>({format:'garden-cyclic-v1',reference,preview})

test('Cyclic comparison preserves all six ordered day changes and canonicalizes both complete drafts',()=>{
  for(const from of [3,4,6])for(const to of [3,4,6]){
    if(from===to)continue
    const ordered=cycleFile(cycle(from),cycle(to))
    const reference={...ordered.reference,plan:{every:from,unit:'days',at:'07:00',first:'2026-06-03'}}
    const preview={...ordered.preview,rain:{minimum:1,enabled:false,chance:90}}
    const before=JSON.stringify([reference,preview])
    const text=Draft.encodeCyclicPair(reference,preview,Plan,now)
    assert.equal(text,JSON.stringify(ordered))
    assert.deepEqual(Draft.decodeCyclicPair(text,Plan,now),ordered)
    assert.equal(JSON.stringify([reference,preview]),before)
  }
})

test('Cyclic files retain the original first day across local midnight and later starts',()=>{
  const midnight=Date.UTC(2026,5,3,4) // June 3 in New York, four hours after UTC midnight.
  const build=every=>({...cycle(every),zone:'America/New_York'})
  const a=build(3),b=build(4)
  const text=Draft.encodeCyclicPair(a,b,Plan,midnight-1)
  const fresh=Draft.decodeCyclicPair(text,Plan,midnight-1)
  assert.equal(Draft.cyclicReview(fresh.reference,fresh.preview,Plan,midnight-1).delay,1)
  for(const clock of [midnight,midnight+7*3600000,midnight+86400000,midnight+7*86400000]){
    const pair=Draft.decodeCyclicPair(text,Plan,clock)
    assert.deepEqual(pair,cycleFile(a,b))
    assert.throws(()=>Draft.cyclicReview(pair.reference,pair.preview,Plan,clock),/delay/)
    assert.throws(()=>Draft.encodeCyclicPair(pair.reference,pair.preview,Plan,clock))
  }
  // The same file cannot be opened as a review two local days before its first date.
  assert.throws(()=>Draft.decodeCyclicPair(text,Plan,midnight-86400001))
  assert.throws(()=>Draft.encodeCyclicPair(a,b,Plan,midnight-86400001))
})

test('Cyclic files reject ambiguous JSON, metadata and swaps with Weekly or single drafts',()=>{
  const reference=cycle(3),preview=cycle(4),value=cycleFile(reference,preview)
  const text=Draft.encodeCyclicPair(reference,preview,Plan,now)
  const week=Draft.encodeWeeklyPair(base,at('06:12'),Plan,now)
  assert.throws(()=>Draft.decode(text,Plan,now))
  assert.throws(()=>Draft.decodeWeeklyPair(text,Plan,now))
  assert.throws(()=>Draft.decodeWeeklyPair(text.replace('cyclic-v1','weekly-v1'),Plan,now))
  for(const other of [null,42,value,'',JSON.stringify(reference),week,week.replace('weekly-v1','cyclic-v1'),
    text.replace('cyclic-v1','weekly-v1'),text.replace('v1','v2'),text+text,text+'\n','\ufeff'+text,
    ' '.repeat(2048)+text,text.slice(0,-1),text.replace('days','d\\u0061ys'),
    text.replace('"every":3','"every":3.0'),text.replace('"every":3','"every":4,"every":3'),
    text.replace('"reference":','"reference":null,"reference":'),
    JSON.stringify(cycleFile(null,preview)),JSON.stringify({format:value.format,reference}),
    JSON.stringify({...value,verified:true}),JSON.stringify({preview,reference,format:value.format}),
    JSON.stringify(cycleFile(reference,{...preview,plan:{every:4,...preview.plan}}))]){
    assert.throws(()=>Draft.decodeCyclicPair(other,Plan,now))
  }
})

test('Cyclic imports recheck both plans and inactive rain settings even after the first day',()=>{
  const a=cycle(3),b=cycle(4)
  const wet=draft=>({...draft,rain:{...draft.rain,enabled:true}})
  const changes=[a,base,cycle(5),cycle('4'),cycle(4,{unit:'hours'}),cycle(4,{at:'08:00'}),
    cycle(4,{first:'2026-06-02'}),cycle(4,{delay:1}),{...b,minutes:25},{...b,minutes:'24'},
    {...b,zone:'Europe/London'},{...b,mode:'weekly'},{...b,device:'unknown'},
    ...[{enabled:true},{chance:60},{minimum:2},{extra:false}].map(rain=>({...b,rain:{...b.rain,...rain}}))]
  for(const [left,right] of [...changes.map(other=>[a,other]),[wet(a),wet(b)],
    [cycle(3,{at:'07:15'}),cycle(4,{at:'07:15'})],[cycle(3,{unit:'hours'}),cycle(4,{unit:'hours'})],
    [{...a,minutes:60},{...b,minutes:60}],[cycle(3,{first:'2026-02-30'}),cycle(4,{first:'2026-02-30'})]]){
    for(const [reference,preview] of [[left,right],[right,left]]){
      assert.throws(()=>Draft.encodeCyclicPair(reference,preview,Plan,now))
      const text=JSON.stringify(cycleFile(reference,preview))
      for(const clock of [now,now+2*86400000])assert.throws(()=>Draft.decodeCyclicPair(text,Plan,clock))
    }
  }
})

test('Cyclic files check clock changes before the first start and through either following start',()=>{
  for(const [day,first] of [[13,'2027-03-14'],[8,'2027-03-09']]){
    const clock=Date.UTC(2027,2,day,12)
    const build=every=>({...cycle(every,{first}),zone:'America/New_York'})
    for(const [a,b] of [[build(3),build(6)],[build(6),build(3)]]){
      assert.throws(()=>Draft.encodeCyclicPair(a,b,Plan,clock),/clock/)
      assert.throws(()=>Draft.decodeCyclicPair(JSON.stringify(cycleFile(a,b)),Plan,clock))
    }
  }
})
