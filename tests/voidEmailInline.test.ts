import { describe, expect, test } from "bun:test";
import {
  buildVoidsSnapshot, renderReportEmail, sendReportEmails,
  type VoidEventRow, type VoidOrderDetail,
} from "../supabase/functions/_shared/reportEmail";

const meta = { restaurantName: "Restaurant Group", scopeLabel: "All locations", requestedBy: "owner@example.com", generatedAt: "4 December 2026" };
const ev = (o: Partial<VoidEventRow>): VoidEventRow => ({
  id: crypto.randomUUID(), location_id: "L1", trading_date: "2026-11-02", source_time_text: "20:15", source_operator: "Ana",
  original_amount: 10, removed_item_count: 1, source_event_key: crypto.randomUUID(), review_status: null, resolution: null, last_note: null, order: null, ...o,
});
const journal = (orderNumber: string, amount: number | null = 10): VoidOrderDetail => ({
  order_number: orderNumber, sale_date_text: "2 Nov 2026", sale_time_text: "18:00", order_operator: "Opener",
  void_operator: "Void login", void_date_text: "2 Nov 2026", void_time_text: "18:10", recorded_void_value_not_loss: amount,
  void_reason: "Customer changed mind", void_category: "Service",
  items: [{ line_index: 1, product_id: "P1", description: `Item for ${orderNumber}`, quantity: 1, unit_price: amount, line_value_not_loss: amount }],
  history: [{ event_index: 1, code: "SALE", date_text: "2 Nov 2026", time_text: "18:00", operator: "Opener", recorded_value: amount },
    { event_index: 2, code: "VOID", date_text: "2 Nov 2026", time_text: "18:10", operator: "Void login", recorded_value: amount }],
});
const names = new Map([["L1", "Rudys Bl"], ["L2", "Maximilians Bistro & Winebar"]]);

describe("inline void email acceptance", () => {
  test("large two-location email keeps all 205 cases and final item/history inline, with no attachments", async () => {
    const selected = Array.from({ length: 205 }, (_, i) => ev({
      id: `event-${i}`, location_id: i % 2 ? "L2" : "L1", trading_date: "2026-11-02",
      review_status: i % 3 ? "resolved" : null, resolution: i % 3 ? "paid_in_pos" : null,
      last_note: `Manager note ${i}`, order: journal(`ORDER-${i}`, i + 0.5),
    }));
    const prior = ev({ id: "prior-year", trading_date: "2025-01-15", original_amount: 4 });
    const snap = buildVoidsSnapshot({ events: selected, contextEvents: [...selected, prior], contextYears: [2025, 2026], today: "2026-12-04", journalDays: [], locationNames: names, periodLabel: "2nd November 2026", coverage: { completeDays: 1, expectedDays: 2 } });
    const rendered = renderReportEmail(snap, meta);
    expect(rendered.attachments).toEqual([]);
    expect(rendered.html.match(/Order \/ receipt: ORDER-/g)).toHaveLength(205);
    expect(rendered.text.match(/Order \/ receipt: ORDER-/g)).toHaveLength(205);
    expect(rendered.html).toContain("Order / receipt: ORDER-204");
    expect(rendered.html).toContain("Item for ORDER-204");
    expect(rendered.text).toContain("2 Nov 2026 18:10 · VOID · Till login: Void login");
    expect(rendered.html.indexOf("Rudys Bl")).toBeLessThan(rendered.html.indexOf("Selected detail"));
    expect(rendered.html.indexOf("Maximilians Bistro &amp; Winebar")).toBeLessThan(rendered.html.indexOf("Selected detail"));
    expect(rendered.html).not.toContain("Every recorded void");
    expect(rendered.html).not.toContain("<th");

    let payload: Record<string, unknown> | undefined;
    const fetchMock = (async (_url: string, init: RequestInit) => {
      payload = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ id: "mocked-only" }), { status: 200 });
    }) as unknown as typeof fetch;
    await sendReportEmails(fetchMock, { gatewayUrl: "https://gw.test/resend", lovableApiKey: "lk", resendApiKey: "rk", from: "Reports <r@d.test>" }, ["owner@example.com"], rendered, "retry-key");
    expect(payload).toBeDefined();
    expect(payload).not.toHaveProperty("attachments");
    expect(payload?.html).toBe(rendered.html);
    expect(payload?.text).toBe(rendered.text);
  });

  test("narrow detail stays selected while full-year/YTD context has exact month/year math and isolation", () => {
    const selected = ev({ id: "selected", location_id: "L1", trading_date: "2026-06-10", original_amount: 10, order: journal("SELECTED", 10) });
    const context = [
      selected,
      ev({ id: "selected", location_id: "L1", trading_date: "2026-06-10", original_amount: 10 }),
      ev({ id: "prior", location_id: "L1", trading_date: "2025-01-05", original_amount: 5 }),
      ev({ id: "unknown", location_id: "L1", trading_date: "2026-06-11", original_amount: null }),
      ev({ id: "may", location_id: "L1", trading_date: "2026-05-01", original_amount: 4, order: journal("OUTSIDE-SELECTION", 4) }),
      ev({ id: "other-prior", location_id: "L2", trading_date: "2025-12-20", original_amount: 7 }),
      ev({ id: "other-current", location_id: "L2", trading_date: "2026-02-02", original_amount: 3 }),
      ev({ id: "forbidden", location_id: "L3", trading_date: "2026-06-10", original_amount: 999, order: journal("SHOULD-NOT-LEAK", 999) }),
    ];
    const journalDays = Array.from({ length: 15 }, (_, i) => ({ location_id: "L1", trading_date: `2026-06-${String(i + 1).padStart(2, "0")}`, journal_coverage: "complete" }));
    const snap = buildVoidsSnapshot({ events: [selected], contextEvents: context, contextYears: [2025, 2026], journalDays, today: "2026-06-15", locationNames: names, periodLabel: "10th June 2026", coverage: { completeDays: 1, expectedDays: 2 } });
    const rudys = snap.voidReport!.locations[0]; const max = snap.voidReport!.locations[1];
    expect(rudys.selected.count).toBe(1);
    expect(rudys.years).toHaveLength(2);
    expect(rudys.years.every((y) => y.months.length === 12)).toBe(true);
    expect(rudys.years[0].total).toMatchObject({ count: 1, value: 5, unknownAmountCount: 0 });
    expect(rudys.years[1].total).toMatchObject({ count: 3, value: 14, unknownAmountCount: 1 });
    expect(rudys.years[1].months[4]).toMatchObject({ count: 1, value: 4 });
    expect(rudys.years[1].months[5]).toMatchObject({ count: 2, value: 10, unknownAmountCount: 1, coverageComplete: true });
    expect(rudys.years[1].months[6]).toMatchObject({ count: 0, future: true, coverageLabel: "Future month" });
    expect(max.years[0].total).toMatchObject({ count: 1, value: 7 });
    expect(max.years[1].total).toMatchObject({ count: 1, value: 3 });
    const rendered = renderReportEmail(snap, meta);
    expect(rendered.text).toContain("Full calendar year 2025");
    expect(rendered.text).toContain("Year to date 2026 · through 15th June 2026");
    expect(rendered.text).toContain("Year total: 3 voids · €14.00 + 1 unknown amount");
    expect(rendered.text).toContain("July: 0 voids · Future · Future month");
    expect(rendered.text).toContain("March: 0 voids · €0.00 recorded — not confirmed zero · Journal 0/31 days — incomplete");
    for (const month of ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]) expect(rendered.text).toContain(`${month}:`);
    expect(rendered.html).not.toContain("OUTSIDE-SELECTION");
    expect(rendered.html).not.toContain("SHOULD-NOT-LEAK");
    expect(rendered.text).not.toContain("SHOULD-NOT-LEAK");
    expect(renderReportEmail(snap, meta)).toEqual(rendered);
  });

  test("all-recorded-dates mode retains multiple years without duplicating selected events", () => {
    const a = ev({ id: "a", trading_date: "2024-02-01", original_amount: 2 });
    const b = ev({ id: "b", trading_date: "2026-03-01", original_amount: 3 });
    const snap = buildVoidsSnapshot({ events: [a, b, a], locationNames: new Map([["L1", "Rudys Bl"]]), periodLabel: "All recorded dates", coverage: null, today: "2026-12-04" });
    expect(snap.voidReport!.locations[0].years.map((y) => y.year)).toEqual([2024, 2026]);
    expect(snap.voidReport!.locations[0].dates.flatMap((d) => d.events)).toHaveLength(2);
    expect(snap.voidReport!.locations[0].years.map((y) => y.total.count)).toEqual([1, 1]);
  });
});
