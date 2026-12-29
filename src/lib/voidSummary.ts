import { dedupeExceptionEvents } from "./voidCalendar";

export interface VoidSummaryEvent {
  id: string;
  location_id: string;
  source_event_key: string;
  event_code: string;
  original_amount: number | null;
}

export interface VoidSummary {
  eventCount: number;
  knownAmountCount: number;
  missingAmountCount: number;
  /** Sum of recorded original_amount values in cents; null when no event has an amount. */
  amountCents: number | null;
}

/** Summarise only VOID events, counting each location/source event once. Null amounts stay unknown. */
export function summariseVoids<T extends VoidSummaryEvent>(events: T[]): VoidSummary {
  const voids = dedupeExceptionEvents(events.filter((event) => event.event_code === "VOID"));
  let amountCents = 0;
  let knownAmountCount = 0;
  let missingAmountCount = 0;

  for (const event of voids) {
    const amount = event.original_amount;
    if (amount == null || !Number.isFinite(amount)) {
      missingAmountCount += 1;
      continue;
    }
    amountCents += Math.round(amount * 100);
    knownAmountCount += 1;
  }

  return {
    eventCount: voids.length,
    knownAmountCount,
    missingAmountCount,
    amountCents: knownAmountCount > 0 ? amountCents : null,
  };
}
