'use strict'
// Fictional timer settings and dates. All interaction stays inside the editor test fixture.
const a=require('node:assert/strict')
const {open,saved}=require('./weekly-editor-fixture.cjs')

// Each test file gets a fresh process. Keep the shared scenarios here so
// editor instances created for unrelated workflows can be released together.
const trusted={isTrusted:true}
const initial=Date.UTC(2027,0,1)
const peer={address:saved.address.toUpperCase(),addressType:saved.addressType}
const current={date:'2027-01-01',hour:6,zone:'UTC'}
const week=(mask=127,minutes=15,at='06:00')=>({mode:'weekly',minutes,plan:{
  days:[0,1,2,3,4,5,6].filter(i=>mask&(1<<i)),starts:[null,null,null,at]}})
const cycle=(every=3,today=false)=>({mode:'cyclic',minutes:15,
  plan:{first:today?'2027-01-01':'2027-01-02',at:'06:00',unit:'days',every}})
const plans={
  weekly:week(),'weekly-14':week(127,14),'weekly-05':week(127,15,'06:05'),
  'weekly-sun-mon-tue':week(7),'weekly-sun-wed-thu':week(25),
  'weekly-mon-wed-fri':week(42),'weekly-mon-sat':week(126),
  'today-3':cycle(3,true),'tomorrow-3':cycle(),'tomorrow-4':cycle(4),'tomorrow-6':cycle(6),
  'weekly-1':week(127,1),'today-3-short':{...cycle(3,true),minutes:1},
  'tomorrow-3-short':{...cycle(),minutes:1}
}
const names=Object.keys(plans)
function record({mode:pattern,minutes,plan}){
  if(pattern==='cyclic')return {state:'program',pattern,days:plan.every,delay:plan.first==='2027-01-01'?0:1,at:plan.at,minutes}
  const days=plan.days.map(i=>'Sun Mon Tue Wed Thu Fri Sat'.split(' ')[i]).join(' ')
  return {state:'program',pattern,line:'Garden Weekly estimate | '+days+' | Start 4 | '+plan.starts[3]+' | '+minutes+' min'}
}
const expected=name=>({version:1,zone:'UTC',...plans[name],rain:{enabled:false,chance:60,minimum:2}})
const catalog=(mask=16383)=>({state:'catalog',mask,before:'-',after:'-'})
const read=['/program-status',{...peer,confirm:'program-status'}]
const confirm=['/confirm-program',{...peer,confirm:'copy-draft'}]
const lookup=['/catalog-program',{...peer,...current,confirm:'catalog-program'}]
async function start(options={}){
  const pageEvents={}
  const ui=await open({integrated:true,pageEvents,...options}),{field:f,state}=ui
  f('stored').open=true
  const find=f('alternative-find'),choice=f('alternative-choice'),preview=f('alternative-preview')
  function choose(value,event=trusted){
    choice.value=value
    f('fields').oninput({...event,type:'input',target:choice})
    choice.onchange({...event,target:choice})
    f('fields').onchange({...event,type:'change',target:choice})
  }
  return {...ui,f,pageEvents,find,choice,preview,choose,box:f('alternatives'),
    list:()=>Array.from(choice.options,item=>item.value),
    request(reply=catalog()){
      state.answer=()=>reply
      return find.onclick(trusted)
    }}
}
async function copied(from='weekly',offset=0){
  const ui=await start(),{f,state,panel,box}=ui
  if(offset)await ui.advance(offset)
  state.answer=()=>record(plans[from])
  await f('read-program').onclick()
  f('review-copy').onclick()
  await f('copy-draft').onclick()
  a.deepEqual(state.calls,[read,confirm])
  a.deepEqual(JSON.parse(panel.encode()),expected(from))
  a.equal(box.hidden,false,'the confirmed copy offers alternatives')
  return ui
}
function unchanged({state,f},calls=[read,confirm,lookup]){
  a.deepEqual(state.calls,calls)
  a.deepEqual(state.blocks,[{...saved,enableScheduleEdits:true}])
  a.equal(state.writes,0)
  a.equal(state.canSave,false)
  a.equal(f('control').checked,false)
  a.equal(f('draftAction').value,'keep')
}
function closed({preview,list,choice}){
  a.equal(choice.value,'')
  a.ok(list().every(value=>value===''))
  a.equal(preview.disabled,true)
}
const six=6*3600000
// Linux retains a 30-minute verification margin, its 145-second save budget
// and at least two seconds for an approval to reach the editor.
const lastReview=six-(30*60+145+2)*1000
// An enrollment bit only names a saved pattern. These are the independent
// one-field families for which the editor can ask for a separate check.
const families=[
  ['duration',{weekly:15,'weekly-14':14,'weekly-1':1}],
  ['minute',{weekly:0,'weekly-05':5}],
  ['weekdays',{weekly:127,'weekly-sun-mon-tue':7,'weekly-sun-wed-thu':25,
    'weekly-mon-wed-fri':42,'weekly-mon-sat':126}],
  ['interval',{'tomorrow-3':3,'tomorrow-4':4,'tomorrow-6':6}],
  ['day_mode',{weekly:0,'today-3':1}],
  ['day_mode',{weekly:0,'tomorrow-3':1}],
  ['one_minute_mode',{'weekly-1':0,'today-3-short':1}]
]
async function interruptedPair(before,after,offset=0){
  const ui=await open({integrated:true}),{field:f,state}=ui
  if(offset)await ui.advance(offset)
  f('learn').open=true
  f('learn-hour').value='6'
  f('fields').onchange({target:f('learn-hour')})
  state.answer=()=>({...catalog(),before,after})
  await f('learn-list').onclick(trusted)
  a.equal(f('learn-task').value,'recover')
  a.equal(f('learn-action').disabled,false)
  return {...ui,f,verify:()=>f('learn-action').onclick(trusted)}
}
const deadline=/same garden day as the save attempt/
function switchDeadline(text){
  a.ok(text.includes('Verify a Cyclic result on the same garden day as the save attempt. After midnight, only a verified Weekly plan can close this receipt. The first day of a cycle is uncertain.'),text)
  a.doesNotMatch(text,/even when returning to Weekly|This includes cycles starting tomorrow|Today and tomorrow refer to/)
}
const shortNames=['weekly-1','today-3-short']
const weeklyReference={...catalog(2048),seed:11}
const shortChange=n=>({field:'short_cycle',current:n,proposed:1-n})
const ticket='cd'.repeat(24)
const matched=n=>({state:'matched',...shortChange(n),challenge:ticket,seconds:35})

module.exports={
  trusted,initial,peer,current,week,cycle,plans,names,record,expected,catalog,read,confirm,
  lookup,start,copied,unchanged,closed,six,lastReview,families,interruptedPair,deadline,
  switchDeadline,shortNames,weeklyReference,shortChange,ticket,matched
}
