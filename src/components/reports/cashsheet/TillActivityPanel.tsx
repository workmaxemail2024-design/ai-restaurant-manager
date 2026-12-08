import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { eachDayOfInterval, parseISO, format } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useRestaurant } from "@/contexts/RestaurantContext";
import { useLocation } from "@/contexts/LocationContext";
import { useDateRange } from "@/contexts/DateRangeContext";
import { useLocations } from "@/hooks/useLocations";
import { formatCurrency } from "@/lib/currency";
import { formatOrdinalRange } from "@/lib/ordinalDate";
import { readAllProductPages } from "@/lib/productsSold";
import { summariseTillActivity, kindOf, TILL_KIND_LABEL, TILL_VALUE_LABEL, type TillEvent, type TillEventKind } from "@/lib/tillActivity";

const sb = supabase as any;
const PAGE = 100;

/** Read-only: Captiva journal exceptions + source coverage. Never feeds revenue or accounting totals. */
export function TillActivityPanel() {
  const { currentRestaurant } = useRestaurant();
  const restaurantId = currentRestaurant?.id;
  const { selectedLocationId } = useLocation();
  const { startDate, endDate } = useDateRange();
  const { data: locations = [] } = useLocations();
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);

  const { data, isLoading, error } = useQuery({
    queryKey: ["till-activity", restaurantId, selectedLocationId ?? "all", startDate, endDate], enabled: !!restaurantId,
    queryFn: async () => {
      const scope = (q: any) => { q = q.eq("restaurant_id", restaurantId); return selectedLocationId ? q.eq("location_id", selectedLocationId) : q; };
      const events = await readAllProductPages<TillEvent>(async (o, s) => await scope(sb.from("pos_exception_events")
        .select("id,location_id,trading_date,event_code,source_event_key,source_operator,source_time_text,original_amount,removed_item_count"))
        .gte("trading_date", startDate).lte("trading_date", endDate).order("trading_date").order("source_time_text").order("id").range(o, o + s - 1));
      const sources = await readAllProductPages<any>(async (o, s) => await scope(sb.from("pos_captiva_daily_sources").select("location_id,trading_date,journal_coverage"))
        .gte("trading_date", startDate).lte("trading_date", endDate).order("trading_date").order("location_id").range(o, o + s - 1));
      return { events, sources };
    },
  });

  const locIds = selectedLocationId ? [selectedLocationId] : locations.map((l: any) => l.id);
  const days = useMemo(() => eachDayOfInterval({ start: parseISO(startDate), end: parseISO(endDate) }).map(d => format(d, "yyyy-MM-dd")), [startDate, endDate]);
  const summary = useMemo(() => data ? summariseTillActivity(days, locIds, data.events, data.sources) : [], [data, days, locIds.join()]);
  const locName = (id: string) => locations.find((l: any) => l.id === id)?.name ?? "Location";

  const list = useMemo(() => {
    if (!open || !data) return [];
    const [loc, kind] = open.split("|");
    return data.events.filter(e => e.location_id === loc && kindOf(e.event_code) === kind);
  }, [open, data]);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Till activity</CardTitle>
        <p className="text-xs text-muted-foreground mt-0.5">{formatOrdinalRange(startDate, endDate)} · Captiva journal exceptions already received. Shown for review only — not added to or taken from any totals.</p>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {isLoading ? <p className="text-muted-foreground">Loading till activity…</p> : error ? <p className="text-destructive">Could not load till activity. Nothing is shown as zero.</p> : summary.map(loc => (
          <div key={loc.location_id} className="border rounded-md p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{locName(loc.location_id)}</span>
              <Badge variant={loc.complete ? "default" : "outline"}>{loc.complete ? "Journal read for every day" : `Journal read ${loc.journalDays} of ${loc.days} day${loc.days === 1 ? "" : "s"}`}</Badge>
              {loc.dashboardOnlyDays > 0 && <Badge variant="outline">{loc.dashboardOnlyDays} dashboard-only day{loc.dashboardOnlyDays === 1 ? "" : "s"} — exceptions unknown</Badge>}
              {loc.noSourceDays > 0 && <Badge variant="outline">{loc.noSourceDays} day{loc.noSourceDays === 1 ? "" : "s"} with no Captiva data</Badge>}
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              {loc.kinds.map(k => {
                const key = `${loc.location_id}|${k.kind}`;
                const zero = k.count === 0;
                return (
                  <button key={k.kind} type="button" disabled={zero} onClick={() => { setOpen(open === key ? null : key); setShown(PAGE); }}
                    className={`rounded-md border p-2 text-left ${open === key ? "border-primary" : ""} ${zero ? "opacity-70" : "hover:bg-muted/50"}`}>
                    <p className="text-[11px] text-muted-foreground">{TILL_KIND_LABEL[k.kind]}</p>
                    <p className="font-semibold">{zero && !loc.complete ? "0 found · coverage incomplete" : k.count}</p>
                    {k.items != null && k.count > 0 && <p className="text-[11px]">{k.items} item{k.items === 1 ? "" : "s"} removed · value not in journal</p>}
                    {k.knownValue != null && k.count > 0 && <p className="text-[11px]">{TILL_VALUE_LABEL[k.kind]}: {formatCurrency(k.knownValue)}{k.unknownValue ? ` · ${k.unknownValue} unknown` : ""}</p>}
                    {k.kind === "SERCHG" && k.count > 0 && <p className="text-[11px]">Value not in journal</p>}
                  </button>
                );
              })}
            </div>
            {open?.startsWith(loc.location_id + "|") && (
              <div className="border rounded-md divide-y text-xs">
                {list.slice(0, shown).map(e => {
                  const kind = kindOf(e.event_code) as TillEventKind;
                  return (
                    <div key={e.id} className="px-2 py-1.5 flex flex-wrap gap-x-3">
                      <span className="font-medium">{format(parseISO(e.trading_date), "EEE do MMM")} {e.source_time_text ?? "time unknown"}</span>
                      <span>Login: {e.source_operator ?? "not recorded"}</span>
                      {kind === "REMITEMS" && <span>{e.removed_item_count ?? "?"} item(s)</span>}
                      {TILL_VALUE_LABEL[kind] && <span>{TILL_VALUE_LABEL[kind]}: {e.original_amount != null ? formatCurrency(Number(e.original_amount)) : "unknown"}</span>}
                    </div>
                  );
                })}
                {list.length > shown && <div className="p-2"><Button size="sm" variant="ghost" className="h-10" onClick={() => setShown(shown + PAGE)}>Show more ({list.length - shown} left)</Button></div>}
                {open.endsWith("|VOID") && <p className="p-2 text-muted-foreground">Full void detail, items, till history and reviews: Reports → Voids tab.</p>}
              </div>
            )}
          </div>
        ))}
        <div className="rounded-md border border-dashed p-3 text-xs text-muted-foreground space-y-1">
          <p className="font-medium text-foreground">Not available automatically</p>
          <p>Cash drawer opens and other drawer/security events, cash movements (payouts/drawings, pay-ins, cash drops) and a tender feed are not part of the Captiva data this app receives — Captiva documents no endpoint for them, so none is called. Cash movements and payment types shown below come only from imported cash sheets.</p>
        </div>
      </CardContent>
    </Card>
  );
}
