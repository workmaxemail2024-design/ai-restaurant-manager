import { describe, expect, test } from "bun:test";
import { summariseTillActivity, movementTotals, type TillEvent } from "../src/lib/tillActivity";
import { parseCashsheetText } from "../src/lib/captivaCashsheet";

const ev = (o: Partial<TillEvent>): TillEvent => ({ id: Math.random().toString(), location_id: "A", trading_date: "2026-11-28", event_code: "VOID",
  source_event_key: Math.random().toString(), source_operator: "x", source_time_text: "12:00", original_amount: null, removed_item_count: null, ...o });

describe("till activity", () => {
  test("refund value is original amount; voids sum known values and count unknowns; removals sum items", () => {
    const [a] = summariseTillActivity(["2026-11-28"], ["A"], [
      ev({ event_code: "REFUND", original_amount: 193.49 }), ev({ event_code: "VOID", original_amount: 10 }), ev({ event_code: "VOID" }),
      ev({ event_code: "REMITEMS", removed_item_count: 2 }), ev({ event_code: "REMITEMS", removed_item_count: 6 }),
    ], [{ location_id: "A", trading_date: "2026-11-28", journal_coverage: "complete" }]);
    const k = Object.fromEntries(a.kinds.map(x => [x.kind, x]));
    expect(k.REFUND.knownValue).toBe(193.49);
    expect([k.VOID.count, k.VOID.knownValue, k.VOID.unknownValue]).toEqual([2, 10, 1]);
    expect([k.REMITEMS.count, k.REMITEMS.items, k.REMITEMS.knownValue]).toEqual([2, 8, null]);
    expect(a.complete).toBe(true);
  });
  test("other locations, out-of-range dates and duplicate keys are excluded", () => {
    const dup = ev({ source_event_key: "k1", original_amount: 5 });
    const [a] = summariseTillActivity(["2026-11-28"], ["A"], [dup, { ...dup, id: "2" }, ev({ location_id: "B", original_amount: 99 }), ev({ trading_date: "2026-11-29", original_amount: 99 })], []);
    expect(a.kinds.find(x => x.kind === "VOID")!.count).toBe(1);
    expect(a.kinds.find(x => x.kind === "VOID")!.knownValue).toBe(5);
  });
  test("dashboard-only and missing days make coverage incomplete", () => {
    const [a] = summariseTillActivity(["2026-11-27", "2026-11-28", "2026-11-29"], ["A"], [],
      [{ location_id: "A", trading_date: "2026-11-27", journal_coverage: "complete" }, { location_id: "A", trading_date: "2026-11-28", journal_coverage: "dashboard_only" }]);
    expect([a.journalDays, a.dashboardOnlyDays, a.noSourceDays, a.complete]).toEqual([1, 1, 1, false]);
  });
  test("movement totals distinguish zero, unknown and partial", () => {
    expect(movementTotals([], "payouts")).toEqual({ count: null, amount: null, unknownShifts: 0 });
    expect(movementTotals([{ payouts_count: 0, payouts_amount: 0 }], "payouts")).toEqual({ count: 0, amount: 0, unknownShifts: 0 });
    expect(movementTotals([{ payouts_count: null }], "payouts")).toEqual({ count: null, amount: null, unknownShifts: 1 });
    expect(movementTotals([{ payouts_count: 1, payouts_amount: 20 }, { payouts_count: null }], "payouts")).toEqual({ count: 1, amount: 20, unknownShifts: 1 });
  });
  test("parser reads cash movement summary lines; absent lines stay unknown", () => {
    const base = `Cashpoint Report\nMaximilians Blanchardstown (02137)\nDate: 28/11/2026 Cashpoint: 01 Shift: 001\nNOT CERTIFIED\n** Cash: €0.00\nNon-Cash Declarations €0.00\nTotal Declarations €0.00\nTotal Payments €10.00\nDifference €10.00\nSHORT: €10.00\nPayment Analysis\nCash €10.00 €0.00 €-10.00 --%\n`;
    const withMov = base + "Pay Ins:   €0.00\nPayouts/Drawings: (2)   €35.50\nPayins: (0)   €0.00\nCashdrops: (1)   €200.00\n";
    const s = parseCashsheetText(withMov).shifts[0];
    expect([s.payouts_count, s.payouts_amount, s.payins_count, s.payins_amount, s.cashdrops_count, s.cashdrops_amount]).toEqual([2, 35.5, 0, 0, 1, 200]);
    const u = parseCashsheetText(base).shifts[0];
    expect([u.payouts_count, u.payins_amount, u.cashdrops_count]).toEqual([null, null, null]);
  });
});
