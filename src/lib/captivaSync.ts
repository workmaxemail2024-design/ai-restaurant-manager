// Captiva sync overview for Owner Controls: a read-only description of what has been received and stored
// per location and trading day. It never states that a day was closed, reconciled or free of voids —
// journal coverage only means the till journal was read.
import { eachDate } from "@/lib/operationalSales";

export const GPF_STORE = "02136";
export const RECENT_DAYS = 14;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export interface SyncSourceRow {
  id: string; restaurant_id: string; location_id: string; store_id: string | null; trading_date: string;
  official_gross: number | string | null; official_orders: number | null; journal_coverage: string | null; observed_at: string;
}
export interface SyncDayRef { restaurant_id: string; location_id: string; trading_date: string }
/** A side read either succeeded or is explicitly not known; an unknown read is never treated as "nothing missing". */
export type Fetched<T> = { state: "ok"; value: T } | { state: "pending" | "unavailable" | "denied" | "error" };
export type GapKind = "noDashboard" | "figures" | "journal" | "products" | "payments" | "gpf";
export type DetailKind = "journal" | "products" | "payments" | "gpf";
export interface Gap {
  kind: GapKind; state: "ok" | "pending" | "unavailable" | "denied" | "error";
  /** Affected trading dates, oldest first. Empty while the check could not run. */
  dates: string[];
  /** How many of these dates also have no journal read (the usual reason detail is missing). */
  alsoNoJournal: number;
  /** GPF only: dates with more than one breakdown row, so none is accepted. */
  duplicates: string[];
}
export type YesterdayStatus = "received" | "dashboard_only" | "no_trade" | "figures" | "none";
export interface LocationSync {
  locationId: string; storeId: string | null; isGpf: boolean;
  yesterday: { date: string; status: YesterdayStatus; /** null = outside the selected dates, so detail was not checked. */ detailGaps: DetailKind[] | null; detailUnchecked: boolean };
  /** Latest trading date before today whose latest snapshot has the journal read; searched in the selected dates and the recent days only. */
  latestComplete: string | null;
  days: { selected: number; future: number; pendingToday: boolean; past: number; traded: number; tradedWithJournal: number };
  noTrade: string[];
  gaps: Gap[];
  /** Past days with at least one known gap. */
  gapDays: number;
  unchecked: GapKind[];
  verdict: "gaps" | "incomplete" | "nothing" | "none_found";
}

export const dublinToday = (now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Dublin", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
/** Consecutive dates as exact runs, so a long gap reads as one line. */
export function dateRuns(dates: string[]): { from: string; to: string; days: number }[] {
  const out: { from: string; to: string; days: number }[] = [];
  for (const d of [...new Set(dates)].sort()) {
    const last = out[out.length - 1];
    if (last && addDays(last.to, 1) === d) { last.to = d; last.days++; } else out.push({ from: d, to: d, days: 1 });
  }
  return out;
}

const newer = (a: SyncSourceRow, b: SyncSourceRow) => {
  const ta = Date.parse(a.observed_at), tb = Date.parse(b.observed_at);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta > tb;
  if (a.observed_at !== b.observed_at) return a.observed_at > b.observed_at;
  return a.id > b.id;
};
/** Latest snapshot per location + trading date: observed_at desc, then id desc. Other tenants, locations and bad dates are dropped. */
export function latestSyncSources(rows: SyncSourceRow[], restaurantId: string, locationIds: string[]): Map<string, SyncSourceRow> {
  const scope = new Set(locationIds), m = new Map<string, SyncSourceRow>();
  for (const r of rows) {
    if (!r || r.restaurant_id !== restaurantId || !scope.has(r.location_id) || !ISO.test(r.trading_date ?? "") || !r.id) continue;
    const k = `${r.location_id}|${r.trading_date}`, cur = m.get(k);
    if (!cur || newer(r, cur)) m.set(k, r);
  }
  return m;
}
const num = (v: unknown): number | null => { if (v == null || v === "") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
/** traded = orders or sales reported; no_trade = Captiva reported zero (not proof of a closed day); unknown = figures absent. */
export function dayTrade(r: Pick<SyncSourceRow, "official_orders" | "official_gross">): "traded" | "no_trade" | "unknown" {
  const o = num(r.official_orders), g = num(r.official_gross);
  if ((o != null && o > 0) || (g != null && g > 0)) return "traded";
  return o === 0 && (g === 0 || g == null) ? "no_trade" : "unknown";
}
/** Source ids whose detail is expected: the latest snapshot of each past traded day in the selection. */
export function expectedSourceIds(sources: SyncSourceRow[], restaurantId: string, locationIds: string[], start: string, end: string, today: string): string[] {
  const latest = latestSyncSources(sources, restaurantId, locationIds);
  return [...latest.values()].filter((r) => r.trading_date >= start && r.trading_date <= end && r.trading_date < today && dayTrade(r) === "traded").map((r) => r.id).sort();
}
/** The location bound to the GPF store code in the received data, if it is in scope. */
export function gpfLocationId(sources: SyncSourceRow[], restaurantId: string, locationIds: string[]): string | null {
  const ids = new Set([...latestSyncSources(sources, restaurantId, locationIds).values()].filter((r) => r.store_id === GPF_STORE).map((r) => r.location_id));
  return ids.size === 1 ? [...ids][0] : null;
}

export interface SyncInput {
  restaurantId: string; locationIds: string[]; start: string; end: string; /** Dublin calendar date. */ today: string;
  /** Snapshots for the selected dates plus the recent days; duplicates and other scopes are tolerated. */
  sources: SyncSourceRow[];
  /** Source ids that have at least one product observation. */
  products: Fetched<Set<string>>;
  /** Source ids that have an owner payment day. */
  payments: Fetched<Set<string>>;
  gpf: Fetched<SyncDayRef[]>;
}

export function buildCaptivaSync(i: SyncInput): LocationSync[] {
  const latest = latestSyncSources(i.sources, i.restaurantId, i.locationIds);
  const dates = eachDate(i.start, i.end), yesterday = addDays(i.today, -1);
  const gpfLoc = gpfLocationId(i.sources, i.restaurantId, i.locationIds);
  return [...new Set(i.locationIds)].map((loc) => {
    const mine = [...latest.values()].filter((r) => r.location_id === loc).sort((a, b) => (a.trading_date < b.trading_date ? 1 : -1));
    const isGpf = loc === gpfLoc, storeId = mine[0]?.store_id ?? null;
    const past = dates.filter((d) => d < i.today);
    const noDashboard: string[] = [], figures: string[] = [], noTrade: string[] = [], traded: SyncSourceRow[] = [];
    for (const d of past) {
      const r = latest.get(`${loc}|${d}`);
      if (!r) { noDashboard.push(d); continue; }
      const t = dayTrade(r);
      if (t === "traded") traded.push(r); else (t === "no_trade" ? noTrade : figures).push(d);
    }
    const journalMissing = new Set(traded.filter((r) => r.journal_coverage !== "complete").map((r) => r.trading_date));
    const gap = (kind: GapKind, state: Gap["state"], list: string[], duplicates: string[] = []): Gap =>
      ({ kind, state, dates: state === "ok" ? list : [], alsoNoJournal: state === "ok" && kind !== "journal" ? list.filter((d) => journalMissing.has(d)).length : 0, duplicates: state === "ok" ? duplicates : [] });
    const bySource = (kind: GapKind, f: Fetched<Set<string>>) => f.state === "ok" ? gap(kind, "ok", traded.filter((r) => !f.value.has(r.id)).map((r) => r.trading_date)) : gap(kind, f.state, []);
    const gaps: Gap[] = [
      gap("noDashboard", "ok", noDashboard), gap("figures", "ok", figures), gap("journal", "ok", [...journalMissing].sort()),
      bySource("products", i.products), bySource("payments", i.payments),
    ];
    if (isGpf) {
      if (i.gpf.state !== "ok") gaps.push(gap("gpf", i.gpf.state, []));
      else {
        const seen = new Map<string, number>();
        for (const g of i.gpf.value) if (g && g.restaurant_id === i.restaurantId && g.location_id === loc && ISO.test(g.trading_date ?? "")) seen.set(g.trading_date, (seen.get(g.trading_date) ?? 0) + 1);
        const tradedDates = traded.map((r) => r.trading_date);
        gaps.push(gap("gpf", "ok", tradedDates.filter((d) => seen.get(d) !== 1), tradedDates.filter((d) => (seen.get(d) ?? 0) > 1)));
      }
    }
    const gapDays = new Set(gaps.flatMap((g) => g.dates)).size;
    const unchecked = gaps.filter((g) => g.state !== "ok" && traded.length > 0).map((g) => g.kind);
    const y = latest.get(`${loc}|${yesterday}`), yInRange = yesterday >= i.start && yesterday <= i.end;
    const yTrade = y ? dayTrade(y) : null;
    const yStatus: YesterdayStatus = !y ? "none" : yTrade === "no_trade" ? "no_trade" : yTrade === "unknown" ? "figures" : y.journal_coverage === "complete" ? "received" : "dashboard_only";
    const detail = gaps.filter((g) => g.kind === "products" || g.kind === "payments" || g.kind === "gpf");
    const complete = mine.find((r) => r.trading_date < i.today && r.journal_coverage === "complete" && dayTrade(r) === "traded");
    return {
      locationId: loc, storeId, isGpf,
      yesterday: {
        date: yesterday, status: yStatus,
        detailGaps: yInRange && yTrade === "traded" ? detail.filter((g) => g.dates.includes(yesterday)).map((g) => g.kind as DetailKind) : null,
        detailUnchecked: yInRange && yTrade === "traded" && detail.some((g) => g.state !== "ok"),
      },
      latestComplete: complete?.trading_date ?? null,
      days: { selected: dates.length, future: dates.filter((d) => d > i.today).length, pendingToday: dates.includes(i.today), past: past.length, traded: traded.length, tradedWithJournal: traded.length - journalMissing.size },
      noTrade, gaps, gapDays, unchecked,
      verdict: gapDays > 0 ? "gaps" : unchecked.length > 0 ? "incomplete" : past.length === 0 ? "nothing" : "none_found",
    };
  });
}
