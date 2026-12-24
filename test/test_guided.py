"""Exercise the local status CLI in a private terminal with fictional peers.

The temporary installation copies the CLI and its shared valve constants.
The radio worker never runs. Both discovery wrappers use synthetic observations.
"""
import json
import math
import os
from pathlib import Path
import pty
import select
import shutil
import subprocess
import sys
import tempfile
import termios
import time
import unittest

HERE = Path(__file__).resolve().parent

# Synthetic output from a second host's --find. The clock starts at
# second 1002 and the bridge spends four seconds on its local access check.
SIGHTING = dict(name='GL7001A--'+'A'*7,address=bytes([202]*6).hex(':').upper(),
                addressType='public',seenAt=1006)

def record(**changes):
    return json.dumps(dict(SIGHTING,**changes),separators=(',',':')).encode()

FAKE = """
Object.defineProperty(process, 'platform', {value:'linux'})
// Advance both clocks together. Selection and cleanup must stay outside
// the elapsed time. Adapter construction must count toward it.
let ms=2000
Date.now=()=>1000000+Math.floor(ms)
Object.defineProperty(globalThis,'performance',{value:{now:()=>ms}})
module.exports.normalize = d => {
  ms+=800
  return {address:d.address,addressType:d.addressType}
}
module.exports.Adapter = class {
  constructor(c){
    if(c.enableControl!==false)throw Error()
    ms+=125
    this.binding={...c,control:false}
  }
  async sample(){
    console.log('SAMPLED')
    ms+=elapsed-125
    if(reply.startsWith('error/'))throw Error(reply.slice(6))
    if(reply==='cleanup')throw Error('pending-connect-lost')
    if(reply==='lost')throw Error('fictional failure')
    const active=reply==='manual'
    return {mode:active?'manual':'idle',active,verified:true,seconds:active?60:0}
  }
  close(){
    ms+=250
    console.log('CLOSED')
    if(reply==='cleanup')throw Error('status-format')
    if(reply==='close-error')throw Error('fictional failure')
  }
}
"""

# Exercise production address validation without a worker. The marker also
# distinguishes a pre-check sighting from one in the new scan window.
SCANNER = """
module.exports.normalize=require('./adapter').normalize
const clock=()=>ms+(require('node:fs').existsSync(__dirname+'/setup/calls')?4000:0)
Date.now=()=>1000000+clock()
performance.now=clock
"""

CHECK = """
from pathlib import Path
import sys
script=Path(__file__)
with script.with_name('calls').open('a') as calls:
    print(script.name,*sys.argv[1:],file=calls)
if script.name!='check_host.py' or not (sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode):
    raise SystemExit(1)
"""

# Exercise the actual adapter's error classification around the profile reply.
# It checks the worker file as usual but the injected launcher only uses pipes.
PIPES = r"""
Object.defineProperty(process, 'platform', {value:'linux'})
Date.now=()=>1000000+Math.floor(performance.now())
const {Adapter,normalize}=require('./adapter')
const {PassThrough}=require('node:stream')
const {EventEmitter}=require('node:events')
const assert=require('node:assert/strict')
function worker(){
  console.log('OPENED')
  const child=new EventEmitter()
  for(const stream of ['stdin','stdout','stderr'])child[stream]=new PassThrough()
  child.kill=()=>{console.log('CLOSED')}
  let first=true
  child.stdin.on('data',chunk=>{
    const request=JSON.parse(chunk)
    if(first)assert.equal(request.control,false)
    else{
      assert.deepEqual(request,{action:'sample'})
      console.log('STATUS REQUEST')
    }
    const ready=first && reply==='after-profile'
    first=false
    queueMicrotask(()=>child.stdout.write(JSON.stringify(ready?{ready:true}:{error:'pending-connect-lost'})+'\n'))
  })
  return child
}
module.exports.normalize=normalize
module.exports.Adapter=class extends Adapter{
  constructor(config){super(config,worker)}
  sample(...args){console.log('SAMPLED');return super.sample(...args)}
}
"""

SEARCH = """
import sys,time
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,TEST_DIR)
from test_discovery import D,Radio,packet,report
from test_bluez_select import b,added,initial
import check_host
direct=Path(__file__).name=='find_timer.py'
def no_radio(*args):
    raise AssertionError('radio access forbidden')
def search(cancelled):
    print('SEARCHED')
    radio=Radio([packet(18,report(mode=2 if STATIC else 1))])
    result=D.find(radio,cancelled)
    assert radio.sent==[4,58,36]
    return result
def bluez(*args):
    print('SEARCHED')
    events=b.Observations(initial())
    events.accept(*added())
    return events.results()
# For expiry tests leave half a second on the parent's 90 s clock.
with patch.object(time,'time',return_value=1091.5 if EXPIRE in ('find','identifier') else 1000), \\
     patch.object(sys,'platform','linux'),patch.object(Path,'glob',return_value=[Path('hci0')]), \\
     patch.object(check_host,'regular_account',return_value=True),patch.object(check_host,'check',return_value=HOST), \\
     patch.object(D,'direct',side_effect=search),patch.object(D,'channel',side_effect=no_radio), \\
     patch.object(b,'discover_bus',side_effect=bluez):
    D.run((D if direct else b).main)
"""

@unittest.skipUnless(os.getuid()==os.geteuid()!=0 and Path('/usr/bin/python3').exists(),
                     'CLI needs a regular Unix account and system Python')
class GuidedTerminal(unittest.TestCase):
    def terminal(self, folder, flag):
        master,slave = pty.openpty()
        self.addCleanup(os.close,master)
        self.addCleanup(os.close,slave)
        cmd = ['node','setup/status.cjs',flag]
        process = subprocess.Popen(cmd,cwd=folder,stdin=slave,stdout=slave,stderr=slave,
                                   env={'PATH':os.environ['PATH'],'HOME':folder,'TERM':'dumb'})
        screen = bytearray()
        def until(prompt, start=0):
            limit = time.monotonic()+10
            while screen.find(prompt,start)<0:
                left = limit-time.monotonic()
                if left<=0 or not select.select([master],[],[],min(left,.1))[0]:
                    if left<=0 or process.poll() is not None:
                        self.fail('missing %r in %r' % (prompt,screen))
                    continue
                screen.extend(os.read(master,4096))
            if flag!='--verify':
                self.assertNotIn(b'seenAt',screen)
        return process,master,slave,screen,until

    def trial(self, direct, cancel=None, *, elapsed=1500, reply='idle', verify=False, hint=None, expire=None, static=False):
        self.assertFalse(static and (not direct or verify))
        confirmed = cancel is None
        finish = confirmed and reply=='idle' and elapsed<38500
        host = dict(singleAdapter=True, powered=True, le=True, regularAccount=True,
                    socketAvailable=True, discoveryListed=direct,
                    result='check-discovery' if direct else 'selection-needed')
        identity = 'GL7001A--' + ('B' if direct else 'D')*7
        address = bytes([193,2,8,3,4,129] if direct else [210]*6).hex(':').upper().encode()
        with tempfile.TemporaryDirectory() as folder:
            setup = Path(folder)/'setup'
            setup.mkdir()
            shutil.copyfile(HERE.parent/'setup'/'status.cjs',setup/'status.cjs')
            shutil.copyfile(HERE.parent/'valve.js',setup.parent/'valve.js')
            params = 'const elapsed='+str(elapsed)+',reply='+json.dumps(reply)+'\n'
            if expire=='status':
                params+='const wait=setTimeout; globalThis.setTimeout=(f,d)=>wait(f,Math.min(500,d))\n'
            pipes = reply in ('before-profile','after-profile')
            if pipes:
                shutil.copyfile(HERE.parent/'transport.js',setup.parent/'adapter.js')
                shutil.copyfile(HERE.parent/'transport.py',setup.parent/'transport.py')
            (setup.parent/'transport.js').write_text(params+(PIPES if pipes else FAKE))
            (setup/'check_host.py').write_text('print('+repr(json.dumps(host))+')')
            script = 'find_timer.py' if direct else 'bluez_select.py'
            (setup/script).write_text('TEST_DIR='+repr(str(HERE))+'\nHOST='+repr(host)+
                                      '\nEXPIRE='+repr(expire)+'\nSTATIC='+repr(static)+'\n'+SEARCH)
            process,master,slave,screen,until = self.terminal(folder,'--verify' if verify else '--link')
            with process:
                try:
                    if verify:
                        until(b'Paste the private result from the discovery helper > ')
                        data = dict(name=identity,address=address.decode(),addressType='public',seenAt=1000)
                        os.write(master,(json.dumps(data)+'\n').encode())
                    else:
                        until(b'to search > ')
                        if expire in ('find','identifier'):
                            if expire=='identifier':
                                os.write(master,b'FIND\n')
                                until(b'own timer > ')
                            answer=identity.encode() if expire=='identifier' else b'FIND'
                            os.write(master,answer[:-1])
                            until(b'Press Return to exit.')
                            self.assertIsNone(process.poll())
                            os.write(master,answer[-1:]+b'\n')
                            until(b'No settings saved.')
                            self.assertEqual(process.wait(timeout=5),1)
                            self.assertFalse(select.select([slave],[],[],0)[0])
                            self.assertEqual(screen.count(b'SEARCHED'),int(expire=='identifier'))
                            self.assertEqual(screen.count(b'Press Return to exit.'),1)
                            for private in (address,b'STATUS ',b'SAMPLED',b'Idle verified',b'{',b'Traceback'):
                                self.assertNotIn(private,screen)
                            return
                        os.write(master,b'FIND\n')
                        until(b'own timer > ')
                        os.write(master,(identity+'\n').encode())
                    until(('STATUS '+identity+' > ').encode())
                    self.assertNotIn(b'SAMPLED',screen)
                    self.assertNotIn(b'Idle check took',screen)
                    if expire=='status':
                        until(b'No settings saved.')
                        self.assertEqual(process.wait(timeout=5),1)
                        self.assertIn(b'Guided setup expired.',screen)
                        self.assertNotIn(b'SAMPLED',screen)
                        self.assertNotIn(address,screen)
                        self.assertNotIn(identity.encode(),screen.split(b'Setup check')[-1])
                        return
                    if verify:
                        screen.clear()  # The terminal echoes the pasted discovery record.
                    else:
                        self.assertNotIn(b'address',screen)
                        self.assertNotIn(address,screen)
                    os.write(master,('STATUS '+identity+'\n').encode() if confirmed else cancel)
                    until(b'"maximumDuration"' if finish else b'No settings saved.')
                    self.assertEqual(process.wait(timeout=5),0 if finish else 1)
                    while select.select([master],[],[],0)[0]:
                        screen.extend(os.read(master,4096))
                finally:
                    if process.poll() is None:
                        process.kill()
            self.assertNotIn(b'Traceback',screen)
            self.assertEqual(screen.count(b'SAMPLED'),int(confirmed))
            self.assertEqual(screen.count(b'CLOSED'),int(confirmed))
            if pipes:
                self.assertEqual(screen.count(b'OPENED'),1)
                self.assertEqual(screen.count(b'STATUS REQUEST'),int(reply=='after-profile'))
                self.assertNotIn(b'pending-connect-lost',screen)
            self.assertEqual(screen.count(b'Idle verified'),int(finish))
            self.assertEqual(screen.count(b'Idle check took'),int(finish))
            self.assertEqual(screen.count(b'8750 ms for a Home display read'),int(finish))
            self.assertEqual(screen.count(b'{'),int(finish))
            self.assertEqual(screen.count(b'Setup check'),int(hint is not None))
            rain_hint = hint == b'could not interpret the status'
            self.assertEqual(screen.count(b'Rain off'),int(rain_hint))
            if rain_hint:
                self.assertIn(b'Next irrigation',screen)
                self.assertIn(b'Keep intentional or unfamiliar pauses',screen)
                self.assertIn(b'Disconnect',screen)
                self.assertNotIn(b'Cancel Rain Off',screen)
            if hint is not None:
                self.assertIn(hint,screen)
                self.assertLess(screen.index(b'CLOSED'),screen.index(b'Setup check'))
                self.assertLess(screen.index(b'Setup check'),screen.index(b'No settings saved.'))
                self.assertNotIn(identity.encode(),screen.split(b'CLOSED')[1])
            if finish:
                before,after = bytes(screen).split(b'Idle verified.')
                self.assertNotIn(address,before)
                measured = math.ceil(elapsed)
                timing = before.splitlines()[-1].decode()
                self.assertTrue(timing.startswith(f'Idle check took {measured} ms (rounded up).'))
                self.assertNotIn(identity,timing)
                self.assertNotIn('address',timing)
                self.assertIn('manual watering off',timing)
                if measured>=8750:
                    self.assertIn('too slow for Home',timing)
                    self.assertIn('bridge closer',timing)
                else:
                    self.assertIn('Home can still time out',timing)
                    self.assertNotIn('too slow',timing)
                self.assertLess(before.index(b'CLOSED'),before.index(b'Idle check took'))
                printed = after.split(b'\n',1)[1].decode().strip()
                self.assertEqual(json.loads(printed),dict(
                    platform='GalconGarden',name='Garden',enabled=True,enableControl=False,
                    address=address.decode(),addressType='random' if static else 'public',
                    duration=60,maximumDuration=300))
                self.assertEqual(screen.count(address),1)
                self.assertNotIn(b'Paste the private result',screen)
                return printed
            else:
                self.assertNotIn(b'address',screen)
                self.assertNotIn(address,screen)
                self.assertNotIn(b'fictional failure',screen)

    def scanner(self, *, host=None, invalid=None, cancel=None, expire=None, reply='idle', kind='public'):
        bridge = dict(singleAdapter=True,powered=True,le=True,regularAccount=True,
                      socketAvailable=True,discoveryListed=False,result='selection-needed')
        bridge.update(host or {})
        ready = host is None
        asked = ready and invalid is None and expire!='paste'
        sampled = asked and cancel is None and expire is None
        finish = sampled and reply=='idle'
        identity = SIGHTING['name'].encode()
        address = SIGHTING['address'].encode()
        with tempfile.TemporaryDirectory() as folder:
            setup = Path(folder)/'setup'
            setup.mkdir()
            shutil.copyfile(HERE.parent/'setup'/'status.cjs',setup/'status.cjs')
            shutil.copyfile(HERE.parent/'valve.js',setup.parent/'valve.js')
            shutil.copyfile(HERE.parent/'transport.js',setup.parent/'adapter.js')
            params = 'const elapsed=1500,reply='+json.dumps(reply)+'\n'
            if expire:
                params+='const wait=setTimeout; globalThis.setTimeout=(f,d)=>wait(f,Math.min(500,d))\n'
            (setup.parent/'transport.js').write_text(params+FAKE+SCANNER)
            (setup/'check_host.py').write_text(CHECK+'print('+repr(json.dumps(bridge))+')')
            for script in ('find_timer.py','bluez_select.py'):
                (setup/script).write_text(CHECK)
            process,master,slave,screen,until = self.terminal(folder,'--from-scanner')
            def hidden(prompt):
                until(prompt)
                until(b' > ',screen.index(prompt))
                self.assertFalse(termios.tcgetattr(slave)[3] & termios.ECHO)
                for private in (address,identity,b'SAMPLED',b'CLOSED',b'{'):
                    self.assertNotIn(private,screen)
            with process:
                try:
                    if ready:
                        until(b'Ready for a fresh scan')
                        hidden(b'Paste the private result')
                        payload = record(addressType=kind)
                        if expire=='paste':
                            os.write(master,payload[:-1])
                            until(b'Press Return to discard')
                            self.assertIsNone(process.poll())
                            os.write(master,payload[-1:]+b'\n')
                        else:
                            os.write(master,payload+b'\n' if invalid is None else invalid)
                    if asked:
                        hidden(b'Type STATUS')
                        if expire!='status':
                            os.write(master,b'STATUS '+identity+b'\n' if cancel is None else cancel)
                    until(b'"maximumDuration"' if finish else b'No settings saved.')
                    self.assertEqual(process.wait(timeout=5),0 if finish else 1)
                    while select.select([master],[],[],0)[0]:
                        screen.extend(os.read(master,4096))
                finally:
                    if process.poll() is None:
                        process.kill()
            self.assertEqual((setup/'calls').read_text().splitlines(),['check_host.py --check-host --json'])
            self.assertTrue(termios.tcgetattr(slave)[3] & termios.ECHO)
            self.assertFalse(select.select([slave],[],[],0)[0])
            for private in (identity,b'B'*7,b'seenAt',b'fictional failure',b'Traceback'):
                self.assertNotIn(private,screen)
            for prompt in (b'Ready for a fresh scan',b'Paste the private result'):
                self.assertEqual(screen.count(prompt),int(ready))
            self.assertEqual(screen.count(b'Type STATUS'),int(asked))
            self.assertEqual(screen.count(b'Scanner window expired'),int(expire is not None))
            for action in (b'SAMPLED',b'CLOSED'):
                self.assertEqual(screen.count(action),int(sampled))
            for output in (b'Idle check took',b'Idle verified.',address,b'{'):
                self.assertEqual(screen.count(output),int(finish))
            if finish:
                before,after = bytes(screen).split(b'Idle verified.')
                self.assertNotIn(address,before)
                self.assertLess(before.index(b'SAMPLED'),before.index(b'CLOSED'))
                self.assertEqual(json.loads(after.split(b'\n',1)[1]),dict(
                    platform='GalconGarden',name='Garden',enabled=True,enableControl=False,
                    address=address.decode(),addressType=kind,duration=60,maximumDuration=300))

    def test_scanner_one_private_confirmation_one_idle_check(self):
        for kind in ('public','random'):
            with self.subTest(kind=kind):
                self.scanner(kind=kind)

    def test_scanner_requires_ordinary_selection_needed_host_before_paste(self):
        for host in (dict(result='check-discovery',discoveryListed=True),dict(result='platform'),
                     dict(discoveryListed=True),dict(regularAccount=1),dict(socketAvailable=False),
                     dict(singleAdapter=False),dict(powered=False),dict(le=False)):
            with self.subTest(host=host):
                self.scanner(host=host)

    def test_scanner_rejects_noncanonical_unstable_or_mistimed_sightings_privately(self):
        for raw in (b'{',record()+b' ',json.dumps(SIGHTING,sort_keys=True,separators=(',',':')).encode(),
                    b'{"seenAt":1006,'+record()[1:],record(extra=True),record(name=SIGHTING['name'][:-1]),
                    record(address=SIGHTING['address'].lower()),record(addressType='unknown'),
                    record(address=bytes(6).hex(':')),
                    record(address=bytes([65]*6).hex(':'),addressType='random'),
                    record(seenAt=1005),record(seenAt=916),record(seenAt=1007),record(seenAt=1006000)):
            with self.subTest(raw=raw):
                self.scanner(invalid=raw+b'\n')

    def test_scanner_cancel_or_mistyped_identity_never_connects(self):
        identity = SIGHTING['name'].encode()
        for key in (b'\x03',b'\x04'):
            with self.subTest(key=key):
                self.scanner(invalid=key)
                self.scanner(cancel=key)
        for answer in (identity,b'STATUS '+identity[:9]+b'B'*7,b'STATUS '+identity[:-1],
                       b'STATUS '+identity+b' '):
            with self.subTest(answer=answer):
                self.scanner(cancel=answer+b'\n')

    def test_scanner_expires_without_accepting_a_late_paste_or_waiting_for_status(self):
        for stage in ('paste','status'):
            with self.subTest(stage=stage):
                self.scanner(expire=stage)

    def test_scanner_never_retries_or_prints_settings_after_failed_verification(self):
        for reply in ('manual','lost','error/status-format','close-error'):
            with self.subTest(reply=reply):
                self.scanner(reply=reply)

    def test_deadline_discards_partial_input_without_giving_it_to_the_shell(self):
        for direct in (True,False):
            for stage in ('find','identifier'):
                with self.subTest(direct=direct,stage=stage):
                    self.trial(direct,expire=stage)

    def test_status_timeout_is_distinct_from_cancellation(self):
        self.trial(True,expire='status')

    def test_discovery_does_not_prove_a_connection(self):
        for direct in (True, False):
            with self.subTest(direct=direct):
                self.trial(direct,reply='error/pending-connect-lost',hint=b'Bluetooth connection failed')

    def test_adapter_distinguishes_errors_before_and_after_profile(self):
        self.trial(True,reply='before-profile',verify=True,hint=b'Bluetooth connection failed')
        self.trial(True,reply='after-profile',verify=True)

    def test_only_known_sample_failures_get_advice(self):
        for hint,reasons in (
            (b'Bluetooth connection failed',('connect-timeout','connect-lost','pending-connect-lost')),
            (b'Bluetooth profile did not match',('service-mismatch','characteristic-mismatch')),
            (b'could not interpret the status',('status-format','unknown-state')),
            (None,('link-transient','att-denied','transport','pending-connect-lost fictional failure',
                   'constructor','__proto__'))):
            for reason in reasons:
                with self.subTest(reason=reason):
                    self.trial(True,reply='error/'+reason,verify=True,hint=hint)
        self.trial(True,reply='cleanup',verify=True)

    def test_direct(self):
        self.trial(True)

    def test_bluez(self):
        self.trial(False,elapsed=9400)

    def test_verify_near_display_deadline(self):
        for elapsed in (8749,8749.1,8750,8751):
            with self.subTest(elapsed=elapsed):
                self.trial(True,elapsed=elapsed,verify=True)

    def test_no_timing_or_config_on_failure(self):
        for reply in ('manual','lost','close-error'):
            with self.subTest(reply=reply):
                self.trial(True,reply=reply,verify=True)
        self.trial(True,elapsed=38500)

    def test_wrong_confirmation(self):
        self.trial(True,b'cancel\n')

    def test_interrupt_at_status(self):
        self.trial(False,b'\x03')

    def test_end_input_at_status(self):
        self.trial(True,b'\x04')

def dashboard_samples():
    # The browser fixture receives the actual multi-line text from two private
    # test terminals. Never open a real bus or inherit a user's terminal.
    if not (__debug__ and sys.flags.isolated and sys.flags.no_site and
            os.getuid()==os.geteuid()!=0 and not sys.stdout.isatty()):
        raise RuntimeError('Use the packed dashboard test as a regular account')
    case = GuidedTerminal()
    try:
        return dict(direct=case.trial(True,static=True), bluez=case.trial(False))
    finally:
        if not case.doCleanups():
            raise RuntimeError('Could not close the test terminals')


if __name__=='__main__':
    if sys.argv[1:]==['--dashboard-samples']:
        print(json.dumps(dashboard_samples()))
    else:
        unittest.main()
