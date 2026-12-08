import { describe, it, expect } from "bun:test";
import { parseCashsheetText, validateForLocation } from "../src/lib/captivaCashsheet";

// Line order as PDF.js extracts the real 2-page Captiva Cashpoint Report (header repeated per page,
// adjusted cash declaration labelled "** Cash:", status "SHORT: €x", tenders only on page 2).
const head = (n: number) => `Cashpoint:   01\nCashpoint Report\n Shift:   001\n Date:   28 Nov 2026\n Currency:   EUR (Ex rate: 1.0000)\n Page ${n} of 2\nMaximilians Blanchardstown (02137)\n`;
const text = head(1) + ` SHORT: €7,623.75
 Shift Opened:   13:37:00  ** Cash:   €0.00
 Shift Closed:  Non-Cash Declarations:   €0.00
 NOT CERTIFIED  Total Declarations:   €0.00
 Total Payments:   €7,623.75
 Business Manager Ref:  Difference:   €7,623.75
 Personel Cycle Ref:  Status:   SHORT: €7,623.75
 Cheques:   €0.00  Cash Sales:   €2,177.70
 Cash Short   €2,177.70
 Lodgements.  CASH DRAWER - Cash movements
 Pay Ins:   €0.00
 Pay-outs (Drawings):   €0.00
 Cash drops:   €0.00
 Cash Movements.  Cash in Till (closing):   €0.00
 Payouts/Drawings: (0)   €0.00
 Payins: (0)   €0.00
 Cashdrops: (0)   €0.00
 Floats.
 Opening Float:   €0.00
 ** Cash Declared adjusted for opening float, cash movements etc.
` + head(2) + ` Payment Analysis:
 Payment   System   Declared   Variance   % Variance
 Visa Card   €5,196.05   €0.00   €-5,196.05   --%
 Cash   €2,177.70   €0.00   €-2,177.70   --%
 Voucher   €250.00   €0.00   €-250.00   --%
 Cash Declarations breakdown:
 Cash   Bank   Float   Change Box
 €1   €0.00   €0.00   €0.00   €0.00
 Totals   €0.00   €0.00   €0.00   €0.00
`;

describe("real Captiva PDF layout", () => {
  it("merges both pages into one shift with all tenders, status and totals", () => {
    const r = parseCashsheetText(text);
    expect(r.errors).toEqual([]);
    expect(r.shifts).toHaveLength(1);
    const s = r.shifts[0];
    expect(s).toMatchObject({ store_id: "02137", store_name: "Maximilians Blanchardstown", trading_date: "2026-11-28", cashpoint: "01", shift: "001",
      opened_time: "13:37:00", closed_time: null, certified: false, cash_declared: 0, noncash_declared: 0, total_declared: 0,
      total_payments: 7623.75, difference: 7623.75, status: "SHORT", status_amount: 7623.75,
      payouts_count: 0, payouts_amount: 0, payins_count: 0, payins_amount: 0, cashdrops_count: 0, cashdrops_amount: 0 });
    expect(s.tenders).toEqual([
      { tender: "Visa Card", payments: 5196.05, declared: 0, variance: -5196.05 },
      { tender: "Cash", payments: 2177.7, declared: 0, variance: -2177.7 },
      { tender: "Voucher", payments: 250, declared: 0, variance: -250 },
    ]);
    expect(validateForLocation(r, "02137")).toEqual([]);
    expect(validateForLocation(r, "01584").length).toBeGreaterThan(0);
  });
});
