import { OwnerDayCheckLink } from "@/components/reports/owner/OwnerEventLink";
import { useMemo, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlertTriangle, ChevronDown, ChevronRight, Info } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useOperationalSales } from "@/hooks/useOperationalSales";
import type { OperationalSalesLoad } from "@/lib/operationalSalesLoader";
import { useDateRange } from "@/contexts/DateRangeContext";
import { formatCurrency } from "@/lib/currency";
import { formatOrdinalDate, formatOrdinalRange } from "@/lib/ordinalDate";
import {
  GROSS_SOURCE_LABEL, OPERATIONAL_FILTERS, STATUS_LABEL, filterOperational, groupOperational, missingReport,
  type OperationalDay, type OperationalFilter, type OperationalStatus, type OperationalSummary,
} from "@/lib/operationalSales";
import { aovText, coverageText, grossText, missingLines, postedText } from "@/lib/operationalSalesText";
import { cn } from "@/lib/utils";

const FILTER_LABEL: Record<OperationalFilter, string> = {
  all: "All days", conflict: "Differences", missing: "Missing", provisional: "Provisional Captiva", matched: "Match posted", posted_only: "Posted only",
};
const STATUS_TONE: Record<OperationalStatus, string> = {
  matched: "border-border text-foreground",
  conflict: "border-destructive/50 bg-destructive/10 text-destructive",
  captiva_only: "border-warning/50 bg-warning/10 text-foreground",
  posted_only: "border-border text-muted-foreground",
  missing: "border-warning/50 text-warning",
  pending: "border-border text-muted-foreground",
};
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const money = (v: number | null) => (v == null ? "Unknown" : formatCurrency(v));
const count = (v: number | null) => (v == null ? "Unknown" : v.toLocaleString());
const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${formatCurrency(Math.abs(v))}`;
const PAGE = 31;

function Tile({ label, value, note, strong }: { label: string; value: string; note?: string; strong?: boolean }) {
  return <div className={cn("min-w-0 rounded-lg border border-border bg-card p-3", strong && "border-primary/40 max-sm:col-span-full")}>
    <p className="text-xs text-muted-foreground">{label}</p>
    <p className={cn("mt-0.5 break-words font-semibold tabular-nums", strong ? "text-2xl" : "text-lg")}>{value}</p>
    {note && <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{note}</p>}
  </div>;
}

function Compare({ day }: { day: OperationalDay }) {
  const cell = "rounded-md border border-border p-2.5";
  return <div className="grid gap-2 sm:grid-cols-3">
    <div className={cell}>
      <p className="text-xs font-medium">Captiva daily figure</p>
      {day.hasCaptivaRow ? <>
        <p className="text-sm tabular-nums">{money(day.captivaGross)} · {count(day.captivaOrders)} orders</p>
        <p className="text-[11px] text-muted-foreground">Captiva state: {day.captivaState ?? "not stated"} — not approved here</p>
      </> : <p className="text-sm text-muted-foreground">Nothing received for this day</p>}
    </div>
    <div className={cell}>
      <p className="text-xs font-medium">Posted to the books</p>
      {day.postedGross != null ? <>
        <p className="text-sm tabular-nums">{formatCurrency(day.postedGross)} · {count(day.postedOrders)} orders</p>
        <p className="text-[11px] text-muted-foreground">{day.postedSource ? GROSS_SOURCE_LABEL[day.postedSource] : ""}</p>
      </> : <p className="text-sm text-muted-foreground">Not posted{day.postedOrders != null ? ` · ${day.postedOrders} orders entered` : ""}</p>}
    </div>
    <div className={cn(cell, day.status === "conflict" && "border-destructive/50 bg-destructive/5")}>
      <p className="text-xs font-medium">Difference (Captiva − posted)</p>
      {day.grossDiff == null ? <p className="text-sm text-muted-foreground">Only one figure — nothing to compare</p>
        : day.status === "matched" ? <p className="text-sm">None — counted once</p>
        : <p className="text-sm tabular-nums">{day.conflictOn.includes("gross") ? signed(day.grossDiff) : "Gross agrees"}{day.conflictOn.includes("orders") && day.ordersDiff != null ? ` · ${day.ordersDiff > 0 ? "+" : "−"}${Math.abs(day.ordersDiff)} orders` : ""}</p>}
      {day.status === "conflict" && <p className="text-[11px] text-muted-foreground">The Captiva figure is shown as the day's sales. Nothing has been changed in the books.</p>}
    </div>
  </div>;
}

function DayRow({ day, locationName, showLocation, renderDay, onReviewDay }: { day: OperationalDay; locationName: string; showLocation: boolean; renderDay?: (d: OperationalDay) => ReactNode; onReviewDay?: (date: string) => void }) {
  const [open, setOpen] = useState(false);
  return <li className="rounded-md border border-border bg-background">
    <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
      aria-label={`${formatOrdinalDate(day.date, true)}${showLocation ? `, ${locationName}` : ""}: ${STATUS_LABEL[day.status]}. ${open ? "Hide" : "Show"} detail`}
      className="flex min-h-12 w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-left hover:bg-secondary/30">
      {open ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
      <span className="min-w-[9rem] flex-1">
        <span className="block text-sm font-medium">{formatOrdinalDate(day.date, true)}</span>
        {showLocation && <span className="block text-xs text-muted-foreground">{locationName}</span>}
      </span>
      <span className="text-right">
        <span className="block text-sm font-semibold tabular-nums">{day.gross == null ? "Unknown" : formatCurrency(day.gross)}</span>
        <span className="block text-xs text-muted-foreground">{day.orders == null ? "orders unknown" : `${day.orders} orders`}</span>
      </span>
      <Badge variant="outline" className={cn("text-[10px]", STATUS_TONE[day.status])}>{STATUS_LABEL[day.status]}</Badge>
    </button>
    {open && <div className="space-y-3 border-t border-border bg-muted/10 px-3 py-3">
      <Compare day={day} />
      <div className="flex flex-wrap items-center gap-2">
        {onReviewDay && <Button type="button" variant="outline" size="sm" className="h-10" onClick={() => onReviewDay(day.date)}>Review this day in Reports</Button>}
        <OwnerDayCheckLink locationId={day.locationId} date={day.date} />
        <span className="text-[11px] text-muted-foreground">Net sales, VAT, covers and labour stay with the posted records in Reports.</span>
      </div>
      {renderDay && day.locationId && <div>{renderDay(day)}</div>}
    </div>}
  </li>;
}

function GroupTable({ title, rows, firstCol }: { title: string; firstCol: string; rows: Array<{ key: string; label: string; s: OperationalSummary }> }) {
  return <div className="rounded-lg border border-border">
    <p className="border-b border-border px-3 py-2 text-sm font-medium">{title}</p>
    <div className="hidden md:block">
      <table className="w-full text-sm">
        <thead><tr className="text-left text-xs text-muted-foreground">
          <th className="px-3 py-2 font-medium">{firstCol}</th><th className="px-3 py-2 text-right font-medium">Sales</th><th className="px-3 py-2 text-right font-medium">Orders</th>
          <th className="px-3 py-2 text-right font-medium">Avg order</th><th className="px-3 py-2 text-right font-medium">Posted</th><th className="px-3 py-2 font-medium">Coverage</th>
        </tr></thead>
        <tbody>{rows.map(({ key, label, s }) => <tr key={key} className="border-t border-border align-top">
          <td className="px-3 py-2 font-medium">{label}</td>
          <td className="px-3 py-2 text-right tabular-nums">{grossText(s)}</td>
          <td className="px-3 py-2 text-right tabular-nums">{count(s.orders)}</td>
          <td className="px-3 py-2 text-right tabular-nums">{aovText(s)}</td>
          <td className="px-3 py-2 text-right tabular-nums">{s.postedGross == null ? "Not posted" : formatCurrency(s.postedGross)}</td>
          <td className="px-3 py-2 text-xs text-muted-foreground">{s.expectedDays + s.pendingDays === 0 ? "No days yet" : coverageText(s)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <ul className="divide-y divide-border md:hidden">{rows.map(({ key, label, s }) => <li key={key} className="space-y-1 px-3 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2"><span className="text-sm font-medium">{label}</span><span className="text-sm font-semibold tabular-nums">{grossText(s)}</span></div>
      <p className="text-xs text-muted-foreground">{count(s.orders)} orders · avg {aovText(s)} · posted {s.postedGross == null ? "none" : formatCurrency(s.postedGross)}</p>
      <p className="text-xs text-muted-foreground">{s.expectedDays + s.pendingDays === 0 ? "No days yet" : coverageText(s)}</p>
    </li>)}</ul>
  </div>;
}

export interface OperationalSalesViewProps {
  start: string;
  end: string;
  title?: string;
  /** Adds a month-by-month table (Reports monthly view). */
  byMonth?: boolean;
  /** Extra detail shown inside an opened day (Sales: dishes and drinks). */
  renderDay?: (day: OperationalDay) => ReactNode;
  /** Day list starts open (Sales) or closed (Reports). */
  daysOpen?: boolean;
  /** Sales-only supplemental classification, never included in any total. */
  afterTotals?: ReactNode;
  data: OperationalSalesLoad | undefined;
  isLoading: boolean;
  isError: boolean;
  initialFilter?: OperationalFilter | null;
  onReviewDay?: (date: string) => void;
}

/**
 * The one operational daily sales view: totals, coverage, missing days and the
 * Captiva-vs-posted reconciliation, read-only. Used on Sales and Reports.
 */
export function OperationalSalesPanel({ locationId, ...props }: Omit<OperationalSalesViewProps, "data" | "isLoading" | "isError" | "initialFilter" | "onReviewDay"> & { locationId: string | null }) {
  const query = useOperationalSales(props.start, props.end, locationId);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { setCustomRange } = useDateRange();
  const initial = params.get("salesFilter") as OperationalFilter | null;
  return <OperationalSalesView {...props} data={query.data} isLoading={query.isLoading} isError={query.isError}
    initialFilter={initial && OPERATIONAL_FILTERS.includes(initial) ? initial : null}
    onReviewDay={(date) => { setCustomRange(date, date); navigate("/reports"); }} />;
}

export function OperationalSalesView({ start, end, title = "Daily sales", byMonth, renderDay, daysOpen = false, afterTotals, data, isLoading, isError, initialFilter, onReviewDay }: OperationalSalesViewProps) {
  const [filter, setFilter] = useState<OperationalFilter>(initialFilter ?? "all");
  const [month, setMonth] = useState<string | null>(null);
  const [open, setOpen] = useState(daysOpen || (!!initialFilter && initialFilter !== "all"));
  const [limit, setLimit] = useState(PAGE);
  const days = data?.days ?? [];
  const s = data?.summary;
  const names = useMemo(() => new Map((data?.locations ?? []).map((l) => [l.id, l.name])), [data?.locations]);
  const locationName = (id: string | null) => (id ? names.get(id) ?? "Location" : "No location recorded");
  const multi = (data?.locations.length ?? 0) > 1;
  const missing = useMemo(() => missingReport(days), [days]);
  const lines = missingLines(missing, locationName);
  const shown = useMemo(() => filterOperational(month ? days.filter((d) => d.date.startsWith(month)) : days, filter), [days, filter, month]);
  const countFor = (f: OperationalFilter) => filterOperational(month ? days.filter((d) => d.date.startsWith(month)) : days, f).length;
  const review = (f: OperationalFilter) => { setFilter(f); setLimit(PAGE); setOpen(true); requestAnimationFrame(() => document.getElementById("operational-days")?.scrollIntoView({ block: "start", behavior: "smooth" })); };
  const states = s ? Object.entries(s.captivaStates) : [];

  return <section aria-label={title} className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div className="min-w-0">
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="text-xs text-muted-foreground">{formatOrdinalRange(start, end)} · one figure per location and trading day, each day counted once</p>
      </div>
      {s && s.provisionalDays > 0 && <Badge variant="outline" className="border-warning/50 text-[11px]">Includes provisional Captiva figures — not approved</Badge>}
    </div>

    {isError ? <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">Daily sales could not be loaded, so no figures are shown. Missing data is not zero.</p>
      : isLoading || !s ? <p className="text-sm text-muted-foreground">Loading daily sales…</p>
      : <>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,170px),1fr))] gap-3">
          <Tile strong label="Sales (gross, incl. VAT)" value={grossText(s)} note={s.gross == null ? "No figure from Captiva or the books" : coverageText(s)} />
          <Tile label="Orders" value={count(s.orders)} note={s.orders == null ? "No order counts" : s.orderDays < s.grossDays ? `Known for ${s.orderDays} of ${s.grossDays} days with sales — not a full count` : "Receipts, each day once"} />
          <Tile label="Average order" value={aovText(s)} note={s.aov == null ? "Needs sales and orders on the same day" : s.aovPartial ? `Weighted over ${s.aovDays} of ${s.grossDays} days` : "Weighted across all days with sales"} />
          <Tile label="Posted to the books" value={s.postedGross == null ? "Nothing posted" : formatCurrency(s.postedGross)} note={`${s.postedDays} of ${s.grossDays} days with sales · the only revenue used for P&L and exports`} />
        </div>
        {afterTotals}

        {s.provisionalDays > 0 && <p className="flex items-start gap-2 rounded-md border border-border bg-secondary/40 px-3 py-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{s.provisionalDays} location-day{s.provisionalDays === 1 ? "" : "s"} ({money(s.provisionalGross)}) use the Captiva daily figure only{states.length ? ` (Captiva state: ${states.map(([k]) => k).join(", ")})` : ""}. They are provisional: not approved, not posted, and not part of P&L, profit or exports.</span>
        </p>}

        {s.conflictDays > 0 && <div role="alert" className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <span className="min-w-0 flex-1">{s.conflictDays} day{s.conflictDays === 1 ? "" : "s"} where the Captiva figure and the posted figure differ{s.conflictGrossDiff !== 0 ? ` (net ${signed(s.conflictGrossDiff)} Captiva − posted)` : ""}. Each day is counted once using Captiva; the books are unchanged.</span>
          <Button type="button" size="sm" variant="outline" className="h-10 max-sm:w-full" onClick={() => review("conflict")}>Review differences</Button>
        </div>}

        {(missing.operationalDays > 0 || missing.postedDays > 0) && <div className="space-y-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
          <p className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4 shrink-0 text-warning" />{missing.operationalDays > 0 ? "Sales missing" : "Sales not yet posted to the books"}</p>
          {missing.operationalDays > 0 && <div>
            <p>No sales figure at all for {missing.operationalDays} location-day{missing.operationalDays === 1 ? "" : "s"} — neither Captiva nor the books. These are unknown, not €0.</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">{lines.operational.map((l) => <li key={l}>{l}</li>)}</ul>
          </div>}
          {missing.postedDays > 0 && <div>
            <p>{missing.operationalDays > 0 ? "Missing from the books only: " : ""}{missing.postedDays} location-day{missing.postedDays === 1 ? "" : "s"} have a Captiva figure but nothing posted. They count in sales above as provisional, not in P&L.</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">{lines.posted.map((l) => <li key={l}>{l}</li>)}</ul>
          </div>}
          <div className="flex flex-wrap gap-2">
            {missing.operationalDays > 0 && <Button type="button" size="sm" variant="outline" className="h-10" onClick={() => review("missing")}>Show missing days</Button>}
            {missing.postedDays > 0 && <Button type="button" size="sm" variant="outline" className="h-10" onClick={() => review("provisional")}>Show days not posted</Button>}
          </div>
        </div>}

        {byMonth && <GroupTable title="By month" firstCol="Month"
          rows={groupOperational(days, "month").reverse().map((g) => ({ key: g.key, label: monthName(g.key), s: g.summary }))} />}
        {multi && <GroupTable title="By location" firstCol="Location"
          rows={groupOperational(days, "location").map((g) => ({ key: g.key, label: locationName(g.key === "none" ? null : g.key), s: g.summary }))
            .sort((a, b) => a.label.localeCompare(b.label))} />}

        <div id="operational-days" className="scroll-mt-4 rounded-lg border border-border">
          <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-h-12 w-full items-center gap-3 px-3 py-2 text-left hover:bg-secondary/30">
            {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
            <span className="min-w-0 flex-1"><span className="block text-sm font-medium">Day by day — Captiva and posted side by side</span>
              <span className="block text-xs text-muted-foreground">{days.length} location-day{days.length === 1 ? "" : "s"} · open a day to compare the two figures</span></span>
            <span className="text-sm text-muted-foreground">{open ? "Hide" : "Show"}</span>
          </button>
          {open && <div className="space-y-3 border-t border-border p-3">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filter days">
              {OPERATIONAL_FILTERS.map((f) => { const n = countFor(f); return <Button key={f} type="button" size="sm" className="h-10" aria-pressed={filter === f}
                variant={filter === f ? "default" : "outline"} disabled={f !== "all" && n === 0 && filter !== f} onClick={() => { setFilter(f); setLimit(PAGE); }}>{FILTER_LABEL[f]} · {n}</Button>; })}
              {byMonth && <Select value={month ?? "_all"} onValueChange={(v) => { setMonth(v === "_all" ? null : v); setLimit(PAGE); }}>
                <SelectTrigger className="h-10 w-44" aria-label="Month"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="_all">All months</SelectItem>
                  {groupOperational(days, "month").reverse().map((g) => <SelectItem key={g.key} value={g.key}>{monthName(g.key)}</SelectItem>)}
                </SelectContent>
              </Select>}
            </div>
            {!shown.length ? <p className="text-sm text-muted-foreground">No days match this filter.</p> : <>
              <ul className="space-y-2">{shown.slice(0, limit).map((d) => <DayRow key={d.key} day={d} locationName={locationName(d.locationId)} showLocation={multi || d.locationId == null} renderDay={renderDay} onReviewDay={onReviewDay} />)}</ul>
              <p className="text-xs text-muted-foreground">Showing {Math.min(limit, shown.length)} of {shown.length}.</p>
              {limit < shown.length && <Button type="button" variant="outline" className="h-11" onClick={() => setLimit((v) => v + PAGE)}>Show more days</Button>}
            </>}
          </div>}
        </div>
        <p className="text-xs text-muted-foreground">{postedText(s)}. Product lines, journal payments, cash sheets, refunds, voids and removed items are never added to sales.</p>
      </>}
  </section>;
}
