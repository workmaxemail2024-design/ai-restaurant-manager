"""Read-only sample of same-order payment timing. No transaction IDs, names or card details."""
import re
import time
from decimal import Decimal
from datetime import datetime
from collections import Counter
import connector as c
from staging import get_final_journal

DAYS = [('02137','2026-11-28'),('02137','2026-12-17'),('01584','2026-12-15'),('02137','2026-12-02')]
def stamp(node):
    raw = (node.get('date') or '').strip()+' '+(node.get('time') or '').strip()
    for fmt in ('%d/%b/%Y','%d %b %Y','%Y-%m-%d','%d/%m/%Y','%d-%b-%Y','%Y%m%d','%d/%B/%Y'):
        for clock in ('%H:%M:%S','%H:%M:%S.%f','%H:%M'):
            try:
                return datetime.strptime(raw,fmt+' '+clock),clock=='%H:%M'
            except ValueError:
                pass
    return None,False

def tender(p):
    text = ' '.join(p.get(k,'') for k in ('method','cardtype','desc')).lower()
    hits = [label for label,pat in [('voucher','voucher'),('cash',r'\bcash\b'),('card','visa|mastercard|credit card|debit card|\\bcard\\b')] if re.search(pat,text)]
    return hits[0] if len(hits)==1 else 'unknown'

def relation(event,p):
    a,am=stamp(event)
    b,bm=stamp(p)
    if a is None or b is None: return 'time unknown'
    if am or bm:
        a,b=[t.replace(second=0,microsecond=0) for t in (a,b)]
    else:
        a,b=[t.replace(microsecond=0) for t in (a,b)]
    return 'after' if b>a else 'before' if b<a else 'same time'

def review(root):
    counts=Counter()
    for i,order in enumerate(root.findall('./orders/order'),1):
        payments=order.findall('./payments/payment')
        events=order.findall('./history/histdata')
        codes=[e.get('code','').strip().upper() for e in events]
        counts.update(k for k in codes if re.fullmatch('[A-Z_]{2,18}',k))
        for event,code in zip(events,codes):
            if code not in ('VOID','REFUND','REMITEMS','SERCHG','SPLITORD','EDITORD'): continue
            t=stamp(event)[0]
            print('Order sample',i,code,t.isoformat() if t else 'time unknown')
            if not payments: print('   No payment row in this order')
            for p in payments:
                status=p.get('status','').strip().lower()
                if status not in ('standard','refund'): status='other'
                value=p.get('value','').strip()
                amount=str(Decimal(value)) if re.fullmatch(r'-?\d{1,8}(?:\.\d{1,4})?',value) else 'unknown'
                pt=stamp(p)[0]
                print('  ',relation(event,p),pt.isoformat() if pt else '?',status,tender(p),amount)
    print('Codes',dict(counts))

def main():
    creds=c.load_credentials()
    for store,day in DAYS:
        print(store,day,flush=True)
        try:
            _,root,coverage=get_final_journal(creds,store,day)
            if coverage=='complete' and root is not None: review(root)
            else: print('No unique final journal')
        except Exception as exc:
            print('Check failed',type(exc).__name__)
        time.sleep(1)
    print('Finished. Repeated payments across events must not be added. No imports.')
if __name__=='__main__': main()
