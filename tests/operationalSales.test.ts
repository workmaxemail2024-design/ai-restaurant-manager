import { describe, expect, test } from "bun:test";
import {
  buildOperationalDays, dateRanges, eachDate, filterOperational, groupOperational, missingReport, summarizeOperational,
  type CaptivaDayRow, type OperationalInput, type PostedRevenueDay,
} from "@/lib/operationalSales";
import { coverageText, postedRevenueIncomplete } from "@/lib/operationalSalesText";
import { canonicalRevenueDays } from "@/lib/revenueTruth";
import { readAllProductPages } from "@/lib/productsSold";
import { monthsBounds, pnlMonths } from "@/lib/pnlMonths";

const R = "rest-1";
const cap = (loc: string, date: string, gross: number | string | null, orders: number | null, r = R): CaptivaDayRow =>
  ({ restaurant_id: r, location_id: loc, trading_date: date, official_gross: gross, official_orders: orders, reconciliation_state: "unverified" });
const post = (loc: string | null, date: string, gross: number, source: PostedRevenueDay["source"] = "pos_summary"): PostedRevenueDay => ({ locationId: loc, date, gross, source });
const build = (over: Partial<OperationalInput>) => buildOperationalDays({
  restaurantId: R, locationIds: ["a"], start: "2026-06-07", end: "2026-06-07", today: "2026-07-01", captiva: [], posted: [], ...over,
});
const one = (over: Partial<OperationalInput>) => build(over)[0];

describe("operational daily sales — one row per location and day", () => {
  test("7 June: 3851 and 26 orders in both Captiva and posted counts once", () => {
    const days = build({ captiva: [cap("a", "2026-06-07", 3851, 26)], posted: [post("a", "2026-06-07", 3851)], postedOrders: [{ locationId: "a", reportDate: "2026-06-07", orderCount: 26 }] });
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ gross: 3851, orders: 26, status: "matched", grossSource: "captiva", grossDiff: 0, provisional: false });
    const s = summarizeOperational(days);
    expect(s).toMatchObject({ gross: 3851, orders: 26, matchedDays: 1, conflictDays: 0, postedGross: 3851, unpostedDays: 0, complete: true });
    expect(s.aov).toBe(148.12);
  });

  test("Captiva only is provisional and never reaches the posted total", () => {
    const s = summarizeOperational(build({ captiva: [cap("a", "2026-06-07", "1200.50", 10)] }));
    expect(s).toMatchObject({ gross: 1200.5, provisionalDays: 1, provisionalGross: 1200.5, postedGross: null, postedDays: 0, unpostedDays: 1 });
    expect(s.captivaStates).toEqual({ unverified: 1 });
    expect(postedRevenueIncomplete(s)).toBe(true);
    expect(coverageText(s)).toContain("1 provisional Captiva");
    expect(coverageText(s).toLowerCase()).not.toContain("approved");
  });

  test("a genuine Captiva zero is a known 0, not missing", () => {
    const d = one({ captiva: [cap("a", "2026-06-07", 0, 0)] });
    expect(d).toMatchObject({ gross: 0, orders: 0, status: "captiva_only" });
    const s = summarizeOperational([d]);
    expect(s).toMatchObject({ gross: 0, grossDays: 1, missingDays: 0, aov: null });
  });

  test("no figure anywhere is unknown, never 0", () => {
    const d = one({});
    expect(d).toMatchObject({ gross: null, orders: null, status: "missing" });
    const s = summarizeOperational([d]);
    expect(s).toMatchObject({ gross: null, orders: null, missingDays: 1, expectedDays: 1, complete: false });
  });

  test("conflict: Captiva is used once, both sides and the difference are kept", () => {
    const days = build({ captiva: [cap("a", "2026-06-07", 1000, 20)], posted: [post("a", "2026-06-07", 940.5)], postedOrders: [{ locationId: "a", reportDate: "2026-06-07", orderCount: 19 }] });
    expect(days[0]).toMatchObject({ gross: 1000, captivaGross: 1000, postedGross: 940.5, grossDiff: 59.5, ordersDiff: 1, status: "conflict", conflictOn: ["gross", "orders"] });
    const s = summarizeOperational(days);
    expect(s).toMatchObject({ gross: 1000, postedGross: 940.5, conflictDays: 1, conflictGrossDiff: 59.5, complete: false });
    expect(s.gross).not.toBe(1940.5);
    expect(filterOperational(days, "conflict")).toHaveLength(1);
  });

  test("same gross but different order counts is still a difference to review", () => {
    const d = one({ captiva: [cap("a", "2026-06-07", 500, 12)], posted: [post("a", "2026-06-07", 500)], manualOrders: [{ location_id: "a", entry_date: "2026-06-07", manual_orders: 10 }] });
    expect(d).toMatchObject({ status: "conflict", conflictOn: ["orders"], grossDiff: 0, ordersDiff: 2, orders: 12 });
  });

  test("fallback order: POS summary, then deduplicated sales lines, then that location's manual entry — each once", () => {
    const posted = canonicalRevenueDays(
      [{ locationId: "a", reportDate: "2026-06-01", grossSales: 100, netSales: null, vat: null }],
      [
        { location_id: "a", sale_date: "2026-06-01", source: "captiva_xls", total_price: 999 }, // summary wins for this day
        { location_id: "a", sale_date: "2026-06-02", source: "captiva_xls", total_price: 40 },
        { location_id: "a", sale_date: "2026-06-02", source: "captiva_xls", total_price: 60 },
        { location_id: "a", sale_date: "2026-06-02", source: "captiva_api", total_price: 100 }, // second POS path for the same day: not added
      ],
      [
        { entry_date: "2026-06-02", location_id: "a", manual_revenue: 5000 }, // POS wins
        { entry_date: "2026-06-03", location_id: "a", manual_revenue: 250 },
      ],
    );
    const days = build({ start: "2026-06-01", end: "2026-06-03", posted });
    const by = Object.fromEntries(days.map((d) => [d.date, d]));
    expect(by["2026-06-01"]).toMatchObject({ gross: 100, grossSource: "pos_summary", status: "posted_only" });
    expect(by["2026-06-02"]).toMatchObject({ gross: 100, grossSource: "sales" });
    expect(by["2026-06-03"]).toMatchObject({ gross: 250, grossSource: "manual" });
    expect(summarizeOperational(days)).toMatchObject({ gross: 450, postedGross: 450, postedOnlyDays: 3, manualDays: 1, unpostedDays: 0 });
  });

  test("partial Captiva row: gross missing falls back to posted; its orders are kept, missing orders stay unknown", () => {
    const withOrders = one({ captiva: [cap("a", "2026-06-07", null, 14)], posted: [post("a", "2026-06-07", 700)] });
    expect(withOrders).toMatchObject({ gross: 700, grossSource: "pos_summary", orders: 14, ordersSource: "captiva", status: "posted_only" });
    const noOrders = one({ captiva: [cap("a", "2026-06-07", 800, null)] });
    expect(noOrders).toMatchObject({ gross: 800, orders: null, ordersSource: null });
  });

  test("orders are not a full count and AOV only uses days with both figures", () => {
    const days = build({ start: "2026-06-01", end: "2026-06-03", captiva: [cap("a", "2026-06-01", 300, 10), cap("a", "2026-06-02", 500, null), cap("a", "2026-06-03", 100, 10)] });
    const s = summarizeOperational(days);
    expect(s).toMatchObject({ gross: 900, orders: 20, orderDays: 2, grossDays: 3, aov: 20, aovDays: 2, aovPartial: true });
    expect(s.aov).not.toBe(45); // 900 / 20 would spread the day without an order count
  });

  test("re-import: a repeated or newer row for the same day replaces, never adds", () => {
    const days = build({ captiva: [cap("a", "2026-06-07", 900, 9), cap("a", "2026-06-07", 950, 10), cap("a", "2026-06-07", 950, 10)] });
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ gross: 950, orders: 10 });
  });

  test("all locations: each location-day once, other restaurants and unknown locations ignored", () => {
    const days = build({
      locationIds: ["a", "b"], start: "2026-06-06", end: "2026-06-07",
      captiva: [cap("a", "2026-06-06", 100, 1), cap("a", "2026-06-07", 200, 2), cap("b", "2026-06-07", 50, 5), cap("z", "2026-06-07", 9999, 1), cap("a", "2026-06-07", 7777, 1, "other-restaurant")],
      posted: [post("b", "2026-06-06", 30), post("z", "2026-06-06", 5000)],
    });
    expect(days).toHaveLength(4);
    const s = summarizeOperational(days);
    expect(s).toMatchObject({ gross: 380, orders: 8, provisionalDays: 3, postedOnlyDays: 1, expectedDays: 4, missingDays: 0 });
    const byLoc = Object.fromEntries(groupOperational(days, "location").map((g) => [g.key, g.summary.gross]));
    expect(byLoc).toEqual({ a: 300, b: 80 });
  });

  test("a manual entry saved without a location counts once and only when no location has a figure that day", () => {
    const alone = build({ locationIds: ["a", "b"], posted: [post(null, "2026-06-07", 600, "manual")] });
    expect(summarizeOperational(alone)).toMatchObject({ gross: 600, grossDays: 1, missingDays: 0, manualDays: 1 });
    const withLoc = build({ locationIds: ["a", "b"], captiva: [cap("a", "2026-06-07", 400, 4)], posted: [post(null, "2026-06-07", 600, "manual")] });
    expect(summarizeOperational(withLoc)).toMatchObject({ gross: 400, missingDays: 1 });
    expect(withLoc.some((d) => d.locationId == null)).toBe(false);
  });

  test("today without figures is 'not in yet', future days are not expected", () => {
    const days = build({ start: "2026-06-29", end: "2026-07-05", today: "2026-07-01", captiva: [cap("a", "2026-06-30", 10, 1)] });
    expect(days.map((d) => `${d.date}:${d.status}`).sort()).toEqual(["2026-06-29:missing", "2026-06-30:captiva_only", "2026-07-01:pending"]);
    expect(summarizeOperational(days)).toMatchObject({ expectedDays: 2, missingDays: 1, pendingDays: 1 });
  });

  test("missing report separates no-figure days from days not posted, as date ranges per location", () => {
    const days = build({
      locationIds: ["a", "b"], start: "2026-06-01", end: "2026-06-05",
      captiva: [cap("a", "2026-06-01", 10, 1), cap("a", "2026-06-02", 10, 1), cap("a", "2026-06-05", 10, 1), ...eachDate("2026-06-01", "2026-06-05").map((d) => cap("b", d, 5, 1))],
      posted: [post("a", "2026-06-01", 10), ...eachDate("2026-06-01", "2026-06-05").map((d) => post("b", d, 5))],
    });
    const m = missingReport(days);
    expect(m.operational).toEqual([{ locationId: "a", ranges: [["2026-06-03", "2026-06-04"]], days: 2 }]);
    expect(m.posted).toEqual([{ locationId: "a", ranges: [["2026-06-02", "2026-06-02"], ["2026-06-05", "2026-06-05"]], days: 2 }]);
    expect(m).toMatchObject({ operationalDays: 2, postedDays: 2 });
  });

  test("monthly grouping sums to the period and keeps month coverage separate", () => {
    const days = build({ start: "2026-05-30", end: "2026-06-02", captiva: [cap("a", "2026-05-30", 100, 4), cap("a", "2026-05-31", 0, 0), cap("a", "2026-06-02", 300, 6)], posted: [post("a", "2026-06-02", 300)] });
    const months = Object.fromEntries(groupOperational(days, "month").map((g) => [g.key, g.summary]));
    expect(months["2026-05"]).toMatchObject({ gross: 100, grossDays: 2, missingDays: 0, unpostedDays: 2 });
    expect(months["2026-06"]).toMatchObject({ gross: 300, missingDays: 1, matchedDays: 1, unpostedDays: 0 });
    expect(months["2026-05"].gross! + months["2026-06"].gross!).toBe(summarizeOperational(days).gross!);
    expect(postedRevenueIncomplete(months["2026-06"])).toBe(false);
  });

  test("pagination: 1,036 rows read in stable pages give 1,036 days, and an overlapping page adds nothing", async () => {
    const dates = eachDate("2026-01-01", "2026-12-11"); // 345 days
    const rows = ["a", "b", "c"].flatMap((loc) => dates.map((d) => cap(loc, d, 10, 1))).concat(cap("a", "2026-12-12", 10, 1))
      .sort((x, y) => x.trading_date!.localeCompare(y.trading_date!) || x.location_id!.localeCompare(y.location_id!));
    expect(rows).toHaveLength(1036);
    const calls: number[] = [];
    const read = await readAllProductPages<CaptivaDayRow>(async (offset, size) => { calls.push(offset); return { data: rows.slice(offset, offset + size), error: null }; });
    expect(calls).toEqual([0, 1000]);
    const input = { locationIds: ["a", "b", "c"], start: "2026-01-01", end: "2026-12-12", today: "2026-12-21" };
    const s = summarizeOperational(build({ ...input, captiva: read }));
    expect(s).toMatchObject({ grossDays: 1036, gross: 10360, orders: 1036, missingDays: 2 });
    const overlapped = summarizeOperational(build({ ...input, captiva: [...read, ...rows.slice(990, 1010)] }));
    expect(overlapped.gross).toBe(10360);
    await expect(readAllProductPages(async () => ({ data: null, error: { message: "denied" } }))).rejects.toThrow("denied");
  });

  test("date helpers", () => {
    expect(dateRanges(["2026-02-28", "2026-03-01", "2026-03-03", "2026-03-01"])).toEqual([["2026-02-28", "2026-03-01"], ["2026-03-03", "2026-03-03"]]);
    expect(eachDate("2026-06-02", "2026-06-01")).toEqual([]);
    expect(pnlMonths("ytd", new Date(2026, 10, 20))).toHaveLength(11);
    expect(pnlMonths(6, new Date(2026, 10, 20))).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    expect(monthsBounds(["2026-01", "2026-02"])).toEqual({ start: "2026-01-01", end: "2026-02-28" });
  });
});
