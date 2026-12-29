import { describe, expect, test } from "bun:test";
import { summariseVoids } from "@/lib/voidSummary";

const event = (overrides: Record<string, unknown> = {}) => ({
  id: "void-1",
  location_id: "location-1",
  source_event_key: "source-1",
  event_code: "VOID",
  original_amount: 10,
  ...overrides,
});

describe("void summary", () => {
  test("sums recorded original amounts and excludes refunds", () => {
    const result = summariseVoids([
      event({}),
      event({ id: "void-2", source_event_key: "source-2", original_amount: 2.5 }),
      event({ id: "refund-1", source_event_key: "refund-1", event_code: "REFUND", original_amount: 999 }),
    ]);
    expect(result).toEqual({ eventCount: 2, knownAmountCount: 2, missingAmountCount: 0, amountCents: 1250 });
  });

  test("deduplicates event links by location and source key before summing", () => {
    const result = summariseVoids([
      event({ original_amount: 10 }),
      event({ id: "duplicate-link", original_amount: 10 }),
      event({ id: "other-location", location_id: "location-2", original_amount: 4 }),
    ]);
    expect(result).toEqual({ eventCount: 2, knownAmountCount: 2, missingAmountCount: 0, amountCents: 1400 });
  });

  test("keeps missing amounts separate from a genuine recorded zero", () => {
    const result = summariseVoids([
      event({ original_amount: null }),
      event({ id: "zero", source_event_key: "zero", original_amount: 0 }),
    ]);
    expect(result).toEqual({ eventCount: 2, knownAmountCount: 1, missingAmountCount: 1, amountCents: 0 });
  });

  test("returns an unavailable amount when every void amount is missing", () => {
    const result = summariseVoids([
      event({ original_amount: null }),
      event({ id: "void-2", source_event_key: "source-2", original_amount: null }),
    ]);
    expect(result).toEqual({ eventCount: 2, knownAmountCount: 0, missingAmountCount: 2, amountCents: null });
  });

  test("does not turn an empty selection into a recorded zero amount", () => {
    expect(summariseVoids([])).toEqual({ eventCount: 0, knownAmountCount: 0, missingAmountCount: 0, amountCents: null });
  });

  test("adds cents without floating-point drift", () => {
    const result = summariseVoids([
      event({ original_amount: 0.1 }),
      event({ id: "void-2", source_event_key: "source-2", original_amount: 0.2 }),
    ]);
    expect(result.amountCents).toBe(30);
  });
});
