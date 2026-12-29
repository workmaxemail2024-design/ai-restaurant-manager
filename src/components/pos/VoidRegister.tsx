import { OwnerEventLink } from "@/components/reports/owner/OwnerEventLink";
import { useMemo, useState, type ReactNode } from "react";
import { useReportEmailSource } from "@/components/reports/email/ReportEmailContext";
import { voidFields } from "../../../supabase/functions/_shared/reportEmail";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePersistentState } from "@/hooks/usePersistentState";
import { formatOrdinalDate, formatOrdinalRange } from "@/lib/ordinalDate";
import { dedupeExceptionEvents, voidDayStatus, VOID_STATUS_LABEL } from "@/lib/voidCalendar";
import { summariseVoids } from "@/lib/voidSummary";
import { cn } from "@/lib/utils";
import { EventMonthCalendar, EventRegisterControls } from "@/components/reports/EventRegisterCalendar";
import { useRestaurant } from "@/contexts/RestaurantContext";
import { useLocation } from "@/contexts/LocationContext";
import { useDateRange } from "@/contexts/DateRangeContext";
import { useLocations } from "@/hooks/useLocations";
import { usePermissions } from "@/hooks/usePermissions";
import { DateRangeSelector } from "@/components/DateRangeSelector";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { formatCurrency } from "@/lib/currency";
import { Button } from "@/components/ui/button";

type Event = Tables<"pos_exception_events">;
const value = (amount: number | null) => amount == null ? "Unavailable" : formatCurrency(amount);

function CaseDetails({ event }: { event: Event }) {
  const { hasPermission } = usePermissions();
  const canEdit = hasPermission("pos", "edit");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [resolution, setResolution] = useState("pending");
  const [request, setRequest] = useState(() => crypto.randomUUID());
  const queryClient = useQueryClient();
  const detail = useQuery({
    queryKey: ["void-order-detail", event.id], refetchInterval: 60000,
    queryFn: async () => {
      const match = await supabase.from("pos_void_order_history").select("void_order_id")
        .eq("restaurant_id",event.restaurant_id).eq("location_id",event.location_id)
        .eq("source_event_key",event.source_event_key).maybeSingle();
      if (match.error) throw match.error;
      if (!match.data) return null;
      const result = await supabase.from("pos_void_orders")
        .select("order_number,sale_date_text,sale_time_text,order_operator,void_operator,void_date_text,void_time_text,recorded_void_value_not_loss,void_reason,void_category,pos_void_order_items(*),pos_void_order_history(*)")
        .eq("id",match.data.void_order_id).eq("location_id",event.location_id).single();
      if (result.error) throw result.error;
      return result.data;
    }
  });
  const review = useQuery({
    queryKey: ["void-case-review", event.id], refetchInterval: 60000,
    queryFn: async () => {
      const r = await supabase.from("pos_exception_reviews").select("review_status,resolution,last_note,reviewed_by,reviewed_at").eq("event_id", event.id).maybeSingle();
      if (r.error) throw r.error;
      let reviewer: string | null = null;
      if (r.data?.reviewed_by) {
        const p = await supabase.from("profiles").select("full_name,email").eq("id", r.data.reviewed_by).maybeSingle();
        reviewer = p.data?.full_name || p.data?.email || "Reviewer name unavailable";
      }
      return { ...r.data, reviewer };
    }
  });
  const audit = useQuery({
    queryKey: ["void-case-notes",event.id], enabled: canEdit, refetchInterval: 60000,
    queryFn: async () => {
      const result = await supabase.from("pos_exception_review_audit")
        .select("id,note,created_at,review_status,resolution").eq("event_id",event.id)
        .order("created_at",{ascending:false});
      if (result.error) throw result.error;
      return result.data;
    }
  });
  async function save() {
    setSaving(true); setMessage("");
    try {
      const result = await supabase.functions.invoke("pos-exception-review", {body:{
        action:"review",event_id:event.id,request_id:request,status:resolution==="pending"?"reviewing":"resolved",resolution,note:note.trim()
      }});
      if (result.error || !result.data?.success) throw new Error();
      setNote(""); setRequest(crypto.randomUUID()); setMessage("Review saved."); await audit.refetch();
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["void-calendar"] }), queryClient.invalidateQueries({ queryKey: ["void-register"] })]);
    } catch { setMessage("Could not confirm the save. Retry to check or save this review."); }
    finally { setSaving(false); }
  }
  const order = detail.data;
  const fields = voidFields({ ...event, review_status: review.data?.review_status ?? null, resolution: review.data?.resolution ?? null, last_note: review.data?.last_note ?? null,
    reviewer: review.data?.reviewer ?? null, order: order ? { ...order, items: order.pos_void_order_items, history: order.pos_void_order_history } : null });
  const F = ({ label, children, strong }: { label: string; children: ReactNode; strong?: boolean }) =>
    <div className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className={cn("break-words", strong && "font-semibold")}>{children}</dd></div>;
  return <div className="space-y-3 border-t p-3">
    <OwnerEventLink event={event} />
    {detail.isError ? <p role="alert">Could not load order details.</p> : detail.isLoading ? <p>Checking order details…</p> : <>
      <dl className="grid grid-cols-1 gap-3 rounded-lg border-2 border-primary/40 bg-primary/5 p-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Void details">
        <F label="Trading date">{formatOrdinalDate(event.trading_date, true)}</F>
        <F label="Order / receipt" strong>{fields.orderNumber}</F>
        <F label="Recorded void value (not a loss)" strong>{value(fields.value)}</F>
        <F label="Order opened (date/time)">{fields.orderOpenedAt}</F>
        <F label="Order opened by (till login)" strong>{fields.orderOpenedBy}</F>
        <F label="Void recorded (date/time)">{fields.voidRecordedAt}</F>
        <F label="Void recorded by (till login)" strong>{fields.voidRecordedBy}{fields.hasJournal && !fields.sameLogin && <span className="ml-2 rounded border border-warning px-1.5 text-xs text-warning">Different login from order</span>}</F>
        <F label="Reason / category">{fields.reason}</F>
        <F label="Review">{review.isError ? "Could not load review" : fields.review}</F>
        <F label="Reviewed by (manager)">{review.isError ? "Unavailable" : fields.reviewer}{review.data?.reviewed_at ? ` · ${new Date(review.data.reviewed_at).toLocaleString("en-IE")}` : ""}</F>
      </dl>
      <p className="text-xs text-muted-foreground">Till logins are shown exactly as Captiva recorded them; a shared login does not identify a person. The reviewer is not a till operator.</p>
      {order ? <>
      <h4 className="font-medium">Items on the order</h4>
      <ul>{[...order.pos_void_order_items].sort((a,b)=>a.line_index-b.line_index).map(i=><li key={i.id}>{i.quantity ?? "Qty not recorded"} × {i.description || i.product_id || "Item not recorded"} · {value(i.line_value_not_loss)}</li>)}</ul>
      <h4 className="font-medium">Till history</h4>
      <ol>{[...order.pos_void_order_history].sort((a,b)=>a.event_index-b.event_index).map(h=><li key={h.id}>{[h.date_text,h.time_text].filter(Boolean).join(" ") || "Time not recorded"} · {h.code || "Code not recorded"} · Till login: {h.operator || "Not recorded"} · {value(h.recorded_value)}</li>)}</ol>
      </> : <p className="text-muted-foreground">Detailed order journal unavailable. The order number, who opened it, items and sequence of till actions are unknown.</p>}
    </>}
    <small>Case {event.id} · Source: {event.journal_filename}</small>
    {canEdit && <div className="space-y-2">
      <h4 className="font-medium">Manager review</h4>
      {audit.isError && <p role="alert">Could not load saved reviews.</p>}
      {audit.data?.map(entry=><p key={entry.id} className="text-sm">{new Date(entry.created_at).toLocaleString("en-IE")} · {entry.resolution?.replace(/_/g," ")} · {entry.note}</p>)}
      <label className="block">Outcome <select value={resolution} disabled={saving} onChange={e=>{setResolution(e.target.value);setRequest(crypto.randomUUID());}}>
        <option value="pending">Under review</option><option value="legitimate_cancellation">Legitimate cancellation</option>
        <option value="paid_in_pos">Paid at till</option><option value="confirmed_unpaid">Confirmed unpaid</option><option value="invalid_event">Invalid event</option>
      </select></label>
      <label className="block">Manager note<textarea className="block w-full rounded border p-2" rows={2} maxLength={4000} value={note} disabled={saving} onChange={e=>{setNote(e.target.value);setRequest(crypto.randomUUID());}} /></label>
      <Button disabled={saving || note.trim().length<5} onClick={save}>Save review</Button>
      <p role="status">{message}</p>
    </div>}
  </div>;
}

const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; };

type Reviewed = Event & { review_status: string | null; resolution: string | null };

async function attachReviews(rows: Event[]): Promise<Reviewed[]> {
  const map = new Map<string, { review_status: string; resolution: string | null }>();
  for (let i = 0; i < rows.length; i += 200) {
    const ids = rows.slice(i, i + 200).map((r) => r.id);
    const r = await supabase.from("pos_exception_reviews").select("event_id,review_status,resolution").in("event_id", ids);
    if (r.error) throw r.error;
    r.data.forEach((x) => map.set(x.event_id, x));
  }
  return rows.map((e) => ({ ...e, review_status: map.get(e.id)?.review_status ?? null, resolution: map.get(e.id)?.resolution ?? null }));
}

function VoidSummaryCards({ events, scopeLabel, coverageNote }: { events: Reviewed[]; scopeLabel: string; coverageNote: string }) {
  const summary = summariseVoids(events);
  const amount = summary.amountCents == null ? (summary.eventCount ? "Unavailable" : "—") : formatCurrency(summary.amountCents / 100);
  const amountNote = summary.eventCount === 0
    ? "No void events in this scope."
    : summary.missingAmountCount > 0
      ? `${summary.missingAmountCount} void event${summary.missingAmountCount === 1 ? "" : "s"} without an amount; excluded from the total.`
      : "Recorded original amounts only.";

  return <div className="space-y-2" aria-label="Void summary" aria-live="polite">
    <p className="text-xs text-muted-foreground">{scopeLabel}</p>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="rounded-lg border bg-card p-4">
        <p className="text-sm font-medium">Total Voids</p>
        <p className="mt-1 text-2xl font-semibold">{summary.eventCount}</p>
        <p className="text-xs text-muted-foreground">Deduplicated imported VOID events</p>
      </div>
      <div className="rounded-lg border bg-card p-4">
        <p className="text-sm font-medium">Total Recorded Void Amount <span className="text-xs font-normal text-muted-foreground">(not financial loss)</span></p>
        <p className="mt-1 text-2xl font-semibold">{amount}</p>
        <p className="text-xs text-muted-foreground">{amountNote}</p>
      </div>
    </div>
    <p className="text-xs text-muted-foreground">{coverageNote}</p>
  </div>;
}

export function VoidRegister() {
  const { currentRestaurant } = useRestaurant();
  const { selectedLocationId } = useLocation();
  const { startDate,endDate } = useDateRange();
  const { data: locations=[] } = useLocations();
  const { hasPermission } = usePermissions();
  const rid=currentRestaurant?.id;
  const k=(n:string)=>`voids:${n}:${rid ?? "none"}`;
  const [period,setPeriod] = usePersistentState<"calendar"|"all"|"range">(k("period"),"calendar");
  const [selectedDay,setSelectedDay] = useState(startDate);
  const [month,setMonth] = useState(startDate.slice(0,7));
  const [opened,setOpened] = useState<string|null>(null);
  const allowed=hasPermission("pos","view");
  const [y,m]=month.split("-").map(Number);
  const monthStart=`${month}-01`;
  const monthEnd=`${month}-${String(new Date(y,m,0).getDate()).padStart(2,"0")}`;
  const scopeIds = useMemo(()=>selectedLocationId ? [selectedLocationId] : locations.map(l=>l.id),[selectedLocationId,locations]);

  const calendar=useQuery({
    queryKey:["void-calendar",rid,selectedLocationId ?? "all",monthStart,monthEnd],
    enabled:!!rid && allowed && period==="calendar",refetchInterval:60000,
    queryFn:async()=>{
      const evs:Event[]=[];
      for(let offset=0;;offset+=1000){
        let q=supabase.from("pos_exception_events").select("*").eq("restaurant_id",rid!).eq("event_code","VOID")
          .gte("trading_date",monthStart).lte("trading_date",monthEnd).order("id").range(offset,offset+999);
        if(selectedLocationId) q=q.eq("location_id",selectedLocationId);
        const r=await q; if(r.error) throw r.error; evs.push(...r.data); if(r.data.length<1000) break;
      }
      let sq=supabase.from("pos_captiva_daily_sources").select("location_id,trading_date,journal_coverage,observed_at")
        .eq("restaurant_id",rid!).gte("trading_date",monthStart).lte("trading_date",monthEnd).order("observed_at",{ascending:false});
      if(selectedLocationId) sq=sq.eq("location_id",selectedLocationId);
      const src=await sq; if(src.error) throw src.error;
      const latest=new Map<string,string>();
      src.data.forEach(s=>{const key=`${s.location_id}|${s.trading_date}`; if(!latest.has(key)) latest.set(key,s.journal_coverage);});
      return { events: dedupeExceptionEvents(await attachReviews(evs)), coverage: latest };
    }
  });

  const listQ=useQuery({
    queryKey:["void-register",rid,selectedLocationId ?? "all",period,period==="range"?startDate:period==="calendar"?selectedDay:"history",period==="range"?endDate:""],
    enabled:!!rid && allowed && period!=="calendar",refetchInterval:60000,
    queryFn:async()=>{
      const rows:Event[]=[];
      for(let offset=0;;offset+=500){
        let q=supabase.from("pos_exception_events").select("*").eq("restaurant_id",rid!).eq("event_code","VOID")
          .order("trading_date",{ascending:false}).order("source_time_text",{ascending:false}).order("id").range(offset,offset+499);
        if(selectedLocationId) q=q.eq("location_id",selectedLocationId);
        if(period==="range") q=q.gte("trading_date",startDate).lte("trading_date",endDate);
        const result=await q;
        if(result.error) throw result.error;
        rows.push(...result.data);
        if(result.data.length<500) return attachReviews(rows).then(dedupeExceptionEvents);
      }
    }
  });

  const emailRange = period==="all" ? null : period==="range" ? { start:startDate, end:endDate } : { start:monthStart, end:monthEnd };
  useReportEmailSource("voids", { kind:"voids", range: emailRange, periodLabel: emailRange ? formatOrdinalRange(emailRange.start, emailRange.end) : "All recorded dates" });
  if(!allowed) return <p>POS viewing permission is required to see void records.</p>;
  const today=todayIso();
  const dayInfo=(date:string)=>{
    const evs=(calendar.data?.events??[]).filter(e=>e.trading_date===date);
    const complete=new Set(scopeIds.filter(l=>calendar.data?.coverage.get(`${l}|${date}`)==="complete"));
    return { ...voidDayStatus({ date, today, locationIds: scopeIds, completeLocationIds: complete, eventStatuses: evs.map(e=>e.review_status) }), evs, complete: complete.size };
  };
  const sel = period==="calendar" && selectedDay.startsWith(month) ? dayInfo(selectedDay) : null;
  const summaryEvents = period === "calendar"
    ? calendar.data && !calendar.isLoading && !calendar.isError && sel ? sel.evs : undefined
    : listQ.data && !listQ.isLoading && !listQ.isError ? listQ.data : undefined;
  const summaryScope = period === "calendar"
    ? `Selected day: ${formatOrdinalDate(selectedDay, true)}`
    : period === "range"
      ? `Selected range: ${formatOrdinalRange(startDate, endDate)}`
      : "All recorded dates";
  const summaryCoverage = period === "calendar"
    ? sel && scopeIds.length > 0 && sel.complete === scopeIds.length
      ? "Complete journal received for this day; amounts remain recorded void values, not loss."
      : "Journal coverage is not confirmed complete for this day; totals may not include every void."
    : "Recorded imported VOID events only; journal coverage may be incomplete, so missing voids are not counted as zero.";
  const caseList=(rows:Reviewed[])=>rows.map(e=><article key={e.id} className="rounded-lg border">
    <button type="button" className="w-full text-left p-3 min-h-11" aria-expanded={opened===e.id} onClick={()=>setOpened(opened===e.id?null:e.id)}>
      <strong>{formatOrdinalDate(e.trading_date, true)} · {e.source_time_text || "Time unavailable"}</strong> · {locations.find(l=>l.id===e.location_id)?.name || "Location"} · Void recorded by (till login): {e.source_operator || "Not recorded"} · {value(e.original_amount)}
      {" "}<span className={cn("rounded px-1.5 text-xs border", e.review_status==="resolved" ? "border-primary/60 text-primary" : "border-destructive text-destructive")}>{e.review_status==="resolved" ? `Resolved${e.resolution ? " · "+e.resolution.replace(/_/g," ") : ""}` : e.review_status==="reviewing" ? "Under review" : "Not reviewed"}</span>
      {" "}<span className="underline">{opened===e.id?"Close case":"View case"}</span>
    </button>{opened===e.id && <CaseDetails event={e} />}
  </article>);

  return <section className="space-y-3">
    <h2 className="text-lg font-semibold">Till void register</h2>
    <EventRegisterControls period={period} onPeriodChange={(next)=>{setPeriod(next);setOpened(null);}} rangeControl={<DateRangeSelector weekStartsOn={1} />} />
    <p className="text-sm text-muted-foreground">Checks for imported events every minute while open. Till values alone do not establish a loss.</p>

    {summaryEvents && <VoidSummaryCards events={summaryEvents} scopeLabel={summaryScope} coverageNote={summaryCoverage} />}

    {period==="calendar" ? <>
      {calendar.isError ? <p role="alert">Could not load the void calendar. Nothing has changed — it will retry.</p> :
        <EventMonthCalendar month={month} selectedDay={selectedDay} eventNoun={{ singular: "void", plural: "voids" }} loading={calendar.isLoading}
          onMonthChange={setMonth} onSelectDay={(date)=>{setSelectedDay(date);setOpened(null);}} countForDay={(date)=>dayInfo(date).total} />}
      {sel && <div className="space-y-2">
        <h3 className="font-medium">{formatOrdinalDate(selectedDay,true)} — {VOID_STATUS_LABEL[sel.status]}</h3>
        <p className="text-sm text-muted-foreground">{sel.total} void{sel.total===1?"":"s"}{sel.open ? ` · ${sel.open} open` : ""} · complete journal received for {sel.complete} of {scopeIds.length} restaurant{scopeIds.length===1?"":"s"}.</p>
        {sel.total===0 && <p>No imported VOID events for this day.{sel.status!=="clear" && " Journal coverage is not confirmed complete, so voids may be missing."}</p>}
        {caseList([...sel.evs].sort((a,b)=>(a.source_time_text??"").localeCompare(b.source_time_text??"")))}
      </div>}
      {period==="calendar" && !selectedDay.startsWith(month) && <p className="text-sm text-muted-foreground">Selected day {formatOrdinalDate(selectedDay)} is in another month. Pick a day above.</p>}
    </> : listQ.isError ? <p role="alert">Could not load the void register.</p> : listQ.isLoading ? <p>Loading voids…</p> : <>
      <p>{listQ.data?.length} recorded VOID events</p>
      {!listQ.data?.length && <p>No imported VOID events for this selection. Journal coverage may be incomplete.</p>}
      {caseList(listQ.data ?? [])}
    </>}
  </section>;
}
