import { eachDate, type OperationalDay } from "@/lib/operationalSales";

export const SERVICES = ["dine_in", "takeaway", "collection", "delivery", "unknown"] as const;
export const PROVIDERS = ["just_eat", "website", "other_online", "unknown"] as const;
export type Service = typeof SERVICES[number];
export type Provider = typeof PROVIDERS[number];
export const SERVICE_NAMES: Record<Service, string> = { dine_in: "Dine-in", takeaway: "Takeaway", collection: "Collection", delivery: "Delivery", unknown: "Unclassified" };
export const PROVIDER_NAMES: Record<Provider, string> = { just_eat: "Just Eat", website: "Website", other_online: "Other online", unknown: "Unknown source" };
export interface BreakdownRow {
  restaurant_id: string; location_id: string; trading_date: string;
  official_orders: number | null; official_gross: number | string | null; breakdown: unknown;
}
export interface BreakdownCell { service: Service; provider: Provider; orders: number; cents: number }
export interface ServiceTotal { service: Service; orders: number; cents: number; providers: BreakdownCell[] }
export function isGpfLocation(selected: string | null, locations: Array<{ id: string; name: string }>): boolean {
  return !!selected && locations.some(l => l.id === selected && l.name.trim().toLowerCase() === "gourmet pizza factory");
}
const whole = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const euroCents = (v: unknown): number | null => {
  if (v == null || (typeof v !== "number" && typeof v !== "string")) return null;
  if (typeof v === "string" && !/^\d+(\.\d{1,2})?$/.test(v)) return null;
  const n = Number(v), c = Math.round(n * 100);
  return Number.isFinite(n) && n >= 0 && Number.isSafeInteger(c) && Math.abs(n * 100 - c) < 0.00001 ? c : null;
};
function cellsFor(row: BreakdownRow): BreakdownCell[] | null {
  if (!Array.isArray(row.breakdown)) return null;
  const seen = new Set<string>(), cells: BreakdownCell[] = [];
  for (const value of row.breakdown) {
    if (!value || typeof value !== "object") return null;
    const c = value as BreakdownCell;
    if (!SERVICES.includes(c.service) || !PROVIDERS.includes(c.provider) || !whole(c.orders) || !whole(c.cents)) return null;
    const key = `${c.service}|${c.provider}`;
    if (seen.has(key)) return null;
    seen.add(key); cells.push({ service: c.service, provider: c.provider, orders: c.orders, cents: c.cents });
  }
  return cells;
}

/** Only reconciled days enter this separate classification; nothing feeds sales totals. */
export function buildGpfBreakdown(rows: BreakdownRow[], days: OperationalDay[], restaurantId: string, locationId: string, start: string, end: string) {
  const dates = eachDate(start, end), selected = new Set(dates);
  const scoped = rows.filter(r => r.restaurant_id === restaurantId && r.location_id === locationId && selected.has(r.trading_date));
  const byDate = new Map<string, BreakdownRow[]>();
  for (const r of scoped) byDate.set(r.trading_date, [...(byDate.get(r.trading_date) ?? []), r]);
  const operational = new Map(days.filter(d => d.locationId === locationId).map(d => [d.date, d]));
  const accepted = new Set<string>(), issues: Array<{ date: string; reason: string }> = [];
  const totals: ServiceTotal[] = SERVICES.map(service => ({ service, orders: 0, cents: 0, providers: [] }));
  for (const date of dates) {
    const candidates = byDate.get(date);
    if (!candidates) continue;
    if (candidates.length !== 1) { issues.push({ date, reason: "Duplicate daily rows — excluded" }); continue; }
    const r = candidates[0], d = operational.get(date), cells = cellsFor(r);
    const gross = euroCents(r.official_gross), captiva = euroCents(d?.captivaGross);
    if (!cells || !whole(r.official_orders) || gross == null) { issues.push({ date, reason: "Invalid breakdown values — excluded" }); continue; }
    if (!d?.hasCaptivaRow || captiva == null || !whole(d.captivaOrders)) { issues.push({ date, reason: "Captiva daily gross or orders unavailable — not verified" }); continue; }
    const orders = cells.reduce((s, c) => s + c.orders, 0), cents = cells.reduce((s, c) => s + c.cents, 0);
    if (!whole(orders) || !whole(cents) || orders !== r.official_orders || cents !== gross || orders !== d.captivaOrders || cents !== captiva) {
      issues.push({ date, reason: "Orders or gross do not match the operational Captiva figure — excluded" }); continue;
    }
    accepted.add(date);
    for (const c of cells) {
      const t = totals.find(t => t.service === c.service)!;
      t.orders += c.orders; t.cents += c.cents;
      const p = t.providers.find(p => p.provider === c.provider);
      if (p) { p.orders += c.orders; p.cents += c.cents; } else t.providers.push({ ...c });
    }
  }
  let uncoveredOrders: number | null = null, uncoveredCents: number | null = null, unknownOrdersDays = 0, unknownGrossDays = 0;
  const missingDates = dates.filter(date => !byDate.has(date));
  for (const date of dates.filter(date => !accepted.has(date))) {
    const d = operational.get(date), c = euroCents(d?.gross);
    if (d?.orders != null && whole(d.orders)) uncoveredOrders = (uncoveredOrders ?? 0) + d.orders; else unknownOrdersDays++;
    if (c != null) uncoveredCents = (uncoveredCents ?? 0) + c; else unknownGrossDays++;
  }
  return { totals, covered: accepted.size, selected: dates.length, missingDates, issues, uncoveredOrders, uncoveredCents, unknownOrdersDays, unknownGrossDays,
    orders: accepted.size ? totals.reduce((s, t) => s + t.orders, 0) : null,
    cents: accepted.size ? totals.reduce((s, t) => s + t.cents, 0) : null };
}

/** Offset pages, including the final short page. Reject duplicate days later, never sum them. */
export async function readBreakdownPages(fetchPage: (offset: number, size: number) => Promise<{ data: BreakdownRow[] | null; error: { code?: string } | null }>, size = 500) {
  const rows: BreakdownRow[] = [];
  for (let offset = 0; ; offset += size) {
    const result = await fetchPage(offset, size);
    if (result.error) {
      if (["42P01", "PGRST205", "PGRST200"].includes(result.error.code ?? "")) return { rows: [], state: "awaiting" as const };
      throw result.error;
    }
    rows.push(...(result.data ?? []));
    if ((result.data?.length ?? 0) < size) return { rows, state: "ready" as const };
  }
}