'use strict'
const test=require('node:test')
const a=require('node:assert/strict')
const {open}=require('./weekly-editor-fixture.cjs')
const {
  trusted,initial,peer,current,plans,names,record,expected,read,confirm,lookup,copied,
  unchanged,closed,families
}=require('./program-alternatives-fixture.cjs')

test('only the compatible remembered drafts appear and all 40 directions preserve the original reading',async()=>{
  let count=0
  for(const from of names){
    const options=names.filter(to=>from!==to&&families.some(([,family])=>from in family&&to in family))
    for(const to of options){
      const ui=await copied(from),{f,choice,list,choose,preview,panel}=ui
      await ui.request()
      const visible=['',...options]
      if(from==='weekly-1')visible.push('short-next-cycle-1')
      if(from==='today-3-short')visible.push('short-delay-1')
      a.deepEqual(list(),visible,from)
      a.equal(choice.value,'')
      a.equal(preview.disabled,true)
      choose(to)
      a.equal(preview.disabled,false,from+' → '+to)
      const label=choice.options[list().indexOf(to)].label
      const displayed=f('alternative-note').textContent
      const chosen=plans[to]
      if(chosen.mode==='cyclic'){
        const first=chosen.plan.first==='2027-01-01'?'Today':'Tomorrow'
        a.equal(label,first+' · Cyclic every '+chosen.plan.every+' days · '+chosen.minutes+' min')
        a.ok(displayed.includes(chosen.plan.first))
      }else if(chosen.plan.days.length===7){
        a.equal(label,'Weekly · '+chosen.plan.starts[3]+' · '+chosen.minutes+' min')
      }else{
        a.equal(label,'Weekly · '+chosen.plan.days.map(i=>'Sun Mon Tue Wed Thu Fri Sat'.split(' ')[i]).join(', '))
      }
      a.equal(new Set(choice.options.map(o=>o.label)).size,visible.length)
      a.equal(preview.hidden,false)
      a.deepEqual(JSON.parse(panel.encode()),expected(from))
      await preview.onclick(trusted)
      a.deepEqual(JSON.parse(panel.encode()),expected(to),from+' → '+to)
      closed(ui)
      a.equal(f('change-review').hidden,true)
      a.equal(f('change-agree').checked,false)
      a.equal(f('change-save').disabled,true)
      await f('change-save').onclick(trusted)
      const pair=panel.programChange(record(plans[from]),initial,true)
      a.equal(pair.after,displayed)
      const [field,family]=families.find(([,g])=>from in g&&to in g)
      a.deepEqual({...pair.request},{...current,field,current:family[from],proposed:family[to],
        nextDay:[from,to].some(id=>id.startsWith('tomorrow-'))})
      a.ok(pair.current())
      unchanged(ui)
      count++
    }
  }
  a.equal(count,40)
})
test('one-minute reviews show both real durations and require separate assent for every direction',async()=>{
  for(const other of ['weekly','weekly-14','today-3-short'])for(const out of [true,false]){
    const [from,to]=out?['weekly-1',other]:[other,'weekly-1']
    const ui=await copied(from),{f,state}=ui
    await ui.request()
    ui.choose(to)
    await ui.preview.onclick(trusted)
    const simple=other!=='today-3-short'
    const change=simple?{field:'duration',current:plans[from].minutes,proposed:plans[to].minutes}:
      {field:'one_minute_mode',current:Number(!out),proposed:Number(out)}
    f('change').open=true
    const challenge='ba'.repeat(24)
    state.answer=()=>({state:'matched',...change,challenge,seconds:35})
    await f('change-check').onclick(trusted)
    const payload={...peer,...current,...change,nextDay:false}
    const calls=[read,confirm,lookup,['/review-change',{...payload,confirm:'review-change'}]]
    unchanged(ui,calls)
    a.equal(f('change-review').hidden,false)
    for(const [side,name] of [['before',from],['after',to]]){
      const text=f('change-'+side).textContent
      a.ok(text.includes(' · 06:00 · '+plans[name].minutes+' min · UTC'),text)
      a.match(text,plans[name].mode==='cyclic'?/^Cyclic .*Delay 0 days/:/^Weekly .*Start 4 only/)
    }
    const agree=f('change-agree'),button=f('change-save')
    a.ok(button.disabled&&!agree.checked)
    await button.onclick(trusted)
    unchanged(ui,calls)
    agree.checked=true
    agree.onchange({target:agree,isTrusted:true})
    state.answer=()=>({state:'stored'})
    await button.onclick(trusted)
    await button.onclick(trusted)
    unchanged(ui,[...calls,['/save-change',{...payload,confirm:'save-change',challenge}]])
    const note=f('change-note').textContent
    a.match(note,/Program stored/)
    a.ok(note.includes((to==='today-3-short'?'Cyclic':'Weekly')+' · '+plans[to].minutes+' min per run.'),note)
    a.equal(note.includes('A longer duration requires a separate change.'),!simple&&!out)
  }
})
test('previewing either direction of a day switch leaves Check, agreement and Save separate',async()=>{
  for(const delayed of [false,true])for(const outward of [false,true]){
    const cycleId=delayed?'tomorrow-3':'today-3'
    const ui=await copied(outward?'weekly':cycleId),{f,state,choose,preview}=ui
    await ui.request()
    choose(outward?cycleId:'weekly')
    await preview.onclick(trusted)
    unchanged(ui)
    const change={field:'day_mode',current:outward?0:1,proposed:outward?1:0}
    f('change').open=true
    state.answer=()=>({state:'matched',...change,challenge:'ab'.repeat(24),seconds:35})
    await f('change-check').onclick(trusted)
    const check=['/review-change',{...peer,...current,...change,nextDay:delayed,confirm:'review-change'}]
    unchanged(ui,[read,confirm,lookup,check])
    const agree=f('change-agree'),save=f('change-save')
    a.equal(f('change-review').hidden,false)
    a.match(f(outward?'change-after':'change-before').textContent,delayed?/Delay 1 day/:/Delay 0 days/)
    a.equal(save.disabled,true)
    agree.checked=true
    agree.onchange({target:agree,isTrusted:false})
    await save.onclick(trusted)
    a.equal(save.disabled,true)
    agree.onchange({target:agree,isTrusted:true})
    a.equal(save.disabled,false)
    await save.onclick({isTrusted:false})
    await ui.request()
    await preview.onclick(trusted)
    unchanged(ui,[read,confirm,lookup,check])
  }
})
// Changes to the displayed duration warning invalidate a pending confirmation.
for(const [from,to] of [[1,14],[1,15],[14,1],[15,1]]){
  for(const integrated of [true,false]){
    test('review '+from+' > '+to+', '+(integrated?'altered impact':'unmarked editor'),async()=>{
      const {field:f,state,$}=await open({integrated})
      f('stored').open=true
      state.answer=()=>({state:'program',pattern:'weekly',
        line:'Garden Weekly estimate | Sun Mon Tue Wed Thu Fri Sat | Start 4 | 06:00 | '+from+' min'})
      await f('read-program').onclick()
      f('review-copy').onclick()
      await f('copy-draft').onclick()
      $('planMinutes').value=String(to)
      $('planMinutes').oninput()
      f('fields').oninput({type:'input',target:f('planner')})
      f('change').open=true
      state.answer=()=>({state:'matched',challenge:'af'.repeat(24),seconds:65,field:'duration',current:from,proposed:to})
      await f('change-check').onclick?.(trusted)
      if(integrated){
        a.match(f('change-alert').textContent,new RegExp('Each daily run '+(from===1?'increases':'decreases')+' from '+from+' minutes? to '+to+' minutes?\\. Saving replaces'))
        a.equal(f('change-save').disabled,true)
        const target=f('change-agree')
        target.checked=true
        target.onchange({target,isTrusted:true})
        a.equal(f('change-save').disabled,false)
        f('change-alert').textContent='This does something else'
      }else{
        a.equal(f('change-check').onclick,undefined)
        a.equal(f('change-save').onclick,undefined)
        a.ok(!state.calls.some(([path])=>path==='/review-change'))
      }
      await f('change-save').onclick?.(trusted)
      a.ok(!state.calls.some(([path])=>path==='/save-change'))
      a.equal(state.writes,0)
    })
  }
}
