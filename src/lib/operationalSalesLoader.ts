/**
 * Read-only loader for the shared operational daily sales calculation
 * (src/lib/operationalSales.ts). Reads the RLS-protected `captiva_location_days`
 * view (latest Captiva row per location + trading day) in deterministic pages
 * and the existing canonical posted revenue. Writes nothing.
 */
import { supabase } from "@/integrations/supabase/client";
import { loadCanonicalRevenue, type CanonicalRevenueLoad } from "@/lib/canonicalRevenueLoader";
import { buildOperationalDays, summarizeOperational, type CaptivaDayRow, type OperationalDay, type OperationalSummary } from "@/lib/operationalSales";
import { readAllProductPages } from "@/lib/productsSold";

export interface OperationalSalesLoad {
  days: OperationalDay[];
  summary: OperationalSummary;
  locations: Array<{ id: string; name: string }>;
  posted: CanonicalRevenueLoad;
  start: string;
  end: string;
}

/** Today's trading date in Ireland, where the restaurants trade. */
export function tradingToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Dublin", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export async function loadOperationalSales(
  restaurantId: string, locationId: string | null, start: string, end: string, today = tradingToday(),
): Promise<OperationalSalesLoad> {
  const locations = await readAllProductPages<{ id: string; name: string }>(async (offset, size) => {
    let q = supabase.from("locations").select("id,name").eq("restaurant_id", restaurantId).order("id").range(offset, offset + size - 1);
    if (locationId) q = q.eq("id", locationId);
    return await q;
  });
  const locationIds = locations.map((l) => l.id);
  const [captiva, posted] = await Promise.all([
    locationIds.length
      ? readAllProductPages<CaptivaDayRow>(async (offset, size) => await (supabase.from("captiva_location_days") as any)
          .select("restaurant_id,location_id,trading_date,official_gross,official_orders,reconciliation_state")
          .eq("restaurant_id", restaurantId).in("location_id", locationIds)
          .gte("trading_date", start).lte("trading_date", end)
          .order("trading_date", { ascending: true }).order("location_id", { ascending: true }).range(offset, offset + size - 1))
      : Promise.resolve([] as CaptivaDayRow[]),
    loadCanonicalRevenue(restaurantId, locationId, start, end),
  ]);
  const days = buildOperationalDays({
    restaurantId, locationIds, start, end, today, captiva,
    posted: posted.days,
    postedOrders: posted.posDays,
    manualOrders: posted.ledger,
  });
  return { days, summary: summarizeOperational(days), locations, posted, start, end };
}
