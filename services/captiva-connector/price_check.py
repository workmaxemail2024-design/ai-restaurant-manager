"""Compare Captiva product amount candidates. Read-only, no customer or staff data."""
from decimal import Decimal, InvalidOperation
from connector import load_credentials
from staging import get_final_journal, dashboard

FIELDS = ('sellprice', 'price', 'ssdt_item_val', 'listprice')
SAMPLE = ('10000410','10000683','10000014','10000012','10000555','10000926')


def number(item, field):
    try:
        v = Decimal(item.get(field, ''))
        return v if v.is_finite() else None
    except InvalidOperation:
        return None


def report(root):
    groups = {'ALL': []}
    skipped = 0
    for order in root.findall('./orders/order'):
        header = order.find('./header')
        if header is None or header.get('orderstatus', '').strip().lower() not in ('std', ''):
            skipped += 1
            continue
        for item in order.findall('./products/product'):
            qty = number(item, 'qty')
            row = [qty]
            for field in FIELDS:
                value = number(item, field)
                row.extend([value, None if qty is None or value is None else qty * value])
            groups['ALL'].append(row)
            pid = item.get('prodid')
            if pid in SAMPLE:
                groups.setdefault(pid, []).append(row)
    print('Excluded orders', skipped, 'Missing values shown as ?')
    print('Product lines qty', ' '.join(f + ' qty*' + f for f in FIELDS))
    for label, rows in groups.items():
        totals = ['?' if None in col else format(sum(col), 'f') for col in zip(*rows)]
        print(label, len(rows), *totals)


def main():
    creds = load_credentials()
    for store, day in [('01584','2026-09-14'), ('01584','2026-09-01'), ('02137','2026-06-07'), ('02136','2026-12-16')]:
        print(store, day)
        try:
            _, root, coverage = get_final_journal(creds, store, day)
            if root is None:
                print(coverage)
                continue
            report(root)
            print('Dashboard gross', dashboard(creds, store, day)['official_gross'])
        except Exception as exc:
            print('Check failed', type(exc).__name__)
    print('Read only. No imports.')


if __name__ == '__main__':
    main()
