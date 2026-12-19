import { describe, it, expect } from "bun:test";
import {
  buildOwnerDays, buildRefundQueue, compareRefund, dailyTotals, findEventOrder, latestSources, orderTimeline, ownerEventPath, parseOrders, refundCategory, refundFlags, toCents,
  eventLabel, refundStaffSummary, refundSummary, timelineWarnings, type OwnerDay, type PaymentDayRow, type SourceRow,
} from "../src/lib/ownerControls";

// Invented fixtures in the documented shape — no real orders.
const pay = (status: string, method: string, amount: string | null, at: string | null, operator: string | null = "Till A") => ({ status, method, amount, at, operator });
const D = "2030-01-05";
const cashThenSplit = { order_key: "k1", order_number: "1001", opener: "Opener One", events: [{ event_key: "ev-cash", code: "REFUND", at: `${D}T20:40:21`, operator: "Till A" }],
  payments: [pay("refund", "cash", "548.80", `${D}T20:40:21`), pay("standard", "cash", "120.00", `${D}T20:41:10`), pay("standard", "card", "428.80", `${D}T20:41:30`)] };
const cardThenCard = { order_key: "k2", order_number: "1002", opener: null, events: [{ event_key: "ev-card", code: "REFUND", at: `${D}T16:35:06`, operator: "Till B" }],
  payments: [pay("refund", "card", "193.49", `${D}T16:35:06`), pay("standard", "card", "175.90", `${D}T16:36:00`)] };
const one = (o: unknown) => parseOrders([o]).orders[0];

describe("owner payment detail reader", () => {
  it("reads amounts as cents and keeps anything unrecorded unknown", () => {
    expect(toCents("548.80")).toBe(54880); expect(toCents(null)).toBeNull(); expect(toCents("abc")).toBeNull();
    const r = parseOrders([cashThenSplit, cashThenSplit, { order_number: "x" }, { order_key: "k9", events: [{ code: "serchg", at: "20:00" }], payments: [pay("weird", "cheque", null, "bad")] }]);
    expect(r.orders.map((o) => o.order_key)).toEqual(["k1", "k9"]); // duplicate order used once
    expect(r.skipped).toBe(1);
    expect(r.orders[1].payments[0]).toEqual({ status: "other", method: "unknown", cents: null, at: null, operator: "Till A" });
    expect(r.orders[1].events[0]).toEqual({ event_key: null, code: "SERCHG", at: null, operator: null });
    expect(eventLabel("SERCHG")).toBe("Service charge activity");
  });
});

describe("which days have payment detail", () => {
  const src = (id: string, loc: string, date: string, cov: string, obs: string): SourceRow => ({ id, location_id: loc, trading_date: date, journal_coverage: cov, observed_at: obs });
  const row = (source_id: string, loc: string, date: string): PaymentDayRow => ({ source_id, location_id: loc, trading_date: date, orders: [cashThenSplit] });
  it("uses only the latest complete source and never turns missing detail into zero", () => {
    const latest = latestSources([src("old", "A", D, "complete", "2030-01-06T01:00:00Z"), src("new", "A", D, "complete", "2030-01-07T01:00:00Z"),
      src("dash", "B", D, "dashboard_only", "2030-01-06T01:00:00Z"), src("c2", "A", "2030-01-06", "complete", "2030-01-07T01:00:00Z")]);
    expect(latest.get(`A|${D}`)!.id).toBe("new");
    const detail = new Map([["old", row("old", "A", D)], ["c2", row("c2", "B", "2030-01-06")]]); // stale source; wrong location
    const days = buildOwnerDays([D, "2030-01-06", "2030-01-07", "2030-01-08"], ["A", "B"], latest, detail, "2030-01-07");
    expect(days.map((d) => `${d.location_id} ${d.date} ${d.state}`)).toEqual([
      `A ${D} pending`, `B ${D} journal_unavailable`, "A 2030-01-06 pending", "B 2030-01-06 no_source", "A 2030-01-07 no_source", "B 2030-01-07 no_source"]);
    expect(buildRefundQueue(days)).toEqual([]);
    const ok = buildOwnerDays([D], ["A"], latest, new Map([["new", row("new", "A", D)]]), "2030-01-07");
    expect(ok[0].state).toBe("ready"); expect(ok[0].orders.length).toBe(1);
    expect(findEventOrder(ok, "ev-cash", "A")!.order.order_number).toBe("1001");
    expect(findEventOrder(ok, "ev-cash", "B")).toBeNull();
  });
});

describe("daily payment rows", () => {
  it("counts standard rows once per method and keeps refund rows apart", () => {
    const t = dailyTotals(parseOrders([cashThenSplit, cardThenCard, { order_key: "k3", events: [], payments: [pay("standard", "voucher", null, null), pay("standard", "unknown", "5.00", null), pay("other", "cash", "9.00", null)] }]).orders);
    expect(t.standard.cash).toEqual({ count: 1, cents: 12000, noAmount: 0 });
    expect(t.standard.card).toEqual({ count: 2, cents: 42880 + 17590, noAmount: 0 });
    expect(t.standard.voucher).toEqual({ count: 1, cents: 0, noAmount: 1 });
    expect(t.standard.unknown.cents).toBe(500);
    expect(t.refund.cash).toEqual({ count: 1, cents: 54880, noAmount: 0 });
    expect(t.refund.card.cents).toBe(19349);
    expect(t.other).toEqual({ count: 1, cents: 900, noAmount: 0 });
  });
});

describe("refund review", () => {
  it("€548.80 cash marked refund, then €120 cash + €428.80 card: compared, no difference, cash-involved", () => {
    const o = one(cashThenSplit);
    expect(compareRefund(o)).toEqual({ comparable: true, refundCents: 54880, laterCents: 54880, differenceCents: 0, laterCount: 2 });
    const f = refundFlags(o, o.events[0]);
    expect(f).toEqual(["cash_refund_row", "cash_after", "mixed"]);
    expect(refundCategory(f)).toBe("cash");
  });
  it("€193.49 card marked refund, then €175.90 card: €17.59 difference for review, not cash", () => {
    const o = one(cardThenCard);
    expect(compareRefund(o)).toEqual({ comparable: true, refundCents: 19349, laterCents: 17590, differenceCents: 1759, laterCount: 1 });
    expect(refundCategory(refundFlags(o, o.events[0]))).toBe("other");
  });
  it("does not compare when timing or amounts are ambiguous", () => {
    const same = one({ ...cardThenCard, payments: [pay("refund", "card", "193.49", `${D}T16:35:06`), pay("standard", "card", "175.90", `${D}T16:35:06`)] });
    expect(compareRefund(same).comparable).toBe(false);
    expect(refundFlags(same, same.events[0])).toContain("unknown_timing");
    const noTime = one({ ...cardThenCard, payments: [pay("refund", "card", "193.49", `${D}T16:35:06`), pay("standard", "card", "175.90", null)] });
    expect(compareRefund(noTime).comparable).toBe(false);
    const twoRows = one({ ...cardThenCard, payments: [...cardThenCard.payments, pay("refund", "card", "10.00", `${D}T16:35:07`)] });
    expect(compareRefund(twoRows).comparable).toBe(false);
    const twoEvents = one({ ...cardThenCard, events: [...cardThenCard.events, { event_key: "e2", code: "REFUND", at: `${D}T16:37:00`, operator: null }] });
    expect(compareRefund(twoEvents).comparable).toBe(false);
    const noAmount = one({ ...cardThenCard, payments: [pay("refund", "card", "193.49", `${D}T16:35:06`), pay("standard", "card", null, `${D}T16:36:00`)] });
    expect(compareRefund(noAmount).comparable).toBe(false);
    const onlyBefore = one({ ...cardThenCard, payments: [pay("standard", "cash", "193.49", `${D}T16:00:00`), pay("refund", "card", "193.49", `${D}T16:35:06`)] });
    expect(compareRefund(onlyBefore).comparable).toBe(false);
    expect(refundFlags(onlyBefore, onlyBefore.events[0])).toEqual(["cash_before", "mixed", "no_later_payment"]);
  });
  it("orders the queue high priority first, then unmatched, then cash, mixed, uncertain timing, other", () => {
    const mixed = { order_key: "m", events: [{ event_key: "m", code: "REFUND", at: `${D}T10:00:00`, operator: null }], payments: [pay("refund", "card", "5.00", `${D}T10:00:00`), pay("standard", "voucher", "5.00", `${D}T10:01:00`)] };
    const noLater = { order_key: "n", events: [{ event_key: "n", code: "REFUND", at: `${D}T11:00:00`, operator: null }], payments: [pay("standard", "card", "5.00", `${D}T10:59:00`)] };
    const unknown = { order_key: "u", events: [{ event_key: "u", code: "REFUND", at: null, operator: null }], payments: [pay("standard", "card", "5.00", `${D}T10:59:00`)] };
    const rowOnly = { order_key: "r", events: [{ event_key: "s", code: "SERCHG", at: `${D}T09:00:00`, operator: null }], payments: [pay("refund", "cash", "7.00", `${D}T09:05:00`)] };
    const day = { date: D, location_id: "A", state: "ready" as const, source: null, skipped: 0, orders: parseOrders([unknown, cardThenCard, noLater, mixed, cashThenSplit, rowOnly]).orders };
    const q = buildRefundQueue([day]);
    expect(q.map((x) => `${x.order.order_key}:${x.category}`)).toEqual(["r:cash", "n:no_later", "k1:cash", "m:mixed", "u:unknown_timing", "k2:other"]);
    expect(q[0].event).toBeNull(); expect(q[0].flags).toContain("no_refund_event");
  });
  it("timeline keeps recorded order, flags shared or missing times, and links by event key", () => {
    const t = orderTimeline(one({ ...cashThenSplit, payments: [...cashThenSplit.payments, pay("standard", "cash", "1.00", null)] }));
    expect(t.map((x) => `${x.kind}:${x.at?.slice(11) ?? "none"}:${x.uncertain}`)).toEqual(["event:20:40:21:true", "payment:20:40:21:true", "payment:20:41:10:false", "payment:20:41:30:false", "payment:none:true"]);
    expect(ownerEventPath({ trading_date: D, location_id: "A", source_event_key: "a b" })).toBe(`/reports/owner-controls?date=${D}&loc=A&event=a%20b`);
  });
});

describe("refund review redesign", () => {
  const ev = (k: string, at: string | null, operator: string | null, code = "REFUND") => ({ event_key: k, code, at: at && `${D}T${at}`, operator });
  const day = (orders: unknown[], loc = "A", date = D): OwnerDay => ({ date, location_id: loc, state: "ready", source: null, skipped: 0, orders: parseOrders(orders).orders });
  const by = (q: ReturnType<typeof buildRefundQueue>, k: string) => q.find((x) => x.order.order_key === k)!;

  it("flags high priority and unmatched only on clear grounds; tied or missing times stay uncertain", () => {
    const q = buildRefundQueue([day([
      cashThenSplit, cardThenCard,
      { order_key: "cashOnly", events: [ev("c1", "09:00:00", "Till A")], payments: [pay("refund", "cash", "40.00", `${D}T09:00:00`)] },
      { order_key: "cashBefore", events: [ev("c2", "10:00:00", "Till A")], payments: [pay("standard", "cash", "30.00", `${D}T09:50:00`), pay("refund", "card", "30.00", `${D}T10:00:00`)] },
      { order_key: "cashDiff", events: [ev("c3", "11:00:00", "Till A")], payments: [pay("refund", "cash", "100.00", `${D}T11:00:00`), pay("standard", "card", "80.00", `${D}T11:02:00`)] },
      { order_key: "cardNone", events: [ev("c4", "12:00:00", "Till A")], payments: [pay("refund", "card", "20.00", `${D}T12:00:00`)] },
      { order_key: "tied", events: [ev("c5", "13:00:00", "Till A")], payments: [pay("refund", "cash", "60.00", `${D}T13:00:00`), pay("standard", "cash", "60.00", `${D}T13:00:00`)] },
      { order_key: "noTime", events: [ev("c6", null, "Till A")], payments: [pay("refund", "cash", "60.00", null)] },
    ])]);
    const r = (k: string) => by(q, k).review;
    expect(r("cashOnly")).toEqual({ cashInvolved: true, unmatched: true, uncertain: false, high: "cash_no_standard", outcome: "no_standard" });
    expect(r("cashBefore")).toEqual({ cashInvolved: true, unmatched: true, uncertain: false, high: "cash_none_later", outcome: "none_later" });
    expect(r("cashDiff")).toEqual({ cashInvolved: true, unmatched: false, uncertain: false, high: "cash_difference", outcome: "difference" });
    expect(r("cardNone")).toEqual({ cashInvolved: false, unmatched: true, uncertain: false, high: null, outcome: "no_standard" });
    expect(r("tied")).toEqual({ cashInvolved: true, unmatched: false, uncertain: true, high: null, outcome: "uncertain" });
    expect(r("noTime").high).toBe("cash_no_standard"); // no standard payment at all, whatever the time
    expect(r("k1")).toEqual({ cashInvolved: true, unmatched: false, uncertain: false, high: null, outcome: "same_total" });
    expect(r("k2")).toEqual({ cashInvolved: false, unmatched: false, uncertain: false, high: null, outcome: "difference" });
    const s = refundSummary(q);
    expect([s.high, s.unmatched, s.uncertain]).toEqual([4, 4, 1]);
    expect(q.slice(0, 4).every((x) => x.review.high)).toBe(true);
  });

  it("counts refund-marked rows once per order, split by method, without the original sale amount", () => {
    const q = buildRefundQueue([day([
      { order_key: "twice", events: [ev("t1", "09:00:00", "Till A"), ev("t2", "09:05:00", "Till B")], payments: [pay("refund", "cash", "50.00", `${D}T09:00:00`)] },
      { order_key: "split", events: [ev("s1", "10:00:00", "Till A")], payments: [pay("refund", "cash", "-30.00", `${D}T10:00:00`), pay("refund", "card", "20.00", `${D}T10:00:01`)] },
      { order_key: "unk", events: [ev("u1", "11:00:00", null)], payments: [pay("refund", "cheque", null, `${D}T11:00:00`), pay("refund", "voucher", "5.00", `${D}T11:00:00`)] },
      { order_key: "payOnly", events: [ev("x", "12:00:00", "Till A", "SERCHG")], payments: [pay("refund", "card", "7.00", `${D}T12:01:00`)] },
      { order_key: "eventOnly", events: [ev("e1", "13:00:00", "Till A")], payments: [pay("standard", "card", "9.00", `${D}T12:00:00`)] },
    ])]);
    const s = refundSummary(q);
    expect([s.entries, s.events, s.paymentOnly, s.orders, s.ordersWithoutRow]).toEqual([6, 5, 1, 5, 1]);
    expect(s.refund.total).toEqual({ count: 6, cents: 5000 + 3000 + 2000 + 500 + 700, noAmount: 1 });
    expect(s.refund.byMethod.cash).toEqual({ count: 2, cents: 8000, noAmount: 0 });
    expect(s.refund.byMethod.card.cents).toBe(2700);
    expect(s.refund.byMethod.voucher.cents).toBe(500);
    expect(s.refund.byMethod.unknown).toEqual({ count: 1, cents: 0, noAmount: 1 });
    expect(by(q, "eventOnly").refund.total.count).toBe(0); // unavailable, not a zero amount
  });

  it("attributes each order's amount to at most one till login and keeps payment-only and missing logins apart", () => {
    const q = buildRefundQueue([
      day([
        { order_key: "twice", events: [ev("t1", "09:00:00", "Till A"), ev("t2", "09:05:00", "Till B")], payments: [pay("refund", "cash", "50.00", `${D}T09:00:00`)] },
        { order_key: "sameTwice", events: [ev("a1", "10:00:00", "Till A"), ev("a2", "10:05:00", "Till A")], payments: [pay("refund", "card", "20.00", `${D}T10:00:00`)] },
        { order_key: "nologin", events: [ev("n1", "11:00:00", null)], payments: [pay("refund", "card", "3.00", `${D}T11:00:00`)] },
        { order_key: "payOnly", events: [], payments: [pay("refund", "cash", "7.00", `${D}T12:01:00`, "Till A")] },
      ]),
      day([{ order_key: "other", events: [ev("o1", "09:00:00", "Till A")], payments: [pay("refund", "card", "1.00", `${D}T09:00:00`)] }], "B"),
    ]);
    const { rows, shared } = refundStaffSummary(q);
    const row = (k: string) => rows.find((r) => r.key === k)!;
    expect(rows.map((r) => r.key).sort()).toEqual(["A|login:Till A", "A|login:Till B", "A|~missing", "A|~payment_only", "B|login:Till A"]);
    expect([row("A|login:Till A").entries, row("A|login:Till A").orders, row("A|login:Till A").refund.total.cents, row("A|login:Till A").sharedOrders]).toEqual([3, 1, 2000, 1]);
    expect([row("A|login:Till B").entries, row("A|login:Till B").refund.total.count, row("A|login:Till B").sharedOrders]).toEqual([1, 0, 1]);
    expect(row("A|~payment_only").refund.total.cents).toBe(700); expect(row("A|~payment_only").kind).toBe("payment_only");
    expect(row("A|~missing").login).toBeNull();
    expect(row("B|login:Till A").refund.total.cents).toBe(100); // same login name at another location is a different row
    expect([shared.orders, shared.refund.total.cents]).toEqual([1, 5000]);
    const attributed = rows.reduce((a, r) => a + r.refund.total.cents, 0) + shared.refund.total.cents;
    expect(attributed).toBe(refundSummary(q).refund.total.cents); // nothing counted twice
  });

  it("days without payment detail add no entries, and tied times are reported once per timestamp", () => {
    const pending: OwnerDay = { date: D, location_id: "A", state: "pending", source: null, skipped: 0, orders: parseOrders([cashThenSplit]).orders };
    const s = refundSummary(buildRefundQueue([pending]));
    expect([s.entries, s.refund.total.count]).toEqual([0, 0]);
    const w = timelineWarnings(orderTimeline(one({ ...cashThenSplit, payments: [...cashThenSplit.payments, pay("standard", "cash", "1.00", `${D}T20:40:21`), pay("other", "card", "1.00", null)] })));
    expect(w).toEqual({ ties: [{ at: `${D}T20:40:21`, count: 3 }], noTime: 1 });
  });
});
