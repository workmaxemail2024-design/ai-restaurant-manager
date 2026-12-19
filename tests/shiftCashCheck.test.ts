import { describe, it, expect } from "bun:test";
import { EMPTY_CASH_CHECK, parseAmount, shiftCashCheck } from "../src/lib/shiftCashCheck";

const full = { ...EMPTY_CASH_CHECK, openingFloat: "200", cashReceipts: "1,250.50", payIns: "20", drawerRefunds: "30.50", payouts: "45", safeDrops: "500", closingCount: "890" };

describe("shift cash check", () => {
  it("reads amounts; blank is unknown and bad text is invalid", () => {
    expect(parseAmount("")).toEqual({ cents: null, invalid: false });
    expect(parseAmount("€1,250.50")).toEqual({ cents: 125050, invalid: false });
    expect(parseAmount("0")).toEqual({ cents: 0, invalid: false });
    expect(parseAmount("-5").invalid).toBe(true); expect(parseAmount("12.345").invalid).toBe(true);
  });
  it("expected drawer = float + receipts + pay-ins − payouts − drawer refunds − drops; short/over = counted − expected", () => {
    const r = shiftCashCheck(full);
    expect(r.expectedDrawer).toBe(20000 + 125050 + 2000 - 4500 - 3050 - 50000); // 895.00
    expect(r.variance).toBe(-500); expect(r.varianceLabel).toBe("Short"); expect(r.drawerGaps).toEqual([]);
    expect(shiftCashCheck({ ...full, closingCount: "900" }).varianceLabel).toBe("Over");
    expect(shiftCashCheck({ ...full, closingCount: "895.00" }).varianceLabel).toBe("Balanced");
  });
  it("a blank input leaves the result unknown and is listed as a gap, never treated as zero", () => {
    const r = shiftCashCheck({ ...full, payouts: "" });
    expect(r.expectedDrawer).toBeNull(); expect(r.variance).toBeNull(); expect(r.varianceLabel).toBeNull();
    expect(r.drawerGaps).toEqual(["Documented payouts"]);
    expect(shiftCashCheck(EMPTY_CASH_CHECK).drawerGaps.length).toBe(7);
    expect(shiftCashCheck({ ...full, payouts: "0" }).expectedDrawer).toBe(94000);
  });
  it("expected bag = closing count − float kept + drops in the same bag; bank compared only when entered and matched", () => {
    const bag = { ...full, retainedFloat: "200", dropsInBag: "500" };
    expect(shiftCashCheck(bag).expectedBag).toBe(89000 - 20000 + 50000);
    expect(shiftCashCheck(bag).bankDifference).toBeNull();
    expect(shiftCashCheck({ ...bag, bankCredit: "1190" }).bankDifference).toBeNull(); // entered, not matched
    expect(shiftCashCheck({ ...bag, bankCredit: "1190", bankMatched: true }).bankDifference).toBe(0);
    expect(shiftCashCheck({ ...bag, bankCredit: "1180", bankMatched: true }).bankDifference).toBe(-1000);
    const gap = shiftCashCheck({ ...full, retainedFloat: "200", bankCredit: "1190", bankMatched: true });
    expect(gap.expectedBag).toBeNull(); expect(gap.bagGaps).toEqual(["Safe drops included in the same bag"]); expect(gap.bankDifference).toBeNull();
    expect(shiftCashCheck({ ...bag, dropsInBag: "600" }).warnings.length).toBe(1); // more in the bag than was dropped
  });
});
