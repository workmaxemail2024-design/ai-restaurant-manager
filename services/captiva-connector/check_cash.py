"""Read-only Business Manager check and aggregate tender cross-check."""
import json, urllib.request, urllib.error, re, time
from collections import Counter
from decimal import Decimal
import connector as c

def business(creds, store):
    body=dict(api_userid=creds["api_userid"],api_pass=creds["api_pass"],
              api_request="get_api_stores_busmgr_dashboard",stores=[{"id":store}],
              start_date="16/dec/2026",end_date="16/dec/2026")
    req=urllib.request.Request(c.API_URL,data=json.dumps(body).encode(),
        headers={"Accept":"application/json","Content-Type":"application/json"})
    with urllib.request.urlopen(req,timeout=c.TIMEOUT) as response:
        obj=json.load(response)
    code=str(obj.get("resultcode",""))
    print(store,"result", "success" if obj.get("result")=="success" else "check",
          code if re.fullmatch("[0-9]{1,10}",code) else "unknown",
          "store errors",bool(obj.get("storeerrors")))
    rows=obj.get("bmdata")
    if not isinstance(rows,list):
        print("No bmdata array. Has stores array:",isinstance(obj.get("stores"),list))
        return
    selected=[r for r in rows if r.get("storeid")==store]
    print("bmdata rows",len(rows),"matching",len(selected),"data",sum(str(r.get("status")).lower()=="data" for r in selected))
    keys={k for r in selected for k,v in r.items() if v is not None and v!="" and re.fullmatch("[a-zA-Z_]{1,48}",k)}
    print("Fields",*sorted(keys))

def tender(creds):
    doc=c.captiva_request(creds,"get_api_store_journal","02137",start_date="28/nov/2026")
    if not doc.get("journalready"):
        print("28 Nov journal unavailable")
        return
    root=c.decode_journal(doc)
    groups=Counter()
    counts=Counter()
    ids={}
    for p in root.findall("./orders/order/payments/payment"):
        status=(p.get("status") or "").lower().strip()
        if status not in ("standard","refund"): status="other"
        pair=(p.get("method",""),p.get("cardtype",""))
        label=" ".join((*pair,p.get("desc",""))).lower()
        kind=next((x for x in ("voucher","cash","visa","mastercard","card") if x in label),"unknown")
        key=(status,kind,ids.setdefault(pair,len(ids)+1))
        value=Decimal(p.get("value",""))
        if not value.is_finite(): raise ValueError()
        counts[key]+=1
        groups[key]+=value
    print("Maximilians 28 Nov - journal payment rows, unverified")
    for k in sorted(groups): print(*k,counts[k],"rows EUR",groups[k])
    print("Cash sheet comparison targets: Visa 5196.05, cash 2177.70, voucher 250.00")
    print("Standard row sum",sum(v for k,v in groups.items() if k[0]=="standard"),"cash sheet 7623.75")

def main():
    creds=c.load_credentials()
    for store in c.STORES:
        try: business(creds,store)
        except urllib.error.HTTPError as e: print(store,"HTTP",e.code)
        except Exception as e: print(store,type(e).__name__)
        time.sleep(1)
    try: tender(creds)
    except Exception as e: print("Tender check",type(e).__name__)
    print("Finished. No imports.")
if __name__=="__main__": main()
