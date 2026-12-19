"""Signed owner-only payment evidence. Only --pilot or --stage writes evidence."""
import argparse
import json
import sys
import urllib.request
import uuid
from datetime import date, timedelta
from sender import PROJECT_FUNCTION_URL, load_sender_config, sign_payload
import hashlib
import re
import time
from decimal import Decimal
from datetime import datetime

import connector as c
from staging import get_final_journal

def previous_trading_date():
    from zoneinfo import ZoneInfo
    return (datetime.now(ZoneInfo('Europe/Dublin')).date()-timedelta(days=1)).isoformat()


def canonical_json(value):
    return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False).encode('utf-8')


def sha256(value):
    return hashlib.sha256(canonical_json(value)).hexdigest()


DAYS = [('02137','2026-11-28'),('02137','2026-12-17'),('01584','2026-12-15'),('02137','2026-12-02')]
def stamp(node):
    raw = (node.get('date') or '').strip()+' '+(node.get('time') or '').strip()
    for fmt in ('%d/%b/%Y','%d %b %Y','%Y-%m-%d','%d/%m/%Y','%d-%b-%Y','%Y%m%d','%d/%B/%Y'):
        for clock in ('%H:%M:%S','%H:%M:%S.%f'):
            try:
                return datetime.strptime(raw,fmt+' '+clock).isoformat(timespec='seconds')
            except ValueError:
                pass
    return None

def tender(p):
    text = ' '.join(p.get(k,'') for k in ('method','cardtype','desc')).lower()
    hits = [label for label,pat in [('voucher','voucher'),('cash',r'\bcash\b'),('card','visa|mastercard|credit card|debit card|\\bcard\\b')] if re.search(pat,text)]
    return hits[0] if len(hits)==1 else 'unknown'


def label(node, field):
    return ((node.get(field) or '').strip()[:80] or None) if node is not None else None


def history(e, filename):
    native = {k:e.get(k,'').strip() for k in ('id','systemid','dvid','svrid','code')}
    native.update({k:e.get(k,'') for k in ('date','time','timex')})
    key = None
    if native['id'] and native['systemid'] and any(native[k] for k in ('date','time','timex')):
        key = sha256({'journal_filename':filename,'native':native})
    code = native['code'].upper()
    return dict(code=code if re.fullmatch('[A-Z0-9_]{1,50}',code) else 'UNKNOWN',
                at=stamp(e),operator=label(e,'vposuser'),event_key=key)


def payment(p):
    value = p.get('value','').strip()
    if not re.fullmatch(r'-?\d{1,8}(?:\.\d{1,2}0*)?',value):
        raise ValueError('Missing or imprecise amount')
    status = p.get('status','').strip().lower()
    return dict(status=status if status in ('standard','refund') else 'other',
                method=tender(p),amount=format(Decimal(value),'.2f'),
                at=stamp(p),operator=label(p,'vposuser'))


def evidence(store,day,filename,root):
    orders=[]
    for i,o in enumerate(root.findall('./orders/order')):
        header=o.find('./header')
        orders.append(dict(order_key=sha256(dict(journal_filename=filename,index=i)),
                           opener=label(header,'vposuser'),order_number=label(header,'ordnum'),
                           events=[history(e,filename) for e in o.findall('./history/histdata')],
                           payments=[payment(p) for p in o.findall('./payments/payment')]))
    return dict(kind='payment_evidence_v1',store_id=store,trading_date=day,orders=orders)


def send(doc,mode):
    raw=canonical_json(doc)
    if len(raw)>1048576:
        raise ValueError('Oversize document')
    ts=int(time.time())
    uid=str(uuid.uuid4())
    sig=sign_payload(load_sender_config()['hmac_secret'],ts,uid,mode,raw)
    url=PROJECT_FUNCTION_URL.replace('/pos-captiva-ingest','/pos-owner-payments')
    req=urllib.request.Request(url,raw,headers={'Content-Type':'application/json',
        'x-captiva-timestamp':str(ts),'x-captiva-request-id':uid,
        'x-captiva-mode':mode,'x-captiva-signature':sig},method='POST')
    with urllib.request.urlopen(req,timeout=45) as response:
        reply=json.load(response)
    if reply.get('success') is not True or reply.get('revenue_changed') is not False:
        raise RuntimeError('Unexpected reply')
    return reply['result']


def proof(doc):
    store,day=doc['store_id'],doc['trading_date']
    expected={
        DAYS[0]:('card','193.49',[('card','175.90')]),
        DAYS[1]:('cash','548.80',[('cash','120.00'),('card','428.80')])}
    if (store,day) not in expected:
        return True
    method,amount,after=expected[store,day]
    for o in doc['orders']:
        for e in o['events']:
            if e['code']!='REFUND' or not e['at']:
                continue
            before=[(p['method'],p['amount']) for p in o['payments'] if p['status']=='refund'
                    and p['at'] and p['at']<e['at']]
            later=[(p['method'],p['amount']) for p in o['payments'] if p['status']=='standard'
                   and p['at'] and p['at']>e['at']]
            if before==[(method,amount)] and sorted(later)==sorted(after):
                return True
    return False


def run(days,pilot=False,stage=False):
    creds=c.load_credentials()
    docs=[]
    errors=0
    for store,day in days:
        print(store,day,flush=True)
        try:
            filename,root,coverage=get_final_journal(creds,store,day)
            if coverage!='complete' or root is None:
                print('No unique final journal. Skipped.')
                errors+=1
                continue
            doc=evidence(store,day,filename,root)
            if pilot and not proof(doc):
                print('Reference timeline mismatch')
                errors+=1
                continue
            rows=[p for o in doc['orders'] for p in o['payments']]
            result=send(doc,'preview')
            print(len(rows),'payments;',sum(p['method']=='unknown' for p in rows),'unclassified;',result,flush=True)
            if result!='validated':
                errors+=1
            elif pilot:
                docs.append(doc)
            elif stage:
                result=send(doc,'stage')
                print(result,flush=True)
                errors+=int(result not in ('saved','unchanged'))
        except Exception as exc:
            print('Check failed',type(exc).__name__,getattr(exc,'code',''))
            errors+=1
        finally:
            time.sleep(1)
    if pilot and errors:
        print('Pilot stopped before saving any evidence.')
        return 1
    for doc in docs:
        result=send(doc,'stage')
        print(doc['store_id'],doc['trading_date'],result,flush=True)
        if result not in ('saved','unchanged'):
            return 1
    print('Finished. Revenue unchanged. Failed or skipped:',errors)
    return int(bool(errors))


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--pilot',action='store_true',help='Check all four reference days, then save evidence')
    parser.add_argument('--store',choices=['01584','02137','02136'])
    parser.add_argument('--start')
    parser.add_argument('--end')
    parser.add_argument('--stage',action='store_true')
    args=parser.parse_args()
    if args.pilot:
        if args.store or args.start or args.end or args.stage:
            parser.error('Use --pilot alone')
        return run(DAYS,pilot=True)
    if not args.store:
        parser.error('Choose --pilot or --store')
    last=date.fromisoformat(previous_trading_date())
    start=date.fromisoformat(args.start) if args.start else last
    end=date.fromisoformat(args.end) if args.end else start
    if end>last or not 0<=(end-start).days<31:
        parser.error('Select 1–31 closed days')
    return run([(args.store,(start+timedelta(days=i)).isoformat()) for i in range((end-start).days+1)],stage=args.stage)


if __name__=='__main__':
    try:
        sys.exit(main())
    except Exception as exc:
        print('Interrupted. Check saved days before retrying.',type(exc).__name__,getattr(exc,'code',''))
        sys.exit(1)
