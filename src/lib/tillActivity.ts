/**
 * Till activity (Reports → Reconciliation): read-only summary of Captiva journal exception events
 * plus per location-day source coverage. Pure — never touches revenue or accounting totals.
 */
export type TillEventKind = "VOID" | "REFUND" | "REMITEMS" | "SERCHG" | "OTHER";
export const TILL_KIND_LABEL: Record<TillEventKind, string> = {
  VOID: "Possible voids", REFUND: "Refunds", REMITEMS: "Item removals", SERCHG: "Service charge deleted", OTHER: "Other exceptions",
};
/** What the journal value means for each kind — refunds carry the ORIGINAL sale amount, not the amount refunded. */
export const TILL_VALUE_LABEL: Record<TillEventKind, string | null> = {
  VOID: "Voided order value", REFUND: "Original sale amount (not amount refunded)", REMITEMS: null, SERCHG: null, OTHER: null,
};
export interface TillEvent {
  id: string; location_id: string; trading_date: string; event_code: string; source_event_key: string;
  source_operator: string | null; source_time_text: string | null; original_amount: number | null; removed_item_count: number | null;
}
export interface SourceDay { location_id: string; trading_date: string; journal_coverage: string | null }
export type DayCoverageState = "journal" | "dashboard_only" | "no_source";

export const kindOf = (code: string): TillEventKind => (["VOID", "REFUND", "REMITEMS", "SERCHG"].includes(code) ? code : "OTHER") as TillEventKind;

export interface KindSummary { kind: TillEventKind; count: number; knownValue: number | null; unknownValue: number; items: number | null }
export interface LocationSummary {
  location_id: string; kinds: KindSummary[];
  days: number; journalDays: number; dashboardOnlyDays: number; noSourceDays: number;
  /** true only when every day in range had a full journal read, so zero counts are real zeros */
  complete: boolean;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function summariseTillActivity(dates: string[], locationIds: string[], events: TillEvent[], sources: SourceDay[]): LocationSummary[] {
  const allowed = new Set(locationIds), dateSet = new Set(dates);
  const seen = new Set<string>();
  const clean = events.filter(e => {
    if (!allowed.has(e.location_id) || !dateSet.has(e.trading_date)) return false;
    const k = `${e.location_id}|${e.source_event_key}`;
    if (seen.has(k)) return false; seen.add(k); return true;
  });
  const src = new Map(sources.map(s => [`${s.location_id}|${s.trading_date}`, s.journal_coverage]));
  return locationIds.map(loc => {
    let journalDays = 0, dashboardOnlyDays = 0, noSourceDays = 0;
    for (const d of dates) {
      const st = dayState(src.get(`${loc}|${d}`));
      if (st === "journal") journalDays++; else if (st === "dashboard_only") dashboardOnlyDays++; else noSourceDays++;
    }
    const mine = clean.filter(e => e.location_id === loc);
    const kinds = (Object.keys(TILL_KIND_LABEL) as TillEventKind[]).map(kind => {
      const ev = mine.filter(e => kindOf(e.event_code) === kind);
      const hasValue = TILL_VALUE_LABEL[kind] != null;
      const known = ev.filter(e => e.original_amount != null);
      return {
        kind, count: ev.length,
        knownValue: hasValue ? r2(known.reduce((a, e) => a + Number(e.original_amount), 0)) : null,
        unknownValue: hasValue ? ev.length - known.length : 0,
        items: kind === "REMITEMS" ? ev.reduce((a, e) => a + (e.removed_item_count ?? 0), 0) : null,
      };
    }).filter(k => k.kind !== "OTHER" || k.count > 0);
    return { location_id: loc, kinds, days: dates.length, journalDays, dashboardOnlyDays, noSourceDays, complete: journalDays === dates.length };
  });
}

export function dayState(cov: string | null | undefined): DayCoverageState {
  if (cov === undefined) return "no_source";
  return cov === "complete" ? "journal" : "dashboard_only";
}

/** Cash-sheet movement totals: null when any shift lacks the line (unknown), 0 only when every shift recorded zero. */
export function movementTotals(shifts: Record<string, any>[], kind: "payouts" | "payins" | "cashdrops") {
  if (!shifts.length) return { count: null, amount: null, unknownShifts: 0 };
  const known = shifts.filter(s => s[`${kind}_count`] != null);
  const count = known.reduce((a, s) => a + Number(s[`${kind}_count`]), 0);
  const amount = r2(known.reduce((a, s) => a + Number(s[`${kind}_amount`]), 0));
  const unknownShifts = shifts.length - known.length;
  return unknownShifts ? { count: known.length ? count : null, amount: known.length ? amount : null, unknownShifts } : { count, amount, unknownShifts: 0 };
}
