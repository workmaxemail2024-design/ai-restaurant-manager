"""Read-only dashboard coverage. No journal imports, staff data or financial amounts."""
from collections import Counter
from datetime import date, datetime, timedelta
from calendar import monthrange
import time
import connector as c


def find_sheets(x):
    if isinstance(x,dict):
        for k,v in x.items():
            if k.lower()=='cashsheets':
                yield v
            else:
                yield from find_sheets(v)
    elif isinstance(x,list):
        for v in x:
            yield from find_sheets(v)


def rows(v):
    if isinstance(v,list):
        for item in v:
            yield from rows(item)
    elif isinstance(v,dict):
        if any(k in v for k in ('certified','cdindex','cdshiftindex')):
            yield v
        else:
            for obj in v.values():
                yield from rows(obj)


def flag(v):
    s=str(v).lower().strip()
    if s in ('true','yes','1'): return 'yes'
    if s in ('false','no','0'): return 'no'
    return '?'


def inspect_day(d):
    fields=list(find_sheets(d))
    items=[x for f in fields for x in rows(f)]
    if not items:
        return 'unrecognised' if any(fields) else 'no sheet listed'
    flags={flag(i.get('certified')) for i in items}
    if flags=={'yes'}: return 'certified'
    if flags=={'no'}: return 'uncertified'
    return 'mixed/unknown'


def main():
    creds=c.load_credentials()
    for store in ('02137','01584','02136'):
        print('Store',store,flush=True)
        for month in range(12,0,-1):
            start=date(2026,month,1)
            end=min(date(2026,month,monthrange(2026,month)[1]),date(2026,12,19))
            time.sleep(1)
            try:
                reply=c.captiva_request(creds,'get_api_stores_dashboard',store,
                    start_date=start.strftime('%d/%b/%Y').lower(),end_date=end.strftime('%d/%b/%Y').lower())
                days={}
                for d in reply.get('dashboards') or []:
                    dt=datetime.strptime(d['dashdate'].strip(),'%d %b %Y').date()
                    if not start<=dt<=end or dt in days:
                        raise ValueError()
                    days[dt]=inspect_day(d)
                counts=Counter(days.values())
                counts['day not returned']=(end-start).days+1-len(days)
                print(start.strftime('%Y-%m'),dict(counts),flush=True)
                if counts['certified'] or counts['mixed/unknown']:
                    print('Certified day numbers:',sorted(dt.day for dt,s in days.items() if s=='certified'),
                          'Mixed/unknown:',sorted(dt.day for dt,s in days.items() if s=='mixed/unknown'))
                for dt in [date(2026,11,8),date(2026,11,28),date(2026,12,17)]:
                    if start<=dt<=end:
                        print(dt,days.get(dt,'day not returned'))
            except Exception as exc:
                print(start.strftime('%Y-%m'),'unverified',type(exc).__name__)
                break
    print('Finished. Dashboard flags only. No imports.')


if __name__=='__main__':
    main()
