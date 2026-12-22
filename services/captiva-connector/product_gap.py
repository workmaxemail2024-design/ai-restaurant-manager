"""Read-only gross-to-product check. Prints aggregates only, never raw XML."""
from collections import Counter
from decimal import Decimal
from datetime import datetime
import time
from staging import get_final_journal, api_day
from connector import captiva_request, load_credentials


def amount(v):
    x = Decimal(str(v))
    if not x.is_finite() or x != x.quantize(Decimal('.01')):
        raise ValueError('Unusable amount')
    return x


def inspect(root):
    totals = Counter()
    by_type = {}
    for o in root.findall('./orders/order'):
        h = o.find('header')
        if h is None:
            raise ValueError('Missing header')
        status = h.get('orderstatus', '').strip().lower()
        lines = sum((amount(i.get('sellprice')) for i in o.findall('./products/product')), Decimal(0))
        if status == 'void':
            totals['void_lines'] += lines
            continue
        if status not in ('std', ''):
            raise ValueError('Unrecognised order')
        kind = h.get('ordtype', '').strip().lower()
        if kind not in ('eat','take','col','del'):
            kind = 'other'
        standard = Decimal(0)
        for p in o.findall('./payments/payment'):
            state = p.get('status','').strip().lower()
            if state == 'standard':
                standard += amount(p.get('value'))
            elif state == 'refund':
                totals['marked_refund'] += amount(p.get('value'))
            else:
                totals['other_rows'] += 1
        totals['orders'] += 1
        totals['lines'] += lines
        totals['standard'] += standard
        diff = standard - lines
        if diff:
            by_type.setdefault(kind, Counter())[diff] += 1
    return totals, by_type


def check(creds, store, day):
    _, root, coverage = get_final_journal(creds, store, day)
    if root is None:
        print(coverage)
        return
    t, diffs = inspect(root)
    result = captiva_request(creds,'get_api_stores_dashboard',store,start_date=api_day(day),end_date=api_day(day))
    expected = datetime.strptime(day,'%Y-%m-%d').strftime('%d %b %Y').lower()
    d, = [v for v in result['dashboards'] if v['dashdate'].strip().lower() == expected]
    k = d['report']['kpis']
    gross = amount(k['gross_all_sales'])
    print('orders',t['orders'],'dashboard',k['total_all_std_orders'],'products',t['lines'],'gross',gross,'gap',gross-t['lines'],'void lines excluded',t['void_lines'])
    print('Standard payments',t['standard'],'refund marked',t['marked_refund'],'other payment rows',t['other_rows'])
    print('Dashboard', ' '.join(key+'='+str(amount(k[key]) if k.get(key) is not None else '?') for key in ('total_svc_value','total_svc_topup_value','total_all_discounts','total_all_deposit_values')))
    for kind, counts in sorted(diffs.items()):
        print(kind,'orders differing',sum(counts.values()),'payments minus products',sum(v*n for v,n in counts.items()),'frequent gaps',[(str(v),n) for v,n in counts.most_common(4)])


if __name__ == '__main__':
    creds = load_credentials()
    for store, day in [('01584','2026-09-14'),('01584','2026-09-01'),('02137','2026-06-07'),('02136','2026-12-16'),('02136','2026-12-19')]:
        print(store, day, flush=True)
        try:
            check(creds,store,day)
        except Exception as exc:
            print('Incomplete check',type(exc).__name__)
        time.sleep(0.5)
    print('Read only. No imports.')
