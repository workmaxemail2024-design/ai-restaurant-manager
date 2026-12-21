import { describe, expect, test } from "bun:test";
import { buildOperationalDays } from "@/lib/operationalSales";
import { buildGpfBreakdown, isGpfLocation, readBreakdownPages, type BreakdownRow } from "@/components/sales/gpfBreakdownModel";

const start = "2026-10-01", end = "2026-10-03";
const cells = [{ service: "dine_in", provider: "unknown", orders: 2, cents: 2000 }, { service: "delivery", provider: "just_eat", orders: 1, cents: 1500 }, { service: "unknown", provider: "other_online", orders: 1, cents: 500 }];
const row = (over: Partial<BreakdownRow> = {}): BreakdownRow => ({ restaurant_id: "r", location_id: "gpf", trading_date: start, official_orders: 4, official_gross: "40.00", breakdown: cells, ...over });
const days = () => buildOperationalDays({ restaurantId: "r", locationIds: ["gpf"], start, end, today: "2026-11-01",
  captiva: [{ ...row(), reconciliation_state: "unverified" }, { ...row({ trading_date: "2026-10-02", official_gross: 60, official_orders: 6 }), reconciliation_state: "unverified" }], posted: [] });
const build = (rows: BreakdownRow[], operational = days()) => buildGpfBreakdown(rows, operational, "r", "gpf", start, end);

describe("GPF-only, read-only order classification", () => {
  test("only the selected actual Gourmet Pizza Factory name enables it; never Rudy's or all locations", () => {
    const locations = [{ id: "gpf", name: "Gourmet Pizza Factory" }, { id: "27028339-442d-474f-b3ae-5341702a0d11", name: "Rudys Bl" }];
    expect(isGpfLocation("gpf", locations)).toBe(true);
    expect(isGpfLocation(null, locations)).toBe(false);
    expect(isGpfLocation(locations[1].id, locations)).toBe(false);
    expect(isGpfLocation("foreign", locations)).toBe(false);
  });
  test("mutually exclusive sources count once; unknown included; operational totals remain unchanged", () => {
    const operational = days(), before = JSON.stringify(operational), result = build([row()], operational);
    expect(result).toMatchObject({ covered: 1, selected: 3, orders: 4, cents: 4000, uncoveredOrders: 6, uncoveredCents: 6000, unknownGrossDays: 1, unknownOrdersDays: 1 });
    expect(result.totals.map(t => [t.service, t.orders, t.cents])).toEqual([["dine_in", 2, 2000], ["takeaway", 0, 0], ["collection", 0, 0], ["delivery", 1, 1500], ["unknown", 1, 500]]);
    expect(result.totals.find(t => t.service === "delivery")!.providers.map(p => p.provider)).toEqual(["just_eat"]);
    expect(JSON.stringify(operational)).toBe(before);
  });
  test("takeaway, collection and unknown stay separate with provider detail and one reconciled total", () => {
    const breakdown = [
      { service: "takeaway", provider: "unknown", orders: 2, cents: 1800 },
      { service: "takeaway", provider: "other_online", orders: 1, cents: 700 },
      { service: "collection", provider: "website", orders: 1, cents: 1000 },
      { service: "unknown", provider: "unknown", orders: 1, cents: 500 },
    ];
    const operational = days().map(d => d.date === start ? { ...d, orders: 5, captivaOrders: 5 } : d);
    const result = build([row({ official_orders: 5, breakdown })], operational);
    expect(result).toMatchObject({ covered: 1, orders: 5, cents: 4000 });
    expect(result.totals.map(t => [t.service, t.orders, t.cents])).toEqual([["dine_in", 0, 0], ["takeaway", 3, 2500], ["collection", 1, 1000], ["delivery", 0, 0], ["unknown", 1, 500]]);
    expect(result.totals.find(t => t.service === "takeaway")!.providers).toEqual(breakdown.slice(0, 2));
    expect(build([row({ official_orders: 5, breakdown })]).covered).toBe(0);
    expect(build([row({ official_orders: 5, breakdown }), row({ official_orders: 5, breakdown })], operational).covered).toBe(0);
  });
  test("real zero is covered; absent day stays unknown", () => {
    const zero = row({ official_orders: 0, official_gross: 0, breakdown: [] });
    const operational = days().map(d => d.date === start ? { ...d, gross: 0, orders: 0, captivaGross: 0, captivaOrders: 0 } : d);
    expect(build([zero], operational)).toMatchObject({ covered: 1, cents: 0, orders: 0 });
    expect(build([])).toMatchObject({ covered: 0, cents: null, orders: null });
  });
  test("duplicate days and duplicate provider buckets are excluded, not merged", () => {
    expect(build([row(), row()])).toMatchObject({ covered: 0, cents: null, issues: [{ date: start, reason: "Duplicate daily rows — excluded" }] });
    expect(build([row({ breakdown: [...cells, cells[0]] })]).covered).toBe(0);
  });
  test("sums must match both view header and latest operational Captiva cents and counts", () => {
    expect(build([row({ official_gross: 41 })]).covered).toBe(0);
    expect(build([row({ official_orders: 5 })]).covered).toBe(0);
    const changed = days().map(d => d.date === start ? { ...d, captivaGross: 41, gross: 41 } : d);
    expect(build([row()], changed).covered).toBe(0);
    const changedOrders = days().map(d => d.date === start ? { ...d, captivaOrders: 5 } : d);
    expect(build([row()], changedOrders).covered).toBe(0);
  });
  test("posted/manual fallback cannot verify Captiva detail", () => {
    const fallback = days().map(d => ({ ...d, hasCaptivaRow: false, captivaGross: null, captivaOrders: null }));
    expect(build([row()], fallback).covered).toBe(0);
  });
  test("tenant, location and both date endpoints are enforced", () => {
    const last = row({ trading_date: end });
    const operational = days().map(d => d.date === end ? { ...d, captivaGross: 40, captivaOrders: 4, hasCaptivaRow: true } : d);
    const result = build([row(), last, row({ restaurant_id: "other" }), row({ location_id: "rudys" }), row({ trading_date: "2026-09-30" }), row({ trading_date: "2026-10-04" })], operational);
    expect(result).toMatchObject({ covered: 2, cents: 8000, orders: 8 });
    expect(result.missingDates).toEqual(["2026-10-02"]);
  });
  test("invalid services, inferred providers, negative, fractional and unknown amounts fail safely", () => {
    for (const cell of [{ ...cells[0], service: "telephone" }, { ...cells[0], provider: "telephone" }, { ...cells[0], cents: -1 }, { ...cells[0], orders: 1.5 }, { ...cells[0], cents: null }]) {
      expect(build([row({ breakdown: [cell] })]).covered).toBe(0);
    }
    expect(build([row({ official_gross: null })]).covered).toBe(0);
    expect(build([row({ breakdown: {} })]).covered).toBe(0);
  });
  test("missing order count cannot be replaced by partial receipts", () => {
    const unknown = days().map(d => ({ ...d, captivaOrders: null }));
    expect(build([row()], unknown).covered).toBe(0);
  });
  test("all pages including exact-page boundaries are read", async () => {
    const calls: number[] = [], rows = Array.from({ length: 1001 }, () => row());
    const result = await readBreakdownPages(async (offset, size) => { calls.push(offset); return { data: rows.slice(offset, offset + size), error: null }; });
    expect(calls).toEqual([0, 500, 1000]); expect(result.rows).toHaveLength(1001);
    expect(build(result.rows).covered).toBe(0);
    const exactCalls: number[] = [];
    await readBreakdownPages(async (offset, size) => { exactCalls.push(offset); return { data: rows.slice(0, 1000).slice(offset, offset + size), error: null }; });
    expect(exactCalls).toEqual([0, 500, 1000]);
  });
  test("view missing awaits deployment, failed later page never returns partial totals", async () => {
    expect(await readBreakdownPages(async () => ({ data: null, error: { code: "PGRST205" } }))).toEqual({ rows: [], state: "awaiting" });
    await expect(readBreakdownPages(async offset => offset ? { data: null, error: { code: "42501" } } : { data: [row()], error: null }, 1)).rejects.toMatchObject({ code: "42501" });
  });
});