"""GL7001A single BLE connection. Only a matching, provisioned peer is eligible."""
import ctypes, errno, json, os, select, socket, struct, sys, time
SERVICE=bytes.fromhex('e86801009c4b11e4b5f70002a5d5c51b')[::-1]
r={}
def check(ok,reason):
    if not ok:raise ValueError(reason)

def note(_):
    pass

# Screenshot profile, properties R=2 WWR=4 W=8 N=16.
PROFILE={0x100:{0x101:14,0x102:18,0x103:14},0x200:{0x201:12,0x202:18,0x203:12},
         0x300:{0x301:12,0x302:18},0x400:{0x401:14,0x402:18}}
def uid(n):
    return SERVICE[:12]+struct.pack('<H',n)+SERVICE[14:]

def addr(peer):
    check(len(peer)==7 and peer[6] in (1,2),'address')
    return struct.pack('<HH6sHBx',socket.AF_BLUETOOTH,0,peer[:6],4,peer[6])

class ConnectLost(OSError):
    """A connection attempt ended before the first profile request."""

class PendingConnectLost(OSError):
    """An error returned by SO_ERROR after connect reported EINPROGRESS."""

def wait_for_connect(link,deadline,guard):
    # A program reader must notice a new worker even if the socket never
    # becomes writable. A worker with a marker uses one uninterrupted wait.
    while True:
        remaining=deadline-time.monotonic()
        check(remaining>0,'connect-timeout')
        wait=remaining if guard is None else min(.1,remaining)
        writable=select.select([],[link],[],wait)[1]
        if guard is not None:
            guard()
            check(time.monotonic()<deadline,'connect-timeout')
        if writable:return
        check(wait<remaining,'connect-timeout')

def connect_once(link,peer,*,guard=None):
    lib=ctypes.CDLL(None,use_errno=True)
    link.setblocking(False)
    for kind,sockaddr in [('bind',addr(bytes(6)+b'\x01')),('connect',addr(peer))]:
        fn=getattr(lib,kind)
        fn.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_uint]
        fn.restype=ctypes.c_int
        if kind=='connect':
            deadline=time.monotonic()+13
            if guard is not None:
                guard()
                check(time.monotonic()<deadline,'connect-timeout')
            r['attempts']=1
        if fn(link.fileno(),sockaddr,len(sockaddr))!=0:
            err=ctypes.get_errno()
            if kind=='connect' and err==errno.EINPROGRESS:
                wait_for_connect(link,deadline,guard)
                err=link.getsockopt(socket.SOL_SOCKET,socket.SO_ERROR)
                # Distinguish a failed pending connection from bind, a
                # synchronous failure or an exception inspecting the socket.
                # No ATT request has been made. Never retry in the worker.
                if err in (errno.ENOSYS,errno.EIO):
                    check(time.monotonic()<deadline,'connect-timeout')
                    raise PendingConnectLost(err,kind)
            if err:
                if kind=='connect' and err in (errno.ENOTCONN,errno.EHOSTDOWN,errno.EHOSTUNREACH,errno.ETIMEDOUT):
                    raise ConnectLost(err,kind)
                raise OSError(err,kind)
        if kind=='connect':check(time.monotonic()<deadline,'connect-timeout')
    r.update(link=True,step='services')
    note('connected')

def arm(link,seconds,deadline):
    # A socket may become ready on time but return to Python too late.
    # Respect both the individual I/O limit and the caller's whole budget.
    now=time.monotonic()
    until=min(now+seconds,deadline)
    check(now<until,'transaction-timeout')
    set_deadline=getattr(link,'set_deadline',None)
    if set_deadline is None:link.settimeout(min(seconds,until-now))
    else:set_deadline(until)
    timely(until)
    return until

def timely(deadline):
    now=time.monotonic()
    check(now<deadline,'transaction-timeout')
    return now

def att(link,req,deadline,*,timestamp=False):
    # No write, subscribe, prepare, execute, login or pairing operation.
    check((len(req)==7 and (req[0],req[-2:]) in ((16,b'\x00\x28'),(8,b'\x03\x28')))
          or (len(req)==3 and req[0]==10),'read-only')
    until=arm(link,5,deadline)
    check(link.send(req)==len(req),'request')
    timely(until)
    until=arm(link,5,deadline)
    reply=link.recv(64)
    received=timely(until)
    check(0<len(reply)<=23,'response-size')
    if reply[0]==1:
        check(len(reply)==5 and reply[1]==req[0],'att-error-format')
        if reply[4]==10 and req[0]!=10:
            # ATT 3.4.4.1 and 3.4.4.9 tie the end of this range to its start.
            check(reply[2:4]==req[1:3],'att-error-format')
            return None
        r['att_error']=reply[4]
        raise ValueError('att-denied')
    check(reply[0]==req[0]+1,'unexpected-opcode')
    return (reply[1:],received) if timestamp else reply[1:]

def entries(link,start,end,primary,deadline):
    op,kind,width=(16,0x2800,(6,20)) if primary else (8,0x2803,(7,21))
    for _ in range(32):
        if start>end:return
        response=att(link,struct.pack('<BHHH',op,start,end,kind),deadline)
        if response is None:return
        check(response and response[0] in width and len(response)>1 and (len(response)-1)%response[0]==0,'table-size')
        for i in range(1,len(response),response[0]):
            row=response[i:i+response[0]]
            handle=int.from_bytes(row[:2],'little')
            item=int.from_bytes(row[2:4] if primary else row[3:5],'little')
            check(start<=handle<=item<=end and (primary or item==handle+1),'table-order')
            yield handle,item,row[4:] if primary else row[5:],None if primary else row[2]
            start=(item if primary else handle)+1
    raise ValueError('discovery-cap')

def identify(link):
    return profile_handles(link)[1:]

def profile_handles(link):
    """Return declared program, status, manual and session handles after full discovery."""
    deadline=time.monotonic()+17
    services={}
    vendor={uid(short):short for short in PROFILE}
    # A Read By Type request can span unused handles between consecutive
    # vendor primaries. A standard primary always starts a new search.
    spans=[]
    previous_vendor=False
    for a,b,key,_ in entries(link,1,65535,True,deadline):
        if key not in vendor:
            check(len(key)==2 and key in (b'\x00\x18',b'\x01\x18'),'other-profile')
            previous_vendor=False
            continue
        check(key not in services,'duplicate-service')
        check(b>=a+2,'incomplete-profile')
        services[key]=(a,b)
        if previous_vendor:
            spans[-1]=(spans[-1][0],b)
        else:
            spans.append((a+1,b))
        previous_vendor=True
    r['matches']=len(services)
    check(services.keys()==vendor.keys(),'service-mismatch')
    r.update(chars=0,step='characteristics')
    # Only the original service can own the declaration and its value.
    # No handle in a gap, including one with a familiar UUID, qualifies.
    expected={}
    for key,(a,b) in services.items():
        for number,flags in PROFILE[vendor[key]].items():
            expected[uid(number)]=(a,b,flags)
    seen={}
    for lo,hi in spans:
        last=lo-1
        for h,v,u,flags in entries(link,lo,hi,False,deadline):
            check(h>last and u not in seen and u in expected,'characteristic-mismatch')
            a,b,wanted=expected[u]
            check(a<h<v<=b and flags==wanted,'characteristic-mismatch')
            seen[u]=v
            last=v
            r['chars']+=1
    check(seen.keys()==expected.keys(),'incomplete-profile')
    status,control,session=(seen[uid(n)] for n in (0x102,0x103,0x201))
    check(status and r['chars']==10,'status-handle')
    check(session and control and status<control<session,'layout')
    timely(deadline)
    return seen[uid(0x101)],status,control,session

IDLE=(0x58,0)
MANUAL=(0x59,1)
REFRESH=bytes([1,2])
STOP=bytes([1,0,0,0,0,0,0])
MAX_MANUAL_SECONDS=3*3600

def decode(b):
    check(len(b)==7 and b[6]==0,'status-format')
    state=(b[0],b[1])
    h,m,s=b[2:5]
    # A malformed time arrived in a status reply. Keep the existing
    # manual boundary at 60 so a fresh Stop preflight still works there.
    check(h<=23 and m<60 and s<=60,'status-format')
    left=(h*60+m)*60+s
    if state==IDLE and left==0:return {'mode':'idle','seconds':0}
    if state==MANUAL and 0<left<=MAX_MANUAL_SECONDS:return {'mode':'manual','seconds':left}
    # Other modes include scheduled runs, disabled devices and no data.
    # They cannot authorize a manual change.
    raise ValueError('unknown-state')

def observe_status(b):
    # This is an observation for the running worker only. Program readers,
    # setup and control continue to use decode(). A single candidate has
    # no authority, including when a tap was waiting for this response.
    if len(b)==7 and b[:5]==bytes((88,0,0,0,0)) and b[6]!=0:
        raise ValueError('check-rain')
    if len(b)==7 and b[:2]==bytes((89,0)) and b[6]==0:
        h,m,s=b[2:5]
        left=(h*60+m)*60+s
        if m<60 and s<60 and 0<left<=MAX_MANUAL_SECONDS:
            return {'mode':'countdown','seconds':left}
    return decode(b)

def validated_limit(limit):
    check(type(limit) is int and 60<=limit<=MAX_MANUAL_SECONDS and limit%60==0,'limit')
    return limit

def manual(seconds,maximum=300):
    # The timer owns one countdown. Never extend a run by sending another start.
    check(type(seconds) is int and 60<=seconds<=validated_limit(maximum) and seconds%60==0,'duration')
    hours,remainder=divmod(seconds,3600)
    return bytes([0,3,0,hours,remainder//60,0,0])

def valid_start(payload,maximum):
    if type(payload) is not bytes or len(payload)!=7 or payload[4]>=60:return False
    seconds=payload[3]*3600+payload[4]*60
    return 60<=seconds<=validated_limit(maximum) and payload==manual(seconds,maximum)

class Timer:
    def __init__(self,link,control_allowed,maximum=300):
        self.maximum=validated_limit(maximum)
        self.link=link
        self.status,self.control,self.session=identify(link)
        self.allowed=control_allowed
        self.last=None
        self.start_field=None
        self.started=False
        self.verifying=None
    def put(self,h,payload,send_before=None):
        check(h==self.session and payload==REFRESH or
            (self.allowed is True and h==self.control and
             (payload==STOP or valid_start(payload,self.maximum))),'write-guard')
        pkt=struct.pack('<BH',18,h)+payload
        if h==self.control:
            # Do not queue a valve command behind a blocked socket. A
            # late return is uncertain, even if the kernel took the packet.
            self.link.setblocking(False)
            deadline=send_before
            check(deadline is not None and time.monotonic()<deadline,'stale')
        else:
            self.link.settimeout(2.2)
            deadline=time.monotonic()+2.2
        check(self.link.send(pkt)==len(pkt),'tx')
        timely(deadline)
        self.link.settimeout(2.2)
        deadline=time.monotonic()+2.2
        reply=self.link.recv(64)
        timely(deadline)
        check(reply==bytes([19]),'ack')
    def _status(self,observe=False,display=False):
        self.put(self.session,REFRESH)
        acknowledged=time.monotonic()
        deadline=acknowledged+1.2+2.5
        getattr(self.link,'settle',time.sleep)(1.2)
        requested=time.monotonic()
        deadline=min(deadline,requested+2.5)
        val,received=att(self.link,struct.pack('<BH',10,self.status),deadline,timestamp=True)
        # One- and two-day app pauses produced these indicators alongside
        # inactive status. Confirm the entire frame twice for display only.
        # Neither value establishes duration, ownership or permission to act.
        if display and len(val)==7 and val[:5]==bytes(IDLE)+bytes(3) and val[6] in (1,2):
            check(acknowledged+1.2<=requested<=received,'unknown-state')
            getattr(self.link,'settle',time.sleep)(.6)
            check(timely(deadline)>=received+.6,'unknown-state')
            again,confirmed=att(self.link,struct.pack('<BH',10,self.status),deadline,timestamp=True)
            check(again==val and confirmed>=received+.6,'unknown-state')
            timely(deadline)
            return {'mode':'rain','seconds':0},confirmed
        shot=observe_status(val) if observe else decode(val)
        timely(deadline)
        return shot,received
    def _control(self,when):
        check(0<=time.monotonic()-when<1.6,'stale')
        return att(self.link,struct.pack('<BH',10,self.control),min(when+1.8,time.monotonic()+1.5))
    def sample(self,*,start_check=False,observe=False,display=False):
        self.received_at=None
        self.last=None
        self.start_field=None
        check(not start_check or (self.allowed is True and self.verifying is None),'no-sample')
        eligible=(display is True and observe is True and not start_check and
                  self.verifying is None and not self.started)
        shot,received=self._status(observe,eligible)
        if shot['mode']=='rain':
            check(eligible,'check-rain')
            self.received_at=received
            return shot
        if start_check and shot['mode']=='idle':
            # A completed one-minute run can leave its last command in 0103.
            # Only an explicit new Start can check it. Require another fresh
            # idle after seeing that exact value, then compare again at send.
            field=self._control(received)
            if field==manual(60):
                shot,received=self._status(observe)
            # An overtaking Stop still needs this link. Return any verified
            # manual status and defer the field veto until an actual Start.
            if shot['mode']=='idle':self.start_field=field
        self.received_at=received
        if shot['mode']=='countdown':
            # No authorization in self.last and no acceptance of a command.
            # Keep any pending verification outstanding. The host rejects
            # confirmation, protects the run and retires the command worker.
            return shot
        if self.verifying is not None:
            if self.verifying=='stop':check(shot['mode']=='idle','stop-unconfirmed')
            else:check(shot['mode']=='manual' and shot['seconds']<=self.verifying,'start-unconfirmed')
            self.verifying=None
        if shot['mode']=='idle':self.started=False
        self.last=(received,shot['mode'],shot['seconds'])
        return shot
    def act(self,request):
        check(self.allowed and self.last is not None and self.verifying is None,'no-sample')
        when,mode,seconds=self.last
        expected,self.start_field=self.start_field,None
        self.last=None
        check(0<=time.monotonic()-when<1.6,'stale')
        if request=={'action':'stop'}:
            check(mode=='manual','stop-state')
            self.verifying='stop'
            # The last reported second may expire before the usual
            # preflight deadline. Expiry cannot confirm that flow stopped.
            self.put(self.control,STOP,when+min(1.6,seconds))
        else:
            check(mode=='idle' and set(request)=={'action','seconds'} and
                request['action']=='start' and not self.started,'start-state')
            payload=manual(request['seconds'],self.maximum)
            # Never use the timer's default run time or change the program.
            check(expected in (None,STOP,bytes(7),manual(60)),'busy')
            busy=self._control(when)
            check((busy in (STOP,bytes(7)) if expected is None else busy==expected)
                  and time.monotonic()-when<1.8,'busy')
            self.verifying=request['seconds']
            self.started=True
            self.put(self.control,payload,when+1.8)
        time.sleep(.4)
        return {'ack':True}

def receive_line(timeout,link=None):
    watch=[sys.stdin] if link is None else [sys.stdin,link]
    ready=select.select(watch,[],[],timeout)[0]
    # This client has no subscriptions. A disconnect or unexpected PDU
    # invalidates an idle session even when a request arrives concurrently.
    if link in ready or sys.stdin not in ready:return None
    line=sys.stdin.buffer.readline(321)
    if not line:return None
    check(len(line)<=320 and line.endswith(b'\n'),'input-size')
    data=json.loads(line)
    check(type(data) is dict,'input-format')
    return data

def emit(message):
    sys.stdout.write(json.dumps(message,separators=(',',':'))+'\n')
    sys.stdout.flush()

def worker_source():
    # HOOBS gives us only the verified descriptor. Normal workers can
    # reopen the script. A missing marker must not disable valve control.
    from contextlib import nullcontext
    if '_worker' in globals():
        return nullcontext(_worker)
    if '__file__' not in globals():
        return nullcontext(None)
    try:
        return open(__file__,'rb',opener=lambda p,flags:os.open(p,flags|os.O_NONBLOCK|os.O_NOFOLLOW))
    except OSError:
        return nullcontext(None)

def mark_worker(reference):
    # Advisory only. Two generations can overlap while the old pipe closes.
    # A helper probes this lock briefly but must never delay a cold Stop.
    import fcntl
    if reference is None:return False
    try:
        fcntl.flock(reference,fcntl.LOCK_SH | fcntl.LOCK_NB)
        return True
    except OSError:
        return False

def require_unprivileged():
    # Only the two named masks can establish this. Reading bytes keeps
    # unrelated process metadata out of the text decoder and the startup path.
    missing={b'CapEff',b'CapPrm'}
    try:
        with open('/proc/self/status','rb') as stream:
            for row in stream:
                key,sep,value=row.partition(b':')
                if key not in (b'CapEff',b'CapPrm'):continue
                mask=value.strip()
                check(key in missing and sep and mask and not mask.strip(b'0'),'capabilities')
                missing.remove(key)
    except OSError:
        raise ValueError('capabilities') from None
    check(not missing,'capabilities')

def serve():
    check(sys.platform=='linux' and os.geteuid()!=0,'account')
    require_unprivileged()

    options=receive_line(4)
    check(options and set(options)=={'address','addressType','control','maximumDuration'} and
          type(options['control']) is bool and options['addressType'] in ('public','random'),'options')
    maximum=validated_limit(options['maximumDuration'])
    octets=bytes.fromhex(options['address'].replace(':',''))
    check(len(octets)==6 and octets not in (bytes(6),bytes([255])*6),'identity')
    peer=octets[::-1]+bytes([1 if options['addressType']=='public' else 2])
    with worker_source() as reference, socket.socket(socket.AF_BLUETOOTH,socket.SOCK_SEQPACKET,0) as link:
        marked=mark_worker(reference)
        def announce():
            nonlocal marked
            if not marked:
                marked=mark_worker(reference)
        began=time.monotonic()
        if marked or reference is None:
            connect_once(link,peer)
        else:
            # A reader can be between its exclusive probe and immediate
            # unlock. Retry the marker while opening, never the connection.
            connect_once(link,peer,guard=announce)
        connected=time.monotonic()
        announce()
        t=Timer(link,options['control'],maximum)
        profiled=time.monotonic()
        announce()
        # Report the limit enforced by this Timer, with no additional radio request.
        emit({'ready':True,'linkMs':int((connected-began)*1000),
              'profileMs':int((profiled-connected)*1000),
              'manualLimit':t.maximum if t.allowed is True else 0})
        while True:
            req=receive_line(22,link)
            if req is None or req=={'action':'close'}:return
            start_check=req=={'action':'sample','purpose':'start'}
            if start_check or req=={'action':'sample'}:
                announce()
                # Elapsed until ATT receipt. Do not include decoding, the
                # stdout queue or time waiting for the next command.
                began=time.monotonic()
                res=t.sample(start_check=start_check,observe=True,display=not start_check)
                res['sampleMs']=int((t.received_at-began)*1000)
            else:res=t.act(req)
            emit(res)

def failure(error):
    if isinstance(error,PendingConnectLost):return 'pending-connect-lost'
    if isinstance(error,ConnectLost):return 'connect-lost'
    if isinstance(error,OSError) and getattr(error,'errno',None) in (38,104,107,110,113):
        return 'link-transient'
    if isinstance(error,socket.timeout):return 'link-transient'
    return str(error) if type(error)==ValueError and str(error) in (
        'busy','stale','stop-unconfirmed','start-unconfirmed','unknown-state',
        'check-rain','status-format','characteristic-mismatch','service-mismatch','account',
        'capabilities','ack','connect-timeout','att-denied','layout') else 'transport'

if __name__=='__main__':
    try:serve()
    except (ValueError,OSError,TypeError,AttributeError,KeyError,OverflowError) as error:
        emit({'error':failure(error)})
        raise SystemExit(1)
