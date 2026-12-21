import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/currency";
import { formatOrdinalDate } from "@/lib/ordinalDate";
import {
  CATEGORY_LABEL, CATEGORY_ORDER, DAY_STATE_LABEL, FLAG_LABEL, HIGH_REASON_LABEL, METHOD_LABEL, OUTCOME_LABEL, STATUS_LABEL, buildRefundQueue, compareRefund, dailyTotals,
  eventLabel, findEventOrder, orderTimeline, refundMarked, refundStaffKey, refundStaffSummary, refundSummary, sumBuckets, timelineWarnings,
  type Bucket, type OrderPayment, type OwnerDay, type PayMethod, type PaymentOrder, type RefundCategory, type RefundItem, type RefundMoney, type RefundStaffRow,
} from "@/lib/ownerControls";
import { cn } from "@/lib/utils";

export type OwnerView = "refunds" | "payments" | "cash" | "checks";
export interface JournalEvent { id: string; location_id: string; trading_date: string; source_event_key: string; event_code: string; source_time_text: string | null; source_operator: string | null; original_amount: number | null }
export interface OwnerFocus { event: string; loc: string | null; date: string | null }
const PAGE = 25, STAFF_SHOWN = 6;
const METHODS: PayMethod[] = ["cash", "card", "voucher", "unknown"];
const eur = (c: number) => formatCurrency(c / 100);
const signed = (c: number) => `${c > 0 ? "+" : c < 0 ? "−" : ""}${eur(Math.abs(c))}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const timeOf = (at: string | null, day?: string) => !at ? "Time not recorded" : at.slice(0, 10) === day ? at.slice(11) : `${formatOrdinalDate(at.slice(0, 10))} ${at.slice(11)}`;
/** A bucket never reads as €0.00 unless the day's detail really holds no such rows or all its amounts are known. */
function bucketText(b: Bucket): string {
  if (b.count === 0) return "€0.00 · no rows";
  if (b.noAmount === b.count) return `Unavailable · ${b.count} row${b.count === 1 ? "" : "s"} without an amount`;
  return `${eur(b.cents)} · ${b.count} row${b.count === 1 ? "" : "s"}${b.noAmount ? ` (${b.count - b.noAmount} of ${b.count} with an amount)` : ""}`;
}
/** Amount of rows marked refund. No rows and rows without an amount are worded, never shown as €0.00. */
const markedText = (b: Bucket, none: string) => b.count === 0 ? none : b.noAmount === b.count ? "Amount unavailable" : eur(b.cents);
const markedNote = (b: Bucket) => b.noAmount && b.noAmount < b.count ? `${b.count - b.noAmount} of ${b.count} rows have an amount` : null;
const methodsOf = (m: RefundMoney) => METHODS.filter((x) => m.byMethod[x].count).map((x) => METHOD_LABEL[x]).join(" + ");
const payText = (p: OrderPayment, day: string) => `${METHOD_LABEL[p.method]} ${p.cents == null ? "(amount unavailable)" : eur(Math.abs(p.cents))} at ${timeOf(p.at, day).toLowerCase()}`;
const logins = (list: (string | null)[]) => { const u = [...new Set(list.map((x) => x ?? "Login not recorded"))]; return u.length ? u.join(", ") : null; };
const outcomeText = (q: RefundItem) => q.review.outcome === "difference" && q.comparison.comparable ? `Difference ${signed(q.comparison.differenceCents)} against later payments — review` : OUTCOME_LABEL[q.review.outcome];

const Tag = ({ children, tone }: { children: ReactNode; tone?: "high" | "strong" }) => <span className={cn("inline-block rounded-full border px-2 py-0.5 text-xs font-medium",
  tone === "high" && "border-primary bg-primary text-primary-foreground", tone === "strong" && "border-foreground")}>{children}</span>;
const card = "rounded-xl border bg-card p-3";

function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.ceil(total / PAGE);
  if (pages <= 1) return null;
  return <div className="flex items-center justify-between gap-2 text-sm">
    <Button variant="outline" className="min-h-11" disabled={page === 0} onClick={() => onPage(page - 1)}>Previous</Button>
    <span>Page {page + 1} of {pages}</span>
    <Button variant="outline" className="min-h-11" disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>Next</Button>
  </div>;
}

function Stat({ label, value, sub, onClick, active, accent }: { label: string; value: string; sub?: ReactNode; onClick?: () => void; active?: boolean; accent?: boolean }) {
  const inner = <>
    <span className="block text-xs font-medium text-muted-foreground">{label}</span>
    <span className={cn("block break-words text-xl font-semibold tabular-nums leading-tight sm:text-2xl", accent && "text-primary")}>{value}</span>
    {sub && <span className="mt-0.5 block text-xs text-muted-foreground">{sub}</span>}
  </>;
  return onClick
    ? <button type="button" aria-pressed={!!active} onClick={onClick} className={cn(card, "min-h-11 text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", active && "border-primary ring-1 ring-primary")}>{inner}<span className="mt-1 block text-xs font-medium text-primary">{active ? "Showing these — tap to clear" : "Show these"}</span></button>
    : <div className={card}>{inner}</div>;
}

/** Opened entry: plain-language payment summary first, then who used which login, then the exact recorded sequence. */
function OrderDetail({ order, day, highlightKey, journal, item }: { order: PaymentOrder; day: string; highlightKey?: string | null; journal: (key: string | null) => JournalEvent | undefined; item?: RefundItem }) {
  const cmp = compareRefund(order), timeline = orderTimeline(order), warn = timelineWarnings(timeline);
  const ref = order.payments.filter((p) => p.status === "refund"), std = order.payments.filter((p) => p.status === "standard"), other = order.payments.filter((p) => p.status === "other");
  const evs = order.events.filter((e) => e.code === "REFUND"), marked = refundMarked(order);
  const who: [string, string][] = [
    ["Order opened by", order.opener ?? "Not recorded"],
    ["Refund event recorded by", logins(evs.map((e) => e.operator)) ?? "No refund event on this order"],
    ["Row marked refund entered by", logins(ref.map((p) => p.operator)) ?? "No row marked refund"],
    ["Standard payments taken by", logins(std.map((p) => p.operator)) ?? "No standard payment"],
  ];
  return <div className="space-y-3 border-t p-3 text-sm">
    <div className="space-y-1.5 rounded-lg bg-muted p-3">
      <h4 className="font-semibold">Payment summary</h4>
      <p>{ref.length ? <>The till marked <strong>{markedText(marked.total, "")}</strong> as refund on this order{marked.total.noAmount && marked.total.noAmount < marked.total.count ? ` (${markedNote(marked.total)})` : ""}: {ref.map((p) => payText(p, day)).join("; ")}.</>
        : evs.length ? "No payment row is marked refund on this order — the refund is a till event only, so no refund amount is shown." : "No refund is recorded on this order."}</p>
      <p>{std.length ? `Standard payments on this order: ${std.map((p) => payText(p, day)).join("; ")}.` : "No standard payment is recorded on this order."}{other.length ? ` ${plural(other.length, "other payment record")} also on the order.` : ""}</p>
      {evs.length > 1 && <p>This order has {evs.length} refund events. The amount belongs to the order as a whole and is counted once.</p>}
      {(evs.length > 0 || ref.length > 0) && <p>{cmp.comparable
        ? <>After the refund record, {plural(cmp.laterCount, "standard payment")} total <strong>{eur(cmp.laterCents)}</strong> against <strong>{eur(cmp.refundCents)}</strong> marked refund — {cmp.differenceCents === 0 ? "the same amount." : <>difference <strong>{signed(cmp.differenceCents)}</strong>.</>}</>
        : "reason" in cmp ? cmp.reason : ""}</p>}
      {item?.review.high && <p><Tag tone="high">High priority</Tag> <span className="font-medium">{HIGH_REASON_LABEL[item.review.high]}.</span></p>}
      <p className="text-xs text-muted-foreground">For review only. A row marked refund is a till record — not a confirmed payout, cash handed over or a loss — and a difference is not a finding. Check the receipt and card slip.</p>
    </div>
    <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
      <div><dt className="text-xs text-muted-foreground">Order</dt><dd className="break-words">{order.order_number ?? "Number not recorded"}</dd></div>
      {who.map(([k, v]) => <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="break-words">{v}</dd></div>)}
    </dl>
    <p className="text-xs text-muted-foreground">A till login shows which login was used, not who was at the till.</p>
    <div className="space-y-1.5">
      <h4 className="font-semibold">Exact recorded sequence <span className="font-normal text-muted-foreground">· {plural(order.events.length, "till event")} · {plural(order.payments.length, "payment row")}</span></h4>
      {(warn.ties.length > 0 || warn.noTime > 0) && <ul className="rounded-md border p-2 text-xs">
        {warn.ties.map((t) => <li key={t.at}>{t.count} records share the time {timeOf(t.at, day)} — their order is uncertain.</li>)}
        {warn.noTime > 0 && <li>{plural(warn.noTime, "record has", "records have")} no time — position in the sequence unknown.</li>}
      </ul>}
      <ol className="space-y-1.5" aria-label="Order sequence">
        {timeline.map((t, i) => { const e = t.event, p = t.payment, j = e ? journal(e.event_key) : undefined; return (
          <li key={i} className={cn("grid grid-cols-1 gap-x-3 gap-y-0.5 rounded-md border p-2 sm:grid-cols-[9rem_1fr_auto]", e && highlightKey && e.event_key === highlightKey && "border-2 border-foreground")}>
            <span className="whitespace-nowrap tabular-nums">{timeOf(t.at, day)}{t.uncertain && t.at && <span className="ml-1 text-xs text-muted-foreground" title="Shares its time with another record">(tied)</span>}</span>
            <span className="min-w-0 break-words">
              <strong>{e ? eventLabel(e.code) : `${METHOD_LABEL[p!.method]} · ${STATUS_LABEL[p!.status]}`}</strong>
              <span className="text-muted-foreground"> · {e ? (e.code === "REFUND" ? "refund login" : "recorded by") : "payment login"} {(e ?? p!).operator ?? "not recorded"}</span>
              {j?.original_amount != null && e!.code === "REFUND" && <span className="block text-xs text-muted-foreground">Original sale amount on the journal: {formatCurrency(Number(j.original_amount))} (not the amount refunded; not included in any total here)</span>}
            </span>
            <span className="font-medium tabular-nums sm:text-right">{p ? (p.cents == null ? "Amount unavailable" : eur(p.cents)) : ""}</span>
          </li>); })}
      </ol>
    </div>
  </div>;
}

function StaffCard({ r, locName, active, onPick }: { r: RefundStaffRow; locName: string; active: boolean; onPick: () => void }) {
  const name = r.kind === "login" ? r.login! : r.kind === "missing" ? "Login not recorded" : "Payment rows only (no refund event)";
  const cell = (label: string, value: ReactNode) => <span className="block"><span className="block text-[11px] leading-tight text-muted-foreground">{label}</span><span className="block font-semibold tabular-nums">{value}</span></span>;
  return <button type="button" aria-pressed={active} onClick={onPick}
    className={cn(card, "min-h-11 w-full min-w-0 text-left text-sm transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", active && "border-primary ring-1 ring-primary")}>
    <span className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
      <span className="min-w-0"><strong className={cn("block break-words", r.kind !== "login" && "italic")}>{name}</strong><span className="block text-xs text-muted-foreground">{locName}</span></span>
      {r.high > 0 && <Tag tone="high">{r.high} high priority</Tag>}
    </span>
    <span className="mt-2 grid grid-cols-3 gap-x-2 gap-y-2">
      {cell("Review entries", r.entries)}
      {cell("Cash involved", r.cashInvolved)}
      {cell("Unmatched", r.unmatched)}
      <span className="col-span-2">{cell("Marked refund", markedText(r.refund.total, r.sharedOrders ? "Not attributed" : "No row"))}</span>
      {cell("Cash marked", markedText(r.refund.byMethod.cash, "None"))}
    </span>
    {r.sharedOrders > 0 && <span className="mt-1 block text-xs text-muted-foreground">+ {plural(r.sharedOrders, "order")} also recorded under another login — amount given to nobody</span>}
    <span className="mt-1 block text-xs font-medium text-primary">{active ? "Showing this login's entries below" : "View entries"}</span>
  </button>;
}

export function OwnerControlsView(p: {
  days: OwnerDay[]; journalEvents: JournalEvent[]; locations: { id: string; name: string }[]; rangeLabel: string;
  detailState: "ok" | "not_available" | "not_authorised"; focus: OwnerFocus | null; onClearFocus: () => void;
  view: OwnerView; onView: (v: OwnerView) => void; cashCheck: ReactNode; checks?: ReactNode;
}) {
  const locName = (id: string) => p.locations.find((l) => l.id === id)?.name ?? "Location";
  const [cat, setCat] = useState<RefundCategory | "all">("all");
  const [onlyHigh, setOnlyHigh] = useState(false);
  const [onlyUnmatched, setOnlyUnmatched] = useState(false);
  const [onlyUncertain, setOnlyUncertain] = useState(false);
  const [staff, setStaff] = useState<string | null>(null);
  const [allStaff, setAllStaff] = useState(false);
  const [page, setPage] = useState(0);
  const [dayPage, setDayPage] = useState(0);
  const [opened, setOpened] = useState<string | null>(null);
  const focusRef = useRef<HTMLDivElement>(null);
  const queueRef = useRef<HTMLHeadingElement>(null);
  const queue = useMemo(() => buildRefundQueue(p.days), [p.days]);
  const sum = useMemo(() => refundSummary(queue), [queue]);
  const staffSum = useMemo(() => refundStaffSummary(queue), [queue]);
  const journalMap = useMemo(() => new Map(p.journalEvents.map((e) => [`${e.location_id}|${e.source_event_key}`, e])), [p.journalEvents]);
  const counts = useMemo(() => { const c = { ready: 0, pending: 0, journal_unavailable: 0, no_source: 0 }; p.days.forEach((d) => c[d.state]++); return c; }, [p.days]);
  const focused = p.focus ? findEventOrder(p.days, p.focus.event, p.focus.loc) : null;
  const focusDay = p.focus?.date ? p.days.find((d) => d.date === p.focus!.date && (!p.focus!.loc || d.location_id === p.focus!.loc)) : undefined;
  useEffect(() => { if (p.focus) focusRef.current?.scrollIntoView({ block: "start" }); }, [p.focus?.event, !!focused]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = queue.filter((q) => (cat === "all" || q.category === cat) && (!onlyHigh || q.review.high) && (!onlyUnmatched || q.review.unmatched) && (!onlyUncertain || q.review.uncertain) && (!staff || refundStaffKey(q) === staff));
  const filtered = cat !== "all" || onlyHigh || onlyUnmatched || onlyUncertain || !!staff;
  const reset = () => { setCat("all"); setOnlyHigh(false); setOnlyUnmatched(false); setOnlyUncertain(false); setStaff(null); setPage(0); setOpened(null); };
  const toQueue = () => { setPage(0); setOpened(null); requestAnimationFrame(() => queueRef.current?.scrollIntoView({ block: "start", behavior: "smooth" })); };
  const staffRow = staff ? staffSum.rows.find((r) => r.key === staff) : undefined;
  const staffName = (r: RefundStaffRow) => `${r.kind === "login" ? r.login : r.kind === "missing" ? "Login not recorded" : "Payment rows only"} · ${locName(r.location_id)}`;

  const inDetail = new Set(p.days.flatMap((d) => d.state === "ready" ? d.orders.flatMap((o) => o.events.map((e) => `${d.location_id}|${e.event_key}`)) : []));
  const stateOf = new Map(p.days.map((d) => [`${d.location_id}|${d.date}`, d.state]));
  const journalRefunds = p.journalEvents.filter((e) => e.event_code === "REFUND");
  const journalOnly = journalRefunds.filter((e) => !inDetail.has(`${e.location_id}|${e.source_event_key}`));
  const readyDays = p.days.filter((d) => d.state === "ready");
  const totals = readyDays.map((d) => dailyTotals(d.orders));
  const missing = p.days.length - counts.ready, none = counts.ready === 0;
  const partial = missing > 0 && !none ? `Partial: ${counts.ready} of ${p.days.length} location-days` : null;
  const tabs: [OwnerView, string][] = [["checks", "Daily checks"], ["refunds", "Refund review"], ["payments", "Daily payments"], ["cash", "Cash sheets"]];
  const moneyCard = (label: string, b: Bucket) => <Stat label={label} value={none ? "Unavailable" : markedText(b, "€0.00")}
    sub={none ? "No payment detail loaded" : <>{b.count ? plural(b.count, "till row") : "No such rows in the covered days"}{markedNote(b) ? ` · ${markedNote(b)}` : ""}{partial ? ` · ${partial}` : ""}</>} />;

  return <div className="min-w-0 space-y-4">
    <div className="inline-flex max-w-full flex-wrap rounded-lg border bg-background p-1" role="group" aria-label="Owner Controls view">
      {tabs.map(([id, label]) => <Button key={id} type="button" size="sm" className="min-h-11" variant={p.view === id ? "default" : "ghost"} aria-pressed={p.view === id} onClick={() => p.onView(id)}>{label}</Button>)}
    </div>

    {p.view !== "cash" && <div className="text-sm text-muted-foreground" role="status">
      <p><span className="font-medium text-foreground">{p.rangeLabel}</span> · payment detail for {counts.ready} of {plural(p.days.length, "location-day")}
        {counts.pending ? ` · ${counts.pending} pending` : ""}{counts.journal_unavailable + counts.no_source ? ` · ${counts.journal_unavailable + counts.no_source} journal unavailable` : ""}
        {p.view === "refunds" && journalRefunds.length > 0 ? ` · ${journalRefunds.length - journalOnly.length} of ${plural(journalRefunds.length, "journal refund")} found in payment detail` : ""}
        {(missing > 0 || journalOnly.length > 0) && <> · <a href="#oc-coverage" className="font-medium text-primary underline underline-offset-2">coverage detail below</a></>}</p>
      {p.detailState === "not_available" && <p className="mt-1 font-medium text-foreground">Payment detail pending: the payment detail feed is not available yet, so nothing below is a zero.</p>}
      {p.detailState === "not_authorised" && <p className="mt-1 font-medium text-foreground">Payment detail could not be read with this sign-in. Nothing below is a zero.</p>}
    </div>}

    {p.view === "refunds" && <section className="space-y-4" aria-labelledby="oc-queue">
      {p.focus && <div ref={focusRef} className="scroll-mt-4 rounded-xl border-2 border-foreground bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 p-3">
          <strong>Linked till event{p.focus.date ? ` · ${formatOrdinalDate(p.focus.date, true)}` : ""}{focused ? ` · ${locName(focused.day.location_id)} · ${eventLabel(focused.event.code)}` : ""}</strong>
          <Button variant="outline" className="min-h-11" onClick={p.onClearFocus}>Back to selected period</Button>
        </div>
        {focused ? <OrderDetail order={focused.order} day={focused.day.date} highlightKey={p.focus.event} journal={(k) => journalMap.get(`${focused.day.location_id}|${k}`)}
            item={queue.find((q) => q.location_id === focused.day.location_id && q.event?.event_key === p.focus!.event)} />
          : <p className="border-t p-3 text-sm">{!focusDay ? "This event's day is outside the selected location or has no source yet — Journal unavailable."
            : focusDay.state === "ready" ? "This event is not in the payment detail for its day, so its order cannot be shown."
            : `${DAY_STATE_LABEL[focusDay.state]} for this day — the order sequence cannot be shown yet.`}</p>}
      </div>}

      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5">
          <div className="col-span-2 md:col-span-1">{moneyCard("Total marked refund", sum.refund.total)}</div>
          {moneyCard("Cash marked refund", sum.refund.byMethod.cash)}
          {moneyCard("Card marked refund", sum.refund.byMethod.card)}
          {sum.refund.byMethod.voucher.count > 0 && moneyCard("Voucher marked refund", sum.refund.byMethod.voucher)}
          {sum.refund.byMethod.unknown.count > 0 && moneyCard("Other / unknown method", sum.refund.byMethod.unknown)}
          <Stat label="High priority" accent={sum.high > 0} value={none ? "Unavailable" : String(sum.high)} sub="Cash involved — check first"
            active={onlyHigh} onClick={none ? undefined : () => { setOnlyHigh(!onlyHigh); toQueue(); }} />
          <Stat label="Unmatched" value={none ? "Unavailable" : String(sum.unmatched)} sub="No standard payment on the order, or none after"
            active={onlyUnmatched} onClick={none ? undefined : () => { setOnlyUnmatched(!onlyUnmatched); toQueue(); }} />
        </div>
        <p className="text-xs text-muted-foreground">Amounts are till payment rows marked refund, each order counted once — not confirmed payouts or losses. The journal's original sale amount is not added.</p>
        {!none && <p className="text-sm"><strong>{plural(sum.entries, "review entry", "review entries")}</strong> = {plural(sum.events, "explicit REFUND event")} + {plural(sum.paymentOnly, "extra order")} with refund-marked payment rows only
          <span className="text-muted-foreground"> · on {plural(sum.orders, "order")}{sum.ordersWithoutRow ? ` · ${plural(sum.ordersWithoutRow, "order has", "orders have")} a refund event but no row marked refund, so no amount is counted for them` : ""}{sum.uncertain ? ` · ${sum.uncertain} with uncertain timing, kept apart from unmatched` : ""}</span></p>}
      </div>

      {staffSum.rows.length > 0 && <div className="space-y-2" aria-labelledby="oc-staff">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="oc-staff" className="text-lg font-semibold">By till login</h2>
          {staff && <Button variant="outline" size="sm" className="min-h-11" onClick={() => { setStaff(null); setPage(0); }}>Clear login</Button>}
        </div>
        <p className="text-xs text-muted-foreground">Each entry is listed under the login that recorded the refund event, per location. A login is not proof of who used the till.</p>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {(allStaff ? staffSum.rows : staffSum.rows.slice(0, STAFF_SHOWN)).map((r) => <StaffCard key={r.key} r={r} locName={locName(r.location_id)} active={staff === r.key}
            onPick={() => { if (staff === r.key) { setStaff(null); setPage(0); } else { setStaff(r.key); toQueue(); } }} />)}
        </div>
        {staffSum.rows.length > STAFF_SHOWN && <Button variant="ghost" size="sm" className="min-h-11" aria-expanded={allStaff} onClick={() => setAllStaff(!allStaff)}>{allStaff ? "Show fewer logins" : `Show all ${staffSum.rows.length} logins`}</Button>}
        {staffSum.shared.orders > 0 && <p className="text-xs text-muted-foreground">{plural(staffSum.shared.orders, "order")} ({markedText(staffSum.shared.refund.total, "no row marked refund")}) {staffSum.shared.orders === 1 ? "has" : "have"} refund events under more than one login. That amount is in the totals above but under no login here.</p>}
      </div>}

      <div className="space-y-3">
        <h2 id="oc-queue" ref={queueRef} className="scroll-mt-4 text-lg font-semibold">Review entries</h2>
        <p className="text-sm text-muted-foreground">High priority first, then unmatched. These are prompts to check paperwork, not conclusions about anyone.</p>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter entries">
          <Button type="button" size="sm" className="min-h-11" variant={onlyHigh ? "default" : "outline"} aria-pressed={onlyHigh} onClick={() => { setOnlyHigh(!onlyHigh); setPage(0); }}>High priority ({sum.high})</Button>
          <Button type="button" size="sm" className="min-h-11" variant={onlyUnmatched ? "default" : "outline"} aria-pressed={onlyUnmatched} onClick={() => { setOnlyUnmatched(!onlyUnmatched); setPage(0); }}>Unmatched ({sum.unmatched})</Button>
          <Button type="button" size="sm" className="min-h-11" variant={onlyUncertain ? "default" : "outline"} aria-pressed={onlyUncertain} onClick={() => { setOnlyUncertain(!onlyUncertain); setPage(0); }}>Timing uncertain ({sum.uncertain})</Button>
          <span className="hidden w-px self-stretch bg-border sm:block" aria-hidden="true" />
          {(["all", ...CATEGORY_ORDER] as const).map((c) => { const n = c === "all" ? queue.length : queue.filter((q) => q.category === c).length; return (
            <Button key={c} type="button" size="sm" className="min-h-11" variant={cat === c ? "secondary" : "ghost"} aria-pressed={cat === c} onClick={() => { setCat(c); setPage(0); }}>{c === "all" ? "All types" : c === "unknown_timing" ? "Only timing uncertain" : CATEGORY_LABEL[c]} ({n})</Button>); })}
        </div>
        {filtered && <div className="flex flex-wrap items-center gap-2 rounded-lg border p-2 text-sm" role="status">
          <span>Showing {shown.length} of {plural(queue.length, "entry", "entries")}{staffRow ? <> for <strong>{staffName(staffRow)}</strong></> : ""}.</span>
          <Button variant="outline" size="sm" className="ml-auto min-h-11" onClick={reset}>Reset filters</Button>
        </div>}
        {shown.length === 0 && <p className="text-sm">{none ? "No payment detail is loaded for this period, so refunds cannot be reviewed here yet. This is not a zero."
          : `No matching refund records in the ${plural(counts.ready, "location-day")} with payment detail${missing ? "; other days are not covered" : ""}.`}</p>}
        <ul className="space-y-2">{shown.slice(page * PAGE, (page + 1) * PAGE).map((q) => { const m = methodsOf(q.refund), open = opened === q.id, rows = q.order.payments.filter((x) => x.status === "refund");
          const when = q.event ? q.event.at : rows.length === 1 ? rows[0].at : null; return (
          <li key={q.id} className={cn("rounded-lg border bg-card", q.review.high && "border-l-4 border-l-primary")}>
            <button type="button" className="grid min-h-11 w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 p-3 text-left text-sm sm:grid-cols-[10rem_minmax(0,1fr)_auto]" aria-expanded={open} onClick={() => setOpened(open ? null : q.id)}>
              <span className="col-span-2 min-w-0 sm:col-span-1">
                <strong className="block break-words text-base tabular-nums leading-tight">{markedText(q.refund.total, "No row marked refund")}</strong>
                <span className="block text-xs text-muted-foreground">{m ? `${m} · marked refund` : "Refund event only"}{q.refundEvents > 1 ? ` · whole order, ${q.refundEvents} refund events` : ""}</span>
              </span>
              <span className="min-w-0">
                <span className="block font-medium">{formatOrdinalDate(q.date, true)} · {timeOf(when, q.date)}{!q.event && when ? " (payment row)" : ""}</span>
                <span className="block break-words text-muted-foreground">{locName(q.location_id)} · {q.event ? `refund login ${q.event.operator ?? "not recorded"}` : "no refund event"} · {q.order.order_number ? `order ${q.order.order_number}` : "order number not recorded"}</span>
                <span className="mt-1 flex flex-wrap items-center gap-1">
                  {q.review.high && <Tag tone="high">High priority</Tag>}
                  {q.review.unmatched && <Tag tone="strong">Unmatched</Tag>}
                  {q.review.uncertain && <Tag>Timing uncertain</Tag>}
                  {q.review.cashInvolved && <Tag>Cash involved</Tag>}
                </span>
                <span className="mt-1 block break-words">{q.review.high ? `${HIGH_REASON_LABEL[q.review.high]}${q.review.high === "cash_difference" && q.comparison.comparable ? ` (${signed(q.comparison.differenceCents)})` : ""}` : outcomeText(q)}</span>
              </span>
              <ChevronDown className={cn("mt-1 h-4 w-4 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden="true" />
            </button>
            {open && <>
              <div className="flex flex-wrap gap-1 border-t px-3 py-2">{q.flags.map((f) => <Tag key={f}>{FLAG_LABEL[f]}</Tag>)}</div>
              <OrderDetail order={q.order} day={q.date} highlightKey={q.event?.event_key} journal={(k) => journalMap.get(`${q.location_id}|${k}`)} item={q} />
            </>}
          </li>); })}</ul>
        <Pager page={page} total={shown.length} onPage={setPage} />
      </div>
    </section>}

    {p.view === "payments" && <section className="space-y-3" aria-labelledby="oc-pay">
      <h2 id="oc-pay" className="text-lg font-semibold">Daily payment rows</h2>
      <p className="text-sm text-muted-foreground">Standard payment rows, each counted once. Rows marked refund and other rows are listed apart and are not taken off these figures. This is a payments breakdown, not revenue, and it changes no report total.</p>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {METHODS.map((m) => <div key={m} className={card}>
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

    {p.view !== "cash" && (missing > 0 || (p.view === "refunds" && journalOnly.length > 0)) && <details id="oc-coverage" className="scroll-mt-4 rounded-lg border p-3 text-sm">
      <summary className="min-h-11 cursor-pointer py-2 font-medium">Coverage detail — {plural(missing, "location-day")} without payment detail{p.view === "refunds" ? ` · ${plural(journalOnly.length, "journal refund")} without payment detail` : ""}</summary>
      <p className="text-xs text-muted-foreground">Nothing is counted for these. They are unknown, not zero.</p>
      {missing > 0 && <><h3 className="mt-2 font-medium">Days without payment detail</h3>
        <ul className="max-h-60 space-y-0.5 overflow-auto">{p.days.filter((d) => d.state !== "ready").map((d) => <li key={`${d.location_id}|${d.date}`}>{formatOrdinalDate(d.date, true)} · {locName(d.location_id)} · {DAY_STATE_LABEL[d.state]}</li>)}</ul></>}
      {p.view === "refunds" && journalOnly.length > 0 && <><h3 className="mt-2 font-medium">Journal refunds without payment detail</h3>
        <ul className="max-h-72 space-y-1 overflow-auto">{journalOnly.map((e) => { const st = stateOf.get(`${e.location_id}|${e.trading_date}`); return (
          <li key={e.id}>{formatOrdinalDate(e.trading_date, true)} · {e.source_time_text ?? "time not recorded"} · {locName(e.location_id)} · {e.source_operator ?? "login not recorded"} — {st && st !== "ready" ? DAY_STATE_LABEL[st] : "Not found in that day's payment detail"}</li>); })}</ul></>}
    </details>}

    {p.view === "checks" && p.checks}
    {p.view === "cash" && p.cashCheck}
  </div>;
}
