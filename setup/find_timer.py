"""Interactive local Linux discovery for a single advertised GL7001A service.

This program never changes radio settings or connects to a peripheral.
The kernel filters discovery to one service. No file or network output.
Run only on a development host with permission for Linux Bluetooth discovery.
"""
import ctypes
import json
import os
from pathlib import Path
import re
import select
import signal
import socket
import stat
import struct
import sys
import threading
import time

SERVICE = bytes.fromhex('e86801009c4b11e4b5f70002a5d5c51b')[::-1]
NAME = re.compile(rb'GL7001A--[0-9A-F]{7}')
LE = b'\x06'
READ, START, STOP = 4, 58, 36
REQUESTS = {READ: b'', START: LE + b'\x7f\x01\x00' + SERVICE, STOP: LE}

def need(ok, why):
    if not ok:
        raise ValueError(why)

def advertised(fields):
    names, match = [], False
    while fields:
        size = fields[0]
        if not size:
            if any(fields):
                return
            break
        if size >= len(fields):
            return
        tag, value = fields[1], fields[2:1+size]
        if tag == 9:
            names.append(value.rstrip(b'\x00'))
        if tag in (6, 7):
            if not value or len(value)%16:
                return
            match |= any(value[i:i+16] == SERVICE for i in range(0,len(value),16))
        if tag == 0x21 and value[:16] == SERVICE:
            match = True
        fields=fields[size+1:]
    if len(names) == 1 and match and NAME.fullmatch(names[0]):
        return names[0].decode('ascii')

def stable_address(addr,kind):
    if len(addr)!=6 or addr in (bytes(6),b'\xff'*6):
        return False
    # A static random address needs both a set and a clear low-order bit
    # among the 46 bits below the two fixed identification bits.
    return kind=='public' or (kind=='random' and addr[0]&0xc0==0xc0 and addr!=b'\xc0'+bytes(5))

def candidate(body):
    if len(body) < 14 or body[6] not in (1,2):
        return
    flags, size = struct.unpack_from('<IH',body,8)
    if len(body) != 14 + size:
        return
    name = advertised(body[14:])
    if not name:
        return
    addr = body[:6][::-1]
    kind = 'public' if body[6]==1 else 'random'
    return (name, (addr,kind), bool(stable_address(addr,kind) and not (flags & 4)),
            int(time.time()))

def choices(reports):
    names, peers, available = {}, {}, {}
    for name, peer, ready, seen_at in reports:
        names.setdefault(name,set()).add(peer)
        peers.setdefault(peer,set()).add(name)
        if ready:
            available[peer] = seen_at
    need(all(len(group)==1 for groups in (names,peers) for group in groups.values()),'ambiguous')
    return {name:(peer,available[peer]) for name,group in names.items() for peer in group if peer in available}

def channel():
    s = socket.socket(socket.AF_BLUETOOTH,socket.SOCK_RAW,socket.BTPROTO_HCI)
    try:
        bind=ctypes.CDLL(None,use_errno=True).bind
        bind.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_uint]
        bind.restype=ctypes.c_int
        addr=struct.pack('=HHH',socket.AF_BLUETOOTH,0xffff,3)
        if bind(s.fileno(),addr,len(addr)) != 0:
            raise OSError(ctypes.get_errno(),'Bluetooth unavailable')
        return s
    except BaseException:
        s.close()
        raise

class LateEvent(socket.timeout):
    """Keep only information needed to release confirmed discovery ownership."""
    def __init__(self,kind,body):
        super().__init__('discovery timeout')
        self.started=kind==1 and body==struct.pack('<HB',START,0)+LE
        self.ended=kind==19 and body==LE+b'\x00'

def receive(s,end,cancelled=None):
    while True:
        remain=end-time.monotonic()
        if remain<=0:
            raise socket.timeout()
        if cancelled is not None:
            # An unattended scan may otherwise wait the entire 12 seconds
            # for a report after its launcher has gone away.
            need(not cancelled(),'cancelled')
        s.settimeout(remain if cancelled is None else min(.15,remain))
        try:
            packet=s.recv(8192)
        except socket.timeout:
            if cancelled is not None and time.monotonic()<end:
                continue
            raise
        late=time.monotonic()>=end
        if len(packet)>=6:
            kind,index,size=struct.unpack_from('<HHH',packet)
            if index==0 and size==len(packet)-6:
                if late:
                    raise LateEvent(kind,packet[6:])
                return kind,packet[6:]

def request(s,op):
    data=REQUESTS[op]
    payload=struct.pack('<HHH',op,0,len(data))+data
    end=time.monotonic()+4
    s.settimeout(4)
    need(s.send(payload)==len(payload),'discovery')
    while True:
        event,body=receive(s,end)
        if event in (1,2) and len(body)>=3 and struct.unpack_from('<H',body)[0]==op:
            need(event==1 and body[2]==0,'permission-or-busy')
            return body[3:]

def find(s,cancelled=lambda:False,*,poll_cancel=False):
    info=request(s,READ)
    need(len(info)==280,'controller')
    supported,active=struct.unpack_from('<II',info,9)
    need(supported & 512 and active & 513 == 513,'radio-off')
    need(not cancelled(),'cancelled')
    ready=False
    matches=[]
    try:
        result=request(s,START)
        ready=True
        need(result==LE,'controller')
        deadline=time.monotonic()+12
        while not cancelled():
            try:
                event,body=receive(s,deadline,cancelled if poll_cancel else None)
            except LateEvent as event:
                ready=not event.ended
                break
            except socket.timeout:
                break
            if event==19 and body==LE+b'\x00':
                # An early end can hide an identity collision in any setup
                # route. Discovery already stopped, so cleanup must not repeat it.
                ready=False
                raise ValueError('early-stop')
            if event!=18:
                continue
            hit=candidate(body)
            if hit:
                need(len(matches)<256,'too-many')
                matches.append(hit)
    except LateEvent as event:
        # A late START success permits cleanup only, never a new scan window.
        ready=event.started
        raise
    finally:
        if ready:
            need(request(s,STOP)==LE,'end-discovery')
    need(not cancelled(),'cancelled')
    return choices(matches)

def proposed(options,name):
    need(name in options,'not-identified')
    (addr,addr_type),seen_at=options[name]
    need(0<=int(time.time())-seen_at<90,'selection-expired')
    return {'name':name,'address':addr.hex(':').upper(),'addressType':addr_type,'seenAt':seen_at}

def direct(cancelled,*,poll_cancel=False):
    with channel() as s:
        return find(s,cancelled,poll_cancel=poll_cancel)

def private_stream(pipe):
    need(pipe.family==socket.AF_UNIX and pipe.type==socket.SOCK_STREAM
         and not pipe.getsockname() and not pipe.getpeername(),'usage')

def to_status():
    if sys.argv[1:]==['--find']:
        return False
    need(sys.argv[1:]==['--find','--to-status'],'usage')
    # Only the guided helper uses descriptor 3. Check the local socket pair
    # before discovery so a missing pipe cannot turn into a printed result.
    with socket.socket(fileno=3) as pipe:
        private_stream(pipe)
        pipe.detach()
    return True

def input_name(cancelled):
    # Node can finish and close its stdin writer before this process
    # starts. Only the separate, still-open reply socket has a live peer.
    mode=os.fstat(0).st_mode
    if stat.S_ISSOCK(mode):
        with socket.socket(fileno=os.dup(0)) as stream:
            need(stream.family==socket.AF_UNIX and stream.type==socket.SOCK_STREAM
                 and not stream.getsockname(),'usage')
    else:
        need(stat.S_ISFIFO(mode),'usage')
    limit=len(b'GL7001A--0000000\n')
    end=time.monotonic()+3
    raw=b''
    while True:
        remaining=end-time.monotonic()
        need(remaining>0 and not cancelled() and len(raw)<=limit,'usage')
        if not select.select([0],[],[],min(.1,remaining))[0]:
            continue
        part=os.read(0,limit+1-len(raw))
        if not part:
            break
        raw+=part
    need(time.monotonic()<end and len(raw)==limit and raw.endswith(b'\n') and
         NAME.fullmatch(raw[:-1]),'usage')
    return raw[:-1].decode('ascii')

def match_status(search,*,bluez=False):
    """One explicit UI X search. Only a fresh exact match leaves descriptor 3."""
    need(sys.platform=='linux' and sys.flags.isolated and sys.flags.dont_write_bytecode
         and not sys.flags.optimize and bool(sys.flags.no_site) is not bluez,'host')
    stamp=os.environ.get('GARDEN_SETUP_END_MS','')
    need(re.fullmatch(r'[0-9]{1,16}',stamp),'usage')
    start,wall=time.monotonic(),time.time()
    cutoff=int(stamp)/1000
    end=start+min(90,cutoff-wall)
    need(end>start,'selection-expired')
    sys.path.insert(0,str(Path(__file__).resolve().parent))
    import check_host
    with socket.socket(fileno=3) as pipe:
        private_stream(pipe)
        poll=select.poll()
        poll.register(pipe,select.POLLOUT)
        stopped=False
        def cancel(*_):
            nonlocal stopped
            stopped=True
        def cancelled():
            now,at=time.monotonic(),time.time()
            return (stopped or not start<=now<end or not wall<=at<cutoff or
                    abs((now-start)-(at-wall))>1 or poll.poll(0)!=[(3,select.POLLOUT)])
        previous={}
        try:
            for sig in (signal.SIGINT,signal.SIGTERM,signal.SIGHUP):
                previous[sig]=signal.signal(sig,cancel)
            name=input_name(cancelled)
            identity=check_host._editor_identity()
            need(identity is not None and check_host.regular_account() and not cancelled(),'host')
            info=check_host.check()
            need(info['result']==('selection-needed' if bluez else 'check-discovery') and
                 info['discoveryListed'] is (not bluez) and all(info[k] is True for k in
                 ('regularAccount','singleAdapter','powered','le','socketAvailable')),'check-host')
            need(check_host._editor_identity()==identity and not cancelled(),'cancelled')
            began=int(time.time())
            try:
                options=search(cancelled)
            except ValueError as error:
                if error.args!=('ambiguous',):
                    raise
                options={}
            need(check_host._editor_identity()==identity and not cancelled(),'cancelled')
            if name not in options or options[name][1]<began:
                return 3
            record=proposed(options,name)
            payload=json.dumps(record,separators=(',',':')).encode('ascii')
            left=min(1,end-time.monotonic(),cutoff-time.time())
            need(len(payload)<=240 and left>0 and not cancelled(),'cancelled')
            pipe.settimeout(left)
            pipe.sendall(payload)
            return 0
        finally:
            for sig,handler in previous.items():
                signal.signal(sig,handler)

def prompt_until(prompt,seconds,end):
    # Keep the terminal until the line is consumed. Returning to a shell
    # on timeout could leave a half-typed answer in its input queue.
    start=time.monotonic()
    limit=min(end,start+seconds)
    need(start<limit,'selection-expired')
    expired=False
    def notify():
        nonlocal expired
        expired=True
        try:
            os.write(1,b'\nTime expired. This answer will be discarded. Press Return to exit.\n')
        except OSError:
            pass
    alarm=threading.Timer(limit-start,notify)
    alarm.daemon=True
    alarm.start()
    try:
        answer=input(prompt)
    finally:
        alarm.cancel()
        alarm.join()
    # The notification can run late. Never use its absence as consent.
    need(not expired and time.monotonic()<limit,'selection-expired')
    return answer

def select_timer(search,source,forward=False):
    if forward:
        print('Only use this on your own Linux bridge with its Bluetooth adapter already powered.')
    else:
        print('Use your own Linux bridge or a trusted Linux scanner nearby with Bluetooth already powered.')
    print('The 12-second search filters for Galcon timers. It cannot pair or operate a valve.')
    end=float('inf')
    if forward:
        # Project the parent's cutoff once, including its host check. The
        # parent enforces its independent monotonic clock before connecting.
        stamp=os.environ.get('GARDEN_SETUP_END_MS','')
        need(re.fullmatch(r'[0-9]{1,16}',stamp),'usage')
        end=time.monotonic()+min(90,int(stamp)/1000-time.time())
        answer=prompt_until('Type FIND within 30 seconds to search > ',30,end)
    else:
        print('On a second computer, wait for --from-scanner on your bridge to request a fresh scan before typing FIND.')
        answer=input('Type FIND to search > ')
    need(answer=='FIND','cancelled')
    stop=[]
    def cancel(*args):
        if not stop:stop.append(True)
    def cancelled():
        return bool(stop) or time.monotonic()>=end
    previous={sig:signal.signal(sig,cancel) for sig in (signal.SIGINT,signal.SIGTERM,signal.SIGHUP)}
    try:
        need(time.monotonic()<end,'selection-expired')
        options=search(cancelled)
    except ValueError as error:
        if str(error)=='cancelled' and not stop:
            need(time.monotonic()<end,'selection-expired')
        raise
    finally:
        for sig,handler in previous.items():
            signal.signal(sig,handler)
    need(not stop,'cancelled')
    need(time.monotonic()<end,'selection-expired')
    need(options,'no-timer')
    print('Compatible identifiers nearby. Confirm yours independently.')
    for name in sorted(options):
        print(name)
    prompt='Within 60 seconds, type the complete identifier for your own timer > '
    response=prompt_until(prompt,60,end).strip()
    result=proposed(options,response)
    line=json.dumps(result,separators=(',',':'))
    if forward:
        need(time.monotonic()<end,'selection-expired')
        with socket.socket(fileno=3) as pipe:
            pipe.sendall(line.encode('ascii'))
        return
    print('Keep this result private. Paste the line unchanged on your bridge.')
    print('Complete the status check within 90 seconds of the '+source+'. The bridge window may close sooner.')
    print(line)

def main():
    if sys.argv[1:]==['--match-status']:
        return match_status(lambda stop:direct(stop,poll_cancel=True))
    if sys.argv[1:] in ([],['--help']):
        print('Linux discovery preview. Read the developer guide before using --find. No discovery started.')
        return
    need(sys.flags.isolated and sys.flags.no_site,'usage')
    forward=to_status()
    need(sys.stdin.isatty() and sys.stdout.isatty(),'private-terminal')
    need(sys.platform=='linux' and os.getuid()==os.geteuid()!=0,'host')
    sys.path.insert(0,str(Path(__file__).resolve().parent))
    import check_host
    need(check_host.regular_account(),'host')
    result=check_host.check()['result']
    need(result!='selection-needed','selection-needed')
    need(result=='check-discovery','check-host')
    adapters=[p.name for p in Path('/sys/class/bluetooth').glob('hci[0-9]*') if p.name[3:].isdigit()]
    need(adapters==['hci0'],'single-adapter')
    select_timer(direct,'last connectable sighting',forward)

def run(entry):
    if '--match-status' in sys.argv[1:]:
        # Never send a prompt, private identifier or exception text to UI X.
        try:
            need(sys.argv[1:]==['--match-status'],'usage')
            code=entry()
            need(type(code) is int and code in (0,3),'usage')
        except (Exception,KeyboardInterrupt):
            code=1
        raise SystemExit(code)
    try:
        entry()
    except (KeyboardInterrupt,EOFError):
        raise SystemExit('Cancelled.')
    except (OSError,ValueError,AttributeError) as e:
        hints={'ambiguous':'Conflicting names or identities. Isolate the intended device.',
            'early-stop':'The search ended before 12 seconds. No timer was selected.',
            'no-timer':'No complete match. Check distance and other apps.',
            'single-adapter':'This preview needs one Bluetooth adapter at hci0.',
            'selection-needed':'Direct discovery is unavailable. See Optional BlueZ discovery or a second Linux scanner in docs/INSTALL.md. No search started.',
            'permission-or-busy':'Discovery unavailable. Check local permissions or another Bluetooth client.',
            'radio-off':'Bluetooth LE must already be powered.',
            'host':'Use a regular Linux account without elevated privileges.',
            'bluez':'BlueZ discovery unavailable. Check the setup guide. No connection attempted.',
            'check-host':'Stop setup and check the local access result before choosing a discovery method.',
            'usage':'See the developer guide before starting a local check.',
            'not-identified':'Identifier was not in the fresh results.',
            'selection-expired':'Selection expired. Start again with a fresh search.',
            'cancelled':'Cancelled.'}
        raise SystemExit(hints.get(str(e),'Discovery unavailable. No valve connection attempted.'))

if __name__=='__main__':
    run(main)
