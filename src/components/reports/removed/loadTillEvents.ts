import { supabase } from "@/integrations/supabase/client";
import type { StaffEvent } from "@/lib/removedItems";

const COLS = "id,location_id,trading_date,source_event_key,event_code,source_time_text,source_date_text,source_operator,original_amount,removed_item_count,journal_filename";
export interface TillEventData { events: StaffEvent[]; coverage: Map<string, string | null> }

/** Every exception event the signed-in user is allowed to read (existing row security), all pages, plus the latest journal coverage per location-day. */
export async function loadTillEvents(rid: string, loc: string | null, start: string | null, end: string | null): Promise<TillEventData> {
  const evs: StaffEvent[] = [];
  for (let o = 0; ; o += 1000) {
    let q = supabase.from("pos_exception_events").select(COLS).eq("restaurant_id", rid).order("trading_date").order("id").range(o, o + 999);
    if (loc) q = q.eq("location_id", loc);
    if (start) q = q.gte("trading_date", start);
    if (end) q = q.lte("trading_date", end);
    const r = await q; if (r.error) throw r.error;
    evs.push(...(r.data as unknown as StaffEvent[])); if (r.data.length < 1000) break;
  }
  const reviews = new Map<string, { review_status: string; resolution: string | null }>();
  for (let o = 0; evs.length; o += 1000) {
    let q = supabase.from("pos_exception_reviews").select("event_id,review_status,resolution").eq("restaurant_id", rid).order("id").range(o, o + 999);
    if (loc) q = q.eq("location_id", loc);
    const r = await q; if (r.error) throw r.error;
    r.data.forEach((x) => reviews.set(x.event_id, x)); if (r.data.length < 1000) break;
  }
  const coverage = new Map<string, string | null>();
  for (let o = 0; ; o += 1000) {
    let q = supabase.from("pos_captiva_daily_sources").select("location_id,trading_date,journal_coverage,observed_at,id").eq("restaurant_id", rid)
      .order("observed_at", { ascending: false }).order("id").range(o, o + 999);
    if (loc) q = q.eq("location_id", loc);
    if (start) q = q.gte("trading_date", start);
    if (end) q = q.lte("trading_date", end);
    const r = await q; if (r.error) throw r.error;
    r.data.forEach((s) => { const k = `${s.location_id}|${s.trading_date}`; if (!coverage.has(k)) coverage.set(k, s.journal_coverage); });
    if (r.data.length < 1000) break;
  }
  return { events: evs.map((e) => ({ ...e, review_status: reviews.get(e.id)?.review_status ?? null, resolution: reviews.get(e.id)?.resolution ?? null })), coverage };
}

export interface EventOrder {
  order_number: string | null; sale_date_text: string | null; sale_time_text: string | null; order_operator: string | null;
  void_reason: string | null; void_category: string | null;
  items: { id: string; line_index: number; quantity: number | null; description: string | null; product_id: string | null; line_value_not_loss: number | null }[];
  history: { id: string; event_index: number; date_text: string | null; time_text: string | null; code: string | null; operator: string | null; recorded_value: number | null }[];
}
/** Order journal for an event, only when the import recorded one for exactly this source event. */
export async function loadEventOrder(rid: string, e: StaffEvent): Promise<EventOrder | null> {
  const match = await supabase.from("pos_void_order_history").select("void_order_id").eq("restaurant_id", rid).eq("location_id", e.location_id).eq("source_event_key", e.source_event_key).limit(1);
  if (match.error) throw match.error;
  if (!match.data.length) return null;
  const r = await supabase.from("pos_void_orders")
    .select("order_number,sale_date_text,sale_time_text,order_operator,void_reason,void_category,pos_void_order_items(*),pos_void_order_history(*)")
    .eq("id", match.data[0].void_order_id).eq("location_id", e.location_id).single();
  if (r.error) throw r.error;
  const d = r.data as any;
  return { ...d, items: d.pos_void_order_items ?? [], history: d.pos_void_order_history ?? [] };
}
