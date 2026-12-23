'use strict'

// Weekly and Cyclic comparisons through the editor scripts, UI X child and Python reader.
// The DOM, UI clock, UI X parent, Linux account and Bluetooth peer are fixtures.
const a=require('node:assert/strict')
const fs=require('node:fs')
const {fork,spawn,execFileSync}=require('node:child_process')
const {once}=require('node:events')
const {finished}=require('node:stream/promises')
const {join}=require('node:path')
const root=join(__dirname,'..')
const server=join(root,'homebridge-ui/server.js')
const weekly=[
  ['reference',4,15,'Matches the reference'],
  ['preview',4,14,'Matches the preview'],
  ['row',3,14,'Matches neither plan'],
  ['late-busy'],
  ['residue'],
  ['changing']
]

// The same day interval can come from different first-day records. Interleave
// refusals with valid replies to catch results left on screen after a failure.
const cyclic=[
  ['original',3,'reference'],
  ['late-busy'],
  ['mixed'],
  ['updated',4,'preview'],
  ['zero',3,'reference'],
  ['reverse']
]
const refreshed=name=>name==='preview'||name==='updated'||name==='reverse'

// A rejected operation must also prove what the peer received. Check attempts
// outside main(), which normally converts all exceptions to silent refusals.
const fixture=`
import pathlib, shutil, sys, tempfile, types
from contextlib import contextmanager
root, kind, flag = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3]
sys.path.insert(0, str(root / 'test'))
def offline(event, args):
    if event == 'socket.__new__':
        raise AssertionError('real socket')
sys.addaudithook(offline)
from test_weekly_import import RequestDevice, READS, SESSION, week, weekly
import editor_weekly
if flag.startswith('--cycle-days'):
    # Invented records for the read-only comparison. No writer is part of this test.
    before = week(mask=0,offset=9,hour=6,minute=0,duration=15)
    before = before[:11] + bytes([1,3,0,6]) + before[15:]
    after = before[:12] + bytes([4]) + before[13:]
    zero = before[:11] + bytes(1) + before[12:]
    first, second = {
        'late-busy': (before, before), 'original': (before, before), 'updated': (after, after), 'zero': (zero, zero),
        'mixed': (zero, before), 'reverse': (before, zero)
    }[kind]
else:
    first = week(offset=7 if kind == 'row' else 9, duration=15 if kind == 'reference' else 14)
    if kind == 'residue':
        first = first[:11] + bytes([1]) + first[12:]
    second = week(duration=15) if kind == 'changing' else first
assert len(first) == len(second) == 20
attempts, connections = [], []
class Recorder(RequestDevice):
    def send(self, packet):
        attempts.append(packet)
        return super().send(packet)
late = bytes((89, 1, 0, 0, 9, 64, 0)) if kind == 'late-busy' else None
device = Recorder(first=first, second=second, final_status=late)
@contextmanager
def channel(*args):
    assert args == (31, 5, 0)
    try:
        yield device
    finally:
        connections.append('closed')
def connect(link, peer, *, guard):
    assert link is device
    guard()
    connections.append(peer)
weekly.socket = types.SimpleNamespace(AF_BLUETOOTH=31, SOCK_SEQPACKET=5, socket=channel)
weekly.connect_once = connect
editor_weekly.ordinary_account = lambda: True
editor_weekly.sys = types.SimpleNamespace(platform='linux', version_info=sys.version_info,
                                         flags=sys.flags, stdin=sys.stdin, stdout=sys.stdout)
# The reader locks these two source files during I/O. Keep the real locking
# checks but avoid competing with other tests running in the same checkout.
with tempfile.TemporaryDirectory() as markers:
    for module in (weekly, weekly.transport):
        module.__file__ = shutil.copy(module.__file__, markers)
    code = editor_weekly.main([flag])
assert connections == [bytes([5,4,3,2,1,194,2]), 'closed']
assert attempts == device.sent
count = 2 if kind == 'residue' else 3 if first != second else 4
assert device.values == ([SESSION] if flag.endswith('-status') else []) + READS[:count]
assert len(device.queue) == int(kind == 'residue')
assert code == int(kind in ('residue','changing','mixed','reverse','late-busy')), ('reader exit', kind, code)
raise SystemExit(code)
`

if(process.send && process.argv[1]===server){
  // Preload only in our UI server. The fixture sequence is test-owned and
  // never appears in browser requests, the helper's stdin or saved settings.
  const handler=require('../homebridge-ui/weekly')
  const {reader}=handler
  let index=0
  handler.reader=file=>reader(file,{allowed:()=>true,start(command,args,options){
    const cycle=process.env.GARDEN_PAIR==='cyclic'
    const [name,expected]=(cycle?cyclic:weekly)[index++]
    const flag=cycle?(refreshed(name)?'--cycle-days-status':'--cycle-days'):
      (refreshed(name)?'--weekly-status':'--estimate')
    a.equal(command,'/usr/bin/python3')
    a.deepEqual(args,['-ISB',join(root,'setup/editor_weekly.py'),flag])
    const child=spawn(process.env.PYTHON,['-ISB','-c',fixture,root,name,flag],options)
    let errors='',output=''
    child.stderr.on('data',bytes=>{errors+=bytes})
    child.stdout.on('data',bytes=>{output+=bytes})
    child.once('close',(code,signal)=>{
      a.equal(errors,'')
      a.deepEqual([code,signal],[expected?0:1,null])
      if(!expected)a.equal(output,'')
      // The server also maps pre-launch errors to "unavailable". Require
      // independent proof that even the negative cases finished this helper.
      process.stdout.write('Fixture checked: '+name+'\n')
    })
    return child
  }})
}else{
  const {test}=require('node:test')
  const {open}=require('./weekly-editor-fixture.cjs')
  async function withReader(t,mode,run){
    const dir=fs.mkdtempSync(join(require('node:os').tmpdir(),'garden-pair-'))
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
    const file=join(dir,'config.json')
    const peer={address:'C2:01:02:03:04:05',addressType:'random'}
    const plan=mode==='cyclic'?{first:'2027-01-02',at:'06:00',every:3,unit:'days'}:
      {days:[1,3,5],starts:[null,null,null,'06:37']}
    const programDraft=JSON.stringify({version:1,mode,zone:'UTC',minutes:15,plan,rain:{enabled:false,chance:60,minimum:2}})
    const blocks=[{platform:'GalconGarden',name:'Garden',enabled:true,enableControl:false,...peer,programDraft}]
    const settings=JSON.stringify({platforms:blocks})
    fs.writeFileSync(file,settings,{mode:0o600})
    const python=execFileSync(process.env.PYTHON||'python3',['-ISB','-c','import sys; print(sys.executable)'],{encoding:'utf8'}).trim()
    const child=fork(server,[],{cwd:dir,silent:true,execArgv:['--require',__filename],
      env:{GARDEN_PAIR:mode,HOME:dir,TMPDIR:dir,PATH:process.env.PATH,PYTHON:python,HOMEBRIDGE_CONFIG_PATH:file}})
    let log='',errors=''
    child.stdout.on('data',bytes=>{log+=bytes})
    child.stderr.on('data',bytes=>{errors+=bytes})
    const exit=once(child,'exit')
    const streams=Promise.all([finished(child.stdout),finished(child.stderr)])
    const next=()=>Promise.race([
      once(child,'message',{signal:AbortSignal.timeout(10000)}).then(([message])=>message),
      exit.then(status=>{throw Error('Unexpected UI exit '+status+' '+errors)})
    ])
    try{
      a.deepEqual(await next(),{action:'ready',payload:{server:true}})
      const {$,panel,state}=await open({blocks})
      const invoke=async(name,button)=>{
        const refresh=refreshed(name)
        const kind=(mode==='cyclic'?'cycle-days':'weekly')+(refresh?'-status':'')
        let reply
        state.answer=async()=>{
          const [path,body]=state.calls.at(-1)
          const response=next()
          child.send({action:'request',path,body,requestId:name})
          reply=await response
          return reply.payload.data
        }
        await $(button).onclick()
        a.deepEqual(state.calls.splice(0),[['/'+kind,refresh?{...peer,confirm:kind}:peer]])
        const data=reply.payload.data
        a.deepEqual(reply,{action:'response',payload:{requestId:name,success:true,data}})
        return data
      }
      await run({$,panel,state,invoke})
      a.equal(fs.readFileSync(file,'utf8'),settings)
    }finally{
      if(child.connected)child.disconnect()
      // The vendored UI X server terminates itself on parent disconnect.
      const status=await exit
      await streams
      a.deepEqual(status,[null,'SIGTERM'],errors)
      a.equal(errors,'')
    }
    const samples=mode==='cyclic'?cyclic:weekly
    const route=mode==='cyclic'?'/cycle-days':'/weekly'
    const expected=samples.map(([name])=>
      'Incoming Request: '+route+(refreshed(name)?'-status':'')+'\nFixture checked: '+name+'\n')
    a.equal(log,expected.join(''))
  }

  test('a reviewed Weekly change compares the exact timer estimate, preserving rows and rejecting unknown or mixed samples',t=>
    withReader(t,'weekly',async({$,panel,state,invoke})=>{
      $('pinWeek').onclick()
      $('planMinutes').value='14'
      $('planMinutes').oninput()
      $('prepareWeek').onclick()
      const line=$('weekLine').value,initial=panel.encode()
      a.match(line,/From Mon Wed Fri 06:37 15 min .*To Mon Wed Fri 06:37 14 min$/)
      a.deepEqual(state.calls,[])
      for(const [name,row,minutes,match] of weekly){
        const refresh=refreshed(name)
        if(refresh)$('refreshWeeklyOption').open=true
        const reply=await invoke(name,refresh?'refreshWeekly':'readWeekly')
        const {reviewId}=reply
        if(match)a.match(reviewId,/^[0-9a-f]{32}$/)
        const data=match?{state:'estimate',reviewId,line:'Garden Weekly estimate | Mon Wed Fri | Start '+row+' | 06:37 | '+minutes+' min'}:
          {state:'unavailable'}
        a.deepEqual(reply,data)
        a.equal($('estimateReview').hidden,!match)
        a.equal($('weeklyMatch').hidden,!match,name)
        if(match){
          a.equal($('estimateWhen').textContent,'Start '+row+' at 06:37 · UTC')
          a.equal($('estimateDays').textContent,'Mon, Wed, Fri · '+minutes+' min per start')
          a.ok($('weeklyMatch').textContent.startsWith(match+' · Timer estimate'),name)
        }else{
          a.match($('estimateMessage').textContent,/No Weekly estimate/)
          for(const id of ['weeklyMatch','estimateWhen','estimateDays'])a.equal($(id).textContent,'')
        }
        a.equal($('weekLine').value,line)
        a.equal(panel.encode(),initial)
        a.equal($('useEstimate').disabled,true)
        a.equal(state.canSave,false)
        a.equal(state.writes,0)
      }
    }))

  test('Cyclic reads compare practice intervals and clear mismatched samples without importing a first day',t=>
    withReader(t,'cyclic',async({$,panel,state,invoke})=>{
      $('pinCycle').onclick()
      $('interval').value='4'
      $('interval').oninput()
      $('prepareCycle').onclick()
      a.equal($('cycleProposal').hidden,false)
      const initial=panel.encode()
      a.deepEqual(JSON.parse(initial).plan,{first:'2027-01-02',at:'06:00',every:4,unit:'days'})
      for(const [name,days,match] of cyclic){
        $('confirmCycleDays').checked=true
        $('confirmCycleDays').oninput()
        if(refreshed(name))$('refreshCycleDaysOption').open=true
        const reply=await invoke(name,refreshed(name)?'refreshCycleDays':'readCycleDays')
        a.deepEqual(reply,days?{state:'interval',days,at:'06:00',minutes:15,delay:name==='zero'?0:1}:{state:'unavailable'},name)
        a.equal($('cycleMatch').hidden,!days,name)
        a.equal($('cycleReadResult').hidden,!days,name)
        if(days){
          a.equal($('cycleMatch').textContent,'Timer estimate · The day count matches the '+match+' interval.')
          a.match($('cycleReadTable').innerHTML,/Start at[\s\S]*06:00[\s\S]*Duration[\s\S]*00:15/)
          a.equal($('cycleReadTitle').textContent,days===4?'All four settings match':
            name==='zero'?'Check Repeat every, Start in':'Check Repeat every')
        }else{
          a.match($('cycleReadMessage').textContent,/No supported day interval/)
          for(const id of ['cycleMatch','cycleReadTitle','cycleReadValue','cycleReadTable'])a.equal($(id).textContent,'')
        }
        // Both inconsistent pairs follow a known difference. A failed read
        // must clear the estimate without turning that warning into agreement.
        a.equal($('programDifference').hidden,days===4,name)
        a.equal($('confirmCycleDays').checked,false)
        a.equal(panel.encode(),initial)
        a.equal(state.canSave,false)
        a.equal(state.writes,0)
      }
    }))
}
