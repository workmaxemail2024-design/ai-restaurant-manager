import { describe, it, expect } from "bun:test";
import { cleanRefunds, refundDayStatus, buildRefundsSnapshot } from "../src/lib/refundRegister";
const ev = (o: any) => ({ id: "a", location_id: "L1", trading_date: "2026-11-28", source_event_key: "k1", event_code: "REFUND", source_time_text: "16:35:06", source_operator: "Op", original_amount: 193.49, ...o });
describe("refund register", () => {
  it("keeps only authorised, in-range, deduplicated REFUND events", () => {
    const r = cleanRefunds([ev({}), ev({ id: "b" }), ev({ id: "c", source_event_key: "k2", location_id: "L2" }), ev({ id: "d", source_event_key: "k3", event_code: "VOID" }), ev({ id: "e", source_event_key: "k4", trading_date: "2026-12-01" })], ["L1"], "2026-11-01", "2026-11-30");
    expect(r.map((e) => e.id)).toEqual(["a"]);
  });
  it("distinguishes refunds, complete zero, partial, missing and future", () => {
    const base = { today: "2026-12-08", locationIds: ["L1", "L2"], count: 0 };
    expect(refundDayStatus({ ...base, date: "2026-11-28", completeLocationIds: new Set(["L1"]), count: 1 })).toBe("refunds");
    expect(refundDayStatus({ ...base, date: "2026-11-28", completeLocationIds: new Set(["L1", "L2"]) })).toBe("clear");
    expect(refundDayStatus({ ...base, date: "2026-11-28", completeLocationIds: new Set(["L1"]) })).toBe("partial");
    expect(refundDayStatus({ ...base, date: "2026-11-28", completeLocationIds: new Set() })).toBe("missing");
    expect(refundDayStatus({ ...base, date: "2026-12-09", completeLocationIds: new Set() })).toBe("future");
  });
  it("exports its own scoped refunds snapshot with inclusive endpoints and no invented review", () => {
    const s = buildRefundsSnapshot({
      events: [ev({}), ev({ id: "x", source_event_key: "k9", original_amount: null }), ev({ id: "before", source_event_key: "before", trading_date: "2026-11-27" }), ev({ id: "other", source_event_key: "other", location_id: "L2" })],
      locationNames: new Map([["L1", "Maximilians"]]), periodLabel: "28 Nov", coverage: { expectedDays: 1, completeDays: 1 }, start: "2026-11-28", end: "2026-11-28",
    });
    expect(s.reportType).toBe("refunds");
    expect(s.headline[1].value).toBe("€193.49");
    expect(s.sections[0].rows[0]).toEqual(["2026-11-28", "16:35:06", "Maximilians", "Op", "€193.49", "No review recorded"]);
    expect(s.sections[0].rows[1][4]).toBe("Unknown");
  });
});
