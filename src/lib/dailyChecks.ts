/**
 * Owner daily checks (pure, read-only): "Is money short?" per location + trading day.
 * Each check stands alone and is never added to another as a loss:
 *   cash count variance (from the owner's latest saved cash sheet only), bank lodgement, card settlement, voucher verification,
 *   and — separately — POS reporting differences (Captiva daily figure vs posted), which are differences between reports, not money.
 * No count = unknown. A journal alone never makes a day short or balanced. Missing stays unknown, never 0.
 */
import { dailyTotals, type Bucket, type DayState, type DayTotals, type OwnerDay, type PayMethod, type PaymentOrder, type RefundItem, type SourceRow } from "./ownerControls";
import { readSheet, type SheetVersion } from "./ownerCashSheet";
import { parseAmount, shiftCashCheck } from "./shiftCashCheck";
import type { OperationalDay } from "./operationalSales";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** "25 Sep 2026" or "14/Sep/2026" → "2026-09-25". Anything else is unknown (null). */
export function parseSourceDate(text: string | null | undefined): string | null {
  const m = /^(\d{1,2})[ /-]([A-Za-z]{3})[A-Za-z]*[ /-](\d{4})$/.exec((text ?? "").trim());
  if (!m) return null;
  const mi = MONTHS.indexOf(m[2].toLowerCase()), d = Number(m[1]);
  if (mi < 0) return null;
  const iso = `${m[3]}-${String(mi + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso ? iso : null;
}
export const dayGap = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
/** Trading runs past midnight: an event before 06:00 on the next calendar day still belongs to the trading night and is not late. */
export const LATE_CUTOFF = "06:00:00";
export function isLateChange(tradingDate: string, eventDate: string, time: string | null): boolean {
  const gap = dayGap(tradingDate, eventDate);
  return gap >= 2 || (gap === 1 && (!time || time >= LATE_CUTOFF));
}

export interface JournalChange {
  location_id: string; trading_date: string; source_event_key: string; event_code: string;
  source_date_text?: string | null; source_time_text: string | null; source_operator: string | null; original_amount: number | string | null;
}
export type LateDetail = DayState | "not_loaded";
export interface LateChange {
  id: string; location_id: string; code: "VOID" | "REFUND";
  /** The order's original trading date, and when the change was actually recorded. */
  tradingDate: string; eventDate: string; eventTime: string | null; elapsedDays: number;
  login: string | null; eventKey: string | null;
  /** As written on the journal: for REFUND the original sale amount (not the amount refunded), for VOID the recorded void value (not a loss). */
  journalAmount: number | null;
  inJournal: boolean; order: PaymentOrder | null; detail: LateDetail;
  /** true = a standard payment is recorded before the change; null = cannot be told (shared or missing time, or no payment detail). */
  afterPayment: boolean | null;
}
const LATE_CODES = ["VOID", "REFUND"];
function afterPayment(order: PaymentOrder | null, at: string | null): boolean | null {
  if (!order || !at) return null;
  const std = order.payments.filter((p) => p.status === "standard");
  if (!std.length) return false;
  if (std.some((p) => p.at && p.at < at)) return true;
  return std.some((p) => !p.at || p.at === at) ? null : false;
}
/**
 * Voids and refunds recorded after their order's trading day, from the journal exception events and the owner payment detail.
 * One entry per location + event key, whichever source it is found in. Events without a readable date are counted, not guessed.
 */
export function buildLateChanges(journal: JournalChange[], days: OwnerDay[], locationIds: string[]): { changes: LateChange[]; undated: number } {
  const allowed = new Set(locationIds), out = new Map<string, LateChange>(), state = new Map<string, DayState>();
  const orderOf = new Map<string, PaymentOrder>(); let undated = 0;
  for (const d of days) {
    state.set(`${d.location_id}|${d.date}`, d.state);
    if (d.state === "ready") for (const o of d.orders) for (const e of o.events) if (e.event_key) orderOf.set(`${d.location_id}|${e.event_key}`, o);
  }
  const seen = new Set<string>();
  for (const j of journal) {
    const code = (j.event_code ?? "").toUpperCase(), id = `${j.location_id}|${j.source_event_key}`;
    if (!allowed.has(j.location_id) || !LATE_CODES.includes(code) || !j.source_event_key || seen.has(id)) continue;
    seen.add(id);
    const eventDate = parseSourceDate(j.source_date_text);
    if (!eventDate) { undated++; continue; }
    const time = /^\d{2}:\d{2}:\d{2}$/.test(j.source_time_text ?? "") ? j.source_time_text! : null;
    if (!isLateChange(j.trading_date, eventDate, time)) continue;
    const order = orderOf.get(id) ?? null, amt = j.original_amount == null || j.original_amount === "" ? null : Number(j.original_amount);
    out.set(id, { id, location_id: j.location_id, code: code as "VOID" | "REFUND", tradingDate: j.trading_date, eventDate, eventTime: time, elapsedDays: dayGap(j.trading_date, eventDate),
      login: j.source_operator?.trim() || null, eventKey: j.source_event_key, journalAmount: Number.isFinite(amt as number) ? amt : null, inJournal: true, order,
      detail: state.get(`${j.location_id}|${j.trading_date}`) ?? "not_loaded", afterPayment: afterPayment(order, time ? `${eventDate}T${time}` : null) });
  }
  for (const d of days) {
    if (d.state !== "ready" || !allowed.has(d.location_id)) continue;
    for (const o of d.orders) for (const e of o.events) {
      if (!LATE_CODES.includes(e.code) || !e.at) continue;
      const eventDate = e.at.slice(0, 10), time = e.at.slice(11);
      if (!isLateChange(d.date, eventDate, time)) continue;
      const id = e.event_key ? `${d.location_id}|${e.event_key}` : `${d.location_id}|${d.date}|${o.order_key}|${e.code}|${e.at}`;
      const cur = out.get(id);
      if (cur) { cur.order = cur.order ?? o; cur.login = cur.login ?? e.operator; cur.eventTime = cur.eventTime ?? time; cur.detail = "ready"; cur.afterPayment = afterPayment(o, e.at); continue; }
      out.set(id, { id, location_id: d.location_id, code: e.code as "VOID" | "REFUND", tradingDate: d.date, eventDate, eventTime: time, elapsedDays: dayGap(d.date, eventDate),
        login: e.operator, eventKey: e.event_key, journalAmount: null, inJournal: false, order: o, detail: "ready", afterPayment: afterPayment(o, e.at) });
    }
  }
  const changes = [...out.values()].sort((a, b) => b.eventDate.localeCompare(a.eventDate) || (b.eventTime ?? "").localeCompare(a.eventTime ?? "") || a.id.localeCompare(b.id));
  return { changes, undated };
}
export type LateBy = "event" | "trading";
/** Late changes by the date the change was made, or by the original trading date of the order. Both ends inclusive. */
export const filterLate = (list: LateChange[], by: LateBy, start: string, end: string) =>
  list.filter((c) => { const d = by === "event" ? c.eventDate : c.tradingDate; return d >= start && d <= end; });
/** The (location, trading date) pairs of late changes that lie outside an already loaded period, so their payment detail can be fetched. */
export function lateDaysToLoad(journal: JournalChange[], locationIds: string[], start: string, end: string): { location_id: string; date: string }[] {
  const { changes } = buildLateChanges(journal, [], locationIds), seen = new Set<string>(), out: { location_id: string; date: string }[] = [];
  for (const c of changes) {
    if (c.tradingDate >= start && c.tradingDate <= end) continue;
    if (!(c.eventDate >= start && c.eventDate <= end)) continue;
    const k = `${c.location_id}|${c.tradingDate}`;
    if (!seen.has(k)) { seen.add(k); out.push({ location_id: c.location_id, date: c.tradingDate }); }
  }
  return out;
}

export interface SnapshotRow extends SourceRow { official_gross?: number | string | null; official_orders?: number | string | null; source_fingerprint?: string | null }
export interface Snapshot { id: string; observedAt: string; gross: number | null; orders: number | null }
export interface SnapshotHistory { current: Snapshot; previous: Snapshot | null; count: number; grossChange: number | null; ordersChange: number | null; changed: boolean }
const numOrNull = (v: unknown) => { if (v == null || v === "") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
/**
 * Official daily figures as actually received: the current snapshot and the one observed before it, per location + day.
 * A revision is reported only when two stored snapshots differ — nothing is inferred from any other source.
 */
export function snapshotHistory(rows: SnapshotRow[]): Map<string, SnapshotHistory> {
  const by = new Map<string, Map<string, SnapshotRow>>();
  for (const r of rows) { const k = `${r.location_id}|${r.trading_date}`; if (!by.has(k)) by.set(k, new Map()); by.get(k)!.set(r.id, r); }
  const out = new Map<string, SnapshotHistory>();
  for (const [k, m] of by) {
    const list = [...m.values()].sort((a, b) => a.observed_at.localeCompare(b.observed_at) || a.id.localeCompare(b.id));
    const snap = (r: SnapshotRow): Snapshot => ({ id: r.id, observedAt: r.observed_at, gross: numOrNull(r.official_gross), orders: numOrNull(r.official_orders) });
    const current = snap(list[list.length - 1]), previous = list.length > 1 ? snap(list[list.length - 2]) : null;
    const grossChange = previous && current.gross != null && previous.gross != null ? Math.round((current.gross - previous.gross) * 100) / 100 : null;
    const ordersChange = previous && current.orders != null && previous.orders != null ? current.orders - previous.orders : null;
    const changed = !!previous && (current.gross !== previous.gross || current.orders !== previous.orders);
    out.set(k, { current, previous, count: list.length, grossChange, ordersChange, changed });
  }
  return out;
}

export type LocatedSheet = SheetVersion;
/** Highest saved revision per location + trading date. */
export function latestSheetByDay(rows: LocatedSheet[]): Map<string, LocatedSheet> {
  const m = new Map<string, LocatedSheet>();
  for (const r of rows) { const k = `${r.location_id}|${r.trading_date}`, c = m.get(k); if (!c || r.revision > c.revision) m.set(k, r); }
  return m;
}

export type CashState = "no_sheet" | "no_count" | "incomplete" | "balanced" | "short" | "over";
export const CASH_STATE_LABEL: Record<CashState, string> = {
  no_sheet: "Unknown — no cash sheet saved", no_count: "Unknown — no closing count on the sheet", incomplete: "Unknown — counted, but the expected drawer cannot be worked out",
  balanced: "Balanced", short: "Short", over: "Over",
};
export interface CashCountCheck { state: CashState; varianceCents: number | null; countedCents: number | null; expectedCents: number | null; receiptsCents: number | null; gaps: string[]; revision: number | null; savedAt: string | null }
export type LodgementState = "no_sheet" | "not_entered" | "not_confirmed" | "bag_unknown" | "matched" | "difference";
export const LODGEMENT_STATE_LABEL: Record<LodgementState, string> = {
  no_sheet: "Pending — no cash sheet saved", not_entered: "Pending — no bank credit entered", not_confirmed: "Pending — bank credit entered but not confirmed as this bag",
  bag_unknown: "Pending — expected bag cannot be worked out", matched: "Matched", difference: "Differs from the expected bag",
};
export interface LodgementCheck { state: LodgementState; differenceCents: number | null; expectedBagCents: number | null; bankCreditCents: number | null; gaps: string[]; reference: string; bankDate: string }
/** Card and voucher takings can only be verified against records held outside this app, so they are always pending here. */
export interface ExternalCheck { tillCents: number | null; rows: number | null; rowsWithoutAmount: number; available: boolean }

export function cashCountCheck(v: SheetVersion | null | undefined): CashCountCheck {
  if (!v) return { state: "no_sheet", varianceCents: null, countedCents: null, expectedCents: null, receiptsCents: null, gaps: [], revision: null, savedAt: null };
  const s = readSheet(v.sheet), r = shiftCashCheck(s), counted = parseAmount(s.closingCount).cents;
  const state: CashState = counted == null ? "no_count" : r.variance == null ? "incomplete" : r.variance < 0 ? "short" : r.variance > 0 ? "over" : "balanced";
  return { state, varianceCents: r.variance, countedCents: counted, expectedCents: r.expectedDrawer, receiptsCents: parseAmount(s.cashReceipts).cents, gaps: r.drawerGaps, revision: v.revision, savedAt: v.created_at };
}
export function lodgementCheck(v: SheetVersion | null | undefined): LodgementCheck {
  if (!v) return { state: "no_sheet", differenceCents: null, expectedBagCents: null, bankCreditCents: null, gaps: [], reference: "", bankDate: "" };
  const s = readSheet(v.sheet), r = shiftCashCheck(s), credit = parseAmount(s.bankCredit).cents;
  const state: LodgementState = credit == null ? "not_entered" : !s.bankMatched ? "not_confirmed" : r.bankDifference == null ? "bag_unknown" : r.bankDifference === 0 ? "matched" : "difference";
  return { state, differenceCents: r.bankDifference, expectedBagCents: r.expectedBag, bankCreditCents: credit, gaps: r.bagGaps, reference: s.bankReference, bankDate: s.bankDate };
}
const external = (b: Bucket | null): ExternalCheck => !b ? { tillCents: null, rows: null, rowsWithoutAmount: 0, available: false }
  : { tillCents: b.noAmount ? null : b.cents, rows: b.count, rowsWithoutAmount: b.noAmount, available: true };

export type Reason = "late_after_payment" | "late_change" | "cash_short" | "cash_over" | "cash_refund_flag" | "lodgement_difference" | "unmatched_refund" | "reporting_difference" | "missing_evidence";
export const REASON_WEIGHT: Record<Reason, number> = {
  late_after_payment: 100, late_change: 90, cash_short: 80, cash_over: 75, cash_refund_flag: 70, lodgement_difference: 65, unmatched_refund: 50, reporting_difference: 40, missing_evidence: 10,
};
export const REASON_LABEL: Record<Reason, string> = {
  late_after_payment: "Late void or refund after payment", late_change: "Late void or refund", cash_short: "Cash count short", cash_over: "Cash count over",
  cash_refund_flag: "Cash-involved refund record to check", lodgement_difference: "Bank lodgement differs", unmatched_refund: "Refund record without a matching payment",
  reporting_difference: "POS reports differ", missing_evidence: "Evidence missing",
};
/** Reasons at or above this weight are "needs attention"; missing evidence on its own is not. */
export const ATTENTION_WEIGHT = 40;

export interface DailyCheck {
  key: string; location_id: string; date: string;
  cash: CashCountCheck; lodgement: LodgementCheck; card: ExternalCheck; voucher: ExternalCheck;
  /** Standard rows by method, refund-marked rows and other rows kept apart. null = no payment detail (unknown). */
  payments: DayTotals | null; paymentState: LateDetail;
  /** The shared operational day (Captiva official figure vs posted). A difference here is a reporting difference, not money. */
  sales: OperationalDay | null; snapshots: SnapshotHistory | null;
  /** Late changes to this day's orders, and changes made on this date to earlier days' orders. */
  lateOnOrders: LateChange[]; lateMadeHere: LateChange[];
  refundEntries: number; refundCashFlags: number; refundUnmatched: number;
  gaps: string[]; reasons: Reason[];
}
export interface DailyChecksInput {
  dates: string[]; locationIds: string[]; today: string; ownerDays: OwnerDay[]; sales: OperationalDay[] | null;
  sheets: LocatedSheet[] | null; snapshots: Map<string, SnapshotHistory>; late: LateChange[]; queue: RefundItem[];
}
export function buildDailyChecks(i: DailyChecksInput): DailyCheck[] {
  const owner = new Map(i.ownerDays.map((d) => [`${d.location_id}|${d.date}`, d]));
  const sales = new Map((i.sales ?? []).filter((d) => d.locationId).map((d) => [`${d.locationId}|${d.date}`, d]));
  const sheets = i.sheets ? latestSheetByDay(i.sheets) : null;
  const out: DailyCheck[] = [];
  for (const date of i.dates) {
    if (date > i.today) continue;
    for (const location_id of i.locationIds) {
      const key = `${location_id}|${date}`, od = owner.get(key), sd = sales.get(key) ?? null, sheet = sheets?.get(key) ?? null;
      const payments = od?.state === "ready" ? dailyTotals(od.orders) : null, paymentState: LateDetail = od?.state ?? "not_loaded";
      const cash = cashCountCheck(sheet), lodgement = lodgementCheck(sheet);
      const lateOnOrders = i.late.filter((c) => c.location_id === location_id && c.tradingDate === date);
      const lateMadeHere = i.late.filter((c) => c.location_id === location_id && c.eventDate === date);
      const q = i.queue.filter((x) => x.location_id === location_id && x.date === date);
      const refundCashFlags = q.filter((x) => x.review.high).length, refundUnmatched = q.filter((x) => x.review.unmatched).length;
      const gaps: string[] = [];
      if (!sheets) gaps.push("Saved cash sheets could not be read");
      else if (cash.state === "no_sheet") gaps.push("No cash sheet saved for this day");
      else if (cash.state === "no_count") gaps.push("The cash sheet has no closing count");
      else if (cash.state === "incomplete") gaps.push(`Expected drawer needs: ${cash.gaps.join(", ")}`);
      if (paymentState === "pending") gaps.push("Payment detail pending"); else if (paymentState !== "ready") gaps.push("Journal unavailable — no payment rows for this day");
      const noAmt = payments ? (["cash", "card", "voucher", "unknown"] as PayMethod[]).reduce((n, m) => n + payments.standard[m].noAmount, 0) : 0;
      if (noAmt) gaps.push(`${noAmt} standard payment row${noAmt === 1 ? "" : "s"} without an amount`);
      if (od?.skipped) gaps.push(`${od.skipped} order record${od.skipped === 1 ? "" : "s"} could not be read`);
      if (!i.sales) gaps.push("Daily sales figures could not be read");
      else if (!sd || sd.gross == null) gaps.push(date >= i.today ? "Daily sales figure not in yet" : "No daily sales figure from Captiva or the books");
      else if (sd.postedGross == null) gaps.push("Not posted to the books — only the Captiva daily figure");
      else if (sd.captivaGross == null) gaps.push("No Captiva daily figure — only the posted figure");
      const lateNoDetail = lateOnOrders.filter((c) => !c.order).length;
      if (lateNoDetail) gaps.push(`${lateNoDetail} late change${lateNoDetail === 1 ? "" : "s"} without the order's payment rows`);
      const reasons: Reason[] = [];
      if (lateOnOrders.some((c) => c.afterPayment === true)) reasons.push("late_after_payment");
      if (lateOnOrders.some((c) => c.afterPayment !== true)) reasons.push("late_change");
      if (cash.state === "short") reasons.push("cash_short"); if (cash.state === "over") reasons.push("cash_over");
      if (refundCashFlags) reasons.push("cash_refund_flag");
      if (lodgement.state === "difference") reasons.push("lodgement_difference");
      if (refundUnmatched) reasons.push("unmatched_refund");
      if (sd?.status === "conflict") reasons.push("reporting_difference");
      if (gaps.length) reasons.push("missing_evidence");
      out.push({ key, location_id, date, cash, lodgement, card: external(payments?.standard.card ?? null), voucher: external(payments?.standard.voucher ?? null), payments, paymentState,
        sales: sd, snapshots: i.snapshots.get(key) ?? null, lateOnOrders, lateMadeHere, refundEntries: q.length, refundCashFlags, refundUnmatched, gaps, reasons });
    }
  }
  const top = (c: DailyCheck) => c.reasons.reduce((m, r) => Math.max(m, REASON_WEIGHT[r]), 0);
  const att = (c: DailyCheck) => c.reasons.filter((r) => REASON_WEIGHT[r] >= ATTENTION_WEIGHT).length;
  return out.sort((a, b) => top(b) - top(a) || att(b) - att(a) || b.date.localeCompare(a.date) || a.location_id.localeCompare(b.location_id));
}
export const needsAttention = (c: DailyCheck) => c.reasons.some((r) => REASON_WEIGHT[r] >= ATTENTION_WEIGHT);

export type CheckFilter = "all" | "attention" | "cash" | "no_count" | "reporting" | "late";
export const CHECK_FILTERS: CheckFilter[] = ["attention", "all", "cash", "no_count", "reporting", "late"];
export function filterChecks(list: DailyCheck[], f: CheckFilter): DailyCheck[] {
  if (f === "attention") return list.filter(needsAttention);
  if (f === "cash") return list.filter((c) => c.cash.state === "short" || c.cash.state === "over" || c.lodgement.state === "difference");
  if (f === "no_count") return list.filter((c) => ["no_sheet", "no_count", "incomplete"].includes(c.cash.state));
  if (f === "reporting") return list.filter((c) => c.sales?.status === "conflict");
  if (f === "late") return list.filter((c) => c.lateOnOrders.length > 0);
  return list;
}

export interface ChecksSummary {
  days: number; cash: Record<CashState, number>;
  /** Short and over are totalled apart and never netted against each other or against anything else. */
  shortCents: number; overCents: number;
  lodgement: Record<LodgementState, number>; lodgementDifferenceDays: number;
  reportingDifferent: number; reportingMatched: number; reportingOneFigure: number; reportingUnknown: number;
  lateChanges: number; lateAfterPayment: number; attention: number; withPaymentDetail: number;
}
/** Counts per check. There is deliberately no combined "loss" figure. */
export function summariseChecks(list: DailyCheck[]): ChecksSummary {
  const s: ChecksSummary = {
    days: list.length, cash: { no_sheet: 0, no_count: 0, incomplete: 0, balanced: 0, short: 0, over: 0 }, shortCents: 0, overCents: 0,
    lodgement: { no_sheet: 0, not_entered: 0, not_confirmed: 0, bag_unknown: 0, matched: 0, difference: 0 }, lodgementDifferenceDays: 0,
    reportingDifferent: 0, reportingMatched: 0, reportingOneFigure: 0, reportingUnknown: 0, lateChanges: 0, lateAfterPayment: 0, attention: 0, withPaymentDetail: 0,
  };
  const late = new Map<string, LateChange>();
  for (const c of list) {
    s.cash[c.cash.state]++; s.lodgement[c.lodgement.state]++;
    if (c.cash.state === "short") s.shortCents += -c.cash.varianceCents!; if (c.cash.state === "over") s.overCents += c.cash.varianceCents!;
    if (c.lodgement.state === "difference") s.lodgementDifferenceDays++;
    const st = c.sales?.status;
    if (st === "conflict") s.reportingDifferent++; else if (st === "matched") s.reportingMatched++; else if (st === "captiva_only" || st === "posted_only") s.reportingOneFigure++; else s.reportingUnknown++;
    c.lateOnOrders.forEach((x) => late.set(x.id, x));
    if (needsAttention(c)) s.attention++; if (c.payments) s.withPaymentDetail++;
  }
  s.lateChanges = late.size; s.lateAfterPayment = [...late.values()].filter((x) => x.afterPayment === true).length;
  return s;
}

export const dailyCheckPath = (locationId: string, date: string) => `/reports/owner-controls?view=checks&checkLoc=${locationId}&checkDate=${date}`;
