/** Plain-language wording for the shared operational daily sales figures. No calculation lives here. */
import { formatCurrency } from "@/lib/currency";
import { formatOrdinalDate } from "@/lib/ordinalDate";
import type { MissingReport, OperationalSummary } from "@/lib/operationalSales";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const grossText = (s: OperationalSummary | undefined | null): string => (s?.gross == null ? "Unknown" : formatCurrency(s.gross));

/** "12 of 14 location-days · 9 provisional Captiva · 3 posted" — never claims approval. */
export function coverageText(s: OperationalSummary): string {
  const parts = [`${s.grossDays} of ${s.expectedDays + s.pendingDays} location-days`];
  if (s.provisionalDays) parts.push(`${s.provisionalDays} provisional Captiva`);
  if (s.matchedDays) parts.push(`${s.matchedDays} match posted`);
  if (s.postedOnlyDays) parts.push(`${s.postedOnlyDays} posted only${s.manualDays ? ` (${s.manualDays} manual)` : ""}`);
  if (s.conflictDays) parts.push(`${plural(s.conflictDays, "difference")} to review`);
  if (s.missingDays) parts.push(`${s.missingDays} missing`);
  if (s.pendingDays) parts.push(`${s.pendingDays} not in yet`);
  return parts.join(" · ");
}

/** Posted (booked) revenue next to the operational figure. */
export function postedText(s: OperationalSummary): string {
  if (s.postedGross == null) return "Nothing posted to the books for these days";
  return `Posted to the books: ${formatCurrency(s.postedGross)} on ${plural(s.postedDays, "location-day")}${s.unpostedDays ? ` · ${s.unpostedDays} with sales not posted` : ""}`;
}

export function aovText(s: OperationalSummary): string {
  if (s.aov == null) return "Not known";
  return formatCurrency(s.aov);
}

export function rangesText(ranges: Array<[string, string]>, max = 6): string {
  const shown = ranges.slice(0, max).map(([a, b]) => (a === b ? formatOrdinalDate(a) : `${formatOrdinalDate(a)} – ${formatOrdinalDate(b)}`));
  return shown.join(", ") + (ranges.length > max ? ` and ${ranges.length - max} more` : "");
}

/** The "Sales missing" warning: which days lack an operational figure and which lack a posted one. */
export function missingLines(m: MissingReport, locationName: (id: string | null) => string): { operational: string[]; posted: string[] } {
  return {
    operational: m.operational.map((g) => `${locationName(g.locationId)}: ${rangesText(g.ranges)} (${plural(g.days, "day")})`),
    posted: m.posted.map((g) => `${locationName(g.locationId)}: ${rangesText(g.ranges)} (${plural(g.days, "day")})`),
  };
}

/** True when a profit or margin for the period would mix full-period costs with part-period posted revenue. */
export const postedRevenueIncomplete = (s: OperationalSummary | undefined | null): boolean => !!s && (s.unpostedDays > 0 || s.conflictDays > 0);

export function postedIncompleteReason(s: OperationalSummary): string {
  const bits: string[] = [];
  if (s.unpostedDays) bits.push(`${plural(s.unpostedDays, "location-day")} with sales not posted to the books`);
  if (s.conflictDays) bits.push(`${plural(s.conflictDays, "day")} where Captiva and posted figures differ`);
  return bits.join(" and ");
}
