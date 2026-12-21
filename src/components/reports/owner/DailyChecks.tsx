import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/currency";
import { formatOrdinalDate } from "@/lib/ordinalDate";
import {
  CASH_STATE_LABEL, CHECK_FILTERS, LODGEMENT_STATE_LABEL, REASON_LABEL, REASON_WEIGHT, ATTENTION_WEIGHT, filterChecks, filterLate, summariseChecks,
  type CheckFilter, type DailyCheck, type ExternalCheck, type LateBy, type LateChange,
} from "@/lib/dailyChecks";
import { DAY_STATE_LABEL, METHOD_LABEL, STATUS_LABEL, eventLabel, orderTimeline, ownerEventPath, sumBuckets, type Bucket, type PayMethod } from "@/lib/ownerControls";
import { GROSS_SOURCE_LABEL, STATUS_LABEL as SALES_STATUS_LABEL } from "@/lib/operationalSales";
import { cn } from "@/lib/utils";

const PAGE = 20;
const METHODS: PayMethod[] = ["cash", "card", "voucher", "unknown"];
const eur = (c: number) => formatCurrency(c / 100);
const signedEur = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${formatCurrency(Math.abs(n))}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const seen = (iso: string) => new Intl.DateTimeFormat("en-IE", { timeZone: "Europe/Dublin", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
const timeOf = (at: string | null, day: string) => !at ? "Time not recorded" : at.slice(0, 10) === day ? at.slice(11) : `${formatOrdinalDate(at.slice(0, 10))} ${at.slice(11)}`;
/** Never €0.00 unless the day's detail really holds no such rows or every amount is known. */
const bucketText = (b: Bucket) => b.count === 0 ? "€0.00 · no rows" : b.noAmount === b.count ? `Unavailable · ${plural(b.count, "row")} without an amount`
  : `${eur(b.cents)} · ${plural(b.count, "row")}${b.noAmount ? ` (${b.count - b.noAmount} with an amount)` : ""}`;
const tillText = (x: ExternalCheck, what: string) => !x.available ? `Till ${what} total unavailable for this day`
  : x.rows === 0 ? `No standard ${what} rows on the till` : x.tillCents == null ? `Till ${what} total unavailable — ${plural(x.rowsWithoutAmount, "row")} without an amount`
  : `Till standard ${what} rows: ${eur(x.tillCents)} in ${plural(x.rows!, "row")}`;

const FILTER_LABEL: Record<CheckFilter, string> = { attention: "Needs attention", all: "All days", cash: "Cash or bank differs", no_count: "No cash count", reporting: "POS reports differ", late: "Late changes" };
const card = "rounded-xl border bg-card p-3";
const Tag = ({ children, tone }: { children: ReactNode; tone?: "alert" | "accent" | "ok" }) => <span className={cn("inline-block rounded-full border px-2 py-0.5 text-xs font-medium",
  tone === "alert" && "border-destructive/50 bg-destructive/10 text-destructive", tone === "accent" && "border-primary bg-primary text-primary-foreground", tone === "ok" && "border-foreground")}>{children}</span>;

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: ReactNode; tone?: "alert" }) {
  return <div className={card}>
    <span className="block text-xs font-medium text-muted-foreground">{label}</span>
    <span className={cn("block break-words text-lg font-semibold leading-tight", tone === "alert" && "text-destructive")}>{value}</span>
    {sub && <span className="mt-0.5 block text-xs text-muted-foreground">{sub}</span>}
  </div>;
}
function Check({ title, state, tone, children }: { title: string; state: string; tone?: "alert" | "ok"; children?: ReactNode }) {
  return <div className="min-w-0 rounded-lg border p-3">
    <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
    <p className={cn("break-words font-semibold", tone === "alert" && "text-destructive")}>{state}</p>
    <div className="mt-1 space-y-1 text-xs text-muted-foreground">{children}</div>
  </div>;
}

const cashHeadline = (c: DailyCheck) => c.cash.state === "short" ? `Cash short ${eur(-c.cash.varianceCents!)}` : c.cash.state === "over" ? `Cash over ${eur(c.cash.varianceCents!)}`
  : c.cash.state === "balanced" ? "Cash balanced" : c.cash.state === "no_sheet" ? "Cash: unknown — no count" : c.cash.state === "no_count" ? "Cash: unknown — no closing count" : "Cash: unknown — sheet incomplete";

function LateItem({ c, locName, showLoc }: { c: LateChange; locName: string; showLoc: boolean }) {
  const [open, setOpen] = useState(false);
  const o = c.order, std = o?.payments.filter((p) => p.status === "standard") ?? [], ref = o?.payments.filter((p) => p.status === "refund") ?? [];
  const pays = (list: typeof std) => list.map((p) => `${METHOD_LABEL[p.method]} ${p.cents == null ? "(amount unavailable)" : eur(Math.abs(p.cents))}`).join(" + ");
  const what = c.code === "VOID" ? "Void" : "Refund";
  return <li className="rounded-lg border bg-card text-sm">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-12 w-full items-start gap-2 p-3 text-left hover:bg-muted/40">
      {open ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0" />}
      <span className="min-w-0 flex-1 space-y-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <strong>{what} recorded {formatOrdinalDate(c.eventDate, true)}{c.eventTime ? ` at ${c.eventTime}` : " · time not recorded"}</strong>
          <Tag tone="accent">{plural(c.elapsedDays, "day")} later</Tag>
          {c.afterPayment === true && <Tag tone="ok">After payment</Tag>}
          {c.afterPayment == null && <Tag>Payment timing not known</Tag>}
        </span>
        <span className="block break-words text-muted-foreground">
          Order {o?.order_number ?? (o ? "number not recorded" : "not shown")} from {formatOrdinalDate(c.tradingDate, true)}{showLoc ? ` · ${locName}` : ""} · till login {c.login ?? "not recorded"}
        </span>
        <span className="block break-words">
          {o ? <>{std.length ? `Standard payments on the order: ${pays(std)}` : "No standard payment on the order"}{ref.length ? ` · rows marked refund: ${pays(ref)}` : ""}</>
            : c.detail === "pending" ? "Payment detail pending for the original day — payment method and amount not shown."
            : c.detail === "ready" ? "This event is not in the original day's payment detail — payment method and amount not shown."
            : "Journal unavailable for the original day — payment method and amount not shown."}
        </span>
      </span>
    </button>
    {open && <div className="space-y-2 border-t p-3">
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div><dt className="text-xs text-muted-foreground">Original trading date</dt><dd>{formatOrdinalDate(c.tradingDate, true)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Change recorded</dt><dd>{formatOrdinalDate(c.eventDate, true)}{c.eventTime ? ` ${c.eventTime}` : ""} ({plural(c.elapsedDays, "day")} later)</dd></div>
        <div><dt className="text-xs text-muted-foreground">Order opened by</dt><dd className="break-words">{o ? o.opener ?? "Not recorded" : "Not shown"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">{c.code === "VOID" ? "Void value on the journal (not a loss)" : "Original sale amount on the journal (not the amount refunded)"}</dt>
          <dd>{c.journalAmount != null ? formatCurrency(c.journalAmount) : c.inJournal ? "Not recorded" : "Not on the exception journal"}</dd></div>
      </dl>
      {o && <ol className="space-y-1" aria-label="Order sequence">
        {orderTimeline(o).map((t, i) => { const e = t.event, p = t.payment; const mine = !!e && (c.eventKey ? e.event_key === c.eventKey : e.code === c.code && e.at === `${c.eventDate}T${c.eventTime}`); return (
          <li key={i} className={cn("grid grid-cols-1 gap-x-3 rounded-md border p-2 sm:grid-cols-[12rem_1fr_auto]", mine && "border-2 border-foreground")}>
            <span className="tabular-nums">{timeOf(t.at, c.tradingDate)}{t.uncertain && t.at ? <span className="ml-1 text-xs text-muted-foreground">(tied)</span> : null}</span>
            <span className="min-w-0 break-words"><strong>{e ? eventLabel(e.code) : `${METHOD_LABEL[p!.method]} · ${STATUS_LABEL[p!.status]}`}</strong>
              <span className="text-muted-foreground"> · {e ? "till login" : "payment login"} {(e ?? p!).operator ?? "not recorded"}</span></span>
            <span className="font-medium tabular-nums sm:text-right">{p ? (p.cents == null ? "Amount unavailable" : eur(p.cents)) : ""}</span>
          </li>); })}
      </ol>}
      <p className="text-xs text-muted-foreground">For review only. A late {what.toLowerCase()} is a till record: it does not show that money was handed back or is missing. A till login shows which login was used, not who was at the till. Records sharing a time are marked “tied” — their order is uncertain.</p>
      {c.eventKey && <Link to={ownerEventPath({ trading_date: c.tradingDate, location_id: c.location_id, source_event_key: c.eventKey })} className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-2">Open this order in Refund review</Link>}
    </div>}
  </li>;
}

function DayCard({ c, locName, showLoc, open, onToggle, onOpenSheet }: { c: DailyCheck; locName: string; showLoc: boolean; open: boolean; onToggle: () => void; onOpenSheet: () => void }) {
  const s = c.sales, t = c.payments, snap = c.snapshots;
  const ref = t ? sumBuckets(METHODS.map((m) => t.refund[m])) : null;
  const flags = c.reasons.filter((r) => REASON_WEIGHT[r] >= ATTENTION_WEIGHT && r !== "cash_short" && r !== "cash_over");
  const cashTone = c.cash.state === "short" || c.cash.state === "over" ? "alert" : c.cash.state === "balanced" ? "ok" : undefined;
  return <li className="rounded-xl border bg-card">
    <button type="button" aria-expanded={open} onClick={onToggle} className="flex min-h-12 w-full items-start gap-2 p-3 text-left hover:bg-muted/40">
      {open ? <ChevronDown className="mt-1 h-4 w-4 shrink-0" /> : <ChevronRight className="mt-1 h-4 w-4 shrink-0" />}
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <strong>{formatOrdinalDate(c.date, true)}{showLoc ? ` · ${locName}` : ""}</strong>
          <span className={cn("text-sm font-semibold", cashTone === "alert" && "text-destructive")}>{cashHeadline(c)}</span>
        </span>
        <span className="mt-1 flex flex-wrap gap-1">
          {flags.map((r) => <Tag key={r} tone={r.startsWith("late") ? "accent" : r === "cash_refund_flag" || r === "lodgement_difference" ? "alert" : undefined}>
            {r === "reporting_difference" && s?.grossDiff != null ? `POS reports differ ${signedEur(s.grossDiff)}` : r.startsWith("late") ? `${REASON_LABEL[r]} (${c.lateOnOrders.length})` : REASON_LABEL[r]}</Tag>)}
          {c.gaps.length > 0 && <Tag>{plural(c.gaps.length, "evidence gap")}</Tag>}
          {!flags.length && !c.gaps.length && <Tag tone="ok">Nothing flagged</Tag>}
        </span>
      </span>
    </button>
    {open && <div className="space-y-3 border-t p-3 text-sm">
      <div>
        <h3 className="font-semibold">Is money short?</h3>
        <p className="text-xs text-muted-foreground">Four separate checks. They are not added together, and only a saved cash count can say the drawer is short, over or balanced.</p>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <Check title="Cash count" tone={cashTone} state={c.cash.varianceCents != null && c.cash.varianceCents !== 0 ? `${CASH_STATE_LABEL[c.cash.state]} ${eur(Math.abs(c.cash.varianceCents))}` : CASH_STATE_LABEL[c.cash.state]}>
            {c.cash.varianceCents != null && <p>Counted {eur(c.cash.countedCents!)} against an expected drawer of {eur(c.cash.expectedCents!)}.</p>}
            {c.cash.state === "incomplete" && <p>Counted {eur(c.cash.countedCents!)}. Still needed: {c.cash.gaps.join(", ")}.</p>}
            {c.cash.revision != null ? <p>From your saved cash sheet (version {c.cash.revision}{c.cash.savedAt ? `, saved ${seen(c.cash.savedAt)}` : ""}).</p>
              : <p>The till journal alone cannot show a drawer is short or balanced.</p>}
            {c.cash.receiptsCents != null && t && <p>For reference: sheet cash receipts {eur(c.cash.receiptsCents)} · {bucketText(t.standard.cash)} in standard cash on the till (whole day).</p>}
            <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={onOpenSheet}>{c.cash.revision != null ? "Open cash sheet" : "Add cash sheet for this day"}</Button>
          </Check>
          <Check title="Bank lodgement" tone={c.lodgement.state === "difference" ? "alert" : c.lodgement.state === "matched" ? "ok" : undefined}
            state={c.lodgement.state === "difference" ? `${LODGEMENT_STATE_LABEL.difference} ${signedEur(c.lodgement.differenceCents! / 100)}` : LODGEMENT_STATE_LABEL[c.lodgement.state]}>
            {c.lodgement.expectedBagCents != null && <p>Expected bag {eur(c.lodgement.expectedBagCents)}{c.lodgement.bankCreditCents != null ? ` · bank credit entered ${eur(c.lodgement.bankCreditCents)}` : ""}.</p>}
            {c.lodgement.state === "bag_unknown" && <p>Still needed: {c.lodgement.gaps.join(", ")}.</p>}
            {(c.lodgement.reference || c.lodgement.bankDate) && <p>{c.lodgement.reference ? `Reference ${c.lodgement.reference}` : ""}{c.lodgement.reference && c.lodgement.bankDate ? " · " : ""}{c.lodgement.bankDate ? `bank date ${formatOrdinalDate(c.lodgement.bankDate)}` : ""}</p>}
            {c.lodgement.state !== "matched" && c.lodgement.state !== "difference" && <p>To check: the lodgement slip and the bank statement credit for this day's bag, then enter and confirm it on the cash sheet.</p>}
          </Check>
          <Check title="Card settlement" state="Pending — no settlement record held here">
            <p>{tillText(c.card, "card")}.</p>
            <p>To check: the card terminal end-of-day batch report and the merchant statement credit for {formatOrdinalDate(c.date)}.</p>
          </Check>
          <Check title="Voucher verification" state="Pending — no voucher record held here">
            <p>{tillText(c.voucher, "voucher")}.</p>
            <p>To check: the redeemed voucher slips or numbers against the voucher register for {formatOrdinalDate(c.date)}.</p>
          </Check>
        </div>
      </div>

      <div>
        <h3 className="font-semibold">Till payment rows</h3>
        {t ? <dl className="mt-1 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2 xl:grid-cols-3">
          {METHODS.map((m) => <div key={m}><dt className="text-xs text-muted-foreground">Standard · {m === "unknown" ? "Other / method unknown" : METHOD_LABEL[m]}</dt><dd className="tabular-nums">{bucketText(t.standard[m])}</dd></div>)}
          <div><dt className="text-xs text-muted-foreground">Rows marked refund (kept apart, not taken off)</dt><dd className="tabular-nums">{ref!.count ? `${bucketText(ref!)} — ${METHODS.filter((m) => t.refund[m].count).map((m) => `${METHOD_LABEL[m].toLowerCase()} ${t.refund[m].noAmount ? "amount unavailable" : eur(Math.abs(t.refund[m].cents))}`).join(", ")}` : "None recorded"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Other rows (kept apart)</dt><dd className="tabular-nums">{t.other.count ? bucketText(t.other) : "None recorded"}</dd></div>
        </dl> : <p className="text-muted-foreground">{c.paymentState === "pending" ? DAY_STATE_LABEL.pending : "Journal unavailable"} — no payment rows for this day. Not a zero.</p>}
        {c.refundEntries > 0 && <p className="mt-1 text-xs text-muted-foreground">{plural(c.refundEntries, "refund record")} on this day{c.refundCashFlags ? ` · ${c.refundCashFlags} cash-involved to check first` : ""}{c.refundUnmatched ? ` · ${c.refundUnmatched} without a matching standard payment` : ""}. A row marked refund is a till record, not a confirmed payout.</p>}
      </div>

      <div className="rounded-lg bg-muted p-3">
        <h3 className="font-semibold">POS reporting difference <span className="font-normal text-muted-foreground">· a difference between two reports, not money</span></h3>
        {!s ? <p className="text-muted-foreground">Daily sales figures unavailable for this day.</p> : <dl className="mt-1 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-3">
          <div><dt className="text-xs text-muted-foreground">Captiva daily figure (official gross)</dt><dd className="tabular-nums">{s.captivaGross != null ? `${formatCurrency(s.captivaGross)}${s.captivaOrders != null ? ` · ${s.captivaOrders} orders` : ""}` : "Nothing received"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Posted to the books{s.postedSource ? ` (${GROSS_SOURCE_LABEL[s.postedSource]})` : ""}</dt><dd className="tabular-nums">{s.postedGross != null ? `${formatCurrency(s.postedGross)}${s.postedOrders != null ? ` · ${s.postedOrders} orders` : ""}` : "Not posted"}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Difference (Captiva − posted)</dt><dd className={cn("tabular-nums", s.status === "conflict" && "font-semibold")}>{s.grossDiff == null ? `${SALES_STATUS_LABEL[s.status]} — nothing to compare` : s.status === "matched" ? "None — counted once" : `${signedEur(s.grossDiff)}${s.conflictOn.includes("orders") && s.ordersDiff != null ? ` · ${s.ordersDiff > 0 ? "+" : "−"}${Math.abs(s.ordersDiff)} orders` : ""}`}</dd></div>
        </dl>}
        <p className="mt-1 text-xs text-muted-foreground">{!snap ? "No Captiva daily snapshot is held for this day."
          : snap.previous ? <>Captiva figure seen {seen(snap.current.observedAt)}: {snap.current.gross != null ? formatCurrency(snap.current.gross) : "no gross"}{snap.current.orders != null ? ` · ${snap.current.orders} orders` : ""}. Before that, seen {seen(snap.previous.observedAt)}: {snap.previous.gross != null ? formatCurrency(snap.previous.gross) : "no gross"}{snap.previous.orders != null ? ` · ${snap.previous.orders} orders` : ""} — {snap.changed ? `changed${snap.grossChange != null ? ` ${signedEur(snap.grossChange)}` : ""}${snap.ordersChange ? `, ${snap.ordersChange > 0 ? "+" : "−"}${Math.abs(snap.ordersChange)} orders` : ""}` : "unchanged"} ({snap.count} snapshots held).</>
          : <>Captiva figure seen {seen(snap.current.observedAt)}. Only one snapshot is held for this day, so there is no earlier figure to compare.</>}</p>
      </div>

      {(c.lateOnOrders.length > 0 || c.lateMadeHere.length > 0) && <div>
        <h3 className="font-semibold">Late changes</h3>
        {c.lateOnOrders.length > 0 && <ul className="mt-1 space-y-2">{c.lateOnOrders.map((x) => <LateItem key={x.id} c={x} locName={locName} showLoc={false} />)}</ul>}
        {c.lateMadeHere.length > 0 && <p className="mt-1 text-xs text-muted-foreground">Also recorded on this date, for earlier days' orders: {c.lateMadeHere.map((x) => `${x.code === "VOID" ? "void" : "refund"} on an order from ${formatOrdinalDate(x.tradingDate)}`).join("; ")}. Each is listed under its original trading day and counted once.</p>}
      </div>}

      {c.gaps.length > 0 && <div><h3 className="font-semibold">Evidence gaps</h3>
        <ul className="list-disc pl-5 text-muted-foreground">{c.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
        <p className="text-xs text-muted-foreground">Gaps are unknown, not zero, and not a shortage.</p></div>}
    </div>}
  </li>;
}

export function DailyChecks(p: {
  checks: DailyCheck[]; late: LateChange[]; undated: number; locations: { id: string; name: string }[]; rangeLabel: string; start: string; end: string;
  loading: boolean; error: boolean; onRetry: () => void; salesError: boolean; sheetsState: "ok" | "not_available" | "not_allowed";
  filter: CheckFilter; lateBy: LateBy; focus: { loc: string; date: string } | null;
  onParam: (patch: Record<string, string | null>) => void; onShowDay: (date: string) => void;
}) {
  const locName = (id: string) => p.locations.find((l) => l.id === id)?.name ?? "Location";
  const showLoc = new Set(p.checks.map((c) => c.location_id)).size > 1;
  const focusKey = p.focus ? `${p.focus.loc}|${p.focus.date}` : null;
  const [opened, setOpened] = useState<string | null>(focusKey);
  const [page, setPage] = useState(0);
  const [latePage, setLatePage] = useState(1);
  const focusRef = useRef<HTMLDivElement>(null);
  const sum = useMemo(() => summariseChecks(p.checks), [p.checks]);
  const focused = focusKey ? p.checks.find((c) => c.key === focusKey) : undefined;
  const list = useMemo(() => filterChecks(p.checks, p.filter).filter((c) => c.key !== focusKey), [p.checks, p.filter, focusKey]);
  const late = useMemo(() => filterLate(p.late, p.lateBy, p.start, p.end), [p.late, p.lateBy, p.start, p.end]);
  const counts = useMemo(() => Object.fromEntries(CHECK_FILTERS.map((f) => [f, filterChecks(p.checks, f).length])) as Record<CheckFilter, number>, [p.checks]);
  useEffect(() => { if (focusKey && !p.loading) focusRef.current?.scrollIntoView({ block: "start" }); }, [focusKey, p.loading]);
  const openSheet = (c: DailyCheck) => p.onParam({ view: "cash", sheetLoc: c.location_id, sheetDate: c.date, checkLoc: null, checkDate: null });
  const unknownCash = sum.cash.no_sheet + sum.cash.no_count + sum.cash.incomplete;
  const pendingBank = sum.lodgement.no_sheet + sum.lodgement.not_entered + sum.lodgement.not_confirmed + sum.lodgement.bag_unknown;
  const pages = Math.ceil(list.length / PAGE);

  if (p.error) return <div role="alert" className="space-y-2 rounded-lg border border-destructive p-3 text-sm"><p>Daily checks could not be loaded, so nothing is shown rather than zeros.</p><Button variant="outline" className="min-h-11" onClick={p.onRetry}>Try again</Button></div>;
  if (p.loading) return <p role="status" className="text-sm">Loading daily checks…</p>;

  return <section className="min-w-0 space-y-4" aria-labelledby="dc-title">
    <div>
      <h2 id="dc-title" className="text-lg font-semibold">Daily checks — is money short?</h2>
      <p className="text-sm text-muted-foreground">One line per location and trading day for {p.rangeLabel}. Cash, bank, card and vouchers are checked separately and never added together as a loss. A day with no saved cash count is unknown — the till journal alone never makes it short or balanced. Read-only: nothing here approves, posts or changes a figure.</p>
    </div>
    {p.sheetsState !== "ok" && <p role="status" className="rounded-lg border p-3 text-sm">{p.sheetsState === "not_available" ? "Saved cash sheets are not available yet" : "Saved cash sheets could not be read with this sign-in"}, so every cash count below is unknown.</p>}
    {p.salesError && <p role="status" className="rounded-lg border p-3 text-sm">Daily sales figures could not be loaded, so POS reporting differences are unavailable below.</p>}

    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      <Stat label="Cash count" tone={sum.cash.short ? "alert" : undefined} value={sum.cash.short || sum.cash.over || sum.cash.balanced ? `${sum.cash.short} short · ${sum.cash.over} over · ${sum.cash.balanced} balanced` : "Unknown"}
        sub={<>{sum.cash.short ? `Short ${eur(sum.shortCents)}. ` : ""}{sum.cash.over ? `Over ${eur(sum.overCents)}. ` : ""}{unknownCash ? `${unknownCash} of ${plural(sum.days, "location-day")} not counted — unknown.` : "Every day counted."}</>} />
      <Stat label="Bank lodgement" tone={sum.lodgement.difference ? "alert" : undefined} value={sum.lodgement.matched || sum.lodgement.difference ? `${sum.lodgement.matched} matched · ${sum.lodgement.difference} differ` : "Pending"}
        sub={pendingBank ? `${plural(pendingBank, "day")} pending — check lodgement slips and bank credits.` : "Every day confirmed."} />
      <Stat label="Card settlement" value="Pending" sub={`No settlement records are held here. Till card rows are shown per day (${sum.withPaymentDetail} of ${sum.days}) to check against terminal reports.`} />
      <Stat label="Vouchers" value="Pending" sub="No voucher records are held here. Till voucher rows are shown per day to check against the voucher register." />
    </div>
    <div className="grid grid-cols-2 gap-2">
      <Stat label="POS reports differ (not money)" value={p.salesError ? "Unavailable" : plural(sum.reportingDifferent, "day")}
        sub={p.salesError ? undefined : `${sum.reportingMatched} match · ${sum.reportingOneFigure} with one figure only · ${sum.reportingUnknown} without a figure`} />
      <Stat label="Late voids and refunds" value={String(sum.lateChanges)} sub={sum.lateChanges ? `${sum.lateAfterPayment} after a payment was recorded. On orders from this period.` : "On orders from this period."} />
    </div>

    {p.focus && <div ref={focusRef} className="scroll-mt-4 space-y-2 rounded-xl border-2 border-foreground p-2">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <strong className="text-sm">Linked day · {formatOrdinalDate(p.focus.date, true)} · {locName(p.focus.loc)}</strong>
        <Button variant="outline" size="sm" className="min-h-11" onClick={() => p.onParam({ checkLoc: null, checkDate: null })}>Close linked day</Button>
      </div>
      {focused ? <ul><DayCard c={focused} locName={locName(focused.location_id)} showLoc={showLoc} open={opened === focused.key} onToggle={() => setOpened(opened === focused.key ? null : focused.key)} onOpenSheet={() => openSheet(focused)} /></ul>
        : <div className="space-y-2 p-1 text-sm"><p>This day is outside the selected period or location.</p><Button variant="outline" className="min-h-11" onClick={() => p.onShowDay(p.focus!.date)}>Show this day</Button></div>}
    </div>}

    <div className="space-y-2">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Filter days">
        {CHECK_FILTERS.map((f) => <Button key={f} type="button" size="sm" className="min-h-11" variant={p.filter === f ? "default" : "outline"} aria-pressed={p.filter === f}
          onClick={() => { setPage(0); p.onParam({ check: f === "attention" ? null : f }); }}>{FILTER_LABEL[f]} ({counts[f]})</Button>)}
      </div>
      {list.length === 0 ? <p className="rounded-lg border p-3 text-sm text-muted-foreground">{p.filter === "attention" ? "No day in this period is flagged. Days without a cash count are still unknown — see “No cash count”." : "No days match this filter."}</p>
        : <ul className="space-y-2">{list.slice(page * PAGE, (page + 1) * PAGE).map((c) => <DayCard key={c.key} c={c} locName={locName(c.location_id)} showLoc={showLoc} open={opened === c.key}
            onToggle={() => setOpened(opened === c.key ? null : c.key)} onOpenSheet={() => openSheet(c)} />)}</ul>}
      {pages > 1 && <div className="flex items-center justify-between gap-2 text-sm">
        <Button variant="outline" className="min-h-11" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
        <span>Page {page + 1} of {pages}</span>
        <Button variant="outline" className="min-h-11" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</Button>
      </div>}
    </div>

    <div className="space-y-2" aria-labelledby="dc-late">
      <h2 id="dc-late" className="text-lg font-semibold">Late changes</h2>
      <p className="text-sm text-muted-foreground">Voids and refunds recorded after their order's trading day (from 06:00 the next morning). Each is listed once, with the date it was made and the day the order belongs to.</p>
      <div className="inline-flex max-w-full flex-wrap rounded-lg border bg-background p-1" role="group" aria-label="Which date is in the period">
        {(["event", "trading"] as LateBy[]).map((b) => <Button key={b} type="button" size="sm" className="min-h-11" variant={p.lateBy === b ? "default" : "ghost"} aria-pressed={p.lateBy === b}
          onClick={() => { setLatePage(1); p.onParam({ lateBy: b === "event" ? null : b }); }}>{b === "event" ? "Change made in this period" : "Order from this period"}</Button>)}
      </div>
      {late.length === 0 ? <p className="rounded-lg border p-3 text-sm text-muted-foreground">No late void or refund is recorded {p.lateBy === "event" ? "as made in" : "on orders from"} {p.rangeLabel}. Days without a journal are not covered.</p>
        : <ul className="space-y-2">{late.slice(0, latePage * PAGE).map((c) => <LateItem key={c.id} c={c} locName={locName(c.location_id)} showLoc={p.locations.length > 1} />)}</ul>}
      {late.length > latePage * PAGE && <Button variant="outline" className="min-h-11" onClick={() => setLatePage(latePage + 1)}>Show more ({late.length - latePage * PAGE} left)</Button>}
      {p.undated > 0 && <p className="text-xs text-muted-foreground">{plural(p.undated, "void or refund record")} had no readable event date and could not be checked for lateness.</p>}
    </div>
  </section>;
}
