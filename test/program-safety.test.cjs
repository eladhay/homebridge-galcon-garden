'use strict'

// In-memory countdowns only. No live packet is classified as program activity.
const assert = require('node:assert/strict')
const test = require('node:test')
const {Valve} = require('../valve')

function fixture(t) {
  let now=0, sequence=0, state={mode:'idle',seconds:0}
  const requests=[], changes=[]
  const io={
    ready:true,localCountdown:true,confirmsManualLimit:()=>true,
    async sample() {
      const x=state
      const id=++sequence
      if (x.pause) await x.pause
      if (x.error) throw x.error
      return {at:now,sequence:id,verified:true,active:x.seconds>0,...x}
    },
    async request(op) {
      requests.push(op.action)
      state=op.action==='start'?{mode:'manual',seconds:op.seconds}:{mode:'idle',seconds:0}
    }
  }
  const valve=new Valve(io,60,x=>changes.push(x),()=>now)
  t.after(()=>valve.close())
  function at(time,mode='idle',seconds=0,extra={}) {
    now=time
    state={mode,seconds,...extra}
    return valve
  }
  return {valve,at,io,changes,requests,reads:()=>sequence}
}

async function blocked(x) {
  const before=x.reads()
  for (const value of [1,0,1]) await assert.rejects(x.valve.setActive(value),/busy/)
  assert.equal(x.reads(),before)
  assert.deepEqual(x.requests,[])
}

test('a scheduled run vetoes repeated Start and Stop even on stale idle or manual reports',async t=>{
  const x=fixture(t)
  await x.at(0,'program',180).read()
  for (const [time,mode,seconds] of [[3100,'manual',60],[4500,'idle',0],[6000,'idle',0]]){
    x.at(time,mode,seconds)
    await blocked(x)
    await assert.rejects(x.valve.read(),/unknown/)
    assert.equal(x.valve.snapshot(),null)
    assert.equal(x.changes.at(-1),null)
  }
  assert.equal(x.valve.watcher,undefined)
})

test('lost and duplicate replies cannot remove program protection or move the finish',async t=>{
  const x=fixture(t)
  await x.at(0,'program',30).read()
  for (const [time,left,extra] of [
    [4000,30], [7000,30], [8000,31], [9000,2], [10000,20,{sequence:1}],
    [11000,19,{error:Error('link-transient')}], [28000,30], [30000,30]
  ]) {
    await assert.rejects(x.at(time,'program',left,extra).read(),/unknown/)
    x.at(time)
    await blocked(x)
  }
  // The stale reports did not push the original finish into the future.
  assert.equal((await x.at(31000).read()).mode,'idle')
  const n=x.reads()
  assert.equal((await x.valve.setActive(1)).mode,'manual')
  assert.equal(x.reads(),n+2)
  assert.deepEqual(x.requests,['start'])
})

test('use the latest consistent finish with a five-second total spread and no rolling drift',async t=>{
  const x=fixture(t)
  await x.at(0,'program',60).read()
  assert.equal((await x.at(10000,'program',55).read()).seconds,55)
  await assert.rejects(x.at(20000,'program',46).read(),/unknown/)
  assert.equal((await x.at(30000,'program',30).read()).seconds,30)
  await assert.rejects(x.at(60000).read(),/unknown/)
  await blocked(x)
  assert.equal((await x.at(65000).read()).mode,'idle')
  assert.equal((await x.at(66000,'manual',15).setActive(0)).mode,'idle')
  assert.deepEqual(x.requests,['stop'])
})

for (const [name,first,second] of [
  ['overlapping',4000,8000], ['adjacent',11000,15000]
]) {
  test('a falling '+name+' countdown extends protection without changing the display',async t=>{
    const x=fixture(t)
    await x.at(0,'program',10).read()
    // Both later samples point to a different finish. They may veto a
    // command but cannot supply a display value or trigger another read.
    for (const at of [first,second,19000]) {
      await assert.rejects(x.at(at,'program',70-at/1000).read(),/unknown/)
      assert.equal(x.changes.at(-1),null)
      assert.equal(x.valve.snapshot(),null)
      assert.equal(x.valve.watcher,undefined)
    }
    await assert.rejects(x.at(22000).read(),/unknown/)
    await blocked(x)
    await assert.rejects(x.at(35000,'manual',40).read(),/unknown/)
    await assert.rejects(x.at(69999).read(),/unknown/)
    await blocked(x)
    assert.equal((await x.at(70000).read()).mode,'idle')
    assert.equal((await x.valve.setActive(1)).mode,'manual')
    assert.deepEqual(x.requests,['start'])
  })
}

test('a repeated count can precede a separate falling countdown without extending the veto alone',async t=>{
  const x=fixture(t)
  await x.at(0,'program',10).read()
  for (const t of [4000,11000]) {
    await assert.rejects(x.at(t,'program',10).read(),/unknown/)
    assert.equal(x.valve.programVeto.until,10000)
  }
  // The pair at 11 s and 15 s both point at 21 s. The old duplicate
  // from 4 s would prevent recognising this pair if kept as its anchor.
  await assert.rejects(x.at(15000,'program',6).read(),/unknown/)
  await assert.rejects(x.at(16000).read(),/unknown/)
  await blocked(x)
  await assert.rejects(x.at(20999).read(),/unknown/)
  assert.equal((await x.at(21000).read()).mode,'idle')
  assert.deepEqual(x.requests,[])
})

test('a second countdown keeps the later estimate across errors without following frozen replies',async t=>{
  const x=fixture(t)
  await x.at(0,'program',10).read()
  // The second finish estimates differ by five seconds. Repeating
  // the same count later must not extend the resulting 45-second veto.
  for (const [at,left] of [[11000,29],[20000,25],[26000,25],[44000,25]]) {
    await assert.rejects(x.at(at,'program',left).read(),/unknown/)
  }
  await assert.rejects(x.at(44400,'idle',0,{error:Error('lost')}).read(),/unknown/)
  await assert.rejects(x.at(44999).read(),/unknown/)
  await blocked(x)
  assert.equal((await x.at(45000).read()).mode,'idle')
  assert.deepEqual(x.requests,[])
})

test('an idle refresh begun before expiry cannot clear the guard even if it finishes later',async t=>{
  const x=fixture(t)
  await x.at(0,'program',10).read()
  let release
  const pause=new Promise(resolve=>{release=resolve})
  const read=x.at(9500,'idle',0,{pause}).read()
  await new Promise(resolve=>setImmediate(resolve))
  x.at(10500)
  release()
  await assert.rejects(read,/unknown/)
  await blocked(x)
  await assert.rejects(x.at(11000,'manual',40).read(),/unknown/)
  await assert.rejects(x.at(12000,'idle',0,{verified:false}).read(),/unknown/)
  await assert.rejects(x.at(13000,'idle',0,{at:11000}).read(),/unknown/)
  await blocked(x)
  assert.equal((await x.at(14000).read()).mode,'idle')
  assert.deepEqual(x.requests,[])
})

test('neither a joined Start nor a queued Stop can use the clearing idle read',async t=>{
  const x=fixture(t)
  await x.at(0,'program',12).read()
  let release
  const pause=new Promise(resolve=>{release=resolve})
  const read=x.at(13000,'idle',0,{pause}).read()
  await new Promise(resolve=>setImmediate(resolve))
  const start=assert.rejects(x.valve.setActive(1),/busy/)
  const stop=assert.rejects(x.valve.setActive(0),/busy/)
  release()
  assert.equal((await read).mode,'idle')
  await Promise.all([start,stop])
  assert.equal(x.reads(),2)
  assert.deepEqual(x.requests,[])
  assert.equal((await x.at(13500).setActive(1)).mode,'manual')
  assert.deepEqual(x.requests,['start'])
})

test('taps queued by the idle update cannot join the clearing read before it retires',async t=>{
  const x=fixture(t)
  await x.at(0,'program',10).read()
  let taps
  const changed=x.valve.onChange
  x.valve.onChange=sample=>{
    changed(sample)
    if (sample?.mode!=='idle' || taps) return
    queueMicrotask(()=>{
      // An accidental queued Stop could act on this stale manual reply.
      x.at(11001,'manual',45)
      taps=Promise.allSettled([x.valve.setActive(1),x.valve.setActive(0)])
    })
  }
  assert.equal((await x.at(11000).read()).mode,'idle')
  assert.deepEqual((await taps).map(r=>r.reason?.message),['busy','busy'])
  assert.equal(x.reads(),2)
  assert.deepEqual(x.requests,[])
  assert.equal((await x.at(12000).setActive(1)).mode,'manual')
  assert.deepEqual(x.requests,['start'])
})

test('a Stop queued before the scheduled report cannot act on a stale manual preflight',async t=>{
  const x=fixture(t)
  const first=x.io.sample
  x.io.sample=async()=>{
    const reply=await first()
    x.at(500,'manual',60)
    return reply
  }
  const read=x.at(0,'program',90).read()
  const stop=x.valve.setActive(0)
  assert.equal(x.valve.setActive(0),stop)
  assert.equal((await read).mode,'program')
  await assert.rejects(stop,/busy/)
  assert.equal(x.reads(),1)
  await blocked(x)
})

for (const action of ['start','stop','joined']) {
  test('program evidence survives failed '+action+' preflight and a fresh tap',async t=>{
    const x=fixture(t)
    x.at(0,'program',90)
    const read=action==='joined' && x.valve.read()
    const tap=x.valve.setActive(Number(action!=='stop'))
    await assert.rejects(tap,/busy/)
    if (read) await assert.rejects(read,/busy/)
    assert.equal(x.valve.snapshot(),null)
    x.at(3100)
    await blocked(x)
  })
}

test('a scheduled readback after a sent Start vetoes the Stop waiting for that result',async t=>{
  const x=fixture(t)
  let release, dispatched
  const waiting=new Promise(resolve=>{dispatched=resolve})
  x.io.request=async op=>{
    x.requests.push(op.action)
    x.at(500,'program',30)
    dispatched()
    await new Promise(resolve=>{release=resolve})
  }
  const start=x.valve.setActive(1)
  await waiting
  const stop=x.valve.setActive(0)
  release()
  await Promise.all([assert.rejects(start,/unknown/),assert.rejects(stop,/busy/)])
  assert.deepEqual(x.requests,['start'])
  assert.equal(x.reads(),2)
  await assert.rejects(x.at(5000,'manual',25).setActive(0),/busy/)
  assert.deepEqual(x.requests,['start'])
})
