import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/currency";
import { formatOrdinalDate } from "@/lib/ordinalDate";
import {
  CATEGORY_LABEL, CATEGORY_ORDER, DAY_STATE_LABEL, FLAG_LABEL, METHOD_LABEL, STATUS_LABEL, buildRefundQueue, compareRefund, dailyTotals, eventLabel, findEventOrder,
  orderTimeline, sumBuckets, type Bucket, type OwnerDay, type PayMethod, type PaymentOrder, type RefundCategory,
} from "@/lib/ownerControls";
import { cn } from "@/lib/utils";

export type OwnerView = "refunds" | "payments" | "cash";
export interface JournalEvent { id: string; location_id: string; trading_date: string; source_event_key: string; event_code: string; source_time_text: string | null; source_operator: string | null; original_amount: number | null }
export interface OwnerFocus { event: string; loc: string | null; date: string | null }
const PAGE = 25;
const METHODS: PayMethod[] = ["cash", "card", "voucher", "unknown"];
const eur = (c: number) => formatCurrency(c / 100);
const signed = (c: number) => `${c > 0 ? "+" : c < 0 ? "−" : ""}${eur(Math.abs(c))}`;
const timeOf = (at: string | null, day?: string) => !at ? "Time not recorded" : at.slice(0, 10) === day ? at.slice(11) : `${formatOrdinalDate(at.slice(0, 10))} ${at.slice(11)}`;
/** A bucket never reads as €0.00 unless the day's detail really holds no such rows or all its amounts are known. */
function bucketText(b: Bucket): string {
  if (b.count === 0) return "€0.00 · no rows";
  if (b.noAmount === b.count) return `Unavailable · ${b.count} row${b.count === 1 ? "" : "s"} without an amount`;
  return `${eur(b.cents)} · ${b.count} row${b.count === 1 ? "" : "s"}${b.noAmount ? ` (${b.count - b.noAmount} of ${b.count} with an amount)` : ""}`;
}
const Tag = ({ children, tone }: { children: ReactNode; tone?: "warn" }) => <span className={cn("rounded border px-1.5 py-0.5 text-xs", tone === "warn" && "border-destructive text-destructive")}>{children}</span>;

function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.ceil(total / PAGE);
  if (pages <= 1) return null;
  return <div className="flex items-center justify-between gap-2 text-sm">
    <Button variant="outline" className="min-h-11" disabled={page === 0} onClick={() => onPage(page - 1)}>Previous</Button>
    <span>Page {page + 1} of {pages}</span>
    <Button variant="outline" className="min-h-11" disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>Next</Button>
  </div>;
}

function OrderTimeline({ order, day, highlightKey, journal }: { order: PaymentOrder; day: string; highlightKey?: string | null; journal: (key: string | null) => JournalEvent | undefined }) {
  const cmp = compareRefund(order);
  return <div className="space-y-3 border-t p-3 text-sm">
    <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      <div><dt className="text-xs text-muted-foreground">Order</dt><dd className="break-words">{order.order_number ?? "Number not recorded"}</dd></div>
      <div><dt className="text-xs text-muted-foreground">Order opened by</dt><dd className="break-words">{order.opener ?? "Not recorded"}</dd></div>
      <div><dt className="text-xs text-muted-foreground">Records on this order</dt><dd>{order.events.length} till event{order.events.length === 1 ? "" : "s"} · {order.payments.length} payment row{order.payments.length === 1 ? "" : "s"}</dd></div>
    </dl>
    <ol className="space-y-1.5" aria-label="Order sequence">
      {orderTimeline(order).map((t, i) => { const e = t.event, p = t.payment, j = e ? journal(e.event_key) : undefined; return (
        <li key={i} className={cn("grid grid-cols-1 gap-x-3 gap-y-0.5 rounded-md border p-2 sm:grid-cols-[9rem_1fr_auto]", e && highlightKey && e.event_key === highlightKey && "border-2 border-foreground")}>
          <span className="whitespace-nowrap tabular-nums">{timeOf(t.at, day)}</span>
          <span className="min-w-0 break-words">
            <strong>{e ? eventLabel(e.code) : `${METHOD_LABEL[p!.method]} · ${STATUS_LABEL[p!.status]}`}</strong>
            <span className="text-muted-foreground"> · {e ? "recorded by" : "taken by"} {(e ?? p!).operator ?? "login not recorded"}</span>
            {j?.original_amount != null && e!.code === "REFUND" && <span className="block text-xs text-muted-foreground">Original sale amount on the journal: {formatCurrency(Number(j.original_amount))} (not the amount refunded)</span>}
            {t.uncertain && <span className="block text-xs font-medium">{t.at ? "Same timestamp as another record — sequence uncertain" : "No time recorded — position in the sequence unknown"}</span>}
          </span>
          <span className="font-medium tabular-nums sm:text-right">{p ? (p.cents == null ? "Amount unavailable" : eur(p.cents)) : ""}</span>
        </li>); })}
    </ol>
    <div className="rounded-md bg-muted p-3">
      {cmp.comparable
        ? <><p>Row marked refund <strong>{eur(cmp.refundCents)}</strong> · {cmp.laterCount} later standard payment{cmp.laterCount === 1 ? "" : "s"} <strong>{eur(cmp.laterCents)}</strong> · difference <strong>{signed(cmp.differenceCents)}</strong></p>
          <p className="text-xs text-muted-foreground">For review only. A row marked refund is a till record, not a confirmed payout, and a difference is not a finding — check the receipt and card slip.</p></>
        : <p>{"reason" in cmp ? cmp.reason : ""}</p>}
    </div>
  </div>;
}

export function OwnerControlsView(p: {
  days: OwnerDay[]; journalEvents: JournalEvent[]; locations: { id: string; name: string }[]; rangeLabel: string;
  detailState: "ok" | "not_available" | "not_authorised"; focus: OwnerFocus | null; onClearFocus: () => void;
  view: OwnerView; onView: (v: OwnerView) => void; cashCheck: ReactNode;
}) {
  const locName = (id: string) => p.locations.find((l) => l.id === id)?.name ?? "Location";
  const [cat, setCat] = useState<RefundCategory | "all">("all");
  const [page, setPage] = useState(0);
  const [dayPage, setDayPage] = useState(0);
  const [opened, setOpened] = useState<string | null>(null);
  const focusRef = useRef<HTMLDivElement>(null);
  const queue = useMemo(() => buildRefundQueue(p.days), [p.days]);
  const journalMap = useMemo(() => new Map(p.journalEvents.map((e) => [`${e.location_id}|${e.source_event_key}`, e])), [p.journalEvents]);
  const counts = useMemo(() => { const c = { ready: 0, pending: 0, journal_unavailable: 0, no_source: 0 }; p.days.forEach((d) => c[d.state]++); return c; }, [p.days]);
  const focused = p.focus ? findEventOrder(p.days, p.focus.event, p.focus.loc) : null;
  const focusDay = p.focus?.date ? p.days.find((d) => d.date === p.focus!.date && (!p.focus!.loc || d.location_id === p.focus!.loc)) : undefined;
  useEffect(() => { if (p.focus) focusRef.current?.scrollIntoView({ block: "start" }); }, [p.focus?.event, !!focused]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = cat === "all" ? queue : queue.filter((q) => q.category === cat);
  const inDetail = new Set(p.days.flatMap((d) => d.state === "ready" ? d.orders.flatMap((o) => o.events.map((e) => `${d.location_id}|${e.event_key}`)) : []));
  const stateOf = new Map(p.days.map((d) => [`${d.location_id}|${d.date}`, d.state]));
  const unmatched = p.journalEvents.filter((e) => e.event_code === "REFUND" && !inDetail.has(`${e.location_id}|${e.source_event_key}`));
  const readyDays = p.days.filter((d) => d.state === "ready");
  const totals = readyDays.map((d) => dailyTotals(d.orders));
  const missing = p.days.length - counts.ready;
  const tabs: [OwnerView, string][] = [["refunds", "Refund review"], ["payments", "Daily payments"], ["cash", "Shift cash check"]];

  return <div className="space-y-4">
    <div className="inline-flex max-w-full flex-wrap rounded-lg border bg-background p-1" role="group" aria-label="Owner Controls view">
      {tabs.map(([id, label]) => <Button key={id} type="button" size="sm" className="min-h-11" variant={p.view === id ? "default" : "ghost"} aria-pressed={p.view === id} onClick={() => p.onView(id)}>{label}</Button>)}
    </div>

    {p.view !== "cash" && <div className="rounded-lg border p-3 text-sm" role="status">
      <p><strong>{p.rangeLabel}</strong>: payment detail loaded for {counts.ready} of {p.days.length} location-day{p.days.length === 1 ? "" : "s"}
        {counts.pending ? ` · ${counts.pending} payment detail pending` : ""}{counts.journal_unavailable + counts.no_source ? ` · ${counts.journal_unavailable + counts.no_source} journal unavailable` : ""}.</p>
      {p.detailState === "not_available" && <p className="mt-1 font-medium">Payment detail pending: the payment detail feed is not available yet, so nothing below is a zero.</p>}
      {p.detailState === "not_authorised" && <p className="mt-1 font-medium">Payment detail could not be read with this sign-in. Nothing below is a zero.</p>}
      {missing > 0 && <details className="mt-1"><summary className="min-h-11 cursor-pointer py-2 underline">Days without payment detail ({missing})</summary>
        <ul className="max-h-60 space-y-0.5 overflow-auto">{p.days.filter((d) => d.state !== "ready").map((d) => <li key={`${d.location_id}|${d.date}`}>{formatOrdinalDate(d.date, true)} · {locName(d.location_id)} · {DAY_STATE_LABEL[d.state]}</li>)}</ul>
      </details>}
    </div>}

    {p.view === "refunds" && <section className="space-y-3" aria-labelledby="oc-queue">
      {p.focus && <div ref={focusRef} className="scroll-mt-4 rounded-xl border-2 border-foreground bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 p-3">
          <strong>Linked till event{p.focus.date ? ` · ${formatOrdinalDate(p.focus.date, true)}` : ""}{focused ? ` · ${locName(focused.day.location_id)} · ${eventLabel(focused.event.code)}` : ""}</strong>
          <Button variant="outline" className="min-h-11" onClick={p.onClearFocus}>Back to selected period</Button>
        </div>
        {focused ? <OrderTimeline order={focused.order} day={focused.day.date} highlightKey={p.focus.event} journal={(k) => journalMap.get(`${focused.day.location_id}|${k}`)} />
          : <p className="border-t p-3 text-sm">{!focusDay ? "This event's day is outside the selected location or has no source yet — Journal unavailable."
            : focusDay.state === "ready" ? "This event is not in the payment detail for its day, so its order cannot be shown."
            : `${DAY_STATE_LABEL[focusDay.state]} for this day — the order sequence cannot be shown yet.`}</p>}
      </div>}
      <h2 id="oc-queue" className="text-lg font-semibold">Refund review queue</h2>
      <p className="text-sm text-muted-foreground">Orders with a refund record, cash-involved first. These are prompts to check paperwork, not conclusions about anyone.</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by type">
        {(["all", ...CATEGORY_ORDER] as const).map((c) => { const n = c === "all" ? queue.length : queue.filter((q) => q.category === c).length; return (
          <Button key={c} type="button" size="sm" className="min-h-11" variant={cat === c ? "default" : "outline"} aria-pressed={cat === c} onClick={() => { setCat(c); setPage(0); }}>{c === "all" ? "All" : CATEGORY_LABEL[c]} ({n})</Button>); })}
      </div>
      {shown.length === 0 && <p className="text-sm">{counts.ready === 0 ? "No payment detail is loaded for this period, so refunds cannot be reviewed here yet. This is not a zero." : `No refund records of this type in the ${counts.ready} location-day${counts.ready === 1 ? "" : "s"} with payment detail${missing ? "; other days are not covered" : ""}.`}</p>}
      <ul className="space-y-2">{shown.slice(page * PAGE, (page + 1) * PAGE).map((q) => (
        <li key={q.id} className="rounded-lg border bg-card">
          <button type="button" className="flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-1 p-3 text-left text-sm" aria-expanded={opened === q.id} onClick={() => setOpened(opened === q.id ? null : q.id)}>
            <strong className="whitespace-nowrap">{formatOrdinalDate(q.date, true)} · {timeOf(q.event?.at ?? null, q.date)}</strong>
            <span className="text-muted-foreground">{locName(q.location_id)} · {q.event ? `recorded by ${q.event.operator ?? "login not recorded"}` : "no refund event"}{q.order.order_number ? ` · order ${q.order.order_number}` : ""}</span>
            <span className="flex flex-wrap gap-1">{q.flags.map((f) => <Tag key={f}>{FLAG_LABEL[f]}</Tag>)}</span>
            <span className="ml-auto flex items-center gap-2 font-medium">
              {q.comparison.comparable ? `Difference ${signed(q.comparison.differenceCents)} · review` : "Not compared"}
              <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", opened === q.id && "rotate-180")} aria-hidden="true" />
            </span>
          </button>
          {opened === q.id && <OrderTimeline order={q.order} day={q.date} highlightKey={q.event?.event_key} journal={(k) => journalMap.get(`${q.location_id}|${k}`)} />}
        </li>))}</ul>
      <Pager page={page} total={shown.length} onPage={setPage} />
      {unmatched.length > 0 && <details className="rounded-lg border p-3 text-sm">
        <summary className="min-h-11 cursor-pointer py-2 font-medium">Journal refunds without payment detail ({unmatched.length})</summary>
        <ul className="max-h-72 space-y-1 overflow-auto">{unmatched.map((e) => { const st = stateOf.get(`${e.location_id}|${e.trading_date}`); return (
          <li key={e.id}>{formatOrdinalDate(e.trading_date, true)} · {e.source_time_text ?? "time not recorded"} · {locName(e.location_id)} · {e.source_operator ?? "login not recorded"} — {st && st !== "ready" ? DAY_STATE_LABEL[st] : "Not found in that day's payment detail"}</li>); })}</ul>
      </details>}
    </section>}

    {p.view === "payments" && <section className="space-y-3" aria-labelledby="oc-pay">
      <h2 id="oc-pay" className="text-lg font-semibold">Daily payment rows</h2>
      <p className="text-sm text-muted-foreground">Standard payment rows, each counted once. Rows marked refund and other rows are listed apart and are not taken off these figures. This is a payments breakdown, not revenue, and it changes no report total.</p>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {METHODS.map((m) => <div key={m} className="rounded-xl border bg-card p-3">
          <p className="text-xs text-muted-foreground">Standard · {METHOD_LABEL[m]}</p>
          <p className="break-words font-semibold">{readyDays.length ? bucketText(sumBuckets(totals.map((t) => t.standard[m]))) : "Unavailable"}</p>
          <p className="text-xs text-muted-foreground">{counts.ready} of {p.days.length} location-days</p>
        </div>)}
      </div>
      <ul className="space-y-2">{p.days.slice(dayPage * PAGE, (dayPage + 1) * PAGE).map((d) => { const t = d.state === "ready" ? dailyTotals(d.orders) : null;
        const std = t ? sumBuckets(METHODS.map((m) => t.standard[m])) : null, ref = t ? sumBuckets(METHODS.map((m) => t.refund[m])) : null;
        const j = d.source?.journal_standard_payments, diff = std && j != null && std.noAmount === 0 ? Math.round(Number(j) * 100) - std.cents : 0;
        return <li key={`${d.location_id}|${d.date}`} className="rounded-lg border bg-card p-3 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2"><strong>{formatOrdinalDate(d.date, true)} · {locName(d.location_id)}</strong>
            {t ? <span className="text-muted-foreground">{t.orders} order{t.orders === 1 ? "" : "s"}</span> : <Tag>{DAY_STATE_LABEL[d.state]}</Tag>}</div>
          {t && <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2 xl:grid-cols-3">
            {METHODS.map((m) => <div key={m}><dt className="text-xs text-muted-foreground">Standard · {METHOD_LABEL[m]}</dt><dd className="tabular-nums">{bucketText(t.standard[m])}</dd></div>)}
            <div><dt className="text-xs text-muted-foreground">Rows marked refund (kept apart)</dt><dd className="tabular-nums">{ref!.count ? `${bucketText(ref!)} — ${METHODS.filter((m) => t.refund[m].count).map((m) => `${METHOD_LABEL[m].toLowerCase()} ${t.refund[m].count}`).join(", ")}` : "None recorded"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Other rows (kept apart)</dt><dd className="tabular-nums">{t.other.count ? bucketText(t.other) : "None recorded"}</dd></div>
          </dl>}
          {t && diff !== 0 && <p className="mt-1 text-xs">The journal's own standard payments figure for this day is {formatCurrency(Number(j))}, {signed(diff)} against these rows — review.</p>}
          {t && d.skipped > 0 && <p className="mt-1 text-xs">{d.skipped} order record{d.skipped === 1 ? "" : "s"} could not be read and are not included.</p>}
          {!t && <p className="mt-1 text-muted-foreground">No figures for this day — not a zero.</p>}
        </li>; })}</ul>
      <Pager page={dayPage} total={p.days.length} onPage={setDayPage} />
    </section>}

    {p.view === "cash" && p.cashCheck}
  </div>;
}
