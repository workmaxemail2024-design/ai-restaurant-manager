/**
 * Removed items & staff comparison (Reports → Removed Items): pure helpers over Captiva journal exception events.
 * Counts are per recording till login and location, exactly as recorded. Money is kept separate per event type
 * and is never combined into one "loss" figure; a refund's original sale amount is never an amount refunded,
 * and removals carry no value unless the journal recorded one.
 */
import { kindOf, type TillEventKind } from "./tillActivity";

export interface StaffEvent {
  id: string; location_id: string; trading_date: string; source_event_key: string; event_code: string;
  source_time_text: string | null; source_date_text?: string | null; source_operator: string | null;
  original_amount: number | null; removed_item_count: number | null;
  journal_filename?: string | null; review_status?: string | null; resolution?: string | null;
}
export const EVENT_KIND_LABEL: Record<TillEventKind, string> = {
  VOID: "Void", REFUND: "Refund", REMITEMS: "Removed items", SERCHG: "Service charge deleted", OTHER: "Other event",
};
export const UNAVAILABLE = "Unavailable";
export const NO_LOGIN = "Login not recorded";

/** Authorised locations and inclusive date window, one row per event id and per location+source event, oldest first. */
export function cleanTillEvents<T extends StaffEvent>(events: T[], locationIds: string[], start?: string | null, end?: string | null): T[] {
  const allowed = new Set(locationIds), ids = new Set<string>(), keys = new Set<string>();
  return events.filter((e) => {
    if (!allowed.has(e.location_id)) return false;
    if (start && e.trading_date < start) return false;
    if (end && e.trading_date > end) return false;
    const k = `${e.location_id}|${e.source_event_key}`;
    if (ids.has(e.id) || keys.has(k)) return false;
    ids.add(e.id); keys.add(k); return true;
  }).sort((a, b) => a.trading_date.localeCompare(b.trading_date) || (a.source_time_text ?? "").localeCompare(b.source_time_text ?? "") || a.id.localeCompare(b.id));
}

const loginOf = (e: Pick<StaffEvent, "source_operator">) => (e.source_operator ?? "").trim();
/** One comparison row per location + recorded login text. Logins are never merged across locations or spellings. */
export const staffKey = (e: Pick<StaffEvent, "location_id" | "source_operator">) => `${e.location_id}|${loginOf(e)}`;

export interface StaffRow {
  key: string; location_id: string; login: string | null;
  removals: number; units: number; unitsUnknown: number;
  voids: number; voidValue: number | null; voidUnknown: number;
  refunds: number; refundOriginal: number | null; refundUnknown: number;
  serviceCharges: number; other: number; total: number; firstDate: string; lastDate: string;
}
const r2 = (n: number) => Math.round(n * 100) / 100;

export function summariseStaff(events: StaffEvent[]): StaffRow[] {
  const rows = new Map<string, StaffRow>();
  for (const e of events) {
    const key = staffKey(e);
    let r = rows.get(key);
    if (!r) rows.set(key, r = { key, location_id: e.location_id, login: loginOf(e) || null, removals: 0, units: 0, unitsUnknown: 0, voids: 0, voidValue: null, voidUnknown: 0,
      refunds: 0, refundOriginal: null, refundUnknown: 0, serviceCharges: 0, other: 0, total: 0, firstDate: e.trading_date, lastDate: e.trading_date });
    r.total++;
    if (e.trading_date < r.firstDate) r.firstDate = e.trading_date;
    if (e.trading_date > r.lastDate) r.lastDate = e.trading_date;
    const kind = kindOf(e.event_code), amount = e.original_amount == null ? null : Number(e.original_amount);
    if (kind === "REMITEMS") { r.removals++; if (e.removed_item_count == null) r.unitsUnknown++; else r.units += Number(e.removed_item_count); }
    else if (kind === "VOID") { r.voids++; if (amount == null) r.voidUnknown++; else r.voidValue = r2((r.voidValue ?? 0) + amount); }
    else if (kind === "REFUND") { r.refunds++; if (amount == null) r.refundUnknown++; else r.refundOriginal = r2((r.refundOriginal ?? 0) + amount); }
    else if (kind === "SERCHG") r.serviceCharges++;
    else r.other++;
  }
  return [...rows.values()];
}

export type StaffMetricId = "removals" | "units" | "voids" | "voidValue" | "refunds" | "refundOriginal" | "serviceCharges" | "other" | "total";
export const STAFF_METRICS: { id: StaffMetricId; label: string; short: string }[] = [
  { id: "removals", label: "Removal events", short: "Removals" },
  { id: "units", label: "Units removed", short: "Units" },
  { id: "voids", label: "Voids", short: "Voids" },
  { id: "voidValue", label: "Void value recorded (not a loss)", short: "Void value" },
  { id: "refunds", label: "Refunds", short: "Refunds" },
  { id: "refundOriginal", label: "Original sale amount on refunds (not amount refunded)", short: "Refund orig. sale" },
  { id: "serviceCharges", label: "Service charges deleted", short: "Serv. chg" },
  { id: "other", label: "Other event types", short: "Other" },
  { id: "total", label: "All recorded events", short: "All" },
];
const eur = (n: number) => `€${n.toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Known total with its coverage; never shows €0 for a value the journal did not record. */
export function knownMoney(count: number, known: number | null, unknown: number): string {
  if (count === 0) return "—";
  if (known == null) return UNAVAILABLE;
  return unknown ? `${eur(known)} (${count - unknown} of ${count} known)` : eur(known);
}
export function metricText(r: StaffRow, id: StaffMetricId): string {
  if (id === "voidValue") return knownMoney(r.voids, r.voidValue, r.voidUnknown);
  if (id === "refundOriginal") return knownMoney(r.refunds, r.refundOriginal, r.refundUnknown);
  if (id === "units") return r.removals === 0 ? "0" : r.unitsUnknown === r.removals ? UNAVAILABLE : r.unitsUnknown ? `${r.units} (${r.removals - r.unitsUnknown} of ${r.removals} known)` : String(r.units);
  return String(r[id]);
}
export type StaffSort = StaffMetricId | "login" | "location";
export function sortStaff(rows: StaffRow[], by: StaffSort, dir: "asc" | "desc", locName: (id: string) => string): StaffRow[] {
  const s = dir === "asc" ? 1 : -1;
  const text = (r: StaffRow) => by === "location" ? locName(r.location_id) : r.login ?? "";
  return [...rows].sort((a, b) => {
    if (by === "login" || by === "location") {
      if (by === "login" && !a.login !== !b.login) return a.login ? -1 : 1; // missing logins always last
      return s * text(a).localeCompare(text(b)) || a.key.localeCompare(b.key);
    }
    const x = a[by], y = b[by];
    if ((x == null) !== (y == null)) return x == null ? 1 : -1; // unavailable always last
    return s * (Number(x ?? 0) - Number(y ?? 0)) || (a.login ?? "\uffff").localeCompare(b.login ?? "\uffff") || a.key.localeCompare(b.key);
  });
}
export function filterStaff(rows: StaffRow[], search: string, locName: (id: string) => string): StaffRow[] {
  const q = search.trim().toLowerCase();
  return q ? rows.filter((r) => `${r.login ?? NO_LOGIN} ${locName(r.location_id)}`.toLowerCase().includes(q)) : rows;
}

export function removalTotals(events: StaffEvent[]) {
  const ev = events.filter((e) => kindOf(e.event_code) === "REMITEMS");
  const withUnits = ev.filter((e) => e.removed_item_count != null), withValue = ev.filter((e) => e.original_amount != null);
  return {
    events: ev.length, units: withUnits.reduce((a, e) => a + Number(e.removed_item_count), 0), unitsUnknown: ev.length - withUnits.length,
    logins: new Set(ev.filter((e) => loginOf(e)).map(staffKey)).size, missingLogin: ev.filter((e) => !loginOf(e)).length,
    value: withValue.length ? r2(withValue.reduce((a, e) => a + Number(e.original_amount), 0)) : null, valueKnown: withValue.length,
  };
}

export function isoDays(start: string, end: string): string[] {
  const out: string[] = []; const d = new Date(`${start}T12:00:00Z`), e = new Date(`${end}T12:00:00Z`);
  while (d <= e) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
}
export interface MissingDay { date: string; location_id: string; state: "dashboard_only" | "no_source" }
/** Journal coverage per location-day up to today. A day without a complete journal read is missing, never a zero. */
export function periodCoverage(start: string, end: string, locationIds: string[], coverage: Map<string, string | null>, today: string) {
  const missing: MissingDay[] = []; let expected = 0, complete = 0;
  for (const date of isoDays(start, end < today ? end : today)) for (const l of locationIds) {
    expected++;
    const c = coverage.get(`${l}|${date}`);
    if (c === "complete") complete++; else missing.push({ date, location_id: l, state: c === undefined ? "no_source" : "dashboard_only" });
  }
  return { expected, complete, missing };
}
export function coverageNote(c: { expected: number; complete: number } | null): string {
  if (!c) return "Journal coverage not checked.";
  if (c.expected === 0) return "No past days in this period.";
  return c.complete === c.expected ? `Full till journal read for all ${c.expected} location-days.`
    : `Full till journal read for ${c.complete} of ${c.expected} location-days — events on the other days may be missing, so totals are partial and zero is not confirmed.`;
}

export function reviewText(e: Pick<StaffEvent, "review_status" | "resolution">): string | null {
  if (!e.review_status) return null;
  if (e.review_status === "resolved") return `Resolved${e.resolution ? ` · ${e.resolution.replace(/_/g, " ")}` : ""}`;
  return e.review_status === "reviewing" ? "Under review" : e.review_status.replace(/_/g, " ");
}

type Cell = string | number | null | undefined;
const csvCell = (v: Cell) => {
  let s = v == null ? "" : String(v);
  if (typeof v !== "number" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows: Cell[][]) => "\uFEFF" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n");

export function staffCsv(rows: StaffRow[], locName: (id: string) => string, note: string): string {
  return toCsv([
    ["Till login (as recorded)", "Location", "Removal events", "Units removed", "Removal events without unit count", "Voids", "Void value recorded (not a loss)", "Voids without amount",
      "Refunds", "Original sale amount on refunds (not amount refunded)", "Refunds without amount", "Service charges deleted", "Other events", "All recorded events", "First date", "Last date"],
    ...rows.map((r) => [r.login ?? NO_LOGIN, locName(r.location_id), r.removals, r.units, r.unitsUnknown, r.voids, r.voidValue, r.voidUnknown, r.refunds, r.refundOriginal, r.refundUnknown,
      r.serviceCharges, r.other, r.total, r.firstDate, r.lastDate]),
    ["Note", note],
  ]);
}
export function eventsCsv(events: StaffEvent[], locName: (id: string) => string, note: string): string {
  return toCsv([
    ["Trading date", "Time", "Location", "Till login (as recorded)", "Event type", "Units removed", "Void value recorded (not a loss)", "Original sale amount (refunds; not amount refunded)", "Review", "Source file"],
    ...events.map((e) => { const k = kindOf(e.event_code); return [e.trading_date, e.source_time_text ?? "", locName(e.location_id), loginOf(e) || NO_LOGIN, EVENT_KIND_LABEL[k],
      k === "REMITEMS" ? e.removed_item_count : null, k === "VOID" ? e.original_amount : null, k === "REFUND" ? e.original_amount : null, reviewText(e) ?? "", e.journal_filename ?? ""]; }),
    ["Note", note],
  ]);
}
