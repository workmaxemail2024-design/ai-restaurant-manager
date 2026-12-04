import { describe, expect, test } from "bun:test";
import {
  buildVoidsSnapshot, normaliseRecipients, parseRecipients, renderReportEmail, sendReportEmails, validateSnapshot, HTML_ROW_LIMIT,
  voidFields, type ReportSnapshot, type VoidEventRow, type VoidOrderDetail,
} from "../supabase/functions/_shared/reportEmail";
import { callReportEmail } from "../src/lib/reportEmailClient";
import { buildPeriodDailySnapshot } from "../src/lib/reportEmailSnapshots";

const meta = { restaurantName: "Rudys <b>", scopeLabel: "All locations", requestedBy: "owner@example.com", generatedAt: "4 December 2026" };
const ev = (o: Partial<VoidEventRow>): VoidEventRow => ({ id: crypto.randomUUID(), location_id: "L1", trading_date: "2026-11-02", source_time_text: "20:15", source_operator: "Ana",
  original_amount: 10, removed_item_count: 1, source_event_key: crypto.randomUUID(), review_status: null, resolution: null, last_note: null, order: null, ...o });

describe("recipients", () => {
  test("pasted list is split, validated and deduped case-insensitively", () => {
    const r = parseRecipients("A@x.com, b@y.org; a@X.com\nnot-an-email <c@z.io>", ["b@y.org"]);
    expect(r.valid).toEqual(["a@x.com", "c@z.io"]);
    expect(r.duplicates).toEqual(["b@y.org", "a@x.com"]);
    expect(r.invalid).toEqual(["not-an-email"]);
  });
  test("server caps recipients at 20 and rejects invalid", () => {
    expect(normaliseRecipients(Array.from({ length: 21 }, (_, i) => `u${i}@x.com`)).ok).toBe(false);
    expect(normaliseRecipients(["ok@x.com", "bad@"]).ok).toBe(false);
    expect(normaliseRecipients(["Ok@x.com", "ok@x.com"])).toEqual({ ok: true, recipients: ["ok@x.com"] });
  });
});

describe("voids report", () => {
  const snap = buildVoidsSnapshot({
    events: [ev({ review_status: "resolved", resolution: "paid_in_pos", original_amount: 12.5 }), ev({ original_amount: 7.5 }), ev({ original_amount: null, review_status: "reviewing" })],
    locationNames: new Map([["L1", "Rudys Bl"]]), periodLabel: "Nov", coverage: { completeDays: 20, expectedDays: 30 },
  });
  test("counts every void including resolved, unresolved separately", () => {
    expect(snap.headline[0].value).toBe("3");
    expect(snap.headline[1].value).toBe("2");
    expect(snap.voidReport?.locations[0].dates.flatMap((d) => d.events)).toHaveLength(3);
    expect(snap.sections).toEqual([]);
  });
  test("value sums known amounts only; unknown amount is not €0", () => {
    expect(snap.headline[2].value).toBe("€20.00");
    expect(snap.notes.join(" ")).toContain("1 void has no recorded amount");
    const rendered = renderReportEmail(snap, meta);
    expect(rendered.text).toContain("Unknown amount");
    expect(rendered.text).toContain("1 without an amount excluded");
  });
  test("partial journal coverage is flagged", () => {
    expect(snap.headline.find((h) => h.label === "Journal coverage")!.value).toBe("20/30 days");
    expect(snap.notes.join(" ")).toContain("may be missing");
  });
  test("no voids with no events shows €0 only when there are no voids", () => {
    const empty = buildVoidsSnapshot({ events: [], locationNames: new Map(), periodLabel: "x", coverage: { completeDays: 1, expectedDays: 1 } });
    expect(empty.headline[0].value).toBe("0");
  });
});

describe("rendering", () => {
  const base: ReportSnapshot = { reportType: "pnl", periodLabel: "Year to date", headline: [{ label: "Rev", value: "<script>x</script>" }], notes: ["n"], sections: [{ title: "T", columns: ["A", "B"], rows: [["=cmd", "\"q\""]] }] };
  test("escapes all user-visible content", () => {
    const r = renderReportEmail(base, meta);
    expect(r.html).not.toContain("<script>x");
    expect(r.html).toContain("&lt;script&gt;");
    expect(r.html).toContain("Rudys &lt;b&gt;");
    expect(r.text).toContain("Rev: <script>x</script>");
  });
  test("long tables get a complete CSV attachment", () => {
    const rows = Array.from({ length: HTML_ROW_LIMIT + 5 }, (_, i) => [`r${i}`, "=1+1"]);
    const r = renderReportEmail({ ...base, sections: [{ title: "Big", columns: ["A", "B"], rows }] }, meta);
    expect(r.attachments).toHaveLength(1);
    const csv = Buffer.from(r.attachments[0].content, "base64").toString("utf8");
    expect(csv.trim().split("\r\n")).toHaveLength(HTML_ROW_LIMIT + 6);
    expect(csv).toContain("\"'=1+1\""); // spreadsheet formula injection neutralised
  });
  test("snapshot validation rejects malformed and oversized content", () => {
    expect(validateSnapshot(base).ok).toBe(true);
    expect(validateSnapshot({ ...base, reportType: "x" }).ok).toBe(false);
    expect(validateSnapshot({ ...base, sections: [{ title: "T", columns: ["A"], rows: [["a", "b"]] }] }).ok).toBe(false);
    expect(validateSnapshot({ ...base, headline: [{ label: "a", value: "x".repeat(500) }] }).ok).toBe(false);
  });
});

describe("delivery (mocked provider — no real email)", () => {
  const cfg = { gatewayUrl: "https://gw.test/resend", lovableApiKey: "lk", resendApiKey: "rk", from: "Reports <r@d.test>" };
  const email = renderReportEmail(buildVoidsSnapshot({ events: [], locationNames: new Map([["L1", "Rudys Bl"]]), periodLabel: "p", coverage: null }), meta);
  test("one message per recipient with a stable idempotency key", async () => {
    const calls: { headers: Record<string, string>; body: { to: string[] } }[] = [];
    const f = (async (_u: string, init: RequestInit) => { calls.push({ headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) }); return new Response(JSON.stringify({ id: "msg_1" }), { status: 200 }); }) as unknown as typeof fetch;
    const r = await sendReportEmails(f, cfg, ["a@x.com", "b@x.com"], email, "k1");
    expect(r.every((x) => x.accepted)).toBe(true);
    expect(calls.map((c) => c.body.to)).toEqual([["a@x.com"], ["b@x.com"]]);
    expect(calls[0].headers["Idempotency-Key"]).toBe("k1:a@x.com");
    const again = await sendReportEmails(f, cfg, ["a@x.com"], email, "k1");
    expect(calls[2].headers["Idempotency-Key"]).toBe("k1:a@x.com");
    expect(again[0].accepted).toBe(true);
  });
  test("provider errors are reported, never success", async () => {
    const f = (async () => new Response('{"message":"domain not verified"}', { status: 403 })) as unknown as typeof fetch;
    const r = await sendReportEmails(f, cfg, ["a@x.com"], email, "k");
    expect(r[0]).toMatchObject({ accepted: false, status: 403 });
    expect(r[0].error).toContain("domain not verified");
  });
  test("2xx without a message id is not counted as accepted", async () => {
    const f = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    expect((await sendReportEmails(f, cfg, ["a@x.com"], email, "k"))[0].accepted).toBe(false);
  });
  test("network failure is reported", async () => {
    const f = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect((await sendReportEmails(f, cfg, ["a@x.com"], email, "k"))[0]).toMatchObject({ accepted: false, error: "offline" });
  });
  test("client surfaces the server's not-configured response", async () => {
    const invoke = async () => ({ data: null, error: { message: "non-2xx", context: { json: async () => ({ error: "not set up", code: "email_not_configured", missing: ["RESEND_API_KEY"] }) } } });
    const r = await callReportEmail(invoke, { mode: "send", reportType: "pnl", restaurantId: "r", locationId: null, recipients: ["a@x.com"] });
    expect(r.ok).toBe(false);
    if (r.ok === false) { expect(r.code).toBe("email_not_configured"); expect(r.data?.missing).toEqual(["RESEND_API_KEY"]); }
  });
});

describe("period summary email", () => {
  test("days without posted revenue say Not posted, not €0", () => {
    const day = (date: string, hasData: boolean, revenue: number) => ({ date, hasData, revenue, orders: hasData ? 10 : null, visitors: null, qtySold: 0, hasProductDetail: false, hasSummary: hasData } as never);
    const snap = buildPeriodDailySnapshot({
      periodLabel: "p", days: [day("2026-11-01", true, 100), day("2026-11-02", false, 0)], ledger: new Map(),
      summary: { revenue: 100, orders: 10, qtySold: 0, visitors: null, aov: null, profit: 50, totalLabourCost: 0, labourPct: null, labourRateMissingDays: 0, foodCostIsEstimated: true,
        costing: { blendedCost: 30, foodCostPct: 30, isEstimated: true, historicalCost: 0, fallbackCost: 0, estimatedCost: 30 } as never },
      postedRevenueKnown: true, postedRevenueDays: 1, postedDetailKnown: false, ordersCoverageComplete: false, visitorsCoverageComplete: false, profitIsEstimated: true, missingDaysCount: 1,
    });
    expect(snap.sections[0].rows[1][1]).toBe("Not posted");
    expect(snap.headline[0].note).toContain("1/2 days");
    expect(snap.notes.join(" ")).toContain("not counted as €0");
    expect(validateSnapshot(snap).ok).toBe(true);
  });
});

describe("void register detail (real Captiva row shape)", () => {
  const order = (o: Partial<VoidOrderDetail>): VoidOrderDetail => ({ order_number: "022", sale_date_text: "12/Nov/2026", sale_time_text: "18:43:09", order_operator: "Anastasia Floor",
    void_operator: "Michaella Floor", void_date_text: "12 Nov 2026", void_time_text: "18:52:25", recorded_void_value_not_loss: "8.00", void_reason: null, void_category: null,
    items: [{ line_index: 2, product_id: "1", description: "Coke", quantity: 1, unit_price: 3, line_value_not_loss: 3 }, { line_index: 1, product_id: "2", description: "Burger", quantity: 1, unit_price: 5, line_value_not_loss: 5 }],
    history: [{ event_index: 1, code: "SALE", date_text: "12/Nov/2026", time_text: "18:43:09", operator: "Anastasia Floor", recorded_value: 8 }, { event_index: 2, code: "VOID", date_text: "12 Nov 2026", time_text: "18:52:25", operator: "Michaella Floor", recorded_value: 8 }], ...o });
  test("opener and void recorder are separate source logins; reviewer is never an operator", () => {
    const x = voidFields(ev({ source_operator: "Someone Else", review_status: "resolved", resolution: "paid_in_pos", reviewer: "Manager Jo", order: order({}) }));
    expect(x.orderNumber).toBe("022");
    expect(x.orderOpenedAt).toBe("12/Nov/2026 18:43:09");
    expect(x.orderOpenedBy).toBe("Anastasia Floor");
    expect(x.voidRecordedAt).toBe("12 Nov 2026 18:52:25");
    expect(x.voidRecordedBy).toBe("Michaella Floor");
    expect(x.sameLogin).toBe(false);
    expect(x.value).toBe(8);
    expect(x.reason).toBe("Reason: not recorded · Category: not recorded");
    expect(x.reviewer).toBe("Manager Jo");
  });
  test("missing logins stay Not recorded, never borrowed from the other login or reviewer", () => {
    const x = voidFields(ev({ reviewer: "Manager Jo", review_status: "reviewing", order: order({ order_operator: null, void_operator: "  " }) }));
    expect(x.orderOpenedBy).toBe("Not recorded");
    expect(x.voidRecordedBy).toBe("Not recorded");
  });
  test("without an order journal, opener is unknown and void login comes from the VOID event", () => {
    const x = voidFields(ev({ source_operator: "Till 1 shared", order: null }));
    expect(x.orderOpenedBy).toContain("Unknown");
    expect(x.voidRecordedBy).toBe("Till 1 shared");
    expect(x.orderNumber).toBe("Order journal unavailable");
  });
  test("email keeps every item and till-history line under its matching case", () => {
    const snap = buildVoidsSnapshot({ events: [ev({ order: order({}) })], locationNames: new Map([["L1", "Rudys Bl"]]), periodLabel: "p", coverage: null });
    const rendered = renderReportEmail(snap, meta);
    expect(rendered.html).toContain("Order opened by (till login):");
    expect(rendered.html).toContain("Void recorded by (till login):");
    expect(rendered.html.indexOf("Burger")).toBeLessThan(rendered.html.indexOf("Coke"));
    expect(rendered.text.indexOf("12/Nov/2026 18:43:09 · SALE · Till login: Anastasia Floor")).toBeLessThan(rendered.text.indexOf("12 Nov 2026 18:52:25 · VOID · Till login: Michaella Floor"));
    expect(rendered.html).not.toContain("<th");
    expect(rendered.attachments).toEqual([]);
    expect(snap.headline.find((h) => h.label === "Voided by a different login")!.value).toBe("1");
    expect(validateSnapshot(snap).ok).toBe(true);
  });
});
