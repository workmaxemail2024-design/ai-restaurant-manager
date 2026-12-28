#!/bin/bash
set -euo pipefail
umask 077
cd "$HOME/ai-restaurant-manager/services/captiva-connector"
dest="$HOME/.local/share/restaurantai/journal-recovery"
units="$HOME/.config/systemd/user"
mkdir -p "$dest" "$units"
export PYTHONPATH="$PWD:$HOME/.local/share/restaurantai/owner-payments"
tmp=$(mktemp -d "$dest/.setup.XXXXXX")
trap 'rm -f "$tmp/"{recover,recheck,gpf,void_sender}.py "$tmp/"{lock,captiva-recovery.service,captiva-recovery.timer}; rmdir "$tmp"' EXIT
cat > "$tmp/recheck.py" <<'PY'
"""Re-read historical final journals. Only --stage saves unverified evidence."""
import sys
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo
from unittest.mock import patch
import staging
import sender
import owner_payments as owner
from connector import load_credentials

STORES = ('01584','02137','02136')

def dates(today):
    # The existing staging timer owns yesterday. Revisit recent dates and
    # stagger older dates by absolute date so each is rechecked every 42 days.
    for age in range(2, 367):
        day = today - timedelta(days=age)
        if day < date(2026,1,1):
            break
        if age <= 14 or age in (21,30,60,90) or day.toordinal()%42 == today.toordinal()%42:
            yield day.isoformat()

def check(creds,store,day,write):
    journal = staging.get_final_journal(creds,store,day)
    filename,root,coverage = journal
    if coverage == 'dashboard_only':
        return 'no final journal'
    if coverage != 'complete' or root is None:
        raise ValueError('Ambiguous journal')
    # Single-threaded. Both signed documents must use the exact same journal.
    with patch.object(staging,'get_final_journal',return_value=journal):
        env = staging.build_envelope(creds,store,day)
    snap = env['snapshot']
    if (not env.get('safe_to_stage') or env.get('issues') or
        snap.get('journal_coverage')!='complete' or snap.get('store_id')!=store or
        snap.get('trading_date')!=day or snap.get('journal_filename')!=filename):
        raise ValueError('Review required')
    doc = owner.evidence(store,day,filename,root)
    if len(owner.canonical_json(doc))>1048576:
        raise ValueError('Evidence too large')
    if not write:
        reply = sender.deliver(env, mode='preview')
        if reply.get('revenue_changed') is not False or reply.get('status')!='validated_no_database_writes':
            raise RuntimeError('Preview rejected')
        return 'validated'
    result = sender.deliver(env,mode='stage')['result']
    if result.get('revenue_changed') is not False or result.get('status') not in ('staged','already_staged'):
        raise RuntimeError('Stage rejected')
    if owner.send(doc,'preview')!='validated':
        raise ValueError('Payment mismatch')
    saved = owner.send(doc,'stage')
    if saved not in ('saved','unchanged'):
        raise RuntimeError('Payment conflict')
    return saved


PY
cat > "$tmp/void_sender.py" <<'PY'
#!/usr/bin/env python3
"""Signed VOID evidence preview; staging is opt-in and separately server gated."""
import argparse
import json
import sys
from sender import load_sender_config, sign_payload, PROJECT_FUNCTION_URL
from staging import canonical_json, sha256, get_final_journal, extract_void_orders, load_credentials
import time
import uuid
import urllib.request
import urllib.error

ENDPOINT = PROJECT_FUNCTION_URL.replace("/pos-captiva-ingest", "/pos-captiva-void-ingest")

def build(credentials, store, day):
    filename, root, coverage = get_final_journal(credentials, store, day)
    if coverage != "complete" or root is None:
        raise ValueError("Final Captiva journal required")
    records = extract_void_orders(root, filename, store, day)
    evidence = {"store_id":store,"trading_date":day,"journal_filename":filename,"void_orders":records}
    return dict(version=1, source_fingerprint=sha256(evidence), **evidence)

def send(document, mode):
    config = load_sender_config()
    raw = canonical_json(document)
    if len(raw)>1048576:
        raise ValueError("VOID payload exceeds safe limit")
    request_id = str(uuid.uuid4())
    timestamp = int(time.time())
    signature = sign_payload(config["hmac_secret"],timestamp,request_id,mode,raw)
    request = urllib.request.Request(ENDPOINT,raw,headers={
        "Content-Type":"application/json",
        "x-captiva-timestamp":str(timestamp),
        "x-captiva-request-id":request_id,
        "x-captiva-mode":mode,
        "x-captiva-signature":signature,
    },method="POST")
    try:
        with urllib.request.urlopen(request,timeout=40) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        raise RuntimeError("VOID endpoint returned HTTP %s" % error.code)
    except urllib.error.URLError:
        raise RuntimeError("VOID endpoint unreachable")


PY
cat > "$tmp/gpf.py" <<'PY'
"""Only GPF order classifications and validation keys. No financial posting."""
from collections import Counter
from datetime import datetime, date, timedelta
from zoneinfo import ZoneInfo
from decimal import Decimal
import json, re, sys, time, urllib.request, uuid
import owner_payments as op

STORE='02136'
SAMPLE='0119 0413 0525 1022 1109 1121 1210 1213 1214 1216 1217 1218 1219'.split()
SERVICES={'eat':'dine_in','del':'delivery','col':'collection','take':'takeaway'}
def tag(v):
    return re.sub(r'[ ._-]','',v.strip().lower())

def classify(root, filename, day, hints):
    orders=root.findall('./orders/order')
    evidence=op.evidence(STORE,day,filename,root)['orders']
    if len(orders)!=len(evidence):
        raise ValueError('order count')
    rows=[]
    for order,o in zip(orders,evidence):
        h=order.find('header')
        if h is None: raise ValueError('header')
        status=h.get('orderstatus','').strip().lower()
        if status=='void': continue
        if status not in ('std','') or any(e['code']=='VOID' for e in o['events']):
            raise ValueError('status')
        typ=h.get('ordtype','').strip().lower()
        service=SERVICES.get(typ,'unknown')
        if service=='unknown':
            hints['type '+(typ if re.fullmatch('[a-z]{1,14}',typ) else 'unlisted')]+=1
        providers={tag(v) for el in order.iter() for k,v in el.attrib.items() if k.lower()=='provider' and v.strip()}
        sources=set()
        if providers & {'justeat','justeatie'}: sources.add('just_eat')
        if providers & {'website','gourmetpizzafactoryie','wwwgourmetpizzafactoryie'}: sources.add('website')
        api=any(e['code']=='APIORDERACCEPT' for e in o['events'])
        provider=next(iter(sources)) if len(sources)==1 else ('other_online' if api and not sources else 'unknown')
        values=[Decimal(p['amount']) for p in o['payments'] if p['status']=='standard']
        if not values or any(p['status']=='other' for p in o['payments']): raise ValueError('payment')
        rows.append(dict(key=o['order_key'],number=o['order_number'],service=service,provider=provider,cents=int(sum(values)*100)))
    return dict(kind='gpf_split_v1',store_id=STORE,trading_date=day,rows=rows)

def send(doc,mode):
    raw=op.canonical_json(doc)
    ts=int(time.time())
    uid=str(uuid.uuid4())
    sig=op.sign_payload(op.load_sender_config()['hmac_secret'],ts,uid,mode,raw)
    url=op.PROJECT_FUNCTION_URL.replace('/pos-captiva-ingest','/pos-gpf-split')
    req=urllib.request.Request(url,raw,headers={'Content-Type':'application/json',
        'x-captiva-timestamp':str(ts),'x-captiva-request-id':uid,'x-captiva-mode':mode,'x-captiva-signature':sig},method='POST')
    with urllib.request.urlopen(req,timeout=45) as res:
        reply=json.load(res)
    if reply.get('success') is not True or reply.get('revenue_changed') is not False:
        raise RuntimeError('invalid reply')
    return reply['result']


PY
cat > "$tmp/recover.py" <<'PY'
"""Only fill missing evidence. Never post sales or change booked totals."""
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo
import fcntl, os, sys, time, locale
locale.setlocale(locale.LC_TIME,"C")
import connector as c, staging, recheck, gpf, void_sender as vs

# 2026 day-of-year bits for already covered store dates as of 28 December.
# Days with missing splits or fewer detailed voids than journal signals are NOT seeded.
SEED = {"01584":"277f7fd7fefffffffffffffffffffffffffdffffffffffbfffffffff6fffffdffffffffffdfbf7efdfbf7efdffc","02136":"27e36bd97a0b4002e80007f840000000cc000000004b0000000002c000000006d000000001ec000000005b80000","02137":"27ffdffff7efffbffef9bbf7cfdfbf7efdfbffef5fbf7efdfbb7fb9bbf7ffdfbf7ffdfbf7efdfbf7efffbf7efdc"}
BASE = Path(__file__).resolve().parent
STATE = BASE/'finished'
START = date(2026,1,1)


def covered(store,d):
    return d.year == 2026 and bool(int(SEED[store],16) & (1 << d.timetuple().tm_yday))


def index(creds,store,today):
    rows = c.captiva_request(creds,'get_api_stored_journal_list',store).get('journals')
    if not isinstance(rows,list) or not rows:
        raise ValueError('listing')
    result = defaultdict(list)
    for row in rows:
        if row.get('istemp') is not False:
            continue
        d = datetime.strptime(str(row.get('journal_date','')).strip(),'%d %b %Y').date()
        if START <= d < today:
            result[d].append(row)
    return result


def sync(creds,store,d,rows,write):
    day = d.isoformat()
    # Use the same one-date final file for every existing validated sender.
    request = staging.captiva_request
    def cached(auth,api,sid,**kw):
        if api=='get_api_stored_journal_list' and sid==store:
            return dict(journals=rows)
        return request(auth,api,sid,**kw)
    with patch.object(staging,'captiva_request',cached):
        journal = staging.get_final_journal(creds,store,day)
    fn,root,coverage=journal
    if coverage!='complete' or root is None or not root.findall('./orders/order/products/product'):
        raise ValueError('missing products')
    with patch.object(staging,'get_final_journal',return_value=journal):
        status=recheck.check(creds,store,day,write)
    if status not in (('saved','unchanged') if write else ('validated',)):
        raise ValueError('journal')
    if not write:
        if store=='02136':
            doc=gpf.classify(root,fn,day,Counter())
            if gpf.send(doc,'preview') not in ('validated','unchanged'):
                raise ValueError('split preview')
        return True
    good=True
    try:
        with patch.object(vs,'get_final_journal',return_value=journal):
            doc=vs.build(creds,store,day)
        if doc['void_orders']:
            for mode in ('preview','stage'):
                reply=vs.send(doc,mode)
                if reply.get('success') is not True or reply.get('revenue_changed') is not False:
                    raise ValueError('void')
                if mode=='preview' and reply.get('status')!='validated_no_database_writes':
                    raise ValueError('preview')
                if mode=='stage' and reply.get('result',{}).get('revenue_changed') is not False:
                    raise ValueError('stage')
        event_count=sum(any(e.get('code','').upper()=='VOID' for e in o.findall('./history/histdata')) for o in root.findall('./orders/order'))
        if event_count>len(doc['void_orders']):
            raise ValueError('void count')
    except Exception as e:
        print(store,day,'void review',type(e).__name__)
        good=False
    if store=='02136':
        try:
            doc=gpf.classify(root,fn,day,Counter())
            result=gpf.send(doc,'preview')
            if result=='validated': result=gpf.send(doc,'stage')
            if result not in ('saved','unchanged'):
                raise ValueError('split')
        except Exception as e:
            print(store,day,'order breakdown pending',type(e).__name__)
            good=False
    return good


def run(creds,today):
    done=set(STATE.read_text().splitlines()) if STATE.exists() else set()
    jobs=[]
    errors=0
    yesterday=today-timedelta(days=1)
    for store in SEED:
        try:
            rows=index(creds,store,today)
        except Exception as e:
            print(store,'listing failed',type(e).__name__)
            errors+=1
            continue
        if yesterday not in rows:
            print(store,yesterday,'no final listed, check trading status')
        for d,files in rows.items():
            key=store+' '+d.isoformat()
            if key in done or covered(store,d): continue
            if len(files)!=1:
                print(key,'multiple finals, review')
                errors+=1
                continue
            jobs.append((d,store,key,files))
    print('Outstanding final files:',len(jobs))
    counts=Counter()
    for i,(d,store,key,files) in enumerate(sorted(jobs,reverse=True),1):
        try:
            ok=sync(creds,store,d,files,True)
        except Exception as e:
            print(key,'retry required',type(e).__name__)
            ok=False
        if ok:
            with STATE.open('a') as f:
                print(key,file=f)
            counts[store]+=1
        else:
            errors+=1
        if i%10==0: print('Checked',i,'of',len(jobs),'completed',dict(counts),'pending/errors',errors)
        time.sleep(2)
    print('Finished. Completed',dict(counts),'pending/errors',errors)
    return int(bool(errors))


if __name__=='__main__':
    os.umask(0o077)
    with (BASE/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        try:
            creds=c.load_credentials()
            today=datetime.now(ZoneInfo('Europe/Dublin')).date()
            if sys.argv[1:]==['--preview']:
                d=date(2026,12,7)
                sync(creds,'02136',d,index(creds,'02136',today)[d],False)
                print('Read-only test passed')
            elif sys.argv[1:]==['--stage']:
                sys.exit(run(creds,today))
            else: sys.exit(2)
        except Exception as e:
            print('Stopped',type(e).__name__)
            sys.exit(1)

PY
cat > "$tmp/captiva-recovery.service" <<'UNIT'
[Unit]
Description=RestaurantAI catch up outstanding final Captiva journals
After=captiva-gpf-split.service captiva-recheck.service captiva-owner-payments.service captiva-daily-staging.service
[Service]
Type=oneshot
WorkingDirectory=%h/ai-restaurant-manager/services/captiva-connector
Environment=PYTHONPATH=%h/ai-restaurant-manager/services/captiva-connector:%h/.local/share/restaurantai/owner-payments
ExecStart=/usr/bin/python3 -u -B %h/.local/share/restaurantai/journal-recovery/recover.py --stage
NoNewPrivileges=yes
TimeoutStartSec=5h
UMask=0077
StandardOutput=append:%h/.local/share/restaurantai/journal-recovery/progress.log
StandardError=inherit
UNIT
cat > "$tmp/captiva-recovery.timer" <<'UNIT'
[Unit]
Description=Daily catch-up of late Captiva journals
[Timer]
OnCalendar=*-*-* 11:30:00 Europe/Dublin
Persistent=true
[Install]
WantedBy=timers.target
UNIT
/usr/bin/python3 -B "$tmp/recover.py" --preview
install -m 600 "$tmp/"*.py "$dest/"
install -m 600 "$tmp/"captiva-recovery.{service,timer} "$units/"
systemctl --user daemon-reload
systemctl --user enable --now captiva-recovery.timer
systemctl --user start --no-block captiva-recovery.service
echo "Catch-up requested. Daily check at 11:30 Dublin time."
echo "Progress: tail -n 8 ~/.local/share/restaurantai/journal-recovery/progress.log"
