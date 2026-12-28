import { describe, it, expect } from "bun:test";
import { buildCaptivaSync, dateRuns, dayTrade, dublinToday, expectedSourceIds, gpfLocationId, latestSyncSources, type Fetched, type SyncDayRef, type SyncInput, type SyncSourceRow } from "../src/lib/captivaSync";

// Invented fixtures only: three locations of one restaurant plus another tenant. No real records.
const R = "rest-1", A = "loc-a", B = "loc-b", G = "loc-gpf", TODAY = "2030-03-10";
const src = (id: string, loc: string, date: string, o: Partial<SyncSourceRow> = {}): SyncSourceRow => ({
  id, restaurant_id: R, location_id: loc, store_id: loc === G ? "02136" : loc === A ? "00001" : "00002", trading_date: date,
  official_gross: 100, official_orders: 5, journal_coverage: "complete", observed_at: "2030-03-11T06:00:00Z", ...o });
const ok = <T,>(value: T): Fetched<T> => ({ state: "ok", value });
const ids = (...list: string[]) => ok(new Set(list));
const run = (o: Partial<SyncInput> & { sources: SyncSourceRow[] }) => buildCaptivaSync({
  restaurantId: R, locationIds: [A], start: "2030-03-05", end: "2030-03-09", today: TODAY, products: ids(), payments: ids(), gpf: ok<SyncDayRef[]>([]), ...o });
const gapOf = (r: ReturnType<typeof buildCaptivaSync>[number], kind: string) => r.gaps.find((g) => g.kind === kind)!;

describe("scope and duplicates", () => {
  it("keeps only the latest snapshot per location and date (observed_at desc, then id desc) and drops other scopes", () => {
    const rows = [
      src("s1", A, "2030-03-05", { observed_at: "2030-03-06T01:00:00Z", journal_coverage: "dashboard_only" }),
      src("s2", A, "2030-03-05", { observed_at: "2030-03-06T09:00:00Z" }),
      src("s2", A, "2030-03-05", { observed_at: "2030-03-06T09:00:00Z" }),
      src("s0", A, "2030-03-05", { observed_at: "2030-03-06T09:00:00Z", official_orders: 0, official_gross: 0 }),
      src("x1", "loc-other", "2030-03-05"), { ...src("x2", A, "2030-03-05", { observed_at: "2030-03-09T00:00:00Z" }), restaurant_id: "rest-2" },
      src("bad", A, "not-a-date"),
    ];
    const m = latestSyncSources(rows, R, [A]);
    expect([...m.keys()]).toEqual([`${A}|2030-03-05`]); expect(m.get(`${A}|2030-03-05`)!.id).toBe("s2");
    expect(expectedSourceIds(rows, R, [A], "2030-03-05", "2030-03-09", TODAY)).toEqual(["s2"]);
  });
  it("uses the newest snapshot even when it has less coverage than an older one", () => {
    const [r] = run({ start: "2030-03-05", end: "2030-03-05", products: ids("old"), payments: ids("old"), sources: [
      src("old", A, "2030-03-05", { observed_at: "2030-03-06T01:00:00Z" }), src("new", A, "2030-03-05", { observed_at: "2030-03-07T01:00:00Z", journal_coverage: "dashboard_only" })] });
    expect(gapOf(r, "journal").dates).toEqual(["2030-03-05"]);
    expect(gapOf(r, "products").dates).toEqual(["2030-03-05"]); expect(gapOf(r, "payments").dates).toEqual(["2030-03-05"]);
    expect(gapOf(r, "products").alsoNoJournal).toBe(1);
  });
  it("reports each location on its own and never lends one location's data to another", () => {
    const rows = [src("a1", A, "2030-03-09"), src("b1", B, "2030-03-08", { journal_coverage: "dashboard_only" })];
    const [a, b] = run({ locationIds: [A, B], start: "2030-03-08", end: "2030-03-09", sources: rows, products: ids("a1"), payments: ids("a1") });
    expect(gapOf(a, "noDashboard").dates).toEqual(["2030-03-08"]); expect(gapOf(a, "journal").dates).toEqual([]);
    expect(gapOf(b, "noDashboard").dates).toEqual(["2030-03-09"]); expect(gapOf(b, "journal").dates).toEqual(["2030-03-08"]);
    expect([a.yesterday.status, b.yesterday.status]).toEqual(["received", "none"]);
    expect([a.latestComplete, b.latestComplete]).toEqual(["2030-03-09", null]);
    expect(run({ locationIds: [A], start: "2030-03-08", end: "2030-03-09", sources: rows }).length).toBe(1);
  });
});

describe("coverage", () => {
  const rows = [
    src("d5", A, "2030-03-05"),
    src("d6", A, "2030-03-06", { official_orders: 0, official_gross: 0, journal_coverage: "dashboard_only" }),
    src("d7", A, "2030-03-07", { journal_coverage: "dashboard_only" }),
    // 2030-03-08: nothing received
    src("d9", A, "2030-03-09"),
    src("d10", A, "2030-03-10", { official_orders: 1, official_gross: 9, journal_coverage: "dashboard_only" }),
  ];
  it("separates no trade, no dashboard, journal, product and payment gaps, and never calls a zero day closed or a gap", () => {
    const [r] = run({ sources: rows, products: ids("d5"), payments: ids("d5", "d9") });
    expect(r.noTrade).toEqual(["2030-03-06"]);
    expect(gapOf(r, "noDashboard").dates).toEqual(["2030-03-08"]);
    expect(gapOf(r, "journal").dates).toEqual(["2030-03-07"]);
    expect(gapOf(r, "products").dates).toEqual(["2030-03-07", "2030-03-09"]); expect(gapOf(r, "products").alsoNoJournal).toBe(1);
    expect(gapOf(r, "payments").dates).toEqual(["2030-03-07"]);
    expect(r.gaps.some((g) => g.dates.includes("2030-03-06"))).toBe(false);
    expect(r.days).toEqual({ selected: 5, future: 0, pendingToday: false, past: 5, traded: 3, tradedWithJournal: 2 });
    expect([r.gapDays, r.verdict]).toEqual([3, "gaps"]);
    expect(r.yesterday).toEqual({ date: "2030-03-09", status: "received", detailGaps: ["products"], detailUnchecked: false });
    expect(r.gaps.some((g) => g.kind === "gpf")).toBe(false);
  });
  it("leaves today pending and future days unchecked, and does not report them as missing or clear", () => {
    const [r] = run({ sources: rows, start: "2030-03-09", end: "2030-03-12", products: ids("d9"), payments: ids("d9") });
    expect(r.days).toMatchObject({ selected: 4, future: 2, pendingToday: true, past: 1, traded: 1 });
    expect(r.gaps.flatMap((g) => g.dates)).toEqual([]); expect(r.verdict).toBe("none_found");
    const [f] = run({ sources: rows, start: "2030-03-10", end: "2030-03-12" });
    expect(f.verdict).toBe("nothing"); expect(f.gaps.flatMap((g) => g.dates)).toEqual([]);
    expect(f.yesterday.detailGaps).toBeNull(); expect(f.latestComplete).toBe("2030-03-09");
  });
  it("treats missing figures as unknown, not as no trade, and reads numeric text", () => {
    expect(dayTrade({ official_orders: null, official_gross: null })).toBe("unknown");
    expect(dayTrade({ official_orders: null, official_gross: 0 })).toBe("unknown");
    expect(dayTrade({ official_orders: 0, official_gross: "0.00" })).toBe("no_trade");
    expect(dayTrade({ official_orders: 0, official_gross: "12.50" })).toBe("traded");
    const [r] = run({ start: "2030-03-09", end: "2030-03-09", sources: [src("u", A, "2030-03-09", { official_orders: null, official_gross: null })] });
    expect(gapOf(r, "figures").dates).toEqual(["2030-03-09"]); expect(r.noTrade).toEqual([]); expect(r.yesterday.status).toBe("figures");
  });
  it("gives yesterday its own status and finds the latest complete day outside the selected dates", () => {
    const recent = [src("p1", A, "2030-03-01"), src("y", A, "2030-03-09", { journal_coverage: "dashboard_only" }), src("t", A, TODAY)];
    const [r] = run({ start: "2030-02-01", end: "2030-02-02", sources: recent });
    expect(r.yesterday).toEqual({ date: "2030-03-09", status: "dashboard_only", detailGaps: null, detailUnchecked: false });
    expect(r.latestComplete).toBe("2030-03-01");
    expect(gapOf(r, "noDashboard").dates).toEqual(["2030-02-01", "2030-02-02"]);
    const [z] = run({ sources: [src("z", A, "2030-03-09", { official_orders: 0, official_gross: 0 })] });
    expect(z.yesterday.status).toBe("no_trade"); expect(z.latestComplete).toBeNull();
  });
});

describe("errors and unknown reads", () => {
  const rows = [src("d8", A, "2030-03-08"), src("d9", A, "2030-03-09")];
  it("never reports a location as free of gaps while a check is pending, unavailable, denied or failed", () => {
    for (const state of ["pending", "unavailable", "denied", "error"] as const) {
      const [r] = run({ start: "2030-03-08", end: "2030-03-09", sources: rows, products: { state }, payments: ids("d8", "d9") });
      expect(r.verdict).toBe("incomplete"); expect(r.unchecked).toEqual(["products"]);
      expect(gapOf(r, "products")).toMatchObject({ state, dates: [] }); expect(r.yesterday.detailUnchecked).toBe(true);
    }
    const [p] = run({ start: "2030-03-08", end: "2030-03-09", sources: rows, products: ids("d8", "d9"), payments: { state: "error" } });
    expect([p.verdict, p.unchecked]).toEqual(["incomplete", ["payments"]]);
    const [full] = run({ start: "2030-03-08", end: "2030-03-09", sources: rows, products: ids("d8", "d9"), payments: ids("d8", "d9") });
    expect([full.verdict, full.gapDays, full.unchecked]).toEqual(["none_found", 0, []]);
  });
  it("still reports known gaps when another check failed", () => {
    const [r] = run({ start: "2030-03-07", end: "2030-03-09", sources: rows, products: { state: "error" }, payments: ids("d8", "d9") });
    expect(r.verdict).toBe("gaps"); expect(r.unchecked).toEqual(["products"]);
  });
});

describe("Gourmet Pizza Factory order breakdown", () => {
  const rows = [src("g7", G, "2030-03-07"), src("g8", G, "2030-03-08"), src("g9", G, "2030-03-09", { journal_coverage: "dashboard_only" }), src("a9", A, "2030-03-09")];
  const day = (loc: string, date: string, restaurant_id = R): SyncDayRef => ({ restaurant_id, location_id: loc, trading_date: date });
  it("checks the breakdown only for store 02136, by location and date, and rejects duplicates and other scopes", () => {
    expect(gpfLocationId(rows, R, [A, G])).toBe(G); expect(gpfLocationId(rows, R, [A])).toBeNull();
    const all = ids("g7", "g8", "g9", "a9");
    const [a, g] = run({ locationIds: [A, G], start: "2030-03-07", end: "2030-03-09", sources: rows, products: all, payments: all,
      gpf: ok([day(G, "2030-03-07"), day(G, "2030-03-08"), day(G, "2030-03-08"), day(A, "2030-03-09"), day(G, "2030-03-09", "rest-2")]) });
    expect(a.isGpf).toBe(false); expect(a.gaps.some((x) => x.kind === "gpf")).toBe(false);
    expect(g.isGpf).toBe(true); expect(g.storeId).toBe("02136");
    expect(gapOf(g, "gpf")).toMatchObject({ state: "ok", dates: ["2030-03-08", "2030-03-09"], duplicates: ["2030-03-08"], alsoNoJournal: 1 });
    expect(g.yesterday.detailGaps).toEqual(["gpf"]);
    expect(g.yesterday.status).toBe("dashboard_only");
  });
  it("marks the breakdown as not checked when the view is unavailable", () => {
    const [g] = run({ locationIds: [G], start: "2030-03-07", end: "2030-03-08", sources: rows, products: ids("g7", "g8"), payments: ids("g7", "g8"), gpf: { state: "unavailable" } });
    expect([g.verdict, g.unchecked]).toEqual(["incomplete", ["gpf"]]);
  });
});

describe("dates", () => {
  it("groups consecutive dates into exact runs across month ends and removes repeats", () => {
    expect(dateRuns(["2030-03-02", "2030-02-28", "2030-03-01", "2030-03-05", "2030-03-05"])).toEqual([
      { from: "2030-02-28", to: "2030-03-02", days: 3 }, { from: "2030-03-05", to: "2030-03-05", days: 1 }]);
  });
  it("takes today from the Dublin calendar", () => {
    expect(dublinToday(new Date("2030-06-30T23:30:00Z"))).toBe("2030-07-01");
    expect(dublinToday(new Date("2030-01-15T23:30:00Z"))).toBe("2030-01-15");
  });
});
