import { describe, expect, it } from "bun:test";
import { cleanTillEvents, summariseStaff, sortStaff, filterStaff, metricText, removalTotals, periodCoverage, coverageNote, staffCsv, eventsCsv, knownMoney, type StaffEvent } from "../src/lib/removedItems";

let n = 0;
const ev = (o: Partial<StaffEvent>): StaffEvent => ({ id: `e${++n}`, location_id: "L1", trading_date: "2026-11-28", source_event_key: `k${n}`, event_code: "REMITEMS",
  source_time_text: "12:00:00", source_operator: "Ana Floor", original_amount: null, removed_item_count: 1, ...o });
const loc = (id: string) => ({ L1: "Maximilians", L2: "Rudys Bl" }[id] ?? "Location");

describe("removed items & staff comparison", () => {
  it("dedupes by event id and by location+source key, keeps authorised locations and inclusive dates", () => {
    const a = ev({ trading_date: "2026-11-01" }), z = ev({ trading_date: "2026-11-30" });
    const r = cleanTillEvents([a, { ...a }, { ...a, id: "other-id" }, z, ev({ location_id: "L9" }), ev({ trading_date: "2026-12-01" }), ev({ trading_date: "2026-10-31" })], ["L1"], "2026-11-01", "2026-11-30");
    expect(r.map((e) => e.id)).toEqual([a.id, z.id]);
  });

  it("groups by recording login per location; missing logins stay separate and are never merged", () => {
    const rows = summariseStaff([
      ev({ removed_item_count: 3 }), ev({ removed_item_count: null }), ev({ location_id: "L2", removed_item_count: 2 }),
      ev({ source_operator: null }), ev({ source_operator: "  " }), ev({ source_operator: "ana floor" }),
      ev({ event_code: "VOID", original_amount: 10 }), ev({ event_code: "VOID", original_amount: null }),
      ev({ event_code: "REFUND", original_amount: 193.49 }), ev({ event_code: "SERCHG" }), ev({ event_code: "PAYOUT" }),
    ]);
    expect(rows.length).toBe(4);
    const ana = rows.find((r) => r.key === "L1|Ana Floor")!;
    expect(ana).toMatchObject({ removals: 2, units: 3, unitsUnknown: 1, voids: 2, voidValue: 10, voidUnknown: 1, refunds: 1, refundOriginal: 193.49, serviceCharges: 1, other: 1, total: 7 });
    expect(rows.find((r) => r.key === "L2|Ana Floor")!.units).toBe(2);
    expect(rows.find((r) => r.key === "L1|")).toMatchObject({ login: null, removals: 2 });
    expect(metricText(ana, "units")).toBe("3 (1 of 2 known)");
    expect(metricText(ana, "voidValue")).toBe("€10.00 (1 of 2 known)");
    expect(metricText(ana, "refundOriginal")).toBe("€193.49");
  });

  it("never shows €0 for an unrecorded amount and keeps money per type", () => {
    const [r] = summariseStaff([ev({ event_code: "VOID", original_amount: null }), ev({})]);
    expect(metricText(r, "voidValue")).toBe("Unavailable");
    expect(metricText(r, "refundOriginal")).toBe("—");
    expect(knownMoney(0, null, 0)).toBe("—");
    expect(Object.keys(r).some((k) => /loss|combined/i.test(k))).toBe(false);
    const t = removalTotals([ev({ removed_item_count: 4 }), ev({ event_code: "REFUND", original_amount: 50 })]);
    expect(t).toMatchObject({ events: 1, units: 4, value: null, valueKnown: 0, logins: 1 }); // refund's original bill is not a removal value
  });

  it("sorts with unavailable and missing logins last, and searches login or location", () => {
    const rows = summariseStaff([ev({ source_operator: "B", removed_item_count: 5 }), ev({ source_operator: "A", removed_item_count: 9 }), ev({ source_operator: null }),
      ev({ source_operator: "A", event_code: "VOID", original_amount: 7 }), ev({ source_operator: "C", location_id: "L2" })]);
    expect(sortStaff(rows, "units", "desc", loc).map((r) => r.login)).toEqual(["A", "B", "C", null]);
    expect(sortStaff(rows, "voidValue", "asc", loc)[0].login).toBe("A"); // only A has a known value; unavailable sorts last in both directions
    expect(sortStaff(rows, "voidValue", "desc", loc)[0].login).toBe("A");
    expect(sortStaff(rows, "login", "asc", loc).map((r) => r.login)).toEqual(["A", "B", "C", null]);
    expect(sortStaff(rows, "login", "desc", loc).at(-1)!.login).toBe(null);
    expect(filterStaff(rows, "rudys", loc).map((r) => r.login)).toEqual(["C"]);
    expect(filterStaff(rows, "not recorded", loc).map((r) => r.login)).toEqual([null]);
  });

  it("separates missing journals from zero and ignores future days", () => {
    const cov = new Map<string, string | null>([["L1|2026-11-28", "complete"], ["L1|2026-11-29", "dashboard_only"], ["L2|2026-11-28", "complete"]]);
    const c = periodCoverage("2026-11-28", "2026-12-05", ["L1", "L2"], cov, "2026-11-30");
    expect(c.expected).toBe(6); expect(c.complete).toBe(2);
    expect(c.missing).toContainEqual({ date: "2026-11-29", location_id: "L1", state: "dashboard_only" });
    expect(c.missing).toContainEqual({ date: "2026-11-30", location_id: "L2", state: "no_source" });
    expect(coverageNote(c)).toContain("zero is not confirmed");
    expect(coverageNote({ expected: 2, complete: 2 })).toContain("all 2 location-days");
  });

  it("exports the filtered rows with labelled columns and guards spreadsheet formulas", () => {
    const rows = summariseStaff([ev({ source_operator: "=cmd()", removed_item_count: 2 }), ev({ source_operator: "=cmd()", event_code: "REFUND", original_amount: 20 })]);
    const csv = staffCsv(rows, loc, "note, with comma");
    expect(csv).toContain("Original sale amount on refunds (not amount refunded)");
    expect(csv).toContain("'=cmd(),Maximilians,1,2,0,0,,0,1,20,0,0,0,2,2026-11-28,2026-11-28");
    expect(csv).toContain('Note,"note, with comma"');
    const e = eventsCsv([ev({ event_code: "REFUND", original_amount: 20, removed_item_count: null })], loc, "n").split("\r\n")[1].split(",");
    expect(e[4]).toBe("Refund"); expect(e[5]).toBe(""); expect(e[6]).toBe(""); expect(e[7]).toBe("20");
  });
});
