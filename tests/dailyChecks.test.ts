import { describe, it, expect } from "bun:test";
import {
  buildDailyChecks, buildLateChanges, cashCountCheck, dailyCheckPath, dayGap, filterChecks, filterLate, isLateChange, lateDaysToLoad, lodgementCheck, needsAttention,
  parseSourceDate, snapshotHistory, summariseChecks, type JournalChange, type SnapshotRow,
} from "../src/lib/dailyChecks";
import { buildOwnerDays, buildRefundQueue, latestSources, type OwnerDay, type PaymentDayRow, type SourceRow } from "../src/lib/ownerControls";
import { buildOperationalDays } from "../src/lib/operationalSales";
import type { SheetVersion } from "../src/lib/ownerCashSheet";

// Invented fixtures shaped like the owner's example (an order paid by voucher + card, voided 11 days later; a separate card row marked refund). No real records.
const L = "loc-a", L2 = "loc-b", R = "rest-1", D = "2030-03-14", LATE = "2030-03-25", TODAY = "2030-04-30";
const pay = (status: string, method: string, amount: string | null, at: string | null) => ({ status, method, amount, at, operator: "Login P" });
const order029 = { order_key: "k029", order_number: "029", opener: "Login S", events: [
  { event_key: "ev-open", code: "ORDER", at: `${D}T20:10:51`, operator: "Login S" },
  { event_key: "ev-recall", code: "RECALL", at: `${LATE}T16:39:42`, operator: "Login M" },
  { event_key: "ev-void", code: "VOID", at: `${LATE}T16:39:48`, operator: "Login M" }],
  payments: [pay("standard", "voucher", "150.00", `${D}T20:12:33`), pay("standard", "card", "179.95", `${D}T20:13:53`)] };
const order026 = { order_key: "k026", order_number: "026", opener: "Login A", events: [{ event_key: "ev-refund", code: "REFUND", at: `${D}T20:00:39`, operator: "Login J" }],
  payments: [pay("refund", "card", "81.00", `${D}T19:59:48`)] };
const src = (id: string, loc: string, date: string, coverage = "complete", observed = "2030-04-01T10:00:00Z", gross: number | null = null, orders: number | null = null): SnapshotRow =>
  ({ id, location_id: loc, trading_date: date, journal_coverage: coverage, observed_at: observed, official_gross: gross, official_orders: orders });
const ownerDays = (dates: string[], locs: string[], sources: SourceRow[], details: PaymentDayRow[]): OwnerDay[] =>
  buildOwnerDays(dates, locs, latestSources(sources), new Map(details.map((d) => [d.source_id, d])), TODAY);
const detail = (source_id: string, loc: string, date: string, orders: unknown[]): PaymentDayRow => ({ source_id, location_id: loc, trading_date: date, orders });
const jr = (key: string, code: string, trading: string, dateText: string, time: string | null, amount: number | null, loc = L): JournalChange =>
  ({ location_id: loc, trading_date: trading, source_event_key: key, event_code: code, source_date_text: dateText, source_time_text: time, source_operator: "Login M", original_amount: amount });
const sheet = (loc: string, date: string, revision: number, s: Record<string, unknown>): SheetVersion => ({ restaurant_id: R, location_id: loc, trading_date: date, revision, created_at: "2030-04-02T09:00:00Z", created_by: null, sheet: s });
const shortSheet = { openingFloat: "100.00", cashReceipts: "500.00", payIns: "0.00", payouts: "0.00", drawerRefunds: "0.00", safeDrops: "0.00", closingCount: "580.00" };

const dayA = ownerDays([D], [L], [src("s1", L, D)], [detail("s1", L, D, [order029, order026])]);
const journal = [jr("ev-void", "VOID", D, "25 Mar 2030", "16:39:48", 329.95), jr("ev-refund", "REFUND", D, "14 Mar 2030", "20:00:39", 81)];

describe("late changes", () => {
  it("reads journal dates and treats the early hours of the next morning as the same trading night", () => {
    expect(parseSourceDate("25 Mar 2030")).toBe("2030-03-25"); expect(parseSourceDate("14/Mar/2030")).toBe("2030-03-14");
    expect(parseSourceDate("31 Feb 2030")).toBeNull(); expect(parseSourceDate("")).toBeNull(); expect(parseSourceDate(null)).toBeNull();
    expect(dayGap("2030-01-30", "2030-02-02")).toBe(3);
    expect(isLateChange(D, D, "23:50:00")).toBe(false);
    expect(isLateChange(D, "2030-03-15", "00:29:17")).toBe(false);
    expect(isLateChange(D, "2030-03-15", "10:39:11")).toBe(true);
    expect(isLateChange(D, LATE, "16:39:48")).toBe(true);
  });
  it("lists the late void once from journal + payment detail, after payment, and leaves the same-day refund out", () => {
    const { changes, undated } = buildLateChanges([...journal, journal[0]], dayA, [L]);
    expect(undated).toBe(0); expect(changes.length).toBe(1);
    const c = changes[0];
    expect([c.code, c.tradingDate, c.eventDate, c.eventTime, c.elapsedDays, c.login]).toEqual(["VOID", D, LATE, "16:39:48", 11, "Login M"]);
    expect(c.afterPayment).toBe(true); expect(c.journalAmount).toBe(329.95); expect(c.order?.order_number).toBe("029");
    expect(c.order!.payments.map((p) => [p.method, p.cents])).toEqual([["voucher", 15000], ["card", 17995]]);
  });
  it("finds a late event that is only in the payment detail, and ignores other locations", () => {
    const r = buildLateChanges([], dayA, [L]);
    expect(r.changes.map((c) => [c.id, c.inJournal, c.journalAmount])).toEqual([[`${L}|ev-void`, false, null]]);
    expect(buildLateChanges(journal, dayA, [L2]).changes).toEqual([]);
  });
  it("does not claim 'after payment' when times are shared or there is no payment detail", () => {
    const tied = { ...order029, payments: [pay("standard", "cash", "20.00", `${LATE}T16:39:48`)] };
    const days = ownerDays([D], [L], [src("s1", L, D)], [detail("s1", L, D, [tied])]);
    expect(buildLateChanges(journal, days, [L]).changes[0].afterPayment).toBeNull();
    const pending = ownerDays([D], [L], [src("s1", L, D)], []);
    const c = buildLateChanges(journal, pending, [L]).changes[0];
    expect([c.afterPayment, c.order, c.detail]).toEqual([null, null, "pending"]);
    expect(buildLateChanges([jr("x", "VOID", D, "not a date", null, 5)], [], [L])).toEqual({ changes: [], undated: 1 });
  });
  it("filters by event date or by original trading date across a month boundary", () => {
    const cross = [jr("ev-x", "REFUND", "2030-01-30", "02 Feb 2030", "11:00:00", 40)];
    const { changes } = buildLateChanges(cross, [], [L]);
    expect(filterLate(changes, "event", "2030-02-01", "2030-02-28").length).toBe(1);
    expect(filterLate(changes, "trading", "2030-02-01", "2030-02-28").length).toBe(0);
    expect(filterLate(changes, "trading", "2030-01-01", "2030-01-30").length).toBe(1);
    expect(filterLate(changes, "event", "2030-01-01", "2030-01-31").length).toBe(0);
    expect(lateDaysToLoad(cross, [L], "2030-02-01", "2030-02-28")).toEqual([{ location_id: L, date: "2030-01-30" }]);
    expect(lateDaysToLoad(cross, [L], "2030-01-01", "2030-02-28")).toEqual([]);
  });
});

describe("official figure snapshots", () => {
  it("compares only stored snapshots and reports none when one is held", () => {
    const one = snapshotHistory([src("a", L, D, "complete", "2030-03-15T01:00:00Z", 3550.61, 31), src("a", L, D, "complete", "2030-03-15T01:00:00Z", 3550.61, 31)]).get(`${L}|${D}`)!;
    expect([one.count, one.previous, one.changed]).toEqual([1, null, false]);
    const two = snapshotHistory([src("b", L, D, "complete", "2030-03-26T01:00:00Z", 3550.61, 31), src("a", L, D, "complete", "2030-03-15T01:00:00Z", 3880.56, 32)]).get(`${L}|${D}`)!;
    expect([two.current.gross, two.previous?.gross, two.grossChange, two.ordersChange, two.changed]).toEqual([3550.61, 3880.56, -329.95, -1, true]);
  });
});

describe("daily checks", () => {
  const sales = buildOperationalDays({ restaurantId: R, locationIds: [L], start: D, end: D, today: TODAY,
    captiva: [{ restaurant_id: R, location_id: L, trading_date: D, official_gross: 3550.61, official_orders: 31, reconciliation_state: "unverified" }],
    posted: [{ locationId: L, date: D, gross: 3818.75, source: "pos_summary" }] });
  const late = buildLateChanges(journal, dayA, [L]).changes;
  const base = { dates: [D], locationIds: [L], today: TODAY, ownerDays: dayA, sales, snapshots: new Map(), late, queue: buildRefundQueue(dayA) };

  it("is unknown without a count, however much the journal holds, and keeps every check apart", () => {
    const [c] = buildDailyChecks({ ...base, sheets: [] });
    expect(c.cash.state).toBe("no_sheet"); expect(c.cash.varianceCents).toBeNull(); expect(c.lodgement.state).toBe("no_sheet");
    expect(c.card).toEqual({ tillCents: 17995, rows: 1, rowsWithoutAmount: 0, available: true }); // the €81 row marked refund is not taken off
    expect(c.voucher.tillCents).toBe(15000);
    expect(c.payments!.refund.card.cents).toBe(8100); expect(c.payments!.standard.cash.count).toBe(0);
    expect(c.sales?.status).toBe("conflict"); expect(c.sales?.grossDiff).toBe(-268.14);
    expect(c.reasons).toEqual(["late_after_payment", "unmatched_refund", "reporting_difference", "missing_evidence"]);
    expect(c.lateOnOrders.length).toBe(1);
    const s = summariseChecks([c]);
    expect([s.cash.no_sheet, s.cash.short, s.shortCents, s.overCents, s.reportingDifferent, s.lateChanges, s.lateAfterPayment]).toEqual([1, 0, 0, 0, 1, 1, 1]);
    expect(Object.keys(s).some((k) => /loss|total/i.test(k))).toBe(false);
  });
  it("uses the latest saved sheet revision for short / over / balanced and the bank check", () => {
    const sheets = [sheet(L, D, 1, { closingCount: "600.00" }), sheet(L, D, 2, shortSheet)];
    const [c] = buildDailyChecks({ ...base, sheets });
    expect([c.cash.state, c.cash.varianceCents, c.cash.revision]).toEqual(["short", -2000, 2]);
    expect(c.lodgement.state).toBe("not_entered");
    expect(c.reasons).toContain("cash_short");
    expect(summariseChecks([c]).shortCents).toBe(2000);
    expect(cashCountCheck(sheet(L, D, 1, { closingCount: "600.00" })).state).toBe("incomplete");
    expect(cashCountCheck(sheet(L, D, 1, { manager: "M" })).state).toBe("no_count");
    expect(cashCountCheck(sheet(L, D, 1, { ...shortSheet, closingCount: "600.00" })).state).toBe("balanced");
    expect(cashCountCheck(sheet(L, D, 1, { ...shortSheet, closingCount: "0" })).state).toBe("short"); // a typed 0 is a count; blank is not
    expect(cashCountCheck(sheet(L, D, 1, { ...shortSheet, closingCount: "612.50" })).varianceCents).toBe(1250);
    const bag = { ...shortSheet, retainedFloat: "100.00", dropsInBag: "0.00", bankCredit: "470.00" };
    expect(lodgementCheck(sheet(L, D, 1, bag)).state).toBe("not_confirmed");
    expect([lodgementCheck(sheet(L, D, 1, { ...bag, bankMatched: true })).state, lodgementCheck(sheet(L, D, 1, { ...bag, bankMatched: true })).differenceCents]).toEqual(["difference", -1000]);
    expect(lodgementCheck(sheet(L, D, 1, { ...bag, bankCredit: "480.00", bankMatched: true })).state).toBe("matched");
    expect(lodgementCheck(sheet(L, D, 1, { bankCredit: "480.00", bankMatched: true })).state).toBe("bag_unknown");
  });
  it("shows partial days as unknown, never zero, and never short", () => {
    const days = ownerDays([D, "2030-03-15"], [L, L2], [src("s1", L, D), src("s2", L2, D, "dashboard_only"), src("s3", L, "2030-03-15")], [detail("s1", L, D, [order029])]);
    const checks = buildDailyChecks({ ...base, dates: [D, "2030-03-15", "2031-01-01"], locationIds: [L, L2], ownerDays: days, sales: null, sheets: null, late: [], queue: [] });
    expect(checks.length).toBe(4); // the future date is left out
    const get = (loc: string, d: string) => checks.find((c) => c.key === `${loc}|${d}`)!;
    expect(get(L2, D).paymentState).toBe("journal_unavailable"); expect(get(L2, D).payments).toBeNull();
    expect(get(L2, D).card).toEqual({ tillCents: null, rows: null, rowsWithoutAmount: 0, available: false });
    expect(get(L, "2030-03-15").gaps).toContain("Payment detail pending");
    expect(checks.every((c) => c.cash.state === "no_sheet" && c.gaps.includes("Saved cash sheets could not be read") && c.gaps.includes("Daily sales figures could not be read"))).toBe(true);
    expect(checks.some(needsAttention)).toBe(false);
    expect(filterChecks(checks, "no_count").length).toBe(4); expect(filterChecks(checks, "cash").length).toBe(0);
  });
  it("puts late changes first, then cash differences, then the rest; a sheet for another location is not used", () => {
    const dates = [D, "2030-03-15", "2030-03-16"];
    const checks = buildDailyChecks({ ...base, dates, sheets: [sheet(L, "2030-03-16", 1, shortSheet), sheet(L2, "2030-03-15", 1, shortSheet)] });
    expect(checks.map((c) => c.date)).toEqual([D, "2030-03-16", "2030-03-15"]);
    expect(checks[2].cash.state).toBe("no_sheet");
    expect(filterChecks(checks, "late").map((c) => c.date)).toEqual([D]);
    expect(filterChecks(checks, "attention").length).toBe(2);
    expect(dailyCheckPath(L, D)).toBe(`/reports/owner-controls?view=checks&checkLoc=${L}&checkDate=${D}`);
  });
});
