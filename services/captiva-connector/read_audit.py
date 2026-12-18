"""One-off Captiva v1.2 read audit. No writes or individual values in output."""
import json, re, time, urllib.request
from collections import Counter
import connector as c

DAY = "16/dec/2026"
DATES = dict(start_date=DAY, end_date=DAY)
def names(fields):
    return " ".join(sorted({k for k in fields if re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]{0,62}", k)}))

def shape(obj):
    keys = set()
    if isinstance(obj, dict):
        for k,v in obj.items():
            if v is not None and v != "" and v != []:
                keys.add(k)
                keys.update(shape(v))
    elif isinstance(obj, list):
        for v in obj:
            keys.update(shape(v))
    return keys

def run():
    creds = c.load_credentials()
    try:
        body = dict(creds,api_request="get_api_stores",stores=[])
        req = urllib.request.Request(c.API_URL,data=json.dumps(body).encode(),headers={"Content-Type":"application/json","Accept":"application/json"})
        with urllib.request.urlopen(req,timeout=c.TIMEOUT) as response:
            data=json.load(response)
        print("Store directory", "success" if data.get("result")=="success" else "check response",len(data.get("stores") or []))
    except Exception as e:
        print("Store directory",type(e).__name__)
    seen=set()
    for store in c.STORES:
        print("\n",store,DAY,flush=True)
        def read(method, **params):
            time.sleep(1)
            try:
                return c.captiva_request(creds,"get_api_"+method,store,**params)
            except Exception as e:
                print(method,"request failed or unexpected response",type(e).__name__)
        for method in ("stores_dashboard","stores_busmgr_dashboard","stock_config"):
            result=read(method,**({} if method=="stock_config" else DATES))
            if result is not None:
                fields=names(shape(result)-{"storeid"})
                print(method,fields if fields not in seen else "same fields as above")
                if fields: seen.add(fields)
        listing=read("stored_journal_list")
        matches=[]
        if listing is not None:
            rows=listing.get("journals") or []
            matches=[j for j in rows if str(j.get("journal_date")).strip().lower()==DAY.replace("/"," ") and j.get("istemp") is False]
            print("Listed",len(rows),"final matches",len(matches))
        def inspect(label, doc):
            if doc is None: return
            if not doc.get("journalready") or not doc.get("journaldata"):
                print(label,"no ready journal")
                return
            try:
                root=c.decode_journal(doc)
            except Exception:
                print(label,"decode failed")
                return
            print(label,"decoded",len(root.findall("./orders/order")),"orders")
            groups={}
            codes=Counter()
            for node in root.iter():
                key=node.tag.lower()
                if key=="histdata": codes[node.get("code","")]+=1
                if re.search("order|header|histdata|product|payment|tender|cash|drawer|refund|payout|discount|void|systemevent|delivery",key):
                    groups.setdefault(key,set()).update(k for k,v in node.attrib.items() if v.strip())
            print("History codes",names(codes))
            for key,fields in sorted(groups.items()):
                line=names([key])+" "+names(fields)
                if line not in seen:
                    print(line)
                    seen.add(line)
        inspect("By date",read("store_journal",start_date=DAY))
        if len(matches)==1 and matches[0].get("journal_name"):
            inspect("By ID",read("store_journal_byid",journal_id=matches[0]["journal_name"]))
        else:
            print("By ID skipped, no unique final file")
    print("Finished. Repeated field lists printed once. No imports.")
if __name__=="__main__":
    run()
