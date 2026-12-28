import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ChevronDown, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { buildCaptivaSync, dateRuns, dublinToday, expectedSourceIds, type DetailKind, type Fetched, type Gap, type GapKind, type LocationSync } from "@/lib/captivaSync";
import { dailyCheckPath } from "@/lib/dailyChecks";
import { formatOrdinalDate, formatOrdinalRange } from "@/lib/ordinalDate";
import { cn } from "@/lib/utils";
import { loadCaptivaSync, loadProductPresence } from "./loadCaptivaSync";

/** Above this many location-days the product check waits for the owner to ask (one small read per day). */
const AUTO_PRODUCT_DAYS = 120;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const link = "inline-flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-2";
type Target = { to: string; text: string } | { view: "payments"; text: string };
const GAP: Record<GapKind, { label: string; reason: string; target?: Target }> = {
  noDashboard: { label: "No dashboard received", target: { to: "/settings/pos", text: "Open Captiva connection" },
    reason: "No daily figure from Captiva is stored for these dates, so it is not known whether the restaurant traded. Check the Captiva connection, then ask for these dates to be sent again." },
  figures: { label: "Daily figures unusable", reason: "A daily record is stored without usable order or sales figures. Ask for these dates to be sent again." },
  journal: { label: "Journal missing", target: { view: "payments", text: "Open Daily payments" },
    reason: "Only the dashboard totals were received; the till journal for these days has not been read. Voids, refunds, payments and product detail cannot be shown for them until the journal is read." },
  products: { label: "Product detail missing", target: { to: "/sales", text: "Open Sales" },
    reason: "No products sold are stored for the latest daily record of these days, so they are absent from Products sold and the rankings." },
  payments: { label: "Owner payment detail missing", target: { view: "payments", text: "Open Daily payments" },
    reason: "No payment rows are stored for the latest daily record of these days, so Daily payments and Refund review show them as pending." },
  gpf: { label: "Order breakdown missing", target: { to: "/sales", text: "Open Sales" },
    reason: "No dine-in, takeaway, collection and delivery breakdown is stored for these days, so the Sales order breakdown shows them as not covered." },
};
const UNCHECKED: Record<Exclude<Gap["state"], "ok">, string> = {
  pending: "Not checked yet", unavailable: "Could not be checked — this detail is not available yet", denied: "Could not be checked — no access to this detail", error: "Could not be checked — the read failed",
};
const DETAIL_NAME: Record<DetailKind, string> = { journal: "journal", products: "product detail", payments: "payment detail", gpf: "order breakdown" };

function yesterdayText(y: LocationSync["yesterday"]): string {
  if (y.status === "none") return "Nothing received";
  if (y.status === "no_trade") return "No trade reported — not confirmed closed";
  if (y.status === "figures") return "Received without usable figures";
  if (y.status === "dashboard_only") return "Dashboard totals only — journal missing";
  if (y.detailGaps == null) return "Received, journal read — detail not checked (outside the selected dates)";
  if (y.detailGaps.length) return `Received, journal read — missing ${y.detailGaps.map((k) => DETAIL_NAME[k]).join(", ")}`;
  return y.detailUnchecked ? "Received, journal read — some detail not checked" : "Received, journal read, detail stored";
}
function verdictText(r: LocationSync): string {
  if (r.verdict === "gaps") return `${plural(r.gapDays, "day")} with gaps`;
  if (r.verdict === "incomplete") return "Check incomplete";
  if (r.verdict === "nothing") return "No past days to check";
  return `No gaps found in ${plural(r.days.past, "past day")}`;
}

function Dates({ dates, locationId }: { dates: string[]; locationId: string }) {
  return <ul className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto" aria-label="Exact dates">
    {dateRuns(dates).map((r) => <li key={r.from}>
      <Link to={dailyCheckPath(locationId, r.from)} title="Open this day's owner daily check" className="inline-flex min-h-9 items-center rounded-md border px-2 text-xs tabular-nums hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {formatOrdinalRange(r.from, r.to)}{r.days > 1 ? ` · ${r.days} days` : ""}
      </Link>
    </li>)}
  </ul>;
}

function GapBlock({ g, r, onView, onCheckProducts, productProgress }: { g: Gap; r: LocationSync; onView: (v: "payments") => void; onCheckProducts?: () => void; productProgress?: string | null }) {
  const t = GAP[g.kind], n = g.dates.length;
  const count = g.state !== "ok" ? (g.kind === "products" && productProgress ? productProgress : UNCHECKED[g.state]) : n === 0 ? "None missing" : plural(n, "day");
  return <li className="space-y-1.5 rounded-lg border p-3">
    <p className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <strong>{t.label}</strong>
      <span className={cn("tabular-nums", (g.state !== "ok" || n > 0) && "font-semibold")}>{count}</span>
    </p>
    {g.state === "pending" && g.kind === "products" && onCheckProducts && !productProgress && <div>
      <p className="text-xs text-muted-foreground">The selected dates are long, so product detail is checked only when you ask. It reads one small record per day, never the products themselves.</p>
      <Button variant="outline" className="mt-1 min-h-11" onClick={onCheckProducts}>Check product detail</Button>
    </div>}
    {g.state === "ok" && n > 0 && <>
      <p className="text-xs text-muted-foreground">{t.reason}{g.alsoNoJournal > 0 && ` ${g.alsoNoJournal} of these ${n === 1 ? "day" : "days"} also ${g.alsoNoJournal === 1 ? "has" : "have"} no journal read${n > g.alsoNoJournal ? `; ${n - g.alsoNoJournal} ${n - g.alsoNoJournal === 1 ? "has" : "have"} a journal read but still no detail` : ""}.`}
        {g.duplicates.length > 0 && ` ${plural(g.duplicates.length, "day has", "days have")} more than one breakdown row, so none is accepted.`}</p>
      <Dates dates={g.dates} locationId={r.locationId} />
      {t.target && ("to" in t.target ? <Link to={t.target.to} className={link}>{t.target.text}</Link>
        : <button type="button" className={link} onClick={() => onView("payments")}>{t.target.text}</button>)}
    </>}
  </li>;
}

export interface CaptivaSyncViewProps {
  rows: LocationSync[]; locations: { id: string; name: string }[]; rangeLabel: string; readAt: string | null;
  loading: boolean; error: boolean; refreshing: boolean; onRefresh: () => void; onView: (v: "payments") => void;
  onCheckProducts?: () => void; productProgress?: string | null;
}
/** Read-only status of what Captiva data is stored. Describes coverage only — never that a day was closed, reconciled or free of voids. */
export function CaptivaSyncView(p: CaptivaSyncViewProps) {
  const name = (id: string) => p.locations.find((l) => l.id === id)?.name ?? "Location";
  const readAt = p.readAt ? new Intl.DateTimeFormat("en-IE", { timeZone: "Europe/Dublin", hour: "2-digit", minute: "2-digit" }).format(new Date(p.readAt)) : null;
  return <section aria-labelledby="captiva-sync-title" className="min-w-0 space-y-3 rounded-xl border bg-card p-3 sm:p-4">
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div className="min-w-0">
        <h2 id="captiva-sync-title" className="text-base font-semibold">Captiva sync</h2>
        <p className="text-xs text-muted-foreground">What is stored from Captiva for {p.rangeLabel}{readAt ? ` · read at ${readAt}` : ""}. Tap a location for exact dates.</p>
      </div>
      <div className="text-right">
        <Button variant="outline" className="min-h-11" disabled={p.refreshing || p.loading} onClick={p.onRefresh}><RefreshCw className={cn("mr-2 h-4 w-4", p.refreshing && "animate-spin")} aria-hidden />{p.refreshing ? "Reading…" : "Re-read stored data"}</Button>
        <p className="mt-0.5 text-[11px] text-muted-foreground">Re-reads the database. Does not contact Captiva or start a sync.</p>
      </div>
    </div>
    {p.loading && <p role="status" className="text-sm">Reading stored Captiva records…</p>}
    {p.error && <div role="alert" className="rounded-lg border border-destructive p-3 text-sm">Captiva sync status could not be read, so no result is shown. This is not a clear result — press “Re-read stored data” to try again.</div>}
    {!p.loading && !p.error && p.rows.length === 0 && <p className="text-sm">No location is selected, so there is nothing to check.</p>}
    {!p.loading && !p.error && p.rows.map((r) => {
      const d = r.days, attention = r.verdict === "gaps" || r.verdict === "incomplete";
      const notes = [
        r.noTrade.length ? `${plural(r.noTrade.length, "day")} no trade reported` : null,
        d.pendingToday ? "today pending" : null, d.future ? `${plural(d.future, "future day")} not checked` : null,
      ].filter(Boolean).join(" · ");
      return <details key={r.locationId} className="group rounded-lg border">
        <summary className="flex min-h-11 cursor-pointer list-none flex-col gap-2 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span className="min-w-0 break-words font-semibold">{name(r.locationId)}{r.storeId && <span className="ml-2 text-xs font-normal text-muted-foreground">Store {r.storeId}</span>}</span>
            <span className="flex items-center gap-2">
              <span className={cn("rounded-full border px-2 py-0.5 text-xs font-medium", attention && "border-primary bg-primary text-primary-foreground")}>{verdictText(r)}</span>
              <ChevronDown className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden />
            </span>
          </span>
          <span className="grid grid-cols-1 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-3">
            <span><span className="block text-xs text-muted-foreground">Yesterday · {formatOrdinalDate(r.yesterday.date, true)}</span>{yesterdayText(r.yesterday)}</span>
            <span><span className="block text-xs text-muted-foreground">Latest complete day (journal read)</span>{r.latestComplete ? formatOrdinalDate(r.latestComplete, true) : "None in the selected dates or the last 14 days"}</span>
            <span><span className="block text-xs text-muted-foreground">Selected dates</span>
              {d.past === 0 ? "No past days selected" : <>Journal read for <strong className="tabular-nums">{d.tradedWithJournal} of {d.traded}</strong> {d.traded === 1 ? "day" : "days"} with orders or sales</>}
              {notes && <span className="block text-xs text-muted-foreground">{notes}</span>}</span>
          </span>
        </summary>
        <div className="space-y-2 border-t p-3 text-sm">
          {r.unchecked.length > 0 && <p role="status" className="rounded-md bg-muted p-2 text-xs">Not everything could be checked ({r.unchecked.map((k) => GAP[k].label.toLowerCase()).join(", ")}), so this location is not shown as free of gaps.</p>}
          <ul className="grid grid-cols-1 items-start gap-2 lg:grid-cols-2">
            {r.gaps.map((g) => <GapBlock key={g.kind} g={g} r={r} onView={p.onView} onCheckProducts={p.onCheckProducts} productProgress={p.productProgress} />)}
            <li className="space-y-1.5 rounded-lg border p-3">
              <p className="flex flex-wrap items-baseline justify-between gap-x-3"><strong>No trade reported</strong><span className="tabular-nums">{r.noTrade.length ? plural(r.noTrade.length, "day") : "None"}</span></p>
              {r.noTrade.length > 0 && <><p className="text-xs text-muted-foreground">Captiva reported no orders and no sales for these days. That is what was reported — it does not confirm the restaurant was closed.</p><Dates dates={r.noTrade} locationId={r.locationId} /></>}
            </li>
            <li className="space-y-1 rounded-lg border p-3">
              <p className="flex flex-wrap items-baseline justify-between gap-x-3"><strong>Not due yet</strong><span>{d.pendingToday || d.future ? [d.pendingToday ? "Today pending" : null, d.future ? plural(d.future, "future day") : null].filter(Boolean).join(" · ") : "None"}</span></p>
              {(d.pendingToday || d.future > 0) && <p className="text-xs text-muted-foreground">Today is still trading and future days have not happened, so they are left out of every count above.</p>}
            </li>
          </ul>
        </div>
      </details>;
    })}
    {!p.loading && !p.error && p.rows.length > 0 && <p className="text-xs text-muted-foreground">This shows what was received and stored only. A journal read does not mean voids, refunds or money have been reconciled, and no figure here changes a report.</p>}
  </section>;
}

const hash = (ids: string[]) => { let h = 5381; for (const id of ids) for (let i = 0; i < id.length; i++) h = ((h << 5) + h + id.charCodeAt(i)) | 0; return `${ids.length}:${h}`; };

/** Owner Controls → Captiva sync. Follows the header location and date range; reads only, under the existing row security. */
export function CaptivaSyncPanel(p: { restaurantId: string; locationId: string | null; scopeIds: string[]; locations: { id: string; name: string }[]; start: string; end: string; onView: (v: "payments") => void }) {
  const today = dublinToday();
  const scope = `${p.restaurantId}|${p.locationId ?? "all"}|${p.start}|${p.end}`;
  const [asked, setAsked] = useState<string | null>(null);
  const [done, setDone] = useState(0);
  const q = useQuery({
    queryKey: ["captiva-sync", p.restaurantId, p.locationId ?? "all", p.start, p.end],
    staleTime: 60000, queryFn: () => loadCaptivaSync(p.restaurantId, p.locationId, p.start, p.end, today),
  });
  const ids = useMemo(() => q.data ? expectedSourceIds(q.data.sources, p.restaurantId, p.scopeIds, p.start, p.end, today) : [], [q.data, p.restaurantId, p.scopeIds, p.start, p.end, today]);
  const wantProducts = !!q.data && (ids.length <= AUTO_PRODUCT_DAYS || asked === scope);
  const pq = useQuery({
    queryKey: ["captiva-sync-products", p.restaurantId, p.locationId ?? "all", p.start, p.end, hash(ids)],
    enabled: wantProducts, staleTime: 60000, queryFn: () => { setDone(0); return loadProductPresence(p.restaurantId, ids, setDone); },
  });
  const products: Fetched<Set<string>> = pq.data && wantProducts ? { state: "ok", value: pq.data } : pq.isError && wantProducts ? { state: "error" } : { state: "pending" };
  const rows = useMemo(() => q.data ? buildCaptivaSync({ restaurantId: p.restaurantId, locationIds: p.scopeIds, start: p.start, end: p.end, today, sources: q.data.sources, products, payments: q.data.payments, gpf: q.data.gpf }) : [],
    [q.data, pq.data, pq.isError, wantProducts, p.restaurantId, p.scopeIds, p.start, p.end, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = async () => { const r = await q.refetch(); if (!r.isError && wantProducts) await pq.refetch(); };
  return <CaptivaSyncView rows={rows} locations={p.locations} rangeLabel={formatOrdinalRange(p.start, p.end)} readAt={q.data?.readAt ?? null}
    loading={q.isLoading} error={q.isError} refreshing={q.isFetching && !q.isLoading || (pq.isFetching && !!pq.data)} onRefresh={refresh} onView={p.onView}
    onCheckProducts={wantProducts ? undefined : () => setAsked(scope)}
    productProgress={wantProducts && pq.isFetching && !pq.data ? `Checking ${done} of ${ids.length} days…` : null} />;
}
