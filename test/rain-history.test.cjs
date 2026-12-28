'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const {join} = require('node:path')
const {tmpdir} = require('node:os')
const {spawnSync} = require('node:child_process')
const Rain = require('../demo/rain')
const {provisionRainHistory,openRainHistory} = require('../diagnostics/rain-history.cjs')
const key='1'.repeat(32), otherKey='2'.repeat(32)
const hour=3600000, day=24*hour, dawn=Date.UTC(2027,0,1,6), tick=3*hour
const blocked=reason=>({decision:'blocked',reason})
const now=(at=dawn,elapsed=0)=>({at,tick:tick+elapsed})
const unavailable=/^Error: Rain history unavailable$/
function temporary(t) {
  const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'garden-rain-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  return root
}
function setup(t) {
  const root=temporary(t)
  provisionRainHistory({root,key})
  const dir=join(root,fs.readdirSync(root)[0])
  return {root,dir,head:join(dir,'head'),
    open:(clock=()=>now(),id=key)=>openRainHistory({root,key:id,clock})}
}
// Entirely synthetic native evidence and weather, privately bound on each open.
function fixture({binding},from=dawn) {
  const first=dawn+hour+(from>=dawn+day ? day : 0), until=from+6*hour
  const program={mode:'weekly',zone:'UTC',minutes:10,
    plan:{days:[0,1,2,3,4,5,6],starts:['07:00',null,null,null]}}
  const draft=JSON.stringify({version:1,...program,rain:{enabled:true,minimum:2,chance:60}})
  const approval={enabled:true,binding,draft,from,until,targets:[first]}
  const native={binding,at:from,tick,verified:true,program,next:first,following:first+day,
    status:{synced:true,enabled:true,mode:'idle',seconds:0,rainHold:false},
    window:{from,until,preservesProgram:true,suppressesStarts:true,resumesOffline:true,cancellable:true}}
  const time=Array.from({length:24},(_,i)=>(Math.floor(from/hour)+1+i)*3600)
  const hourly={time,rain:time.map(()=>2),showers:time.map(()=>0),precipitation_probability:time.map(()=>60)}
  const text=Rain.encodeForecast({received:from,payload:{hourly,utc_offset_seconds:0,
    hourly_units:{time:'unixtime',rain:'mm',showers:'mm',precipitation_probability:'%'}}})
  return {draft,approval,native,forecast:{binding,tick,source:'provider',text}}
}

test('a fixed end survives fractional elapsed time and blocks a later overlapping preset',t=>{
  const {open,head}=setup(t)
  const from=dawn+1234, until=dawn+75*60000
  const history=open(()=>now(from)), input=fixture(history,from)
  input.approval.localUntil='2027-01-01T07:15'
  input.approval.until=input.native.window.until=until
  assert.deepEqual(history.reserve(input),
    {decision:'reserved',count:1,from,until,targets:[dawn+hour]})
  assert.match(fs.readFileSync(head,'utf8'),/^\[2,\d+,\d+,\[\d+\]\]\n[a-f0-9]{64}\n$/)
  const overlap=open(()=>now(from+1000))
  assert.deepEqual(overlap.reserve(fixture(overlap,from+1000)),blocked('replay'))
  const later=open(()=>now(dawn+day))
  assert.equal(later.reserve(fixture(later,dawn+day)).decision,'reserved')
  assert.match(fs.readFileSync(head,'utf8'),/^\[1,/)
  assert.doesNotThrow(()=>open())
})

test('history checks endpoint type and range even for correctly signed records',t=>{
  const {head,open}=setup(t)
  const targets=[dawn+hour]
  for(const record of [
    [2,0,0,[]], [2,dawn,dawn+2*hour+1,targets], [2,dawn,dawn+72*hour+60000,targets],
    [2,dawn,dawn+hour,targets], [2,dawn,dawn+6*hour,[]],
    [2,dawn,dawn+6*hour,[dawn+hour+1]],
    [1,dawn,dawn+2*hour,targets], [3,dawn,dawn+6*hour,targets], ['2',dawn,dawn+2*hour,targets]
  ]){
    const body=JSON.stringify(record)
    const tag=require('node:crypto').createHmac('sha256',key).update(body).digest('hex')
    fs.writeFileSync(head,body+'\n'+tag+'\n')
    assert.throws(()=>open(),unavailable)
  }
})

test('a private and explicitly provisioned timer is required, even after loss',t=>{
  const root=temporary(t)
  const open=()=>openRainHistory({root,key,clock:()=>now()})
  assert.throws(open,unavailable)
  for (const value of [undefined,'','../example','00:11:22:33:44:55',key+'0'])
    assert.throws(()=>provisionRainHistory({root,key:value}),unavailable)
  fs.chmodSync(root,0o755)
  assert.throws(()=>provisionRainHistory({root,key}),unavailable)
  fs.chmodSync(root,0o700)
  assert.deepEqual(fs.readdirSync(root),[])
  provisionRainHistory({root,key})
  const dir=join(root,fs.readdirSync(root)[0]), head=join(dir,'head')
  assert.equal(fs.statSync(dir).mode & 0o777,0o700)
  assert.equal(fs.statSync(head).mode & 0o777,0o600)
  assert.throws(()=>provisionRainHistory({root,key}),unavailable)
  const live=open()
  fs.unlinkSync(head)
  assert.deepEqual(live.reserve(fixture(live)),blocked('history'))
  assert.throws(open,unavailable)
  assert.throws(()=>provisionRainHistory({root,key}),unavailable)
})

test('only a policy candidate spends a window and returns the exact immutable reservation',t=>{
  const {root,open,head}=setup(t)
  const history=open(), before=fs.readFileSync(head)
  const input=fixture(history)
  const another=fixture(open())
  assert.deepEqual(history.reserve(another),blocked('consent'))
  input.approval.targets.push(dawn+2*hour)
  assert.deepEqual(history.reserve(input),blocked('targets'))
  input.approval.targets.pop()
  input.native.verified=false
  assert.deepEqual(history.reserve(input),blocked('program'))
  input.native.verified=true
  input.forecast.source='sample'
  assert.deepEqual(history.reserve(input),blocked('forecast'))
  input.forecast.source='provider'
  assert.deepEqual(fs.readFileSync(head),before)
  const result=history.reserve(input)
  input.approval.targets.length=0
  assert.deepEqual(result,{decision:'reserved',from:dawn,until:dawn+6*hour,targets:[dawn+hour],count:1})
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.targets))
  assert.deepEqual(Object.keys(history).sort(),['binding','conflict','reserve'])
  const record=fs.readFileSync(head,'utf8')
  assert.match(record,/^\[1,\d+,\d+,\[\d+\]\]\n[a-f0-9]{64}\n$/)
  assert.ok(!record.includes(key) && !fs.readdirSync(root)[0].includes(key))
})

test('a controller reading older than the forecast on either clock leaves the period unspent',t=>{
  const {open,head}=setup(t)
  const live=open(), before=fs.readFileSync(head)
  for (const [wall,elapsed] of [[1,0],[0,1],[1000,1000]]) {
    const input=fixture(live)
    input.native.at-=wall
    input.native.tick-=elapsed
    assert.deepEqual(live.reserve(input),blocked('stale'))
    assert.deepEqual(fs.readFileSync(head),before)
  }
  // The new reading and the forecast can share both timestamps.
  assert.equal(live.reserve(fixture(live)).decision,'reserved')
})

test('an approval getter cannot substitute the empty history record',t=>{
  const {open,head}=setup(t)
  const live=open(), input=fixture(live), approved=input.approval, before=fs.readFileSync(head)
  let reads=0
  Object.defineProperty(input,'approval',{get:()=>++reads===4 ? {from:0,until:0,targets:[]} : approved})
  assert.deepEqual(live.reserve(input),blocked('changed'))
  assert.equal(reads,0)
  assert.deepEqual(fs.readFileSync(head),before)
  assert.equal(live.reserve(fixture(live)).decision,'reserved')
  const retry=open()
  assert.deepEqual(retry.reserve(fixture(retry)),blocked('replay'))
})

test('a hidden iterator cannot shift the stored target or the returned reservation',t=>{
  const {open,head}=setup(t)
  const live=open(), input=fixture(live), before=fs.readFileSync(head)
  let reads=0
  Object.defineProperty(input.approval.targets,Symbol.iterator,{value:function*(){
    reads++
    yield dawn+2*hour
  }})
  assert.deepEqual(live.reserve(input),blocked('changed'))
  assert.equal(reads,0)
  assert.deepEqual(fs.readFileSync(head),before)
})

test('the caller cannot revoke approval inside a serialization hook',t=>{
  const {open,head}=setup(t)
  const live=open(), input=fixture(live), before=fs.readFileSync(head)
  let calls=0
  input.toJSON=()=>{
    if (++calls===2) input.approval.enabled=false
    return {}
  }
  assert.deepEqual(live.reserve(input),blocked('changed'))
  assert.equal(calls,0)
  assert.deepEqual(fs.readFileSync(head),before)
})

test('proxies, custom prototypes, sparse arrays and late accessors fail closed',t=>{
  const {open,head}=setup(t)
  const before=fs.readFileSync(head)
  let calls=0
  const live=open()
  for (const mutate of [
    input=>input.native=new Proxy(input.native,{ownKeys(){ calls++; return [] }}),
    input=>Object.setPrototypeOf(input.forecast,{}),
    input=>delete input.approval.targets[0],
    input=>Object.defineProperty(input.native.program.plan.starts,0,{get(){ calls++; return '07:00' }})
  ]) {
    const input=fixture(live)
    mutate(input)
    assert.deepEqual(live.reserve(input),blocked('changed'))
  }
  let reads=0
  const checking=open(()=>{
    if (++reads===2) Object.defineProperty(input,'approval',{get(){ calls++; return null }})
    return now()
  })
  const input=fixture(checking)
  assert.deepEqual(checking.reserve(input),blocked('changed'))
  assert.equal(calls,0)
  assert.deepEqual(fs.readFileSync(head),before)
})

test('a restart, another live handle and a changed plan cannot retry an overlapping period',t=>{
  const {root,open}=setup(t)
  const old=open(), live=open()
  assert.equal(live.reserve(fixture(live)).decision,'reserved')
  for (const handle of [live,old,open()]) {
    const input=fixture(handle)
    input.approval.draft=input.draft=input.draft.replace('"minimum":2','"minimum":1')
    assert.deepEqual(handle.reserve(input),blocked('replay'))
  }
  const later=open(()=>now(dawn+60000))
  assert.deepEqual(later.reserve(fixture(later,dawn+60000)),blocked('replay'))
  provisionRainHistory({root,key:otherKey})
  const other=open(undefined,otherKey)
  assert.equal(other.reserve(fixture(other)).decision,'reserved')
  const next=open(()=>now(dawn+day))
  assert.equal(next.reserve(fixture(next,dawn+day)).decision,'reserved')
})

test('damaged, misplaced, linked or rolled-back history never authorizes',t=>{
  const {root,open,dir,head}=setup(t)
  const live=open(), initial=fs.readFileSync(head)
  assert.equal(live.reserve(fixture(live)).decision,'reserved')
  const record=fs.readFileSync(head,'utf8')
  for (const damage of ['',record.slice(0,-1),record.replace(String(dawn),'0'),record+'\n','0'.repeat(4097)]) {
    fs.writeFileSync(head,damage)
    assert.throws(()=>open(),unavailable)
  }
  provisionRainHistory({root,key:otherKey})
  const other=join(root,fs.readdirSync(root).find(name=>join(root,name)!==dir),'head')
  fs.copyFileSync(other,head)
  assert.throws(()=>open(),unavailable)
  fs.unlinkSync(head)
  fs.symlinkSync(other,head)
  assert.throws(()=>open(),unavailable)
  fs.unlinkSync(head)
  fs.linkSync(other,head)
  assert.throws(()=>open(),unavailable)
  fs.unlinkSync(head)
  fs.writeFileSync(head,initial)
  fs.chmodSync(head,0o644)
  assert.throws(()=>open(),unavailable)
  fs.chmodSync(head,0o600)
  assert.deepEqual(live.reserve(fixture(live)),blocked('history'))
  fs.writeFileSync(head,record)
  assert.deepEqual(live.reserve(fixture(live)),blocked('history'))
})

test('a late clock or revocation blocks the result but leaves the reservation spent',t=>{
  for (const reason of ['stale','clock','consent','changed']) {
    const {open}=setup(t)
    let reads=0
    const live=open(()=>{
      if (++reads===3) {
        if (reason==='stale') return now(dawn,1500)
        if (reason==='clock') return now(dawn-1)
        if (reason==='consent') input.approval.enabled=false
        if (reason==='changed') input.native.verified=false
      }
      return now()
    })
    const input=fixture(live)
    assert.deepEqual(live.reserve(input),blocked(reason))
    const retry=open()
    assert.deepEqual(retry.reserve(fixture(retry)),blocked('replay'))
  }
})

test('the original clock projection can reach the first start during storage',t=>{
  const {open}=setup(t)
  const from=dawn+hour-1000
  let reads=0
  // Native and receipt ages stay below one second. Only projecting from
  // the very first observation reaches 07:00 on the last read.
  const live=open(()=>now(from+500,[0,250,500][reads++]))
  assert.deepEqual(live.reserve(fixture(live,from)),blocked('stale'))
  const retry=open(()=>now(from))
  assert.deepEqual(retry.reserve(fixture(retry,from)),blocked('replay'))
})

test('alternating clocks during storage still count toward the original reading age',t=>{
  for(const elapsed of [599,600]){
    const {open}=setup(t)
    const timeline=[now(),now(dawn+900),now(dawn+900,elapsed)]
    const live=open(()=>timeline.shift())
    const result=live.reserve(fixture(live))
    if(elapsed===599) assert.equal(result.decision,'reserved')
    else assert.deepEqual(result,blocked('stale'))
    const again=open()
    assert.deepEqual(again.reserve(fixture(again)),blocked('replay'))
  }
})

test('a second target at the forecast age limit tolerates zero extra drift',t=>{
  for (const drift of [0,1]) {
    const {open}=setup(t)
    let reads=0
    const live=open(()=>now(dawn,++reads===3 ? drift : 0))
    const input=fixture(live)
    input.native.program.plan.starts[1]='08:00'
    input.draft=input.approval.draft=input.draft.replace('"07:00",null','"07:00","08:00"')
    input.approval.targets.push(dawn+2*hour)
    const result=live.reserve(input)
    assert.deepEqual(result,drift ? blocked('stale') :
      {decision:'reserved',from:dawn,until:dawn+6*hour,targets:[dawn+hour,dawn+2*hour],count:2})
    const retry=open()
    assert.deepEqual(retry.reserve(fixture(retry)),blocked('replay'))
  }
})

test('a valid replacement plan during storage cannot inherit the reservation',t=>{
  const {open}=setup(t)
  const live=open(), input=fixture(live)
  const rename=fs.renameSync
  const mock=t.mock.method(fs,'renameSync',(...args)=>{
    rename(...args)
    input.draft=input.approval.draft=input.draft.replace('"minimum":2','"minimum":1')
  })
  try { assert.deepEqual(live.reserve(input),blocked('changed')) }
  finally { mock.mock.restore() }
  const retry=open()
  assert.deepEqual(retry.reserve(fixture(retry)),blocked('replay'))
})

// Exercise the actual filesystem with a separate Node process. A controlled
// exit just before rename models interruption without sending a crash signal.
function peer(root,stop=false) {
  const child=spawnSync(process.execPath,['-e',`
    const fs=require('node:fs')
    const {modulePath,key,clock,input,stop}=JSON.parse(fs.readFileSync(0,'utf8'))
    const {openRainHistory}=require(modulePath)
    const history=openRainHistory({root:process.cwd(),key,clock:()=>clock})
    for (const source of [input.approval,input.forecast,input.native]) source.binding=history.binding
    if (stop) fs.renameSync=()=>process.exit(23)
    process.stdout.write(JSON.stringify(history.reserve(input)))
  `],{cwd:root,encoding:'utf8',timeout:5000,input:JSON.stringify({
    modulePath:require.resolve('../diagnostics/rain-history.cjs'),key,clock:now(),input:fixture({}),stop})})
  assert.ifError(child.error)
  assert.equal(child.signal,null)
  assert.equal(child.stderr,'')
  assert.equal(child.status,stop?23:0)
  if (!stop) return JSON.parse(child.stdout)
}
test('a competing process wins after the initial read and before exclusive creation',t=>{
  const {root,open,dir}=setup(t)
  let reads=0, winner
  const live=open(()=>{
    if (++reads===2) winner=peer(root)
    return now()
  })
  const loser=live.reserve(fixture(live))
  assert.equal(winner?.decision,'reserved')
  assert.deepEqual(loser,blocked('replay'))
  assert.deepEqual(fs.readdirSync(dir),['head'])
  assert.deepEqual(peer(root),blocked('replay'))
})
test('interruption with a staged record prevents even existing handles from retrying',t=>{
  const {root,open,dir}=setup(t)
  const live=open()
  peer(root,true)
  assert.deepEqual(fs.readdirSync(dir).sort(),['head','pending'])
  assert.throws(()=>open(),unavailable)
  assert.deepEqual(live.reserve(fixture(live)),blocked('history'))
  assert.throws(()=>provisionRainHistory({root,key}),unavailable)
})
test('failed durability before or after rename cannot produce an approval or a retry',t=>{
  for (const failAt of [1,2,3]) {
    const {open}=setup(t)
    const live=open(), sync=fs.fsyncSync
    let calls=0
    const mock=t.mock.method(fs,'fsyncSync',fd=>{
      if (++calls===failAt) throw Error('simulated private disk error')
      sync(fd)
    })
    try { assert.deepEqual(live.reserve(fixture(live)),blocked('history')) }
    finally { mock.mock.restore() }
    assert.equal(calls,failAt)
    if (failAt<3) assert.throws(()=>open(),unavailable)
    else {
      const fresh=open()
      assert.deepEqual(fresh.reserve(fixture(fresh)),blocked('replay'))
    }
  }
})
