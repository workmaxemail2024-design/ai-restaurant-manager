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
 const valid=(r:any)=>exact(r,"cents,key,number,provider,service")&&typeof r.key==="string"&&hex.test(r.key)&&
 (r.number===null||typeof r.number==="string"&&r.number.length<=80)&&
 Number.isSafeInteger(r.cents)&&r.cents>=0&&["dine_in","collection","delivery","takeaway","unknown"].includes(r.service)&&
 ["just_eat","website","other_online","unknown"].includes(r.provider);
 if(!exact(doc,"kind,rows,store_id,trading_date")||doc.kind!=="gpf_split_v1"||doc.store_id!=="02136"||!day.test(doc.trading_date)||!Array.isArray(doc.rows)||doc.rows.length>3000||!doc.rows.every(valid))return json({success:false,error:"Invalid breakdown"},422);
 const admin=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false}});
 const {data,error}=await admin.rpc("capture_gpf_split",{p_day:doc.trading_date,p_rows:doc.rows,p_request:requestId,p_preview:mode==="preview"});
 if(error)return json({success:false,error:"Rejected"},409);
 return json({success:true,result:data,revenue_changed:false});
});