/**
 * Owner Controls (pure helpers): order payment detail from `pos_owner_payment_days`.
 * Review aid only — a "refund" status is a till record, never a confirmed payout, and a difference is never a finding.
 * Money is held in integer cents; anything not recorded stays null (unknown), never 0.
 */
export type PayStatus = "standard" | "refund" | "other";
export type PayMethod = "cash" | "card" | "voucher" | "unknown";
export interface OrderEvent { event_key: string | null; code: string; at: string | null; operator: string | null }
export interface OrderPayment { status: PayStatus; method: PayMethod; cents: number | null; at: string | null; operator: string | null }
export interface PaymentOrder { order_key: string; order_number: string | null; opener: string | null; events: OrderEvent[]; payments: OrderPayment[] }

const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const at = (v: unknown) => (typeof v === "string" && AT.test(v) ? v : null);
/** "548.80" → 54880. Anything that is not a plain decimal is unknown. */
export function toCents(v: unknown): number | null {
  if (typeof v !== "string" || !/^-?\d+(\.\d+)?$/.test(v.trim())) return null;
  return Math.round(Number(v.trim()) * 100);
}
const STATUSES = ["standard", "refund", "other"], METHODS = ["cash", "card", "voucher", "unknown"];

/** Narrow, defensive reader for the `orders` JSON. Orders without a key are skipped and counted; a repeated order key is used once. */
export function parseOrders(raw: unknown): { orders: PaymentOrder[]; skipped: number } {
  if (!Array.isArray(raw)) return { orders: [], skipped: raw == null ? 0 : 1 };
  const seen = new Set<string>(), orders: PaymentOrder[] = []; let skipped = 0;
  for (const o of raw as any[]) {
    const key = str(o?.order_key);
    if (!key) { skipped++; continue; }
    if (seen.has(key)) continue;
    seen.add(key);
    orders.push({
      order_key: key, order_number: str(o.order_number), opener: str(o.opener),
      events: (Array.isArray(o.events) ? o.events : []).filter((e: any) => str(e?.code)).map((e: any) => ({ event_key: str(e.event_key), code: str(e.code)!.toUpperCase(), at: at(e.at), operator: str(e.operator) })),
      payments: (Array.isArray(o.payments) ? o.payments : []).filter((p: any) => p && typeof p === "object").map((p: any) => ({
        status: (STATUSES.includes(p.status) ? p.status : "other") as PayStatus, method: (METHODS.includes(p.method) ? p.method : "unknown") as PayMethod,
        cents: toCents(p.amount), at: at(p.at), operator: str(p.operator),
      })),
    });
  }
  return { orders, skipped };
}

export interface SourceRow { id: string; location_id: string; trading_date: string; journal_coverage: string | null; observed_at: string; journal_standard_payments?: number | null }
/** Latest daily source per location+date (newest observed_at, id as tie-break). */
export function latestSources(rows: SourceRow[]): Map<string, SourceRow> {
  const m = new Map<string, SourceRow>();
  for (const r of rows) {
    const k = `${r.location_id}|${r.trading_date}`, cur = m.get(k);
    if (!cur || r.observed_at > cur.observed_at || (r.observed_at === cur.observed_at && r.id > cur.id)) m.set(k, r);
  }
  return m;
}

export type DayState = "ready" | "pending" | "journal_unavailable" | "no_source";
export const DAY_STATE_LABEL: Record<DayState, string> = {
  ready: "Payment detail loaded", pending: "Payment detail pending", journal_unavailable: "Journal unavailable", no_source: "Journal unavailable",
};
export interface PaymentDayRow { source_id: string; location_id: string; trading_date: string; orders: unknown }
export interface OwnerDay { date: string; location_id: string; state: DayState; source: SourceRow | null; orders: PaymentOrder[]; skipped: number }

/** One entry per location-day up to today. Detail is used only when it belongs to the latest source and that source has a complete journal. */
export function buildOwnerDays(dates: string[], locationIds: string[], latest: Map<string, SourceRow>, detail: Map<string, PaymentDayRow>, today: string): OwnerDay[] {
  const out: OwnerDay[] = [];
  for (const date of dates) {
    if (date > today) continue;
    for (const location_id of locationIds) {
      const source = latest.get(`${location_id}|${date}`) ?? null;
      const base = { date, location_id, source, orders: [] as PaymentOrder[], skipped: 0 };
      if (!source) { out.push({ ...base, state: "no_source" }); continue; }
      if (source.journal_coverage !== "complete") { out.push({ ...base, state: "journal_unavailable" }); continue; }
      const row = detail.get(source.id);
      if (!row || row.location_id !== location_id || row.trading_date !== date) { out.push({ ...base, state: "pending" }); continue; }
      out.push({ ...base, state: "ready", ...parseOrders(row.orders) });
    }
  }
  return out;
}

export interface Bucket { count: number; cents: number; noAmount: number }
const bucket = (): Bucket => ({ count: 0, cents: 0, noAmount: 0 });
const add = (b: Bucket, c: number | null) => { b.count++; if (c == null) b.noAmount++; else b.cents += c; };
export interface DayTotals { standard: Record<PayMethod, Bucket>; refund: Record<PayMethod, Bucket>; other: Bucket; orders: number }
/** Standard rows by method, each row once. Refund-status and other rows are kept apart and never netted off. */
export function dailyTotals(orders: PaymentOrder[]): DayTotals {
  const mk = () => ({ cash: bucket(), card: bucket(), voucher: bucket(), unknown: bucket() });
  const t: DayTotals = { standard: mk(), refund: mk(), other: bucket(), orders: orders.length };
  for (const o of orders) for (const p of o.payments) {
    if (p.status === "standard") add(t.standard[p.method], p.cents);
    else if (p.status === "refund") add(t.refund[p.method], p.cents);
    else add(t.other, p.cents);
  }
  return t;
}
export function sumBuckets(list: Bucket[]): Bucket { return list.reduce((a, b) => ({ count: a.count + b.count, cents: a.cents + b.cents, noAmount: a.noAmount + b.noAmount }), bucket()); }

export type RefundFlag = "cash_refund_row" | "cash_before" | "cash_after" | "cash_time_unknown" | "mixed" | "no_later_payment" | "unknown_timing" | "no_refund_event";
export const FLAG_LABEL: Record<RefundFlag, string> = {
  cash_refund_row: "Cash row marked refund", cash_before: "Cash payment before", cash_after: "Cash payment after", cash_time_unknown: "Cash payment, timing unknown",
  mixed: "Mixed payment methods", no_later_payment: "No later standard payment", unknown_timing: "Timing uncertain", no_refund_event: "Refund row without a refund event",
};
export type RefundCategory = "cash" | "mixed" | "no_later" | "unknown_timing" | "other";
export const CATEGORY_LABEL: Record<RefundCategory, string> = { cash: "Cash involved", mixed: "Mixed payment", no_later: "No later payment", unknown_timing: "Timing uncertain", other: "Other refunds" };
export const CATEGORY_ORDER: RefundCategory[] = ["cash", "mixed", "no_later", "unknown_timing", "other"];

/** Flags for one refund event (or, with no event, the order's refund-status rows). Same timestamp or a missing time is always "uncertain". */
export function refundFlags(order: PaymentOrder, event: OrderEvent | null): RefundFlag[] {
  const std = order.payments.filter((p) => p.status === "standard"), ref = order.payments.filter((p) => p.status === "refund");
  const t = event ? event.at : ref.length === 1 ? ref[0].at : null;
  const f: RefundFlag[] = [];
  if (!event) f.push("no_refund_event");
  if (ref.some((p) => p.method === "cash")) f.push("cash_refund_row");
  const cash = std.filter((p) => p.method === "cash");
  if (t && cash.some((p) => p.at && p.at < t)) f.push("cash_before");
  if (t && cash.some((p) => p.at && p.at > t)) f.push("cash_after");
  if (cash.some((p) => !t || !p.at || p.at === t)) f.push("cash_time_unknown");
  if (new Set([...std, ...ref].map((p) => p.method)).size > 1) f.push("mixed");
  const uncertain = !t || std.some((p) => !p.at || p.at === t) || ref.some((p) => !p.at);
  if (!uncertain && !std.some((p) => p.at! > t!)) f.push("no_later_payment");
  if (uncertain) f.push("unknown_timing");
  return f;
}
export function refundCategory(f: RefundFlag[]): RefundCategory {
  if (f.some((x) => x.startsWith("cash_"))) return "cash";
  if (f.includes("mixed")) return "mixed";
  if (f.includes("no_later_payment")) return "no_later";
  return f.includes("unknown_timing") ? "unknown_timing" : "other";
}

export type Comparison =
  | { comparable: true; refundCents: number; laterCents: number; differenceCents: number; laterCount: number }
  | { comparable: false; reason: string };
/**
 * Compares the single refund-status row with the standard payments taken after it — only when the order has exactly one refund
 * event and one refund row, every time and amount is recorded, and nothing shares or straddles the refund's timestamp.
 * The difference is a prompt for review, not a conclusion.
 */
export function compareRefund(order: PaymentOrder): Comparison {
  const evs = order.events.filter((e) => e.code === "REFUND"), ref = order.payments.filter((p) => p.status === "refund");
  const no = (reason: string): Comparison => ({ comparable: false, reason });
  if (evs.length !== 1 || ref.length !== 1) return no(`Not compared: ${evs.length} refund event${evs.length === 1 ? "" : "s"} and ${ref.length} refund row${ref.length === 1 ? "" : "s"} on this order.`);
  const e = evs[0], r = ref[0];
  if (!e.at || !r.at) return no("Not compared: the refund's time is not recorded.");
  if (r.cents == null) return no("Not compared: the refund row has no amount.");
  const lo = e.at < r.at ? e.at : r.at, hi = e.at < r.at ? r.at : e.at;
  const rest = order.payments.filter((p) => p !== r && p.status !== "refund");
  if (rest.some((p) => !p.at)) return no("Not compared: a payment on this order has no time.");
  if (rest.some((p) => p.at! >= lo && p.at! <= hi)) return no("Not compared: a payment shares the refund's timestamp, so the sequence is uncertain.");
  if (rest.some((p) => p.status === "other" && p.at! > hi)) return no("Not compared: a non-standard payment row follows the refund.");
  const later = rest.filter((p) => p.status === "standard" && p.at! > hi);
  if (!later.length) return no("Not compared: no standard payment was recorded after the refund.");
  if (later.some((p) => p.cents == null)) return no("Not compared: a later payment has no amount.");
  const laterCents = later.reduce((a, p) => a + p.cents!, 0), refundCents = Math.abs(r.cents);
  return { comparable: true, refundCents, laterCents, differenceCents: refundCents - laterCents, laterCount: later.length };
}

export interface TimelineEntry { kind: "event" | "payment"; at: string | null; uncertain: boolean; event?: OrderEvent; payment?: OrderPayment }
/** Events and payments of one order in recorded time order; entries without a time go last. Shared or missing times are flagged uncertain. */
export function orderTimeline(order: PaymentOrder): TimelineEntry[] {
  const all: TimelineEntry[] = [
    ...order.events.map((event) => ({ kind: "event" as const, at: event.at, uncertain: false, event })),
    ...order.payments.map((payment) => ({ kind: "payment" as const, at: payment.at, uncertain: false, payment })),
  ];
  const n = new Map<string, number>();
  all.forEach((x) => { if (x.at) n.set(x.at, (n.get(x.at) ?? 0) + 1); });
  return all.map((x, i) => ({ x: { ...x, uncertain: !x.at || n.get(x.at)! > 1 }, i }))
    .sort((a, b) => (a.x.at ? 0 : 1) - (b.x.at ? 0 : 1) || (a.x.at ?? "").localeCompare(b.x.at ?? "") || a.i - b.i).map((v) => v.x);
}

export const EVENT_CODE_LABEL: Record<string, string> = { REFUND: "Refund recorded", VOID: "Void recorded", REMITEMS: "Items removed", SERCHG: "Service charge activity", RECALL: "Order recalled" };
export const eventLabel = (code: string) => EVENT_CODE_LABEL[code] ?? `Till event (${code})`;
export const STATUS_LABEL: Record<PayStatus, string> = { standard: "Standard payment", refund: "Marked refund (till record)", other: "Other payment record" };
export const METHOD_LABEL: Record<PayMethod, string> = { cash: "Cash", card: "Card", voucher: "Voucher", unknown: "Method unknown" };

/** Refund-status payment rows of ONE order, as absolute values, split by method. The journal's original sale amount is never added. */
export interface RefundMoney { total: Bucket; byMethod: Record<PayMethod, Bucket> }
const emptyMoney = (): RefundMoney => ({ total: bucket(), byMethod: { cash: bucket(), card: bucket(), voucher: bucket(), unknown: bucket() } });
const addMoney = (into: RefundMoney, m: RefundMoney) => {
  into.total = sumBuckets([into.total, m.total]);
  (Object.keys(into.byMethod) as PayMethod[]).forEach((k) => { into.byMethod[k] = sumBuckets([into.byMethod[k], m.byMethod[k]]); });
};
export function refundMarked(order: PaymentOrder): RefundMoney {
  const m = emptyMoney();
  for (const p of order.payments) if (p.status === "refund") { const c = p.cents == null ? null : Math.abs(p.cents); add(m.total, c); add(m.byMethod[p.method], c); }
  return m;
}

export type Outcome = "no_standard" | "none_later" | "uncertain" | "same_total" | "difference" | "not_compared";
export const OUTCOME_LABEL: Record<Outcome, string> = {
  no_standard: "No standard payment on this order", none_later: "No standard payment after the refund record", uncertain: "Timing uncertain — not compared",
  same_total: "Later standard payments on this order total the same amount", difference: "Difference against later payments — review", not_compared: "Later payment recorded — not compared",
};
export type HighReason = "cash_no_standard" | "cash_none_later" | "cash_difference";
export const HIGH_REASON_LABEL: Record<HighReason, string> = {
  cash_no_standard: "Cash involved and no standard payment on this order", cash_none_later: "Cash involved and no standard payment after the refund record",
  cash_difference: "Cash involved and a difference against later payments",
};
export interface Review { cashInvolved: boolean; unmatched: boolean; uncertain: boolean; high: HighReason | null; outcome: Outcome }
/**
 * Review standing of one entry. Unmatched = the order has no standard payment at all, or definitely none after the refund record;
 * uncertain timing is never unmatched. High priority = cash involved and unmatched, or cash involved and an unambiguous non-zero difference.
 * These are prompts to check paperwork — never a statement that cash left the till.
 */
export function reviewRefund(order: PaymentOrder, flags: RefundFlag[], cmp: Comparison): Review {
  const noStd = !order.payments.some((p) => p.status === "standard"), noneLater = flags.includes("no_later_payment");
  const cashInvolved = flags.some((f) => f.startsWith("cash_")), unmatched = noStd || noneLater;
  const uncertain = !unmatched && flags.includes("unknown_timing");
  const diff = cmp.comparable && cmp.differenceCents !== 0;
  const high: HighReason | null = !cashInvolved ? null : noStd ? "cash_no_standard" : noneLater ? "cash_none_later" : diff ? "cash_difference" : null;
  const outcome: Outcome = noStd ? "no_standard" : noneLater ? "none_later" : cmp.comparable ? (diff ? "difference" : "same_total") : uncertain ? "uncertain" : "not_compared";
  return { cashInvolved, unmatched, uncertain, high, outcome };
}

export interface RefundItem {
  id: string; date: string; location_id: string; order: PaymentOrder; event: OrderEvent | null; flags: RefundFlag[]; category: RefundCategory; comparison: Comparison;
  /** Unique per location + day + order: amounts are counted once per orderId, however many refund events the order has. */
  orderId: string; refund: RefundMoney; refundEvents: number; review: Review;
}
/** Review queue: one item per refund event, plus one per order that has refund-status rows but no refund event. High priority first, then unmatched, then cash-involved. */
export function buildRefundQueue(days: OwnerDay[]): RefundItem[] {
  const out: RefundItem[] = [];
  for (const d of days) if (d.state === "ready") for (const order of d.orders) {
    const evs = order.events.filter((e) => e.code === "REFUND");
    const list: (OrderEvent | null)[] = evs.length ? evs : order.payments.some((p) => p.status === "refund") ? [null] : [];
    list.forEach((event, i) => {
      const flags = refundFlags(order, event);
      const comparison = compareRefund(order), orderId = `${d.location_id}|${d.date}|${order.order_key}`;
      out.push({ id: `${orderId}|${event?.event_key ?? i}`, date: d.date, location_id: d.location_id, order, event, flags, category: refundCategory(flags), comparison,
        orderId, refund: refundMarked(order), refundEvents: evs.length, review: reviewRefund(order, flags, comparison) });
    });
  }
  return out.sort((a, b) => Number(!!b.review.high) - Number(!!a.review.high) || Number(b.review.unmatched) - Number(a.review.unmatched) || CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) || b.date.localeCompare(a.date) || (a.event?.at ?? "~").localeCompare(b.event?.at ?? "~") || a.id.localeCompare(b.id));
}

export interface RefundSummary {
  entries: number; events: number; paymentOnly: number; orders: number; ordersWithoutRow: number;
  refund: RefundMoney; high: number; unmatched: number; uncertain: number; cashInvolved: number;
}
/** Headline figures. entries = explicit REFUND events + orders with refund-marked rows only; money is taken once per order. */
export function refundSummary(queue: RefundItem[]): RefundSummary {
  const s: RefundSummary = { entries: queue.length, events: 0, paymentOnly: 0, orders: 0, ordersWithoutRow: 0, refund: emptyMoney(), high: 0, unmatched: 0, uncertain: 0, cashInvolved: 0 };
  const seen = new Set<string>();
  for (const q of queue) {
    if (q.event) s.events++; else s.paymentOnly++;
    if (q.review.high) s.high++; if (q.review.unmatched) s.unmatched++; if (q.review.uncertain) s.uncertain++; if (q.review.cashInvolved) s.cashInvolved++;
    if (seen.has(q.orderId)) continue;
    seen.add(q.orderId); s.orders++; addMoney(s.refund, q.refund);
    if (q.refund.total.count === 0) s.ordersWithoutRow++;
  }
  return s;
}

export type StaffKind = "login" | "missing" | "payment_only";
export interface RefundStaffRow {
  key: string; location_id: string; kind: StaffKind; login: string | null;
  entries: number; cashInvolved: number; unmatched: number; high: number;
  /** Refund-marked amounts of orders whose refund events all belong to this row. */
  refund: RefundMoney; orders: number;
  /** Orders also recorded under another login: their amount is given to nobody. */
  sharedOrders: number;
}
/** Per location: the refund EVENT's login; a missing login and payment-only records stay in rows of their own. A login is not proof of a person. */
export function refundStaffKey(q: Pick<RefundItem, "location_id" | "event">): string {
  return `${q.location_id}|${!q.event ? "~payment_only" : q.event.operator ? `login:${q.event.operator}` : "~missing"}`;
}
export function refundStaffSummary(queue: RefundItem[]): { rows: RefundStaffRow[]; shared: { orders: number; refund: RefundMoney } } {
  const rows = new Map<string, RefundStaffRow>(), byOrder = new Map<string, { keys: Set<string>; refund: RefundMoney }>();
  for (const q of queue) {
    const key = refundStaffKey(q);
    let r = rows.get(key);
    if (!r) rows.set(key, r = { key, location_id: q.location_id, kind: !q.event ? "payment_only" : q.event.operator ? "login" : "missing", login: q.event?.operator ?? null,
      entries: 0, cashInvolved: 0, unmatched: 0, high: 0, refund: emptyMoney(), orders: 0, sharedOrders: 0 });
    r.entries++; if (q.review.cashInvolved) r.cashInvolved++; if (q.review.unmatched) r.unmatched++; if (q.review.high) r.high++;
    const o = byOrder.get(q.orderId) ?? { keys: new Set<string>(), refund: q.refund };
    o.keys.add(key); byOrder.set(q.orderId, o);
  }
  const shared = { orders: 0, refund: emptyMoney() };
  for (const o of byOrder.values()) {
    if (o.keys.size === 1) { const r = rows.get([...o.keys][0])!; r.orders++; addMoney(r.refund, o.refund); }
    else { shared.orders++; addMoney(shared.refund, o.refund); o.keys.forEach((k) => rows.get(k)!.sharedOrders++); }
  }
  const list = [...rows.values()].sort((a, b) => b.high - a.high || b.unmatched - a.unmatched || b.entries - a.entries || a.key.localeCompare(b.key));
  return { rows: list, shared };
}

/** Timeline cautions, one per shared timestamp instead of one per row. */
export function timelineWarnings(t: TimelineEntry[]): { ties: { at: string; count: number }[]; noTime: number } {
  const n = new Map<string, number>(); let noTime = 0;
  for (const x of t) { if (!x.at) noTime++; else n.set(x.at, (n.get(x.at) ?? 0) + 1); }
  return { ties: [...n].filter(([, c]) => c > 1).map(([at, count]) => ({ at, count })).sort((a, b) => a.at.localeCompare(b.at)), noTime };
}

/** The order that holds a given journal event key (`pos_exception_events.source_event_key`), within the allowed locations. */
export function findEventOrder(days: OwnerDay[], eventKey: string, locationId?: string | null): { day: OwnerDay; order: PaymentOrder; event: OrderEvent } | null {
  for (const day of days) {
    if (day.state !== "ready" || (locationId && day.location_id !== locationId)) continue;
    for (const order of day.orders) { const event = order.events.find((e) => e.event_key === eventKey); if (event) return { day, order, event }; }
  }
  return null;
}

export const ownerEventPath = (e: { trading_date: string; location_id: string; source_event_key: string }) =>
  `/reports/owner-controls?date=${e.trading_date}&loc=${e.location_id}&event=${encodeURIComponent(e.source_event_key)}`;
