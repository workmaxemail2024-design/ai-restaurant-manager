#!/bin/bash
set -euo pipefail
umask 077
cd "$HOME/ai-restaurant-manager/services/captiva-connector"
export PYTHONPATH="$PWD:$HOME/.local/share/restaurantai/owner-payments"
units="$HOME/.config/systemd/user"
dest="$HOME/.local/share/restaurantai/gpf-split"
mkdir -p "$units" "$dest"
temp=$(mktemp -d "$dest/.setup.XXXXXXXX")
trap 'rm -f "$temp/gpf.py" "$temp/captiva-gpf-split.service" "$temp/captiva-gpf-split.timer"; rmdir "$temp"' EXIT
cat > "$temp/gpf.py" <<'PY'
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

def run(mode):
    today=datetime.now(ZoneInfo('Europe/Dublin')).date()
    if mode=='--initial':
        days=['2026-'+s[:2]+'-'+s[2:] for s in SAMPLE]
    elif mode=='--daily':
        days=[(today-timedelta(days=i)).isoformat() for i in range(1,367) if i<=14 or i in (21,30,60,90) or i%42==0]
    else: raise ValueError('mode')
    creds=op.c.load_credentials()
    hints,counts,totals=Counter(),Counter(),Counter()
    for day in days:
        if day<'2026-01-01' or day>=today.isoformat(): continue
        try:
            filename,root,coverage=op.get_final_journal(creds,STORE,day)
            if coverage=='dashboard_only':
                counts['no journal']+=1
                continue
            if coverage!='complete' or root is None: raise ValueError('journal')
            local=Counter()
            doc=classify(root,filename,day,local)
            result=send(doc,'preview')
            if result=='validated': result=send(doc,'stage')
            if result not in ('saved','unchanged'):
                print(day,result,flush=True)
                counts['pending']+=1
                continue
            counts[result]+=1
            hints.update(local)
            for row in doc['rows']:
                totals[row['service']]+=1
                if row['provider']=='just_eat': totals['Just Eat subset']+=1
            print(day,result,len(doc['rows']),'orders',flush=True)
        except Exception as e:
            print(day,'check failed',type(e).__name__,getattr(e,'code',''),flush=True)
            counts['failed']+=1
        finally:
            time.sleep(1)
    print('Dates:',dict(counts),'Orders:',dict(totals),'Unknown codes:',dict(hints),flush=True)
    return int(not (counts['saved']+counts['unchanged']) or (mode=='--daily' and (counts['failed'] or counts['pending'])))
if __name__=='__main__':
    sys.exit(run(sys.argv[1]))
PY
cat > "$temp/captiva-gpf-split.service" <<'UNIT'
[Unit]
Description=GPF daily order breakdown after historical checks
After=captiva-recheck.service captiva-owner-payments.service
[Service]
Type=oneshot
WorkingDirectory=%h/ai-restaurant-manager/services/captiva-connector
Environment=PYTHONPATH=%h/ai-restaurant-manager/services/captiva-connector:%h/.local/share/restaurantai/owner-payments
ExecStart=/usr/bin/python3 -B %h/.local/share/restaurantai/gpf-split/gpf.py --daily
NoNewPrivileges=yes
TimeoutStartSec=60min
UMask=0077
UNIT
cat > "$temp/captiva-gpf-split.timer" <<'UNIT'
[Unit]
Description=Gourmet Pizza Factory order types
[Timer]
OnCalendar=*-*-* 10:00:00 Europe/Dublin
Persistent=true
[Install]
WantedBy=timers.target
UNIT
/usr/bin/python3 -B "$temp/gpf.py" --initial
install -m 600 "$temp/gpf.py" "$dest/"
install -m 600 "$temp/captiva-gpf-split.service" "$temp/captiva-gpf-split.timer" "$units/"
systemctl --user daemon-reload
systemctl --user enable --now captiva-gpf-split.timer
systemctl --user list-timers captiva-gpf-split.timer --no-pager
