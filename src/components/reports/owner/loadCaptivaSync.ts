import { supabase } from "@/integrations/supabase/client";
import { GPF_STORE, RECENT_DAYS, addDays, type Fetched, type SyncDayRef, type SyncSourceRow } from "@/lib/captivaSync";

export interface CaptivaSyncData { sources: SyncSourceRow[]; payments: Fetched<Set<string>>; gpf: Fetched<SyncDayRef[]>; readAt: string }
const PAGE = 1000, COLS = "id,restaurant_id,location_id,store_id,trading_date,official_gross,official_orders,journal_coverage,observed_at";
/** Locally typed adapter: these two are not in the generated types. Read-only. */
const untyped = (name: string) => (supabase as any).from(name);
const failed = (e: any): "unavailable" | "denied" | "error" =>
  e?.code === "PGRST205" || e?.code === "42P01" || /could not find the table|does not exist/i.test(e?.message ?? "") ? "unavailable"
    : e?.code === "42501" || /permission denied/i.test(e?.message ?? "") ? "denied" : "error";

async function pages<T>(run: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>): Promise<T[]> {
  const out: T[] = [];
  for (let o = 0; ; o += PAGE) {
    const r = await run(o, o + PAGE - 1); if (r.error) throw r.error;
    out.push(...(r.data ?? [])); if ((r.data ?? []).length < PAGE) return out;
  }
}

/**
 * Narrow, read-only reads under the existing row security: the daily snapshots for the selected dates and the last
 * few days (for yesterday and the latest complete day), which snapshots have owner payment detail, and which GPF
 * days have an order breakdown. No orders, customers, staff or product rows are loaded.
 */
export async function loadCaptivaSync(rid: string, loc: string | null, start: string, end: string, today: string): Promise<CaptivaSyncData> {
  const sourcesFor = (from: string, to: string) => pages<SyncSourceRow>((a, b) => {
    let q = supabase.from("pos_captiva_daily_sources").select(COLS).eq("restaurant_id", rid).gte("trading_date", from).lte("trading_date", to).order("trading_date").order("id").range(a, b);
    if (loc) q = q.eq("location_id", loc);
    return q as any;
  });
  const side = async <T,>(read: () => Promise<T>): Promise<Fetched<T>> => { try { return { state: "ok", value: await read() }; } catch (e) { return { state: failed(e) }; } };
  const [inRange, recent, payments] = await Promise.all([
    sourcesFor(start, end), sourcesFor(addDays(today, -RECENT_DAYS), today),
    side(async () => new Set((await pages<{ source_id: string }>((a, b) => {
      let q = untyped("pos_owner_payment_days").select("source_id").eq("restaurant_id", rid).gte("trading_date", start).lte("trading_date", end).order("trading_date").order("source_id").range(a, b);
      if (loc) q = q.eq("location_id", loc);
      return q;
    })).map((r) => r.source_id))),
  ]);
  const sources = [...new Map([...inRange, ...recent].map((r) => [r.id, r])).values()];
  const gpfLocs = [...new Set(sources.filter((r) => r.store_id === GPF_STORE).map((r) => r.location_id))];
  const gpf: Fetched<SyncDayRef[]> = gpfLocs.length !== 1 ? { state: "ok", value: [] } : await side(() => pages<SyncDayRef>((a, b) =>
    untyped("gpf_order_breakdown").select("restaurant_id,location_id,trading_date").eq("restaurant_id", rid).eq("location_id", gpfLocs[0]).gte("trading_date", start).lte("trading_date", end).order("trading_date").range(a, b)));
  return { sources, payments, gpf, readAt: new Date().toISOString() };
}

/** Which snapshots have product detail: one single-row existence read per snapshot, a few at a time. Product rows themselves are never loaded. */
export async function loadProductPresence(rid: string, sourceIds: string[], onProgress?: (done: number) => void): Promise<Set<string>> {
  const found = new Set<string>(); let next = 0, done = 0;
  const worker = async () => {
    while (next < sourceIds.length) {
      const id = sourceIds[next++];
      const r = await supabase.from("pos_captiva_product_observations").select("source_id").eq("restaurant_id", rid).eq("source_id", id).limit(1);
      if (r.error) throw r.error;
      if (r.data.length) found.add(id);
      onProgress?.(++done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, sourceIds.length) }, worker));
  return found;
}
