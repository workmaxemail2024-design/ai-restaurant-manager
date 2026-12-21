"""Read-only Gourmet Pizza channel audit. Aggregate codes only, no raw customer or payment data."""
import re
import time
from collections import Counter
import connector
from staging import get_final_journal

DAYS = '0119 0413 0525 1022 1109 1121 1210 1213 1214 1216 1217 1218 1219'.split()
LABELS = {'justeat':'JustEat','justeatie':'JustEat','website':'website','web':'web','online':'online',
          'captiva':'Captiva','captivapos':'CaptivaPOS','delivery':'delivery','deliver':'deliver',
          'collection':'collection','collect':'collect','pickup':'pickup','takeaway':'takeaway',
          'takeout':'takeout','sitdown':'sitdown','dinein':'dine-in','eatin':'eat-in',
          'restaurant':'restaurant','finedining':'fine-dining','table':'table','phone':'phone',
          'walkin':'walk-in','deliveroo':'Deliveroo','ubereats':'UberEats','counter':'counter'}
FIELDS = ('ordtype','ifsrc','channel','ordertype','order_type','ordsource','ordersource',
          'service_type','servicetype','fulfilment','fulfillment','deliverytype','delivery_type',
          'platform','provider','source','delivery','collection','takeaway','dinein','online','weborder',
          'isdelivery','iscollection','istakeaway','isdinein','isweborder','iswebsite','isonline')
def clean(value):
    v=value.strip().lower()
    key=re.sub(r'[ _.-]','',v)
    if key in LABELS:
        return LABELS[key]
    if re.fullmatch(r'[0-9]{1,3}|true|false|yes|no|[a-z]{1,3}',v):
        return v
    return 'other' if v else '-'

def inspect(root):
    counts=Counter()
    for order in root.findall('./orders/order'):
        h=order.find('header')
        if h is None or h.get('orderstatus','').strip().lower() not in ('','std'):
            counts['excluded status']+=1
            continue
        ev={e.get('code','').upper() for e in order.findall('./history/histdata')}
        if 'VOID' in ev:
            counts['excluded void']+=1
            continue
        counts['included']+=1
        flags=' '.join(k for k,code in [('API','APIORDERACCEPT'),('driver','DRIVERSTN'),('FD','FDORDER')] if code in ev) or 'none'
        typ=clean(h.get('ordtype',''))
        src=clean(order.get('ifsrc','') or h.get('ifsrc',''))
        counts['ordtype='+typ+' ifsrc='+src+' | '+flags]+=1
        markers=set()
        for elem in order.iter():
            tag=elem.tag.lower()
            if tag in ('customer','address','contact','notes','note','driver'):
                continue
            for field,value in elem.attrib.items():
                k=field.lower()
                if not value.strip(): continue
                if k in FIELDS and k not in ('ordtype','ifsrc'):
                    markers.add('field '+k+'='+clean(value))
                if tag in ('payment','histdata','order','header','product','sessionproduct') and k in ('desc','description','method','cardtype','ifsrc','provider','source','ordtype','platform','channel'):
                    for name,pattern in [('JustEat',r'\bjust[ ._-]*eat\b'),('website',r'\bweb[ -]?site\b'),('online',r'\bonline\b'),('delivery',r'\bdelivery\b'),('collection',r'\bcollection\b'),('dine-in',r'\b(?:eat|dine)[ -]?in\b'),('takeaway',r'\btake[ -]?away\b')]:
                        if re.search(pattern,value,re.I):
                            markers.add('hint '+tag+'.'+k+' '+name)
            if tag in FIELDS:
                markers.add('tag '+tag)
        for marker in markers:
            counts[marker]+=1
    return counts

def main():
    creds=connector.load_credentials()
    total=Counter()
    for md in DAYS:
        day='2026-'+md[:2]+'-'+md[2:]
        try:
            _,root,coverage=get_final_journal(creds,'02136',day)
            if coverage!='complete' or root is None:
                print(day,'no unique final journal',flush=True)
            else:
                result=inspect(root)
                total.update(result)
                print(day,result['included'],'included',flush=True)
        except Exception as exc:
            print(day,'unavailable',type(exc).__name__,flush=True)
        time.sleep(1)
    for k,n in total.most_common():
        print(k,n)
    print('Hints overlap. Read only. No imports.')
if __name__=='__main__':
    main()
