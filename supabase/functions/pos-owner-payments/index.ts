import {createClient} from "https://esm.sh/@supabase/supabase-js@2.86.0";
const json=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
const encoder=new TextEncoder(),hex=/^[a-f0-9]{64}$/,uid=/^[0-9a-f-]{36}$/i,store=/^[0-9]{5}$/,day=/^\d{4}-\d{2}-\d{2}$/;
Deno.serve(async req=>{
 if(req.method!=="POST")return json({success:false,error:"POST required"},405);
 const secret=Deno.env.get("CAPTIVA_INGEST_HMAC_KEY")||"";
 if(secret.length<48)return json({success:false,error:"Signing not configured"},503);
 const ts=req.headers.get("x-captiva-timestamp")||"",requestId=req.headers.get("x-captiva-request-id")||"",sig=req.headers.get("x-captiva-signature")||"",mode=req.headers.get("x-captiva-mode")||"";
 if(!/^\d{10}$/.test(ts)||Math.abs(Date.now()/1000-Number(ts))>300||!uid.test(requestId)||!hex.test(sig)||!["preview","stage"].includes(mode))return json({success:false,error:"Invalid request headers"},401);
 const raw=await req.text();if(encoder.encode(raw).length>1048576)return json({success:false,error:"Too large"},413);
 const key=await crypto.subtle.importKey("raw",encoder.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
 const ok=await crypto.subtle.verify("HMAC",key,Uint8Array.from(sig.match(/../g)!,x=>parseInt(x,16)),encoder.encode(ts+"."+requestId+"."+mode+"."+raw));
 if(!ok)return json({success:false,error:"Invalid signature"},401);
 let doc:any;try{doc=JSON.parse(raw)}catch{return json({success:false,error:"Invalid JSON"},400)}
 const exact=(obj:any,fields:string)=>obj && typeof obj==="object" && Object.keys(obj).sort().join(",")===fields;
 const label=(v:unknown)=>v===null||typeof v==="string"&&v.length<=80&&!/[\x00-\x1f]/.test(v);
 const time=(v:unknown)=>v===null||typeof v==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(v)&&Number.isFinite(Date.parse(v));
 const validEvent=(e:any)=>exact(e,"at,code,event_key,operator")&&time(e.at)&&label(e.operator)&&typeof e.code==="string"&&/^[A-Z0-9_]{1,50}$/.test(e.code)&&(e.event_key===null||hex.test(e.event_key));
 const validPayment=(p:any)=>exact(p,"amount,at,method,operator,status")&&time(p.at)&&label(p.operator)&&["standard","refund","other"].includes(p.status)&&["cash","card","voucher","unknown"].includes(p.method)&&typeof p.amount==="string"&&/^-?\d{1,8}\.\d{2}$/.test(p.amount);
 const validOrder=(o:any)=>exact(o,"events,opener,order_key,order_number,payments")&&hex.test(o.order_key)&&label(o.opener)&&label(o.order_number)&&Array.isArray(o.events)&&o.events.every(validEvent)&&Array.isArray(o.payments)&&o.payments.every(validPayment);
 if(!exact(doc,"kind,orders,store_id,trading_date")||doc?.kind!=="payment_evidence_v1"||!store.test(doc.store_id)||!day.test(doc.trading_date)||!Array.isArray(doc.orders)||!doc.orders.every(validOrder)||new Set(doc.orders.map((o:any)=>o.order_key)).size!==doc.orders.length)return json({success:false,error:"Invalid evidence"},422);
 const admin=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false}});
 const {data,error}=await admin.rpc("capture_owner_payments",{p_store:doc.store_id,p_day:doc.trading_date,p_orders:doc.orders,p_request:requestId,p_preview:mode==="preview"});
 if(error)return json({success:false,error:"Evidence rejected"},409);
 return json({success:true,result:data,revenue_changed:false});
});