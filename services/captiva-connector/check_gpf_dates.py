"""Read-only availability check of GPF's 264 outstanding trading dates on 27 Dec 2026."""
from collections import Counter, defaultdict
from datetime import date
import time
from connector import captiva_request, decode_journal, load_credentials
from staging import JOURNAL_NAME

STORE = '02136'
DAYS = [[2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,26,27,28,29,30,31],[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28],[1,2,5,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31],[1,2,3,4,5,6,7,8,9,10,11,12,20,21,22,23,24,25,26,27,28,29,30],[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24],[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30],[1,2,3,4,5,6,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31],[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,24,25,26,27,28,29,30,31],[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,26],[5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,29,30,31],[1,2,3,4,5,6,7,8,16,17,18,19,20,28,29,30],[7]]
DATES = [date(2026,m,d) for m,days in enumerate(DAYS,1) for d in days]


def index(creds):
    rows = captiva_request(creds,'get_api_stored_journal_list',STORE).get('journals')
    if not isinstance(rows,list) or not rows:
        raise ValueError('No valid listing')
    files = defaultdict(list)
    for row in rows:
        if row.get('istemp') is False:
            files[str(row.get('journal_date') or '').strip().lower()].append(row.get('journal_name'))
    return {d: files[d.strftime('%d %b %Y').lower()] for d in DATES}


def check(creds,d,files):
    if len(files)>1:
        return 'Multiple finals'
    if files:
        if not JOURNAL_NAME.fullmatch(str(files[0])):
            return 'Unexpected filename'
        result = captiva_request(creds,'get_api_store_journal_byid',STORE,journal_id=files[0])
    else:
        result = captiva_request(creds,'get_api_store_journal',STORE,start_date=d.strftime('%d/%b/%Y').lower())
    if not files and result.get('journalready') is False and str(result.get('journalcode'))=='128393':
        return 'No data returned'
    root = decode_journal(result)
    orders = root.findall('./orders/order')
    if not orders or not any(o.find('./products/product') is not None for o in orders):
        return 'No product detail'
    return 'Final readable' if files else 'Readable by date only'


def run(creds):
    listing = index(creds)
    print('Gourmet 02136 |',len(DATES),'dates | unique final listed:',sum(len(v)==1 for v in listing.values()),flush=True)
    totals = Counter()
    months = defaultdict(Counter)
    failures = 0
    for i,d in enumerate(DATES,1):
        try:
            time.sleep(1)
            label = check(creds,d,listing[d])
            failures = 0
        except Exception:
            failures += 1
            label = 'Read error'
        totals[label] += 1
        months[d.strftime('%b')][label] += 1
        if i%20==0:
            print('Checked',i,'of',len(DATES),flush=True)
        if failures >= 5:
            print('Stopped after five consecutive read errors.')
            break
    print('RESULTS')
    for month,c in months.items():
        print(month,dict(c))
    print('Total',dict(totals),'Unchecked',len(DATES)-sum(totals.values()))
    print('Read only. No imports.')


if __name__ == '__main__':
    try:
        run(load_credentials())
    except Exception as exc:
        print('Unable to complete check:',type(exc).__name__,'No imports.')
