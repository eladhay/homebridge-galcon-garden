'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {saved,settle,deferred}=require('./weekly-editor-fixture.cjs')
const {
  trusted,peer,current,plans,catalog,lookup,start,copied,unchanged,closed,families,
  interruptedPair,deadline,switchDeadline,shortNames,weeklyReference,shortChange
}=require('./program-alternatives-fixture.cjs')

test('recovery distinguishes an exact late cycle from a complete independent Weekly return',async()=>{
  for(const before of [0,1])for(const testCase of ['restored','cycle-pending','wrong seed','other first','extra']){
    const ui=await start(),{f,state}=ui
    await ui.advance(86400000)
    f('learn').open=true
    f('learn-hour').value='6'
    f('fields').onchange({target:f('learn-hour')})
    const eligible=!['wrong seed','other first'].includes(testCase)
    const book=testCase==='wrong seed'?weeklyReference:
      testCase==='other first'?{...catalog(2049),seed:11}:catalog(2049)
    state.answer=()=>({...book,before:'sc-'+before,after:'sc-'+(1-before)})
    await f('learn-list').onclick(trusted)
    const effect=f('learn-effect').textContent
    a.equal(effect.includes('Older editors cannot read that outcome'),eligible)
    a.equal(effect.includes('first captured Weekly plan (15 min)'),eligible)
    state.answer=()=>testCase==='extra'?{state:'restored',more:true}:
      {state:testCase==='cycle-pending'?'cycle-pending':'restored'}
    await f('learn-action').onclick(trusted)
    const note=f('learn-result').textContent
    if(testCase==='restored'){
      a.match(note,/first captured Weekly plan · 15 min per run.*receipt is closed.*did not change the timer or confirm the interrupted save/)
      a.doesNotMatch(note,/original program|proposed program|1 min per run/)
      a.equal(f('learn-action').disabled,true)
      a.equal(f('learn-from').value,'')
    }else{
      a.doesNotMatch(note,/receipt is closed|15 min per run|Program stored/)
      if(testCase==='cycle-pending'){
        a.match(note,/Cyclic · 1 min every 3 days.*first day is unknown.*receipt stays open.*Do not repeat Save.*Galcon BT/)
        a.doesNotMatch(note,/today|tomorrow|20\d\d-|:\d\d/)
      }else a.match(note,/Do not repeat Save.*Keep the receipt/)
    }
    const day={...peer,...current,date:'2027-01-02'}
    unchanged(ui,[['/catalog-program',{...day,confirm:'catalog-program'}],
      ['/recover-program',{...day,...shortChange(before),nextDay:false,firstWeekly:eligible,confirm:'recover-program'}]])
  }
})
test('a fresh lookup the following day can verify either Weekly side without a new save',async()=>{
  for(const before of [0,1])for(const found of [true,false]){
    const ui=await start(),{f,state}=ui
    await ui.advance(86400000)
    f('learn').open=true
    f('learn-hour').value='6'
    f('fields').onchange({target:f('learn-hour')})
    state.answer=()=>({...weeklyReference,before:'sc-'+before,after:'sc-'+(1-before)})
    await f('learn-list').onclick(trusted)
    const intro=f('learn-intro').textContent
    a.match(intro,/Lookup date 2027-01-02.*Wait nine minutes/)
    switchDeadline(intro)
    const side=before?'proposed':'original'
    state.answer=()=>({state:found?side:'blocked'})
    await f('learn-action').onclick(trusted)
    const note=f('learn-result').textContent
    if(found){
      const plan=side==='original'?'plan from before this save':'requested plan'
      a.ok(note.includes('match the '+plan+'. The receipt is closed. Weekly · 1 min per run.'))
      a.match(note,/A longer duration requires a separate change/)
      a.equal(f('learn-action').disabled,true)
    }else{
      a.match(note,/Do not repeat Save.*Keep the receipt/)
      switchDeadline(note)
      a.doesNotMatch(note,/receipt is closed|Program stored|1 min per run/)
    }
    const day={...peer,...current,date:'2027-01-02'}
    unchanged(ui,[['/catalog-program',{...day,confirm:'catalog-program'}],
      ['/recover-program',{...day,...shortChange(before),nextDay:false,firstWeekly:false,confirm:'recover-program'}]])
  }
})
test('only an exact sc receipt with a remembered short Weekly reference enables verification',async()=>{
  for(const n of [0,1])for(const savedPlans of [weeklyReference,{...catalog(6144),seed:12},catalog(2049)]){
    const ui=await start(),{f,state}=ui
    f('learn').open=true
    f('learn-hour').value='6'
    f('fields').onchange({target:f('learn-hour')})
    state.answer=()=>({...savedPlans,before:'sc-'+n,after:'sc-'+(1-n)})
    await f('learn-list').onclick(trusted)
    a.equal(f('learn-task').value,'recover')
    a.ok(f('learn-from').disabled&&f('learn-to').disabled)
    switchDeadline(f('learn-intro').textContent)
    const listing=f('learn-list-result').textContent
    switchDeadline(listing)
    a.match(listing,/Weekly .*Start 4 only .*1 min/)
    a.match(listing,/Cyclic .*Every 3 days .*Original delay 0 days .*1 min/)
    a.doesNotMatch(listing,/sc-[01]/)
    state.answer=()=>({state:'proposed'})
    await f('learn-action').onclick(trusted)
    unchanged(ui,[lookup,['/recover-program',{...peer,...current,...shortChange(n),nextDay:false,firstWeekly:!savedPlans.seed,confirm:'recover-program'}]])
    a.match(f('learn-result').textContent,/receipt is closed/)
  }
  for(const fields of [{before:'sc-01'},{after:'sc-0'},{after:'sc-2'},{before:'wm-1'},
    {after:'today-3-short'},{before:0},{seed:12,mask:4096},{seed:12,mask:4097}]){
    const ui=await start(),{f,state}=ui
    f('learn').open=true
    f('learn-hour').value='6'
    f('fields').onchange({target:f('learn-hour')})
    state.answer=()=>({...weeklyReference,before:'sc-0',after:'sc-1',...fields})
    await f('learn-list').onclick(trusted)
    a.equal(f('learn-task').value,'capture')
    a.match(f('learn-list-result').textContent,/Could not verify/)
    unchanged(ui,[lookup])
  }
})
test('both pending switch directions retain the deadline through lookup and unsuccessful verification',async()=>{
  for(const n of [0,1]){
    const pending={...weeklyReference,before:'sc-'+n,after:'sc-'+(1-n)}
    const choice=await copied(shortNames[n])
    await choice.request(pending)
    closed(choice)
    const note=choice.f('alternative-note').textContent
    a.match(note,/Find remembered plans/)
    switchDeadline(note)
    unchanged(choice)
    for(const reason of ['pending','wait','blocked','date']){
      const ui=await start(),{f,state}=ui
      f('learn').open=true
      f('learn-hour').value='6'
      f('fields').onchange({target:f('learn-hour')})
      state.answer=()=>pending
      await f('learn-list').onclick(trusted)
      if(reason==='date')await ui.advance(86400000)
      state.answer=()=>({state:reason})
      await f('learn-action').onclick(trusted)
      const message=f('learn-result').textContent
      switchDeadline(message)
      a.match(message,/next irrigation in Galcon BT/)
      a.doesNotMatch(message,/receipt is closed/)
      a.deepEqual(state.calls.map(([route])=>route),reason==='date'?['/catalog-program']:['/catalog-program','/recover-program'])
      a.equal(state.writes,0)
    }
  }
})
test('manual status cannot display switch receipt details or offer recovery',async()=>{
  const {f,state}=await start({blocks:[{...saved,enableControl:true}]})
  f('saved-hour').value='6'
  f('fields').onchange({target:f('saved-hour')})
  for(const reply of [{state:'pending'},{...weeklyReference,before:'sc-0',after:'sc-1'}]){
    state.answer=()=>reply
    await f('saved-find').onclick(trusted)
    const text=f('saved-list').textContent
    a.match(text,reply.state==='pending'?/unfinished save.*Do not repeat Save/:/Could not verify/)
    a.doesNotMatch(text,/sc-|Weekly|Cyclic/)
    a.equal(f('learn-action').onclick,undefined)
    a.equal(f('alternative-find').onclick,undefined)
  }
  a.deepEqual(state.calls.map(([path])=>path),['/view-catalog','/view-catalog'])
  a.equal(state.writes,0)
})
test('all remembered Cyclic directions warn before Save, after a lost reply and on a later receipt lookup',async()=>{
  let count=0
  for(const [field,group] of families){
    for(const from of Object.keys(group))for(const to of Object.keys(group)){
      if(from===to||![from,to].some(id=>plans[id].mode==='cyclic'))continue
      const ui=await copied(from),{f,state}=ui
      await ui.request()
      ui.choose(to)
      await ui.preview.onclick(trusted)
      f('change').open=true
      state.answer=()=>({state:'matched',field,current:group[from],proposed:group[to],
        challenge:'ab'.repeat(24),seconds:35})
      await f('change-check').onclick(trusted)
      a.equal(f('change-review').hidden,false)
      a.match(f('change-alert').textContent,deadline,from+' to '+to)
      const target=f('change-agree')
      target.checked=true
      target.onchange({target,isTrusted:true})
      state.answer=()=>{throw Error('lost reply')}
      await f('change-save').onclick(trusted)
      await f('change-save').onclick(trusted)
      const note=f('change-note').textContent
      a.match(note,/Do not repeat Save/)
      a.match(note,deadline)
      a.match(note,/next irrigation in Galcon BT/)
      a.equal(state.calls.filter(([path])=>path==='/save-change').length,1)
      const lookup=await interruptedPair(from,to,86400000)
      const intro=lookup.f('learn-intro').textContent
      a.match(intro,deadline)
      a.match(intro,/lookup.*deadline/i)
      lookup.state.answer=()=>({state:'blocked'})
      await lookup.verify()
      const result=lookup.f('learn-result').textContent
      a.match(result,deadline)
      a.match(result,/Do not repeat Save.*Keep the receipt.*next irrigation in Galcon BT/)
      a.doesNotMatch(result,/receipt is closed|Find remembered plans again/)
      a.deepEqual(lookup.state.calls.map(([path])=>path),['/catalog-program','/recover-program'])
      a.equal(lookup.state.writes+state.writes,0)
      count++
    }
  }
  a.equal(count,12)
})
test('blocked or incomplete Cyclic checks retain the deadline and never offer to repeat a save',async()=>{
  for(const reason of ['wait','pending','malformed','failure','timeout','midnight']){
    const {state,verify,advance,f}=await interruptedPair('tomorrow-4','tomorrow-6',
      reason==='midnight'?86400000-1000:0)
    const gate=deferred()
    state.answer=()=>{
      if(reason==='failure')throw Error('untrusted')
      if(reason==='timeout'||reason==='midnight')return gate.promise
      return reason==='malformed'?{state:'proposed',unknown:true}:{state:reason}
    }
    const pending=verify()
    await settle()
    if(reason==='timeout')await advance(110001)
    if(reason==='midnight')await advance(1001)
    gate.resolve({state:'proposed'})
    await pending
    const result=f('learn-result').textContent
    a.match(result,deadline,reason)
    if(reason==='wait')a.match(result,/nine minutes/)
    a.doesNotMatch(result,/receipt is closed|untrusted/)
    a.deepEqual(state.calls.map(([path])=>path),['/catalog-program','/recover-program'])
    a.equal(state.writes,0)
  }
})
test('the same-day warning leaves late exact Weekly recovery to the verifier',async()=>{
  for(const [before,after,reply] of [
    ['today-3-short','weekly-1','proposed'],['weekly','tomorrow-3','original'],['weekly','weekly-14','proposed']
  ]){
    const {state,verify,advance,f}=await interruptedPair(before,after)
    if(after==='weekly-14')a.doesNotMatch(f('learn-intro').textContent,deadline)
    await advance(86400000)
    state.answer=()=>({state:reply})
    await verify()
    a.match(f('learn-result').textContent,/receipt is closed/)
    a.doesNotMatch(f('learn-result').textContent,deadline)
    a.deepEqual(state.calls.map(([path])=>path),['/catalog-program','/recover-program'])
    a.equal(state.calls[1][1].date,'2027-01-02')
    a.equal(state.writes,0)
  }
})
