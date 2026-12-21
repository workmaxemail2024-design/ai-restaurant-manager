import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useRestaurant } from "@/contexts/RestaurantContext";
import { useOperationalSales } from "@/hooks/useOperationalSales";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/currency";
import { buildGpfBreakdown, readBreakdownPages, SERVICE_NAMES, PROVIDER_NAMES, type BreakdownRow } from "./gpfBreakdownModel";

// Narrow read-only adapter for the independently deployed view; generated types may lag.
interface BreakdownQuery extends PromiseLike<{ data: BreakdownRow[] | null; error: { code?: string } | null }> {
  select(columns: string): BreakdownQuery;
  eq(column: string, value: string): BreakdownQuery;
  gte(column: string, value: string): BreakdownQuery;
  lte(column: string, value: string): BreakdownQuery;
  order(column: string, options: { ascending: boolean }): BreakdownQuery;
  range(from: number, to: number): BreakdownQuery;
}
const view = () => (supabase as unknown as { from(name: "gpf_order_breakdown"): BreakdownQuery }).from("gpf_order_breakdown");

export function GpfOrderBreakdown({ start, end, locationId }: { start: string; end: string; locationId: string }) {
  const { currentRestaurant } = useRestaurant();
  const restaurantId = currentRestaurant?.id;
  const operational = useOperationalSales(start, end, locationId);
  const query = useQuery({
    queryKey: ["gpf-order-breakdown", restaurantId, locationId, start, end], enabled: !!restaurantId,
    staleTime: 30_000, retry: 1,
    queryFn: () => readBreakdownPages(async (offset, size) => await view()
      .select("restaurant_id,location_id,trading_date,official_orders,official_gross,breakdown")
      .eq("restaurant_id", restaurantId!).eq("location_id", locationId).gte("trading_date", start).lte("trading_date", end)
      .order("trading_date", { ascending: true }).range(offset, offset + size - 1)),
  });
  const data = operational.data && query.data && restaurantId
    ? buildGpfBreakdown(query.data.rows, operational.data.days, restaurantId, locationId, start, end) : null;
  return <GpfOrderBreakdownView data={data} loading={query.isLoading || operational.isLoading}
    error={query.isError || operational.isError} awaiting={query.data?.state === "awaiting"} onRetry={() => { void query.refetch(); void operational.refetch(); }} />;
}

type Model = ReturnType<typeof buildGpfBreakdown>;
export function GpfOrderBreakdownView({ data, loading = false, error = false, awaiting = false, onRetry }: {
  data: Model | null; loading?: boolean; error?: boolean; awaiting?: boolean; onRetry?: () => void;
}) {
  const money = (cents: number) => formatCurrency(cents / 100);
  return <section aria-label="Order breakdown" className="min-w-0 rounded-lg border border-border bg-card p-3 sm:p-4">
    <div className="flex flex-wrap items-baseline justify-between gap-1">
      <h3 className="text-base font-semibold">Order breakdown</h3>
      <span className="text-xs text-muted-foreground">Gourmet Pizza Factory</span>
    </div>
    <p className="mt-1 text-xs text-muted-foreground">A breakdown of the sales above, not additional revenue. Captiva figures remain provisional.</p>
    <p className="mt-1 text-xs text-muted-foreground">Takeaway and Collection are separate Captiva order types (TAKE and COL).</p>
    {error ? <div role="alert" className="mt-3 text-sm"><p>Order detail could not be loaded. No breakdown amounts are shown; missing detail is not zero.</p><Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>Try again</Button></div>
      : loading || !data ? <p className="mt-3 text-sm text-muted-foreground">Loading order detail…</p>
      : <>
        <p className="mt-3 text-sm font-medium">Breakdown available for {data.covered} of {data.selected} selected days{data.covered < data.selected ? " — partial coverage" : ""}.</p>
        {data.covered < data.selected && <div className="mt-1 space-y-1 text-xs text-muted-foreground">
          <p>Not covered: {data.uncoveredOrders == null ? "orders unavailable" : `${data.uncoveredOrders.toLocaleString()} known orders`} · {data.uncoveredCents == null ? "gross unavailable" : `${money(data.uncoveredCents)} known gross`}.</p>
          {!!(data.unknownOrdersDays || data.unknownGrossDays) && <p>Unknown: orders on {data.unknownOrdersDays} days; gross on {data.unknownGrossDays} days. Known amounts are partial, not a full-period total.</p>}
          <p>{data.missingDates.length} days awaiting detail · {data.issues.length} days excluded from this breakdown.</p>
        </div>}
        {!data.covered ? <div className="mt-3 rounded-md bg-secondary/40 p-3 text-sm">
          {awaiting ? "Awaiting order detail — the breakdown view is not available yet." : "Awaiting valid order detail for the selected days."} Sales totals above are unchanged.
          {awaiting && <Button variant="outline" size="sm" className="mt-2 block" onClick={onRetry}>Check again</Button>}
        </div> : <>
          <div className="mt-3 space-y-1">{data.totals.map(t => {
            const percent = data.cents! > 0 ? t.cents / data.cents! * 100 : null;
            return <details key={t.service} className="rounded-md border border-border">
              <summary className="cursor-pointer px-3 py-2 text-sm marker:text-muted-foreground">
                <span className="inline-grid w-[calc(100%_-_1rem)] grid-cols-[1fr_auto] gap-x-2 gap-y-1 align-middle">
                  <span className="font-medium">{SERVICE_NAMES[t.service]}</span><span className="tabular-nums">{money(t.cents)}</span>
                  <span className="text-xs text-muted-foreground">{t.orders.toLocaleString()} orders</span>
                  <span className="text-right text-xs text-muted-foreground">{percent == null ? "Share unavailable (zero sales)" : `${percent.toFixed(1)}% of covered sales`}</span>
                  <span className="col-span-2 h-1 overflow-hidden rounded-full bg-secondary" aria-hidden="true"><span className="block h-full rounded-full bg-primary" style={{ width: `${percent ?? 0}%` }} /></span>
                </span>
              </summary>
              <div className="space-y-2 border-t border-border px-3 py-2 text-xs">
                <p className="text-muted-foreground">Order source — covered days only</p>
                {!t.providers.length ? <p>No source rows recorded for this service.</p> : t.providers.map(p => <div key={p.provider} className="flex flex-wrap justify-between gap-2"><span>{PROVIDER_NAMES[p.provider]}</span><span className="tabular-nums">{p.orders.toLocaleString()} orders · {money(p.cents)}</span></div>)}
              </div>
            </details>;
          })}</div>
          <div className="mt-2 flex flex-wrap justify-between gap-2 rounded-md bg-secondary/40 px-3 py-2 text-sm font-semibold"><span>Total for {data.covered} covered days (including unclassified)</span><span className="tabular-nums">{data.orders?.toLocaleString()} orders · {money(data.cents!)}</span></div>
          <p className="mt-1 text-xs text-muted-foreground">Sales shares use covered days only{data.covered < data.selected ? ", not the full selected period" : ""}. Payment splits are not added again.</p>
        </>}
        {!!data.issues.length && <details className="mt-3 text-xs"><summary className="cursor-pointer font-medium">Review {data.issues.length} excluded days</summary><ul className="mt-2 space-y-1">{data.issues.map(i => <li key={i.date}>{i.date}: {i.reason}</li>)}</ul></details>}
      </>}
  </section>;
}