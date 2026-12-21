import { supabase } from "@/integrations/supabase/client";
import { saveFailure, type CashSheet, type SheetVersion } from "@/lib/ownerCashSheet";

const COLS = "restaurant_id,location_id,trading_date,revision,created_at,created_by,sheet";
/** Narrow, locally typed adapter: `owner_cash_sheet_versions` may not be in the generated types yet. Select and insert only. */
const versions = () => (supabase as any).from("owner_cash_sheet_versions");
export interface MonthSheets { rows: SheetVersion[]; state: "ok" | "not_available" | "not_allowed" }

/** Every revision for one location in one month (YYYY-MM), all pages. */
export async function loadMonthSheets(rid: string, loc: string, month: string): Promise<MonthSheets> {
  const [y, m] = month.split("-").map(Number), last = new Date(y, m, 0).getDate();
  const rows: SheetVersion[] = [];
  for (let o = 0; ; o += 1000) {
    const r = await versions().select(COLS).eq("restaurant_id", rid).eq("location_id", loc)
      .gte("trading_date", `${month}-01`).lte("trading_date", `${month}-${String(last).padStart(2, "0")}`)
      .order("trading_date").order("revision").range(o, o + 999);
    if (r.error) {
      const f = saveFailure(r.error);
      if (f === "not_available" || f === "not_allowed") return { rows: [], state: f };
      throw r.error;
    }
    rows.push(...(r.data as SheetVersion[])); if (r.data.length < 1000) break;
  }
  return { rows, state: "ok" };
}

/** Insert-only: a new revision row. The database sets the author and time; an existing revision is never changed. */
export async function saveSheetVersion(rid: string, loc: string, date: string, revision: number, sheet: CashSheet): Promise<SheetVersion> {
  const r = await versions().insert({ restaurant_id: rid, location_id: loc, trading_date: date, revision, sheet }).select(COLS).single();
  if (r.error) throw r.error;
  return r.data as SheetVersion;
}

/** Every revision for the given locations between two trading dates (inclusive), all pages. Read-only. */
export async function loadRangeSheets(rid: string, locationIds: string[], start: string, end: string): Promise<MonthSheets> {
  const rows: SheetVersion[] = [];
  if (!locationIds.length) return { rows, state: "ok" };
  for (let o = 0; ; o += 1000) {
    const r = await versions().select(COLS).eq("restaurant_id", rid).in("location_id", locationIds).gte("trading_date", start).lte("trading_date", end)
      .order("trading_date").order("location_id").order("revision").range(o, o + 999);
    if (r.error) {
      const f = saveFailure(r.error);
      if (f === "not_available" || f === "not_allowed") return { rows: [], state: f };
      throw r.error;
    }
    rows.push(...(r.data as SheetVersion[])); if (r.data.length < 1000) break;
  }
  return { rows, state: "ok" };
}
