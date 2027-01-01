"""GL7001A profile and value reads on a supplied ATT transport.

This module does not discover or connect to devices. Its caller owns the
already-selected, connected channel and must release it even on failure.
The field diagnostic supplied a Linux unprivileged LE L2CAP channel.
No return value asserts valve position or verifies a countdown.
"""
import hashlib
import re
import struct
import time


class UnconfirmedStatus(ValueError):
    """An unexpected status tail blocked a program estimate. Its meaning is unknown."""


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def _require_idle(status):
    # Byte 5 may vary between idle observations. A nonzero tail alone
    # cannot establish a pause, its duration or when watering will resume.
    check(len(status)==7 and status[:5]==bytes([88,0,0,0,0]),'busy')
    if status[6]!=0:
        raise UnconfirmedStatus('busy')


SERVICE=bytes.fromhex('e86801009c4b11e4b5f70002a5d5c51b')[::-1]
def galcon_service(ads):
    while ads:
        size=ads[0]
        if not size or size>=len(ads):
            return False
        kind,values=ads[1],ads[2:size+1]
        if kind in (6,7) and len(values)%16==0 and any(values[j:j+16]==SERVICE for j in range(0,len(values),16)):
            return True
        if kind==0x21 and values[:16]==SERVICE:
            return True
        ads=ads[1+size:]
    return False

# Screenshot profile, properties R=2 WWR=4 W=8 N=16.
PROFILE={0x100:{0x101:14,0x102:18,0x103:14},0x200:{0x201:12,0x202:18,0x203:12},
         0x300:{0x301:12,0x302:18},0x400:{0x401:14,0x402:18}}
def uid(n):
    return SERVICE[:12]+struct.pack('<H',n)+SERVICE[14:]

def exactly_named(buf, MATCH):
    names=[]
    while buf:
        n=buf[0]
        if not n:return not any(buf) and names==[True]
        if len(buf)<n+1:return False
        if buf[1]==9:
            names.append(hashlib.sha256(buf[2:n+1].rstrip(b'\x00')).hexdigest()==MATCH)
        buf=buf[n+1:]
    return names==[True]

def select_one(reports, expected_name):
    """One complete, connectable match in a single discovery window.

    reports contains (opaque peer token, advertising fields, connectable).
    Do not persist or print the returned token. Matching is not authentication.
    """
    check(isinstance(expected_name, str) and
          re.fullmatch(r'GL7001A--[0-9A-F]{7}', expected_name), 'name-format')
    digest = hashlib.sha256(expected_name.encode('ascii')).hexdigest()
    seen = set()
    connectable = set()
    for peer, buf, ready in reports:
        check(type(peer) is bytes and peer and type(buf) is bytes and
              type(ready) is bool, 'report-format')
        if galcon_service(buf) and exactly_named(buf, digest):
            seen.add(peer)
            if ready:
                connectable.add(peer)
    check(len(seen) == 1, 'ambiguous' if seen else 'missing')
    check(seen == connectable, 'unavailable')
    return next(iter(seen))

def read_once(link):
    """Discover the complete layout before requesting the one status value."""
    return _read(link, program=False)


def read_program(link):
    """Read only E8680101 twice over a matched, already connected link.

    Matching replies can both be stale. They must never authorize a write,
    control watering or suppress a scheduled run.
    """
    return _read(link, program=True)


def _check_day_bits(day_bits):
    check(type(day_bits) is tuple and len(day_bits) == 7 and
          all(type(bit) is int for bit in day_bits) and set(day_bits) == set(range(7)),
          'unknown-weekday-order')


def read_weekly(link, *, day_bits, before_status=None):
    """Read a known weekly setup using an independently calibrated day order.

    By default this checks cached status before and after two matching
    samples. For an explicitly requested refresh in setup or Plugin Config,
    call its status hook once with the discovered session handle and deadline.
    The hook supplies the earlier deadline for the immediate status reply.
    """
    _check_day_bits(day_bits)
    return _read(link, program=True, day_bits=day_bits, before_status=before_status)


def _read_program_pair(link, before_status, *, rain_fields=False):
    samples = []
    result = _read(link, program=True, observe_pair=samples.append, before_status=before_status,
                   rain_fields=rain_fields)
    pair, = samples
    return result, pair


def read_cycle_days(link, *, before_status=None, details=False):
    """Compare two samples for a known Cyclic days setup.

    The editor and terminal tool default to cached status. Both can request
    status first with the same explicit hook as Weekly. Neither the active
    mode nor freshness can be inferred from the day count.
    """
    if __package__:
        from .calendar_reader import cycle_settings_estimate
    else:
        from calendar_reader import cycle_settings_estimate
    check(type(details) is bool, 'observation-mode')
    result, pair = _read_program_pair(link, before_status)
    settings = cycle_settings_estimate(pair)
    result['cycle_days'] = settings['days']
    if details:
        result['cycle_settings'] = settings
    return result


def read_stored_program(link, *, day_bits, before_status, rain_fields=False):
    """Request status once, then compare both patterns against one idle pair.

    A unique match identifies a stored layout only. It cannot establish
    freshness, the active mode, the unit or permission to operate the timer.
    """
    if __package__:
        from .calendar_reader import cycle_counter_observation, cycle_settings_estimate, weekly_estimate
    else:
        from calendar_reader import cycle_counter_observation, cycle_settings_estimate, weekly_estimate
    _check_day_bits(day_bits)
    check(callable(before_status) and type(rain_fields) is bool, 'observation-mode')
    result, pair = _read_program_pair(link, before_status, rain_fields=rain_fields)
    # Only a decoder's rejection is a non-match. Never catch an I/O failure
    # or invoke a second reader to choose between the two formats.
    patterns = []
    try:
        plan = weekly_estimate(pair, day_bits=day_bits)
    except ValueError:
        pass
    else:
        patterns.append(dict(program=plan))
    try:
        settings = cycle_settings_estimate(pair)
    except ValueError:
        pass
    else:
        patterns.append(dict(cycle_days=settings['days'], cycle_settings=settings))
    try:
        counter = cycle_counter_observation(pair)
    except ValueError:
        pass
    else:
        patterns.append(dict(cycle_counter=counter))
    check(len(patterns) == 1, 'unknown-or-ambiguous-program')
    result.update(patterns[0])
    return result


def weekly_candidate(frame):
    """Report one candidate daily start, without inferring the app's row order."""
    check(type(frame) is bytes and len(frame)==20, 'program-length')
    check(frame[11:]==bytes(9), 'unknown-extension')
    check(frame[2]==0x7f, 'unknown-days-or-mode')
    # A zero first byte does not distinguish an hours field from a flag.
    check(frame[0]==0 and 1<=frame[1]<60, 'unknown-duration')
    pairs=[]
    for i in range(3,11,2):
        h,m=frame[i:i+2]
        if (h,m)==(255,0):
            continue
        check(h<24 and m<60, 'unknown-start')
        pairs.append((i,h,m))
    check(len(pairs)==1, 'unknown-start-count')
    offset,hour,minute=pairs[0]
    return {'verified':False, 'mode_candidate':'daily',
            'duration_minutes_candidate':frame[1],
            'start_candidate':'%02d:%02d'%(hour,minute),
            'start_offset':offset}


def _read(link, *, program, day_bits=None, before_status=None, observe_pair=None,
          observe_hold=None, rain_fields=False):
    check(type(rain_fields) is bool, 'observation-mode')
    if rain_fields:
        check(program is True and callable(before_status) and callable(observe_pair)
              and day_bits is None and observe_hold is None, 'observation-mode')
    # Pair observers consume both actual replies in memory.
    # No raw program or caller output is included in the returned report.
    if observe_hold is not None:
        check(program is True and day_bits is None and observe_pair is None and
              callable(observe_hold), 'observation-mode')
    if observe_pair is not None:
        check(program is True and day_bits is None and callable(observe_pair), 'observation-mode')
    r = {'verified':False, 'reads':0}
    def att(link,req,deadline):
        # No write, subscribe, prepare, execute, login or pairing operation.
        check((len(req)==7 and (req[0],req[-2:]) in ((16,b'\x00\x28'),(8,b'\x03\x28')))
              or (len(req)==3 and req[0]==10),'read-only')
        def limit():
            now=time.monotonic()
            until=min(now+5,deadline)
            check(now<until,'transaction-timeout')
            # A descheduled reader must not grant itself a new timeout.
            set_deadline=getattr(link,'set_deadline',None)
            if set_deadline is None:link.settimeout(min(5,until-now))
            else:set_deadline(until)
            check(time.monotonic()<until,'transaction-timeout')
            return until
        # A ready socket can return to Python late. Check each operation
        # against its own limit before continuing or accepting the reply.
        until=limit()
        check(link.send(req)==len(req),'request')
        check(time.monotonic()<until,'transaction-timeout')
        until=limit()
        reply=link.recv(64)
        check(time.monotonic()<until,'transaction-timeout')
        check(type(reply) is bytes and 0<len(reply)<=23,'response-size')
        if reply[0]==1:
            check(len(reply)==5 and reply[1]==req[0],'att-error-format')
            if reply[4]==10 and req[0]!=10:
                # Attribute Not Found must identify the current search range.
                check(reply[2:4]==req[1:3],'att-error-format')
                return None
            r['att_error']=reply[4]
            raise ValueError('att-denied')
        check(reply[0]==req[0]+1,'unexpected-opcode')
        return reply[1:]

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

    def query(link):
        deadline=time.monotonic()+20
        services={}
        ranges=[]
        consecutive=False
        vendor={uid(short):short for short in PROFILE}
        for a,b,key,_ in entries(link,1,65535,True,deadline):
            if key not in vendor:
                check(len(key)==2 and key in (b'\x00\x18',b'\x01\x18'),'other-profile')
                consecutive=False
                continue
            check(key not in services,'duplicate-service')
            check(b>=a+2,'incomplete-profile')
            services[key]=(a,b)
            # Read through gaps only between consecutive vendor services.
            # A standard service must never be included in the same search.
            if consecutive:
                ranges[-1]=(ranges[-1][0],b)
            else:
                ranges.append((a+1,b))
            consecutive=True
        r['matches']=len(services)
        check(services.keys()==vendor.keys(),'service-mismatch')
        r.update(chars=0,step='characteristics')
        # A familiar UUID in the wrong service or unused space is invalid.
        expected={uid(n):(a,b,flags) for key,(a,b) in services.items()
                  for n,flags in PROFILE[vendor[key]].items()}
        seen={}
        for lo,hi in ranges:
            last=lo-1
            for h,v,u,flags in entries(link,lo,hi,False,deadline):
                check(h>last and u not in seen and u in expected,'characteristic-mismatch')
                a,b,wanted=expected[u]
                check(a<h<v<=b and flags==wanted,'characteristic-mismatch')
                seen[u]=v
                last=v
                r['chars']+=1
        check(seen.keys()==expected.keys(),'incomplete-profile')
        schedule,status,control,session=(seen[uid(n)] for n in (0x101,0x102,0x103,0x201))
        check(status and r['chars']==10,'status-handle')
        if program:
            check(schedule and schedule<status,'program-handle')
            needs_idle = day_bits is not None or observe_pair is not None
            if observe_hold is not None or needs_idle:
                check(control and session and status<control<session,'layout')
                status_req=struct.pack('<BH',10,status)
                status_by=deadline
                if before_status is not None:
                    if rain_fields:
                        began=time.monotonic()
                    status_by=before_status(link,session,deadline)
                    check(type(status_by) in (float,int) and 0<status_by<=deadline,'status-window')
                    if rain_fields:
                        # The requested session refresh was the last packet.
                        # Preserve its original ACK and connection budgets.
                        ack=link.received_at
                        check(began<=ack<began+2.2 and ack+1.2<=time.monotonic(),'refresh-window')
                        deadline=min(deadline,began+5.3,ack+3.7)
                        status_by=min(status_by,deadline)
                prior=att(link,status_req,status_by)
            if observe_hold is not None:
                # A suspension could change the normal idle tag. Only the
                # source study may compare such replies. Never interpret them
                # as idle, pass them to Weekly or use them for control.
                program_req=struct.pack('<BH',10,schedule)
                check(len(prior)==7 and any(prior) and not prior[0]&1 and
                      prior[2:5]==bytes(3),'unconfirmed')
                first=att(link,program_req,deadline)
                check(len(first)==20 and first not in (bytes(20),b'\xff'*20),'program-length')
                getattr(link,'settle',time.sleep)(1.4)
                second=att(link,program_req,deadline)
                check(first==second,'inconsistent-program')
                after=att(link,status_req,deadline)
                check(prior==after,'inconsistent-status')
                observe_hold(((first,second),(prior,after)))
                r.update(layout=True,step='hold-study',reads=4)
                return
            if needs_idle:
                _require_idle(prior)
            req=struct.pack('<BH',10,schedule)
            first=att(link,req,deadline)
            if observe_pair is not None:
                check(len(first)==20, 'program-length')
                candidate = {}
            elif day_bits is None:
                candidate=weekly_candidate(first)
            else:
                if __package__:
                    from .calendar_reader import weekly_observation
                else:
                    from calendar_reader import weekly_observation
                candidate=dict(verified=False, program=weekly_observation(first,day_bits=day_bits))
            if rain_fields:
                # This is a READ of the control characteristic. The only
                # earlier request beyond reads was the session refresh.
                program_at=time.monotonic()
                query_field=struct.pack('<BH',10,control)
                field=att(link,query_field,deadline)
                check(len(field)==7,'field-length')
                if any(field):
                    raise UnconfirmedStatus('stored-control')
                field_at=time.monotonic()
                check(field_at+.7<deadline,'field-window')
                link.settle(.7)
                check(time.monotonic()>=field_at+.7,'field-gap')
                other=att(link,query_field,deadline)
                check(len(other)==7,'field-length')
                if other!=field:
                    raise UnconfirmedStatus('changed-control')
                remaining=program_at+1.4-time.monotonic()
                if remaining>0:
                    check(program_at+1.4<deadline,'program-window')
                    link.settle(remaining)
                check(time.monotonic()>=program_at+1.4,'program-gap')
            else:
                getattr(link,'settle',time.sleep)(1.4)
            second=att(link,req,deadline)
            check(second==first,'inconsistent-program')
            if needs_idle:
                # A hold can leave both program samples unchanged. Recheck
                # before releasing either sample, without another refresh
                # or extending the original deadline. Status may be cached.
                tail=att(link,status_req,deadline)
                _require_idle(tail)
                if rain_fields:
                    check(tail==prior,'inconsistent-status')
                    r['clear_samples']=2
            if observe_pair is not None:
                observe_pair((first, second))
            r.update(candidate,layout=True,step='program',reads=2)
            return
        r.update(layout=True,step='read',reads=1)
        val=att(link,struct.pack('<BH',10,status),deadline)
        r.update(size=len(val),all_zero=not any(val),valid_shape=False)
        # Candidate interpretation only. Never emit raw values or import them into Home.
        if len(val)==7 and val[6]==0 and any(val):
            flags,mode,h,m,s,_,_=val
            secs=h*3600+m*60+s
            if mode in (0,1) and h<24 and m<60 and s<=60 and (flags&1)==int(secs>0):
                r.update(valid_shape=True,candidate_on=bool(flags&1),candidate_seconds=secs,candidate_manual=bool(mode))
    query(link)
    return r
