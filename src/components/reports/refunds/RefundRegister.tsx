import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useReportEmailSource } from "@/components/reports/email/ReportEmailContext";
import { usePersistentState } from "@/hooks/usePersistentState";
import { formatOrdinalDate, formatOrdinalRange, monthLabel } from "@/lib/ordinalDate";
import { monthGrid } from "@/lib/voidCalendar";
import { cleanRefunds, refundDayStatus, refundReviewLabel, buildRefundsSnapshot, REFUND_STATUS_LABEL, type RefundDayStatus, type RefundEvent } from "@/lib/refundRegister";
import { cn } from "@/lib/utils";
import { useRestaurant } from "@/contexts/RestaurantContext";
import { useLocation } from "@/contexts/LocationContext";
import { useDateRange } from "@/contexts/DateRangeContext";
import { useLocations } from "@/hooks/useLocations";
import { usePermissions } from "@/hooks/usePermissions";
import { DateRangeSelector } from "@/components/DateRangeSelector";
import { supabase } from "@/integrations/supabase/client";
import { formatCurrency } from "@/lib/currency";
import { Button } from "@/components/ui/button";

const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; };
const STYLE: Record<RefundDayStatus, string> = {
  refunds: "bg-warning/15 border-warning text-warning-foreground",
  clear: "bg-primary/10 border-primary/60 text-primary",
  partial: "bg-muted/40 border-warning/60 text-muted-foreground",
  missing: "bg-muted/40 border-border text-muted-foreground",
  future: "bg-background border-dashed border-border text-muted-foreground",
};
const MARK: Record<RefundDayStatus, string> = { refunds: "", clear: "✓", partial: "½", missing: "?", future: "" };
const COLS = "id,location_id,trading_date,source_event_key,event_code,source_time_text,source_operator,original_amount,journal_filename";

async function loadRefunds(rid: string, loc: string | null, start: string | null, end: string | null) {
  const evs: RefundEvent[] = [];
  for (let o = 0; ; o += 1000) {
    let q = supabase.from("pos_exception_events").select(COLS).eq("restaurant_id", rid).eq("event_code", "REFUND").order("trading_date").order("id").range(o, o + 999);
    if (loc) q = q.eq("location_id", loc);
    if (start) q = q.gte("trading_date", start);
    if (end) q = q.lte("trading_date", end);
    const r = await q; if (r.error) throw r.error; evs.push(...(r.data as RefundEvent[])); if (r.data.length < 1000) break;
  }
  const reviews = new Map<string, { review_status: string; resolution: string | null }>();
  for (let i = 0; i < evs.length; i += 200) {
    const r = await supabase.from("pos_exception_reviews").select("event_id,review_status,resolution").in("event_id", evs.slice(i, i + 200).map((e) => e.id));
    if (r.error) throw r.error; r.data.forEach((x) => reviews.set(x.event_id, x));
  }
  const coverage = new Map<string, string>();
  for (let o = 0; ; o += 1000) {
    let q = supabase.from("pos_captiva_daily_sources").select("location_id,trading_date,journal_coverage,observed_at,id").eq("restaurant_id", rid)
      .order("observed_at", { ascending: false }).order("id").range(o, o + 999);
    if (loc) q = q.eq("location_id", loc);
    if (start) q = q.gte("trading_date", start);
    if (end) q = q.lte("trading_date", end);
    const r = await q; if (r.error) throw r.error;
    r.data.forEach((s) => { const k = `${s.location_id}|${s.trading_date}`; if (!coverage.has(k)) coverage.set(k, s.journal_coverage); });
    if (r.data.length < 1000) break;
  }
  return { events: evs.map((e) => ({ ...e, review_status: reviews.get(e.id)?.review_status ?? null, resolution: reviews.get(e.id)?.resolution ?? null })), coverage };
}

const days = (a: string, b: string) => { const out: string[] = []; const d = new Date(`${a}T12:00:00`); const e = new Date(`${b}T12:00:00`);
  while (d <= e) { out.push(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`); d.setDate(d.getDate()+1); } return out; };

export function RefundRegister() {
  const { currentRestaurant } = useRestaurant();
  const { selectedLocationId } = useLocation();
  const { startDate, endDate } = useDateRange();
  const { data: locations = [] } = useLocations();
  const { hasPermission } = usePermissions();
  const rid = currentRestaurant?.id;
  const k = (n: string) => `refunds:${n}:${rid ?? "none"}`;
  const [period, setPeriod] = usePersistentState<"calendar" | "all" | "range">(k("period"), "calendar");
  const [selectedDay, setSelectedDay] = usePersistentState<string>(k("day"), todayIso());
  const [month, setMonth] = usePersistentState<string>(k("month"), todayIso().slice(0, 7));
  const allowed = hasPermission("pos", "view");
  const [y, m] = month.split("-").map(Number);
  const monthStart = `${month}-01`, monthEnd = `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
  const scopeIds = useMemo(() => selectedLocationId ? [selectedLocationId] : locations.map((l) => l.id), [selectedLocationId, locations]);
  const range = period === "all" ? null : period === "range" ? { start: startDate, end: endDate } : { start: monthStart, end: monthEnd };
  const q = useQuery({
    queryKey: ["refund-register", rid, selectedLocationId ?? "all", range?.start ?? "all", range?.end ?? "all"],
    enabled: !!rid && allowed, refetchInterval: 60000,
    queryFn: () => loadRefunds(rid!, selectedLocationId ?? null, range?.start ?? null, range?.end ?? null),
  });
  const today = todayIso();
  const events = useMemo(() => cleanRefunds(q.data?.events ?? [], scopeIds, range?.start, range?.end), [q.data, scopeIds, range?.start, range?.end]);
  const locName = (id: string) => locations.find((l) => l.id === id)?.name ?? "Location";
  const complete = (date: string) => new Set(scopeIds.filter((l) => q.data?.coverage.get(`${l}|${date}`) === "complete"));
  const dayInfo = (date: string) => { const evs = events.filter((e) => e.trading_date === date); const c = complete(date);
    return { status: refundDayStatus({ date, today, locationIds: scopeIds, completeLocationIds: c, count: evs.length }), evs, complete: c.size }; };

  const coverage = useMemo(() => {
    if (!range || !q.data) return null;
    const ds = days(range.start, range.end < today ? range.end : today);
    let done = 0; ds.forEach((d) => scopeIds.forEach((l) => { if (q.data!.coverage.get(`${l}|${d}`) === "complete") done++; }));
    return { expectedDays: ds.length * scopeIds.length, completeDays: done };
  }, [range?.start, range?.end, q.data, scopeIds, today]);
  const periodLabel = range ? formatOrdinalRange(range.start, range.end) : "All recorded dates";
  useReportEmailSource("refunds", { kind: "snapshot", notReadyReason: "Refunds are still loading.",
    snapshot: q.data && !q.isError ? buildRefundsSnapshot({ events, locationNames: new Map(scopeIds.map((id) => [id, locName(id)])), periodLabel, coverage }) : null });

  if (!allowed) return <p>POS viewing permission is required to see refund records.</p>;
  const shift = (d: number) => { const n = new Date(y, m - 1 + d, 1); setMonth(`${n.getFullYear()}-${String(n.getMonth()+1).padStart(2, "0")}`); };
  const sel = period === "calendar" && selectedDay.startsWith(month) && q.data ? dayInfo(selectedDay) : null;
  const known = events.filter((e) => e.original_amount != null);
  const list = (rows: RefundEvent[]) => <ul className="space-y-2">{rows.map((e) => { const rv = refundReviewLabel(e); return (
    <li key={e.id} className="rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <strong>{formatOrdinalDate(e.trading_date, true)} · {e.source_time_text || "Time not recorded"}</strong>
        <span className="font-semibold">{e.original_amount == null ? "Amount unknown" : formatCurrency(Number(e.original_amount))}</span>
      </div>
      <dl className="mt-1 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2 text-muted-foreground">
        <div><dt className="inline">Location: </dt><dd className="inline text-foreground">{locName(e.location_id)}</dd></div>
        <div><dt className="inline">Till login: </dt><dd className="inline text-foreground">{e.source_operator || "Not recorded"}</dd></div>
        <div><dt className="inline">Value: </dt><dd className="inline text-foreground">Original sale amount (not amount refunded)</dd></div>
        {rv && <div><dt className="inline">Review: </dt><dd className="inline text-foreground">{rv}</dd></div>}
      </dl>
      <p className="mt-1 text-xs text-muted-foreground">Amount refunded and refund method are not recorded in the journal. Source: {e.journal_filename || "journal"}</p>
    </li>); })}</ul>;

  return <section className="space-y-3">
    <h2 className="text-lg font-semibold">Till refund register</h2>
    <div className="flex flex-wrap items-center gap-3"><label>View <select className="h-10 rounded border px-2" value={period} onChange={(e) => setPeriod(e.target.value as typeof period)}>
      <option value="calendar">Calendar by day</option><option value="all">All recorded dates</option><option value="range">Selected date range</option></select></label>
      {period === "range" && <><DateRangeSelector /><span className="text-sm text-muted-foreground">{formatOrdinalRange(startDate, endDate)}</span></>}</div>
    <p className="text-sm text-muted-foreground">Refunds from Captiva journal imports. Amounts are the original sale amount, not the amount refunded.</p>
    {q.isError ? <p role="alert">Could not load refunds. Nothing has changed — it will retry.</p> : <>
    {q.data && <p className="text-sm">{periodLabel}: <strong>{events.length}</strong> refund{events.length === 1 ? "" : "s"} · {formatCurrency(known.reduce((a, e) => a + Number(e.original_amount), 0))} original sale amount{events.length - known.length ? ` · ${events.length - known.length} without an amount` : ""}{coverage ? ` · journal read for ${coverage.completeDays} of ${coverage.expectedDays} location-days` : ""}</p>}
    {period === "calendar" ? <>
      <div className="rounded-xl border p-3 max-w-md">
        <div className="flex items-center justify-between mb-2">
          <Button variant="ghost" className="h-11 w-11 p-0" aria-label="Previous month" onClick={() => shift(-1)}>‹</Button>
          <strong>{monthLabel(y, m - 1)}</strong>
          <Button variant="ghost" className="h-11 w-11 p-0" aria-label="Next month" onClick={() => shift(1)}>›</Button>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center text-xs text-muted-foreground">{["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map((d) => <span key={d}>{d}</span>)}</div>
        {monthGrid(y, m - 1).map((week, wi) => <div key={wi} className="grid grid-cols-7 gap-1 mt-1">
          {week.map((date, di) => { if (!date) return <span key={di} />;
            const info = q.isLoading ? null : dayInfo(date); const st = info?.status ?? "missing";
            const label = `${formatOrdinalDate(date, true)}: ${REFUND_STATUS_LABEL[st]}${info?.evs.length ? `, ${info.evs.length} refund${info.evs.length > 1 ? "s" : ""}` : ""}`;
            return <button key={date} type="button" aria-label={label} title={label} aria-pressed={selectedDay === date} onClick={() => setSelectedDay(date)}
              className={cn("h-11 rounded-lg border text-sm flex flex-col items-center justify-center leading-none", STYLE[st], selectedDay === date && "ring-2 ring-ring ring-offset-1")}>
              <span>{Number(date.slice(8))}</span><span className="text-[10px]" aria-hidden>{info?.evs.length ? `${info.evs.length}R` : MARK[st]}</span>
            </button>; })}
        </div>)}
        <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <li>nR Refunds recorded (amber)</li><li>✓ No refunds — journal complete (green)</li><li>½ Journal partial</li><li>? No journal data</li><li>Dashed: future</li>
        </ul>
      </div>
      {sel && <div className="space-y-2">
        <h3 className="font-medium">{formatOrdinalDate(selectedDay, true)} — {REFUND_STATUS_LABEL[sel.status]}</h3>
        <p className="text-sm text-muted-foreground">{sel.evs.length} refund{sel.evs.length === 1 ? "" : "s"} · complete journal received for {sel.complete} of {scopeIds.length} location{scopeIds.length === 1 ? "" : "s"}.</p>
        {sel.evs.length === 0 && sel.status !== "future" && <p className="text-sm">No refund events imported for this day.{sel.status !== "clear" && " Journal coverage is not complete, so refunds may be missing."}</p>}
        {list(sel.evs)}
      </div>}
      {!selectedDay.startsWith(month) && <p className="text-sm text-muted-foreground">Selected day {formatOrdinalDate(selectedDay)} is in another month. Pick a day above.</p>}
    </> : q.isLoading ? <p>Loading refunds…</p> : <>
      {!events.length && <p>No refund events imported for this selection. Journal coverage may be incomplete.</p>}
      {list([...events].reverse())}
    </>}</>}
  </section>;
}
