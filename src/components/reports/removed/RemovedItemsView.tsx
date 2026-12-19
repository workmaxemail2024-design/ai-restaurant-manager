import { OwnerEventLink } from "@/components/reports/owner/OwnerEventLink";
import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowUpDown, ChevronDown, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EventMonthCalendar, EventRegisterControls, type RegisterPeriod } from "@/components/reports/EventRegisterCalendar";
import { usePersistentState } from "@/hooks/usePersistentState";
import { formatCurrency } from "@/lib/currency";
import { deliverFile } from "@/lib/downloadFile";
import { formatOrdinalDate, formatOrdinalRange, monthLabel } from "@/lib/ordinalDate";
import { kindOf, type TillEventKind } from "@/lib/tillActivity";
import {
  EVENT_KIND_LABEL, NO_LOGIN, STAFF_METRICS, UNAVAILABLE, cleanTillEvents, coverageNote, eventsCsv, filterStaff, knownMoney, metricText, periodCoverage,
  removalTotals, reviewText, sortStaff, staffCsv, staffKey, summariseStaff, type StaffEvent, type StaffRow, type StaffSort,
} from "@/lib/removedItems";
import { cn } from "@/lib/utils";
import type { EventOrder, TillEventData } from "./loadTillEvents";

type View = "calendar" | "list" | "staff";
const PAGE = 50;
const KINDS: TillEventKind[] = ["REMITEMS", "VOID", "REFUND", "SERCHG", "OTHER"];
const money = (n: number | null | undefined) => n == null ? UNAVAILABLE : formatCurrency(Number(n));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export interface RemovedItemsViewProps {
  storageKey: string;
  queryKey: unknown[];
  enabled: boolean;
  load: (start: string | null, end: string | null) => Promise<TillEventData>;
  loadOrder: (event: StaffEvent) => Promise<EventOrder | null>;
  locations: { id: string; name: string }[];
  scopeIds: string[];
  startDate: string;
  endDate: string;
  today: string;
  rangeControl: ReactNode;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words">{children}</dd></div>;
}

function EventDetails({ event: e, locName, loadOrder }: { event: StaffEvent; locName: (id: string) => string; loadOrder: RemovedItemsViewProps["loadOrder"] }) {
  const order = useQuery({ queryKey: ["till-event-order", e.id], queryFn: () => loadOrder(e), staleTime: 300000 });
  const kind = kindOf(e.event_code), o = order.data, login = e.source_operator?.trim();
  const opener = o?.order_operator?.trim();
  return <div className="space-y-3 border-t p-3 text-sm">
    <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Field label="Trading date">{formatOrdinalDate(e.trading_date, true)}</Field>
      <Field label="Recorded date / time">{[e.source_date_text, e.source_time_text].filter(Boolean).join(" ") || "Not recorded"}</Field>
      <Field label="Location">{locName(e.location_id)}</Field>
      <Field label="Action recorded by (till login)">{login || NO_LOGIN}</Field>
      <Field label="Event type">{EVENT_KIND_LABEL[kind]}{kind === "OTHER" ? ` (${e.event_code})` : ""}</Field>
      {kind === "REMITEMS" && <Field label="Units removed">{e.removed_item_count ?? UNAVAILABLE}</Field>}
      {kind === "REMITEMS" && <Field label="Removed value">{e.original_amount == null ? `${UNAVAILABLE} — not recorded in the journal` : money(e.original_amount)}</Field>}
      {kind === "VOID" && <Field label="Void value recorded (not a loss)">{money(e.original_amount)}</Field>}
      {kind === "REFUND" && <Field label="Original sale amount">{money(e.original_amount)}</Field>}
      {kind === "REFUND" && <Field label="Amount refunded / method">{UNAVAILABLE} — not recorded in the journal</Field>}
      {(kind === "SERCHG" || kind === "OTHER") && <Field label="Amount">{UNAVAILABLE} — not recorded in the journal</Field>}
      <Field label="Review">{reviewText(e) ?? "No review recorded"}</Field>
      <Field label="Table / terminal">Not recorded in the journal import</Field>
    </dl>
    {order.isLoading ? <p className="text-muted-foreground">Checking for an order journal…</p>
      : order.isError ? <p role="alert">Could not load the order journal for this event.</p>
      : o ? <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
        <p className="text-xs text-muted-foreground">Order journal recorded for this event (available because the order appears in the void register).</p>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Order / receipt">{o.order_number?.trim() || "Not recorded"}</Field>
          <Field label="Order opened by (till login)">{opener || "Not recorded"}{opener && login && opener !== login && <span className="ml-2 rounded border px-1.5 text-xs">Different from action login</span>}</Field>
          <Field label="Order opened (date / time)">{[o.sale_date_text, o.sale_time_text].filter(Boolean).join(" ") || "Not recorded"}</Field>
          <Field label="Void reason on the order">{o.void_reason?.trim() || "Not recorded"}</Field>
          <Field label="Void category on the order">{o.void_category?.trim() || "Not recorded"}</Field>
        </dl>
        {o.items.length > 0 && <><h5 className="font-medium">Item lines on the order</h5>
          <ul className="space-y-0.5">{[...o.items].sort((a, b) => a.line_index - b.line_index).map((i) => <li key={i.id}>{i.quantity ?? "Qty not recorded"} × {i.description || i.product_id || "Item not recorded"} · {money(i.line_value_not_loss)} <span className="text-xs text-muted-foreground">(line value, not a loss)</span></li>)}</ul></>}
        {o.history.length > 0 && <><h5 className="font-medium">Till history of the order</h5>
          <ol className="space-y-0.5">{[...o.history].sort((a, b) => a.event_index - b.event_index).map((h) => <li key={h.id}>{[h.date_text, h.time_text].filter(Boolean).join(" ") || "Time not recorded"} · {h.code || "Code not recorded"} · Till login: {h.operator || "Not recorded"} · {money(h.recorded_value)}</li>)}</ol></>}
      </div>
      : <p className="text-muted-foreground">No order journal was imported for this event, so the order number, who opened the order, item lines and reason are unknown.</p>}
    <OwnerEventLink event={e} />
    <p className="text-xs text-muted-foreground">Event {e.id} · Source: {e.journal_filename || "journal"}</p>
  </div>;
}

function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / PAGE));
  if (pages <= 1) return null;
  return <nav className="flex items-center justify-between gap-2 text-sm" aria-label="Pages">
    <Button variant="outline" size="sm" className="min-h-10" disabled={page === 0} onClick={() => onPage(page - 1)}>Previous</Button>
    <span>{page * PAGE + 1}–{Math.min(total, (page + 1) * PAGE)} of {total}</span>
    <Button variant="outline" size="sm" className="min-h-10" disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>Next</Button>
  </nav>;
}

function Tile({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return <div className="min-w-0 rounded-lg border bg-card p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="break-words text-lg font-semibold leading-tight">{value}</p>{note && <p className="text-xs text-muted-foreground">{note}</p>}</div>;
}

export function RemovedItemsView(p: RemovedItemsViewProps) {
  const key = (n: string) => `${p.storageKey}:${n}`;
  const [view, setView] = usePersistentState<View>(key("view"), "calendar");
  const [period, setPeriod] = usePersistentState<RegisterPeriod>(key("period"), "calendar");
  const [search, setSearch] = usePersistentState(key("search"), "");
  const [sort, setSort] = usePersistentState<{ by: StaffSort; dir: "asc" | "desc" }>(key("sort"), { by: "removals", dir: "desc" });
  const [types, setTypes] = usePersistentState<TillEventKind[]>(key("types"), []);
  const [month, setMonth] = useState(p.startDate.slice(0, 7));
  const [selectedDay, setSelectedDay] = useState(p.startDate);
  const [compare, setCompare] = useState<string[]>([]);
  const [staff, setStaff] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [showMissing, setShowMissing] = useState(false);

  const [y, m] = month.split("-").map(Number);
  const monthRange = { start: `${month}-01`, end: `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}` };
  const range = view === "calendar" || period === "calendar" ? monthRange : period === "range" ? { start: p.startDate, end: p.endDate } : null;
  const q = useQuery({ queryKey: [...p.queryKey, range?.start ?? "all", range?.end ?? "all"], enabled: p.enabled, refetchInterval: 60000, queryFn: () => p.load(range?.start ?? null, range?.end ?? null) });

  const locName = (id: string) => p.locations.find((l) => l.id === id)?.name ?? "Location";
  const all = useMemo(() => cleanTillEvents(q.data?.events ?? [], p.scopeIds, range?.start, range?.end), [q.data, p.scopeIds, range?.start, range?.end]);
  const removals = useMemo(() => all.filter((e) => kindOf(e.event_code) === "REMITEMS"), [all]);
  const totals = useMemo(() => removalTotals(all), [all]);
  const coverage = useMemo(() => {
    if (!q.data) return null;
    const start = range?.start ?? [...q.data.coverage.keys()].map((k) => k.split("|")[1]).concat(all.map((e) => e.trading_date)).sort()[0];
    return start ? periodCoverage(start, range?.end ?? p.today, p.scopeIds, q.data.coverage, p.today) : null;
  }, [q.data, range?.start, range?.end, p.scopeIds, p.today, all]);
  const note = coverageNote(coverage);
  const periodLabel = range ? formatOrdinalRange(range.start, range.end) : "All recorded dates";
  const rows = useMemo(() => summariseStaff(all), [all]);
  const shown = useMemo(() => sortStaff(filterStaff(rows, search, locName), sort.by, sort.dir, locName), [rows, search, sort, p.locations]); // eslint-disable-line react-hooks/exhaustive-deps
  const person = staff ? rows.find((r) => r.key === staff) ?? null : null;
  const personEvents = useMemo(() => staff ? all.filter((e) => staffKey(e) === staff) : [], [all, staff]);
  const timeline = useMemo(() => [...personEvents].filter((e) => !types.length || types.includes(kindOf(e.event_code))).reverse(), [personEvents, types]);
  const go = (fn: () => void) => { fn(); setPage(0); setOpened(null); };
  const shiftMonth = (by: number) => { const d = new Date(y, m - 1 + by, 1); go(() => setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`)); };
  const file = (name: string) => `${name}-${range ? `${range.start}_to_${range.end}` : "all-dates"}.csv`;
  const save = (csv: string, name: string) => deliverFile(new Blob([csv], { type: "text/csv;charset=utf-8" }), file(name));
  const download = () => view === "staff" && person ? save(eventsCsv([...timeline].reverse(), locName, note), "till-login-timeline")
    : view === "staff" ? save(staffCsv(shown, locName, note), "staff-comparison") : save(eventsCsv(dayRows ?? removals, locName, note), "removed-items");

  const eventList = (list: StaffEvent[], showKind: boolean) => <ul className="space-y-2">{list.slice(page * PAGE, (page + 1) * PAGE).map((e) => { const kind = kindOf(e.event_code); return (
    <li key={e.id} className="rounded-lg border bg-card">
      <button type="button" className="flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-1 p-3 text-left text-sm" aria-expanded={opened === e.id} onClick={() => setOpened(opened === e.id ? null : e.id)}>
        <strong className="whitespace-nowrap">{formatOrdinalDate(e.trading_date, true)} · {e.source_time_text || "Time not recorded"}</strong>
        {showKind && <span className="rounded border px-1.5 text-xs">{EVENT_KIND_LABEL[kind]}</span>}
        <span className="text-muted-foreground">{locName(e.location_id)} · {e.source_operator?.trim() || NO_LOGIN}</span>
        <span className="ml-auto flex items-center gap-2 font-medium">
          {kind === "REMITEMS" ? (e.removed_item_count == null ? "Units unavailable" : plural(e.removed_item_count, "unit")) : kind === "VOID" ? `Void value ${money(e.original_amount)} (not a loss)` : kind === "REFUND" ? `Original sale ${money(e.original_amount)}` : ""}
          <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", opened === e.id && "rotate-180")} aria-hidden="true" />
        </span>
      </button>
      {opened === e.id && <EventDetails event={e} locName={locName} loadOrder={p.loadOrder} />}
    </li>); })}</ul>;

  const selInMonth = selectedDay.startsWith(month);
  const dayRows = view === "calendar" && selInMonth ? removals.filter((e) => e.trading_date === selectedDay) : null;
  const dayCov = p.scopeIds.map((id) => ({ id, state: q.data?.coverage.get(`${id}|${selectedDay}`) }));
  const dayComplete = dayCov.filter((c) => c.state === "complete").length;
  const sortHead = (by: StaffSort, label: string, right = false, title?: string) => <TableHead key={by} title={title} className={cn("whitespace-nowrap", right && "text-right")} aria-sort={sort.by === by ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
    <button type="button" className={cn("inline-flex min-h-10 items-center gap-1", sort.by === by && "font-semibold text-foreground")} onClick={() => go(() => setSort({ by, dir: sort.by === by && sort.dir === "desc" ? "asc" : "desc" }))}>{label}{sort.by === by ? (sort.dir === "asc" ? " ↑" : " ↓") : <ArrowUpDown className="h-3 w-3 opacity-50" aria-hidden="true" />}</button>
  </TableHead>;
  const toggleCompare = (k: string) => setCompare((c) => c.includes(k) ? c.filter((x) => x !== k) : c.length >= 2 ? [c[1], k] : [...c, k]);
  const picked = compare.map((k) => rows.find((r) => r.key === k)).filter(Boolean) as StaffRow[];
  const name = (r: StaffRow) => r.login ?? NO_LOGIN;

  return <section className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <h2 className="text-lg font-semibold">Removed items &amp; till logins</h2>
      <Button variant="outline" size="sm" className="min-h-10 gap-2" disabled={!q.data} onClick={download}><Download className="h-4 w-4" />Download CSV</Button>
    </div>
    <div className="inline-flex max-w-full flex-wrap rounded-lg border bg-background p-1" role="group" aria-label="Removed items view">
      {([["calendar", "Calendar"], ["list", "All removals"], ["staff", "Staff comparison"]] as [View, string][]).map(([v, label]) =>
        <Button key={v} type="button" size="sm" variant={view === v ? "default" : "ghost"} aria-pressed={view === v} onClick={() => go(() => { setView(v); setStaff(null); })}>{label}</Button>)}
    </div>
    {view !== "calendar" && <div className="flex flex-wrap items-center gap-2">
      <EventRegisterControls period={period} onPeriodChange={(next) => go(() => setPeriod(next))} rangeControl={p.rangeControl} />
      {period === "calendar" && <div className="inline-flex items-center gap-1">
        <Button variant="ghost" className="h-10 w-10 p-0" aria-label="Previous month" onClick={() => shiftMonth(-1)}>‹</Button>
        <strong className="text-sm">{monthLabel(y, m - 1)}</strong>
        <Button variant="ghost" className="h-10 w-10 p-0" aria-label="Next month" onClick={() => shiftMonth(1)}>›</Button>
      </div>}
    </div>}

    {q.isError ? <p role="alert">Could not load till events. Nothing has changed — it will retry.</p> : !q.data ? <p>Loading till events…</p> : <>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label={`Removed items summary for ${periodLabel}`}>
        <Tile label="Removal events" value={totals.events} note={periodLabel} />
        <Tile label="Units removed" value={totals.events && totals.unitsUnknown === totals.events ? UNAVAILABLE : totals.units} note={totals.unitsUnknown ? `${totals.unitsUnknown} events without a unit count` : undefined} />
        <Tile label="Till logins with removals" value={totals.logins} note={totals.missingLogin ? `${totals.missingLogin} events without a login` : "Counted per location"} />
        <Tile label="Removed value" value={totals.events === 0 ? "—" : totals.value == null ? UNAVAILABLE : money(totals.value)}
          note={totals.events === 0 ? undefined : totals.value == null ? "The journal records no amount for removals" : `Recorded for ${totals.valueKnown} of ${totals.events} events`} />
      </div>
      {coverage && coverage.complete < coverage.expected ? <div className="rounded-lg border border-warning/60 bg-warning/10 p-3 text-sm" role="status">
        <p><strong>Journal coverage is incomplete.</strong> {note}</p>
        <button type="button" className="mt-1 min-h-10 underline" aria-expanded={showMissing} onClick={() => setShowMissing(!showMissing)}>{showMissing ? "Hide" : "Show"} {plural(coverage.missing.length, "missing location-day")}</button>
        {showMissing && <ul className="mt-1 grid max-h-48 grid-cols-1 gap-x-4 overflow-y-auto text-xs sm:grid-cols-2">{coverage.missing.map((d) => <li key={`${d.location_id}|${d.date}`}>{formatOrdinalDate(d.date)} · {locName(d.location_id)} · {d.state === "no_source" ? "nothing received" : "sales totals only, no journal"}</li>)}</ul>}
      </div> : <p className="text-sm text-muted-foreground">{note}</p>}

      {view === "calendar" && <>
        <EventMonthCalendar month={month} selectedDay={selectedDay} eventNoun={{ singular: "removal event", plural: "removal events" }} loading={q.isLoading}
          onMonthChange={(next) => go(() => setMonth(next))} onSelectDay={(d) => go(() => setSelectedDay(d))} countForDay={(d) => removals.filter((e) => e.trading_date === d).length} />
        {dayRows ? <div className="space-y-2">
          <h3 className="font-medium">{formatOrdinalDate(selectedDay, true)}</h3>
          <p className="text-sm text-muted-foreground">{plural(dayRows.length, "removal event")} · {unitsText(dayRows)} · full journal read for {dayComplete} of {plural(p.scopeIds.length, "location")}.</p>
          {dayRows.length === 0 && <p className="text-sm">{selectedDay > p.today ? "Future date — nothing recorded yet." : dayComplete === p.scopeIds.length && dayComplete > 0 ? "No removals — the full journal was read for this day." : "No removals found, but the journal is missing or partial for this day, so removals may be missing."}</p>}
          {eventList(dayRows, false)}<Pager page={page} total={dayRows.length} onPage={setPage} />
        </div> : <p className="text-sm text-muted-foreground">Selected day {formatOrdinalDate(selectedDay)} is in another month. Pick a day above.</p>}
      </>}

      {view === "list" && <>
        {!removals.length && <p className="text-sm">No removal events imported for this selection.{coverage && coverage.complete < coverage.expected ? " Journal coverage is incomplete, so this is not a confirmed zero." : ""}</p>}
        {eventList(removals, false)}<Pager page={page} total={removals.length} onPage={setPage} />
      </>}

      {view === "staff" && !person && <>
        <p className="text-sm text-muted-foreground">One row per till login and location, exactly as Captiva recorded the login that performed the action. A shared login does not identify a person, and the same name at two locations is not merged. Money is shown per event type only — there is no combined loss figure.</p>
        <div className="flex flex-wrap items-center gap-2">
          <Input className="h-10 w-full sm:w-64" type="search" placeholder="Search login or location" aria-label="Search till logins" value={search} onChange={(e) => go(() => setSearch(e.target.value))} />
          <div className="flex items-center gap-2 md:hidden">
            <Select value={sort.by} onValueChange={(v) => go(() => setSort({ by: v as StaffSort, dir: v === "login" || v === "location" ? "asc" : "desc" }))}>
              <SelectTrigger className="h-10 w-48" aria-label="Sort by"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="login">Till login</SelectItem><SelectItem value="location">Location</SelectItem>{STAFF_METRICS.map((mt) => <SelectItem key={mt.id} value={mt.id}>{mt.short}</SelectItem>)}</SelectContent>
            </Select>
            <Button variant="outline" className="h-10" aria-label="Reverse sort order" onClick={() => go(() => setSort({ ...sort, dir: sort.dir === "asc" ? "desc" : "asc" }))}>{sort.dir === "asc" ? "↑" : "↓"}</Button>
          </div>
          <span className="text-sm text-muted-foreground">{plural(shown.length, "login")}{shown.length !== rows.length ? ` of ${rows.length}` : ""} · tick two to compare</span>
        </div>

        {picked.length > 0 && <div className="rounded-lg border bg-card p-3" aria-label="Side-by-side comparison">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className="font-medium">Side-by-side comparison · {periodLabel}</h3><Button variant="ghost" size="sm" onClick={() => setCompare([])}>Clear</Button></div>
          {picked.length < 2 ? <p className="text-sm text-muted-foreground">{name(picked[0])} ({locName(picked[0].location_id)}) selected — tick one more login to compare.</p>
            : <div className="grid grid-cols-2 gap-x-3 text-sm sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)]">
              <span className="hidden sm:block" />
              {picked.map((r) => <div key={r.key} className="min-w-0 border-b pb-1"><button type="button" className="break-words text-left font-semibold underline" onClick={() => go(() => setStaff(r.key))}>{name(r)}</button><p className="text-xs text-muted-foreground">{locName(r.location_id)}</p></div>)}
              {STAFF_METRICS.map((mt) => <div key={mt.id} className="col-span-2 grid grid-cols-subgrid border-b py-1.5 last:border-b-0 sm:col-span-3">
                <span className="col-span-2 text-xs text-muted-foreground sm:col-span-1 sm:text-sm">{mt.label}</span>
                {picked.map((r) => <span key={r.key} className="min-w-0 break-words font-medium tabular-nums">{metricText(r, mt.id)}</span>)}
              </div>)}
            </div>}
          {coverage && coverage.complete < coverage.expected && <p className="mt-2 text-xs text-muted-foreground">Partial totals: {note}</p>}
        </div>}

        {!shown.length ? <p className="text-sm">{rows.length ? "No till login matches the search." : "No till exception events imported for this selection."}</p> : <>
          <div className="hidden overflow-x-auto rounded-lg border md:block">
            <Table>
              <TableHeader><TableRow>
                <TableHead className="w-10"><span className="sr-only">Compare</span></TableHead>
                {sortHead("login", "Till login")}{sortHead("location", "Location")}
                {STAFF_METRICS.map((mt) => sortHead(mt.id, mt.short, true, mt.label))}
              </TableRow></TableHeader>
              <TableBody>{shown.slice(page * PAGE, (page + 1) * PAGE).map((r) => <TableRow key={r.key} data-state={compare.includes(r.key) ? "selected" : undefined}>
                <TableCell><Checkbox checked={compare.includes(r.key)} onCheckedChange={() => toggleCompare(r.key)} aria-label={`Compare ${name(r)}, ${locName(r.location_id)}`} /></TableCell>
                <TableCell><button type="button" className={cn("min-h-10 text-left font-medium underline", !r.login && "italic")} onClick={() => go(() => setStaff(r.key))}>{name(r)}</button></TableCell>
                <TableCell className="whitespace-nowrap">{locName(r.location_id)}</TableCell>
                {STAFF_METRICS.map((mt) => <TableCell key={mt.id} className="whitespace-nowrap text-right tabular-nums">{metricText(r, mt.id)}</TableCell>)}
              </TableRow>)}</TableBody>
            </Table>
          </div>
          <ul className="space-y-2 md:hidden">{shown.slice(page * PAGE, (page + 1) * PAGE).map((r) => <li key={r.key} className={cn("rounded-lg border bg-card p-3", compare.includes(r.key) && "border-foreground")}>
            <div className="flex items-start justify-between gap-2">
              <button type="button" className="min-h-10 min-w-0 text-left" onClick={() => go(() => setStaff(r.key))}><span className={cn("block break-words font-semibold underline", !r.login && "italic")}>{name(r)}</span><span className="text-xs text-muted-foreground">{locName(r.location_id)}</span></button>
              <label className="flex min-h-10 shrink-0 items-center gap-2 text-xs"><Checkbox checked={compare.includes(r.key)} onCheckedChange={() => toggleCompare(r.key)} aria-label={`Compare ${name(r)}, ${locName(r.location_id)}`} />Compare</label>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">{STAFF_METRICS.map((mt) => <div key={mt.id} className="min-w-0"><dt className="text-xs text-muted-foreground">{mt.short}</dt><dd className="break-words font-medium tabular-nums">{metricText(r, mt.id)}</dd></div>)}</dl>
          </li>)}</ul>
          <Pager page={page} total={shown.length} onPage={setPage} />
          <p className="text-xs text-muted-foreground">Void value is the recorded value of voided orders, not a loss. Refund figures are the original sale amount, not the amount refunded. Removals and deleted service charges have no recorded amount.</p>
        </>}
      </>}

      {view === "staff" && staff && <div className="space-y-3">
        <Button variant="outline" size="sm" className="min-h-10 gap-2" onClick={() => go(() => setStaff(null))}><ArrowLeft className="h-4 w-4" />Back to comparison</Button>
        <div><h3 className="text-base font-semibold">{person ? name(person) : "Till login"} · {locName(staff.split("|")[0])}</h3>
          <p className="text-sm text-muted-foreground">Every till exception event recorded under this login at this location · {periodLabel}. Events are listed under the login that performed the action, not the one that opened the order.</p></div>
        {!person ? <p className="text-sm">No events for this login in the current period and location selection.</p> : <>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">{STAFF_METRICS.map((mt) => <div key={mt.id} className="min-w-0 rounded-lg border bg-card p-2"><dt className="text-xs text-muted-foreground">{mt.label}</dt><dd className="break-words font-semibold tabular-nums">{metricText(person, mt.id)}</dd></div>)}</dl>
          {coverage && coverage.complete < coverage.expected && <p className="text-xs text-muted-foreground">Partial totals: {note}</p>}
          <div className="flex flex-wrap gap-2" role="group" aria-label="Event types">
            <Button size="sm" className="min-h-10" variant={types.length ? "outline" : "default"} aria-pressed={!types.length} onClick={() => go(() => setTypes([]))}>All ({personEvents.length})</Button>
            {KINDS.map((k) => { const n = personEvents.filter((e) => kindOf(e.event_code) === k).length; return n || types.includes(k) ? <Button key={k} size="sm" className="min-h-10" variant={types.includes(k) ? "default" : "outline"} aria-pressed={types.includes(k)}
              onClick={() => go(() => setTypes(types.includes(k) ? types.filter((x) => x !== k) : [...types, k]))}>{EVENT_KIND_LABEL[k]} ({n})</Button> : null; })}
          </div>
          {types.length > 0 && <p className="text-sm text-muted-foreground">{plural(timeline.length, "event")} shown · void value {knownMoney(timeline.filter((e) => kindOf(e.event_code) === "VOID").length, sumKnown(timeline, "VOID"), unknown(timeline, "VOID"))} · refund original sale amount {knownMoney(timeline.filter((e) => kindOf(e.event_code) === "REFUND").length, sumKnown(timeline, "REFUND"), unknown(timeline, "REFUND"))}</p>}
          {!timeline.length && <p className="text-sm">No events of the selected types.</p>}
          {eventList(timeline, true)}<Pager page={page} total={timeline.length} onPage={setPage} />
        </>}
      </div>}
    </>}
  </section>;
}

const ofKind = (list: StaffEvent[], k: TillEventKind) => list.filter((e) => kindOf(e.event_code) === k);
const unknown = (list: StaffEvent[], k: TillEventKind) => ofKind(list, k).filter((e) => e.original_amount == null).length;
function sumKnown(list: StaffEvent[], k: TillEventKind): number | null {
  const known = ofKind(list, k).filter((e) => e.original_amount != null);
  return known.length ? Math.round(known.reduce((a, e) => a + Number(e.original_amount), 0) * 100) / 100 : null;
}
function unitsText(list: StaffEvent[]): string {
  const t = removalTotals(list);
  if (t.events && t.unitsUnknown === t.events) return "units unavailable";
  return t.unitsUnknown ? `${t.units} units (${t.events - t.unitsUnknown} of ${t.events} known)` : `${t.units} units`;
}
