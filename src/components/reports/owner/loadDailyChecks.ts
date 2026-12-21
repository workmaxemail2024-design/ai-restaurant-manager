import { supabase } from "@/integrations/supabase/client";
import { lateDaysToLoad, type JournalChange } from "@/lib/dailyChecks";
import { loadOwnerPayments, type OwnerPaymentData } from "./loadOwnerPayments";
import { loadRangeSheets, type MonthSheets } from "./cashSheetStore";

export interface DailyChecksData { sheets: MonthSheets; journal: JournalChange[]; earlier: OwnerPaymentData | null; earlierDays: { location_id: string; date: string }[] }
const COLS = "location_id,trading_date,source_event_key,event_code,source_date_text,source_time_text,source_operator,original_amount";

/**
 * Read-only extras for Daily checks, all under the existing row security:
 *  - the owner's saved cash sheets for the period,
 *  - every void / refund journal event up to the period's end (a change made in the period can belong to an earlier trading day),
 *  - the payment detail of those earlier trading days only.
 */
export async function loadDailyChecks(rid: string, loc: string | null, locationIds: string[], start: string, end: string): Promise<DailyChecksData> {
  const journal: JournalChange[] = [];
  const read = async () => {
    for (let o = 0; ; o += 1000) {
      let q = supabase.from("pos_exception_events").select(COLS).eq("restaurant_id", rid).in("event_code", ["VOID", "REFUND"]).lte("trading_date", end).order("trading_date").order("id").range(o, o + 999);
      if (loc) q = q.eq("location_id", loc);
      const r = await q; if (r.error) throw r.error;
      journal.push(...(r.data as unknown as JournalChange[])); if (r.data.length < 1000) break;
    }
  };
  const [sheets] = await Promise.all([loadRangeSheets(rid, locationIds, start, end), read()]);
  const earlierDays = lateDaysToLoad(journal, locationIds, start, end);
  const dates = [...new Set(earlierDays.map((d) => d.date))];
  const earlier = dates.length ? await loadOwnerPayments(rid, loc, start, end, undefined, dates) : null;
  return { sheets, journal, earlier, earlierDays };
}
