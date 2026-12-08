import { describe, expect, test } from "bun:test";
import { parseCashsheetText, validateForLocation, countState, coverageByDay } from "../src/lib/captivaCashsheet";

const header = (p: number) => `Cashpoint Report   Page ${p}
Store: 02137 Maximilians Blanchardstown
Date: 28/11/2026  Currency: EUR
Cashpoint: 01  Shift: 001
Opened: 13:37:00  Closed:
NOT CERTIFIED`;
const SAMPLE = `${header(1)}
Summary - All Payments
Cash Declared (Adjusted) €0.00
Non-Cash Declarations €0.00
Total Declarations €0.00
Total Payments €7,623.75
Difference €7,623.75
Status SHORT €7,623.75
Payment Analysis
Payment System Declared Variance % Variance
Visa Card €5,196.05 €0.00 €-5,196.05 --%
Cash €2,177.70 €0.00 €-2,177.70 --%
${header(2)}
Payment Analysis
Payment System Declared Variance % Variance
Cash €2,177.70 €0.00 €-2,177.70 --%
Voucher €250.00 €0.00 €-250.00 --%`;

describe("Captiva cash sheet parser", () => {
  test("real sample across two pages with repeated headers", () => {
    const r = parseCashsheetText(SAMPLE);
    expect(r.errors).toEqual([]);
    expect(r.shifts.length).toBe(1);
    const s = r.shifts[0];
    expect([s.store_id, s.trading_date, s.cashpoint, s.shift]).toEqual(["02137", "2026-11-28", "01", "001"]);
    expect(s.certified).toBe(false);
    expect(s.opened_time).toBe("13:37:00");
    expect(s.closed_time).toBeNull();
    expect([s.total_declared, s.total_payments, s.difference, s.status, s.status_amount]).toEqual([0, 7623.75, 7623.75, "SHORT", 7623.75]);
    expect(s.tenders).toEqual([
      { tender: "Visa Card", payments: 5196.05, declared: 0, variance: -5196.05 },
      { tender: "Cash", payments: 2177.70, declared: 0, variance: -2177.70 },
      { tender: "Voucher", payments: 250, declared: 0, variance: -250 },
    ]);
    expect(countState(s)).toBe("requires_count");
  });
  test("missing payment analysis row → rejected, not guessed", () => {
    const r = parseCashsheetText(SAMPLE.replace(/Voucher.*$/m, ""));
    expect(r.shifts.length).toBe(0);
    expect(r.errors[0]).toContain("payment analysis adds to");
  });
  test("missing total payments → rejected", () => {
    const r = parseCashsheetText(SAMPLE.replace(/Total Payments.*$/m, ""));
    expect(r.shifts.length).toBe(0);
    expect(r.errors[0]).toContain("total payments");
  });
  test("non-cashsheet text rejected", () => {
    expect(parseCashsheetText("hello world").errors.length).toBe(1);
  });
  test("date range file yields separate shifts; other tender types kept", () => {
    const day2 = SAMPLE.replace(/28\/11\/2026/g, "29/11/2026").replace(/Voucher €250.00 €0.00 €-250.00/, "Mastercard €250.00 €0.00 €-250.00");
    const r = parseCashsheetText(SAMPLE + "\n" + day2);
    expect(r.shifts.map(s => s.trading_date)).toEqual(["2026-11-28", "2026-11-29"]);
    expect(r.shifts[1].tenders.map(t => t.tender)).toContain("Mastercard");
  });
  test("wrong store for selected location is refused", () => {
    const r = parseCashsheetText(SAMPLE);
    expect(validateForLocation(r, "01584")[0]).toContain("02137");
    expect(validateForLocation(r, "02137")).toEqual([]);
  });
  test("certified counted states", () => {
    expect(countState({ certified: true, total_declared: 100, difference: 0 })).toBe("counted_balanced");
    expect(countState({ certified: true, total_declared: 90, difference: 10 })).toBe("counted_variance");
  });
  test("coverage: payments compared to official gross, missing days stay null", () => {
    const c = coverageByDay(["2026-11-28", "2026-11-29"], ["L"], [{ location_id: "L", trading_date: "2026-11-28", total_payments: 7623.75 }], [{ location_id: "L", trading_date: "2026-11-28", official_gross: 7623.75 }]);
    expect(c[0]).toMatchObject({ shifts: 1, payments: 7623.75, paymentsVsGross: 0 });
    expect(c[1]).toMatchObject({ shifts: 0, payments: null, paymentsVsGross: null });
  });
});
