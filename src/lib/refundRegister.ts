/**
 * Refund register (Reports → Refunds): pure helpers over Captiva journal REFUND events.
 * The journal records only the ORIGINAL sale amount; amount refunded, method and status are never derived.
 */
import type { ReportSnapshot } from "../../supabase/functions/_shared/reportEmail";

export interface RefundEvent {
  id: string; location_id: string; trading_date: string; source_event_key: string; event_code: string;
  source_time_text: string | null; source_operator: string | null; original_amount: number | null;
  journal_filename?: string | null; review_status?: string | null; resolution?: string | null;
}
export type RefundDayStatus = "refunds" | "clear" | "partial" | "missing" | "future";
export const REFUND_STATUS_LABEL: Record<RefundDayStatus, string> = {
  refunds: "Refunds recorded", clear: "No refunds — journal complete", partial: "No refunds found — journal partial",
  missing: "No journal data", future: "Future date",
};

/** Keep only REFUND events in the authorised locations (and optional date window), once per location+source event. */
export function cleanRefunds<T extends RefundEvent>(events: T[], locationIds: string[], start?: string, end?: string): T[] {
  const allowed = new Set(locationIds), seenId = new Set<string>(), seenKey = new Set<string>();
  return events.filter((e) => {
    if (e.event_code !== "REFUND" || !allowed.has(e.location_id)) return false;
    if (start && e.trading_date < start) return false;
    if (end && e.trading_date > end) return false;
    const k = `${e.location_id}|${e.source_event_key}`;
    if (seenId.has(e.id) || seenKey.has(k)) return false;
    seenId.add(e.id); seenKey.add(k); return true;
  }).sort((a, b) => a.trading_date.localeCompare(b.trading_date) || (a.source_time_text ?? "").localeCompare(b.source_time_text ?? "") || a.id.localeCompare(b.id));
}

export function refundDayStatus(i: { date: string; today: string; locationIds: string[]; completeLocationIds: Set<string>; count: number }): RefundDayStatus {
  if (i.count > 0) return "refunds";
  if (i.date > i.today) return "future";
  const done = i.locationIds.filter((l) => i.completeLocationIds.has(l)).length;
  if (i.locationIds.length > 0 && done === i.locationIds.length) return "clear";
  return done > 0 ? "partial" : "missing";
}

/** Review label only when a review row exists; never invents a status. */
export function refundReviewLabel(e: Pick<RefundEvent, "review_status" | "resolution">): string | null {
  if (!e.review_status) return null;
  if (e.review_status === "resolved") return `Resolved${e.resolution ? ` · ${e.resolution.replace(/_/g, " ")}` : ""}`;
  return e.review_status === "reviewing" ? "Under review" : e.review_status.replace(/_/g, " ");
}

const eur = (n: number) => `€${n.toLocaleString("en-IE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function buildRefundsSnapshot(input: {
  events: RefundEvent[]; locationNames: Map<string, string>; periodLabel: string;
  coverage: { expectedDays: number; completeDays: number } | null;
  start?: string; end?: string;
}): ReportSnapshot {
  const ev = cleanRefunds(input.events, [...input.locationNames.keys()], input.start, input.end);
  const known = ev.filter((e) => e.original_amount != null);
  const sum = Math.round(known.reduce((a, e) => a + Number(e.original_amount), 0) * 100) / 100;
  const cov = input.coverage;
  const covNote = !cov ? "Journal coverage not checked for all recorded dates."
    : cov.completeDays === cov.expectedDays ? `Journal read for all ${cov.expectedDays} location-days.`
    : `Journal read for ${cov.completeDays} of ${cov.expectedDays} location-days — refunds on other days may be missing.`;
  const perLoc = [...input.locationNames].map(([id, name]) => {
    const mine = ev.filter((e) => e.location_id === id); const k = mine.filter((e) => e.original_amount != null);
    return { label: name, value: `${mine.length} refund${mine.length === 1 ? "" : "s"}`, note: `${eur(k.reduce((a, e) => a + Number(e.original_amount), 0))} original sale amount${mine.length - k.length ? ` · ${mine.length - k.length} unknown` : ""}` };
  });
  return {
    reportType: "refunds", periodLabel: input.periodLabel,
    headline: [
      { label: "Refunds", value: String(ev.length), note: covNote },
      { label: "Original sale amount", value: eur(sum), note: `Not the amount refunded${ev.length - known.length ? ` · ${ev.length - known.length} without an amount` : ""}` },
      ...perLoc,
    ].slice(0, 16),
    notes: [
      "Refund events come from the latest Captiva journal imports only.",
      "The value shown is the original sale amount recorded on the journal, not the amount refunded. Refund method and amount refunded are not recorded in the journal.",
      covNote,
    ],
    sections: [{
      title: "Refund events", columns: ["Trading date", "Time", "Location", "Till login", "Original sale amount", "Review"],
      rows: ev.map((e) => [e.trading_date, e.source_time_text || "Not recorded", input.locationNames.get(e.location_id) ?? "Location",
        e.source_operator || "Not recorded", e.original_amount == null ? "Unknown" : eur(Number(e.original_amount)), refundReviewLabel(e) ?? "No review recorded"]),
    }],
  };
}
