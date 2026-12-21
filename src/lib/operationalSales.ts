/**
 * Operational daily sales — the ONE read-only calculation shared by Sales,
 * Reports (Period Summary daily + monthly, Profit & Loss), the Dashboard
 * revenue and location cards and the Financial Summary.
 *
 * One row per location + trading day:
 *   1. the latest official Captiva gross / orders when present (a real 0 counts)
 *   2. otherwise the existing canonical posted figure, once
 *      (POS summary > deduplicated sales lines > that location's manual entry)
 * Sources are never added together. When Captiva and posted both exist they are
 * compared: equal = counted once ("matched"), different = "conflict" (Captiva is
 * shown as the operational figure, both are listed side by side).
 * Missing stays unknown (null), never 0. Nothing here is written anywhere and
 * nothing here feeds posted totals, the ledger or exports.
 */
import type { RevenueSource } from "@/lib/revenueTruth";

export interface CaptivaDayRow {
  restaurant_id: string | null;
  location_id: string | null;
  trading_date: string | null;
  official_gross: number | string | null;
  official_orders: number | string | null;
  reconciliation_state: string | null;
}
export interface PostedRevenueDay { locationId: string | null; date: string; gross: number; source: RevenueSource }
export interface PostedOrdersDay { locationId: string | null; reportDate: string; orderCount: number | null }
export interface ManualOrdersRow { location_id: string | null; entry_date: string; manual_orders?: number | string | null }

export type OperationalStatus = "matched" | "conflict" | "captiva_only" | "posted_only" | "missing" | "pending";
export type GrossSource = "captiva" | RevenueSource;
export type OrdersSource = "captiva" | "posted" | "manual";

export interface OperationalDay {
  key: string;
  /** null only for a legacy manual entry saved without a location. */
  locationId: string | null;
  date: string;
  gross: number | null;
  grossSource: GrossSource | null;
  orders: number | null;
  ordersSource: OrdersSource | null;
  captivaGross: number | null;
  captivaOrders: number | null;
  /** Captiva's own reconciliation state, shown as received — never reworded as approved. */
  captivaState: string | null;
  hasCaptivaRow: boolean;
  postedGross: number | null;
  postedSource: RevenueSource | null;
  postedOrders: number | null;
  status: OperationalStatus;
  /** Captiva − posted, only when both are known. */
  grossDiff: number | null;
  ordersDiff: number | null;
  conflictOn: Array<"gross" | "orders">;
  /** Captiva figure in use that no posted figure confirms. */
  provisional: boolean;
}

export interface OperationalInput {
  restaurantId: string;
  locationIds: string[];
  start: string;
  end: string;
  /** Today's trading date (yyyy-MM-dd). Later days are not expected; today without figures is "pending". */
  today: string;
  captiva: CaptivaDayRow[];
  posted: PostedRevenueDay[];
  postedOrders?: PostedOrdersDay[];
  manualOrders?: ManualOrdersRow[];
}

const num = (v: number | string | null | undefined): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const cents = (n: number) => Math.round(n * 100);
const round2 = (n: number) => Math.round(n * 100) / 100;

export function eachDate(start: string, end: string): string[] {
  const out: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) return out;
  const [y, m, d] = start.split("-").map(Number);
  const cur = new Date(Date.UTC(y, m - 1, d));
  for (let i = 0; i < 4000; i++) {
    const iso = cur.toISOString().slice(0, 10);
    if (iso > end) break;
    out.push(iso);
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

export function buildOperationalDays(input: OperationalInput): OperationalDay[] {
  const locs = new Set(input.locationIds);
  const inRange = (d: string | null): d is string => d != null && d >= input.start && d <= input.end;
  const k = (loc: string | null, d: string) => `${loc ?? "none"}|${d}`;

  // The view already returns one latest row per location/day. A repeated row
  // (e.g. the same row on two pages) replaces, it is never added.
  const captiva = new Map<string, CaptivaDayRow>();
  for (const r of input.captiva) {
    if (r.restaurant_id !== input.restaurantId || r.location_id == null || !locs.has(r.location_id) || !inRange(r.trading_date)) continue;
    captiva.set(k(r.location_id, r.trading_date), r);
  }
  const posted = new Map<string, PostedRevenueDay>();
  const unassigned = new Map<string, PostedRevenueDay>();
  for (const p of input.posted) {
    if (!inRange(p.date) || !Number.isFinite(Number(p.gross))) continue;
    if (p.locationId == null) { if (!unassigned.has(p.date)) unassigned.set(p.date, p); continue; }
    if (!locs.has(p.locationId)) continue;
    const key = k(p.locationId, p.date);
    if (!posted.has(key)) posted.set(key, p); // one posted figure per location/day
  }
  const postedOrders = new Map<string, number>();
  for (const o of input.postedOrders ?? []) {
    if (o.locationId == null || !locs.has(o.locationId) || !inRange(o.reportDate) || o.orderCount == null) continue;
    const key = k(o.locationId, o.reportDate);
    if (!postedOrders.has(key)) postedOrders.set(key, Number(o.orderCount));
  }
  const manualOrders = new Map<string, number>();
  for (const m of input.manualOrders ?? []) {
    const v = num(m.manual_orders);
    if (m.location_id == null || !locs.has(m.location_id) || !inRange(m.entry_date) || v == null) continue;
    manualOrders.set(k(m.location_id, m.entry_date), v);
  }

  const lastExpected = input.end < input.today ? input.end : input.today;
  const dates = new Set(eachDate(input.start, lastExpected));
  for (const key of [...captiva.keys(), ...posted.keys()]) dates.add(key.split("|")[1]);

  const days: OperationalDay[] = [];
  const knownDates = new Set<string>();
  for (const date of dates) {
    for (const loc of input.locationIds) {
      const key = k(loc, date);
      const c = captiva.get(key);
      const p = posted.get(key);
      const cGross = num(c?.official_gross);
      const cOrders = num(c?.official_orders);
      const pGross = p ? Number(p.gross) : null;
      const man = manualOrders.get(key);
      const pOrders = man != null ? man : postedOrders.get(key) ?? null;
      const gross = cGross ?? pGross;
      const grossSource: GrossSource | null = cGross != null ? "captiva" : p ? p.source : null;
      const orders = cOrders ?? pOrders;
      const ordersSource: OrdersSource | null = cOrders != null ? "captiva" : pOrders == null ? null : man != null ? "manual" : "posted";
      const grossDiff = cGross != null && pGross != null ? round2(cGross - pGross) : null;
      // Orders are compared only on days where Captiva and posted sales both exist.
      const ordersDiff = cOrders != null && pOrders != null && pGross != null ? cOrders - pOrders : null;
      const conflictOn: Array<"gross" | "orders"> = [];
      if (grossDiff != null && cents(cGross!) !== cents(pGross!)) conflictOn.push("gross");
      if (ordersDiff != null && ordersDiff !== 0) conflictOn.push("orders");
      let status: OperationalStatus;
      if (cGross != null && pGross != null) status = conflictOn.length ? "conflict" : "matched";
      else if (cGross != null) status = "captiva_only";
      else if (pGross != null) status = "posted_only";
      else status = date >= input.today ? "pending" : "missing";
      if (gross != null) knownDates.add(date);
      days.push({
        key, locationId: loc, date, gross, grossSource, orders, ordersSource,
        captivaGross: cGross, captivaOrders: cOrders, captivaState: c?.reconciliation_state ?? null, hasCaptivaRow: c != null,
        postedGross: pGross, postedSource: p?.source ?? null, postedOrders: pOrders,
        status, grossDiff, ordersDiff, conflictOn, provisional: status === "captiva_only",
      });
    }
  }
  // A legacy manual entry with no location counts once, and only on a day
  // where no location has any figure — otherwise it would double count.
  for (const [date, p] of unassigned) {
    if (knownDates.has(date)) continue;
    days.push({
      key: k(null, date), locationId: null, date, gross: Number(p.gross), grossSource: p.source, orders: null, ordersSource: null,
      captivaGross: null, captivaOrders: null, captivaState: null, hasCaptivaRow: false,
      postedGross: Number(p.gross), postedSource: p.source, postedOrders: null,
      status: "posted_only", grossDiff: null, ordersDiff: null, conflictOn: [], provisional: false,
    });
  }
  return days.sort((a, b) => b.date.localeCompare(a.date) || (a.locationId ?? "").localeCompare(b.locationId ?? ""));
}

export interface OperationalSummary {
  /** Sum of known operational gross; null = nothing known (never €0). */
  gross: number | null;
  grossDays: number;
  /** Location-days that should have a figure (up to today, excluding a still-open today). */
  expectedDays: number;
  orders: number | null;
  orderDays: number;
  /** Weighted: gross ÷ orders over the days where BOTH are known. */
  aov: number | null;
  aovDays: number;
  /** True when some days with gross have no order count, so the AOV covers fewer days. */
  aovPartial: boolean;
  provisionalDays: number;
  provisionalGross: number | null;
  matchedDays: number;
  conflictDays: number;
  /** Captiva − posted, summed over conflict days with both gross figures. */
  conflictGrossDiff: number;
  postedOnlyDays: number;
  manualDays: number;
  missingDays: number;
  pendingDays: number;
  /** Posted (booked) path on its own, for the side-by-side comparison. Never mixed into `gross`. */
  postedGross: number | null;
  postedDays: number;
  /** Days with an operational figure that has no posted figure yet. */
  unpostedDays: number;
  captivaGross: number | null;
  captivaDays: number;
  /** Captiva reconciliation states of the days in use, as received. */
  captivaStates: Record<string, number>;
  /** No missing day, no conflict. Says nothing about approval. */
  complete: boolean;
}

export function summarizeOperational(days: OperationalDay[]): OperationalSummary {
  const s: OperationalSummary = {
    gross: null, grossDays: 0, expectedDays: 0, orders: null, orderDays: 0, aov: null, aovDays: 0, aovPartial: false,
    provisionalDays: 0, provisionalGross: null, matchedDays: 0, conflictDays: 0, conflictGrossDiff: 0, postedOnlyDays: 0, manualDays: 0,
    missingDays: 0, pendingDays: 0, postedGross: null, postedDays: 0, unpostedDays: 0, captivaGross: null, captivaDays: 0, captivaStates: {}, complete: false,
  };
  // A counted location-less manual entry covers that date for every location.
  const covered = new Set(days.filter((d) => d.locationId == null && d.gross != null).map((d) => d.date));
  let aovGross = 0, aovOrders = 0;
  for (const d of days) {
    if (d.gross != null) { s.gross = (s.gross ?? 0) + d.gross; s.grossDays++; }
    if (d.orders != null) { s.orders = (s.orders ?? 0) + d.orders; s.orderDays++; }
    if (d.gross != null && d.orders != null) { aovGross += d.gross; aovOrders += d.orders; s.aovDays++; }
    if (d.captivaGross != null) { s.captivaGross = (s.captivaGross ?? 0) + d.captivaGross; s.captivaDays++; }
    if (d.grossSource === "captiva") { const st = d.captivaState ?? "not stated"; s.captivaStates[st] = (s.captivaStates[st] ?? 0) + 1; }
    if (d.postedGross != null) { s.postedGross = (s.postedGross ?? 0) + d.postedGross; s.postedDays++; }
    else if (d.gross != null) s.unpostedDays++;
    if (d.status === "captiva_only") { s.provisionalDays++; s.provisionalGross = (s.provisionalGross ?? 0) + (d.gross ?? 0); }
    else if (d.status === "matched") s.matchedDays++;
    else if (d.status === "conflict") { s.conflictDays++; s.conflictGrossDiff += d.grossDiff ?? 0; }
    else if (d.status === "posted_only") { s.postedOnlyDays++; if (d.postedSource === "manual") s.manualDays++; }
    else if (d.status === "pending") s.pendingDays++;
    else if (!covered.has(d.date)) s.missingDays++;
    if (d.status !== "pending" && !(d.status === "missing" && covered.has(d.date))) s.expectedDays++;
  }
  for (const key of ["gross", "provisionalGross", "postedGross", "captivaGross"] as const) if (s[key] != null) s[key] = round2(s[key] as number);
  s.conflictGrossDiff = round2(s.conflictGrossDiff);
  s.aov = aovOrders > 0 ? round2(aovGross / aovOrders) : null;
  s.aovPartial = s.aovDays < s.grossDays;
  s.complete = s.expectedDays > 0 && s.missingDays === 0 && s.conflictDays === 0;
  return s;
}

export interface OperationalGroup { key: string; days: OperationalDay[]; summary: OperationalSummary }

export function groupOperational(days: OperationalDay[], by: "location" | "month" | "date"): OperationalGroup[] {
  const map = new Map<string, OperationalDay[]>();
  for (const d of days) {
    const key = by === "location" ? d.locationId ?? "none" : by === "month" ? d.date.slice(0, 7) : d.date;
    const list = map.get(key);
    if (list) list.push(d); else map.set(key, [d]);
  }
  return [...map.entries()].map(([key, list]) => ({ key, days: list, summary: summarizeOperational(list) }))
    .sort((a, b) => (by === "location" ? a.key.localeCompare(b.key) : b.key.localeCompare(a.key)));
}

export type OperationalFilter = "all" | "conflict" | "missing" | "provisional" | "matched" | "posted_only";
export const OPERATIONAL_FILTERS: OperationalFilter[] = ["all", "conflict", "missing", "provisional", "matched", "posted_only"];

export function filterOperational(days: OperationalDay[], filter: OperationalFilter): OperationalDay[] {
  if (filter === "all") return days;
  if (filter === "provisional") return days.filter((d) => d.status === "captiva_only");
  return days.filter((d) => d.status === filter);
}

/** Consecutive dates folded into ranges, oldest first: [["2026-06-02","2026-06-04"],["2026-06-09","2026-06-09"]]. */
export function dateRanges(dates: string[]): Array<[string, string]> {
  const sorted = [...new Set(dates)].sort();
  const out: Array<[string, string]> = [];
  for (const d of sorted) {
    const last = out[out.length - 1];
    if (last && eachDate(last[1], d).length === 2) last[1] = d; else out.push([d, d]);
  }
  return out;
}

export interface MissingReport {
  /** No operational figure at all (neither Captiva nor posted). */
  operational: Array<{ locationId: string | null; ranges: Array<[string, string]>; days: number }>;
  /** Has a Captiva figure but nothing posted to the books. */
  posted: Array<{ locationId: string | null; ranges: Array<[string, string]>; days: number }>;
  operationalDays: number;
  postedDays: number;
}

export function missingReport(days: OperationalDay[]): MissingReport {
  const covered = new Set(days.filter((d) => d.locationId == null && d.gross != null).map((d) => d.date));
  const collect = (pick: (d: OperationalDay) => boolean) => {
    const by = new Map<string | null, string[]>();
    for (const d of days) if (pick(d)) by.set(d.locationId, [...(by.get(d.locationId) ?? []), d.date]);
    return [...by.entries()].map(([locationId, dates]) => ({ locationId, ranges: dateRanges(dates), days: dates.length }))
      .sort((a, b) => (a.locationId ?? "").localeCompare(b.locationId ?? ""));
  };
  const operational = collect((d) => d.status === "missing" && !covered.has(d.date));
  const posted = collect((d) => d.gross != null && d.postedGross == null);
  return {
    operational, posted,
    operationalDays: operational.reduce((n, g) => n + g.days, 0),
    postedDays: posted.reduce((n, g) => n + g.days, 0),
  };
}

export const STATUS_LABEL: Record<OperationalStatus, string> = {
  matched: "Matches posted",
  conflict: "Differs from posted",
  captiva_only: "Provisional Captiva",
  posted_only: "Posted only",
  missing: "Missing",
  pending: "Not in yet",
};

export const GROSS_SOURCE_LABEL: Record<GrossSource, string> = {
  captiva: "Captiva daily figure",
  pos_summary: "Posted POS summary",
  sales: "Posted sales lines",
  manual: "Manual entry",
};
