import { supabase } from "@/integrations/supabase/client";
import { latestSources, type PaymentDayRow, type SourceRow } from "@/lib/ownerControls";
import type { SnapshotRow } from "@/lib/dailyChecks";

export interface OwnerPaymentData { /** Every stored snapshot in the period, for previous-vs-current official figures. */ rows: SnapshotRow[]; latest: Map<string, SourceRow>; detail: Map<string, PaymentDayRow>; detailState: "ok" | "not_available" | "not_authorised" }
const BATCH = 4;

/** Locally typed adapter: `pos_owner_payment_days` is not in the generated types. Read-only. */
const paymentDays = () => (supabase as any).from("pos_owner_payment_days");
const missingTable = (e: any) => e?.code === "PGRST205" || e?.code === "42P01" || /could not find the table|does not exist/i.test(e?.message ?? "");
const denied = (e: any) => e?.code === "42501" || /permission denied/i.test(e?.message ?? "");

/**
 * Latest daily source per location+date (all pages), then the payment detail for the complete ones only,
 * a few days per request because each row carries a large JSON document.
 */
const SOURCE_COLS = "id,location_id,trading_date,journal_coverage,observed_at,journal_standard_payments,official_gross,official_orders";
export async function loadOwnerPayments(rid: string, loc: string | null, start: string, end: string, onProgress?: (done: number, total: number) => void, dates?: string[]): Promise<OwnerPaymentData> {
  const rows: SnapshotRow[] = [];
  for (let o = 0; ; o += 1000) {
    let q = supabase.from("pos_captiva_daily_sources").select(SOURCE_COLS).eq("restaurant_id", rid).order("trading_date").order("id").range(o, o + 999);
    q = dates ? q.in("trading_date", dates) : q.gte("trading_date", start).lte("trading_date", end);
    if (loc) q = q.eq("location_id", loc);
    const r = await q; if (r.error) throw r.error;
    rows.push(...(r.data as SnapshotRow[])); if (r.data.length < 1000) break;
  }
  const latest = latestSources(rows as SourceRow[]);
  const ids = [...latest.values()].filter((s) => s.journal_coverage === "complete").map((s) => s.id);
  const detail = new Map<string, PaymentDayRow>();
  for (let i = 0; i < ids.length; i += BATCH) {
    onProgress?.(i, ids.length);
    const r = await paymentDays().select("source_id,restaurant_id,location_id,trading_date,orders").eq("restaurant_id", rid).in("source_id", ids.slice(i, i + BATCH));
    if (r.error) {
      if (missingTable(r.error)) return { rows, latest, detail: new Map(), detailState: "not_available" };
      if (denied(r.error)) return { rows, latest, detail: new Map(), detailState: "not_authorised" };
      throw r.error;
    }
    (r.data as PaymentDayRow[]).forEach((d) => detail.set(d.source_id, d));
  }
  onProgress?.(ids.length, ids.length);
  return { rows, latest, detail, detailState: "ok" };
}
