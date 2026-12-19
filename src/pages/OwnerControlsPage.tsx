import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { PageLayout } from "@/components/common/PageLayout";
import { DateRangeSelector } from "@/components/DateRangeSelector";
import { Button } from "@/components/ui/button";
import { OwnerControlsView, type OwnerView } from "@/components/reports/owner/OwnerControlsView";
import { CashSheets } from "@/components/reports/owner/CashSheets";
import { loadOwnerPayments } from "@/components/reports/owner/loadOwnerPayments";
import { loadTillEvents } from "@/components/reports/removed/loadTillEvents";
import { useDateRange } from "@/contexts/DateRangeContext";
import { useLocation } from "@/contexts/LocationContext";
import { useRestaurant } from "@/contexts/RestaurantContext";
import { useLocations } from "@/hooks/useLocations";
import { useOwnerAccess } from "@/hooks/useOwnerAccess";
import { formatCurrency } from "@/lib/currency";
import { formatOrdinalRange } from "@/lib/ordinalDate";
import { buildOwnerDays, dailyTotals } from "@/lib/ownerControls";
import { cleanTillEvents, isoDays } from "@/lib/removedItems";

const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const VIEWS: OwnerView[] = ["refunds", "payments", "cash"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Owner Controls: read-only payment review plus the owner's own cash sheets (saved as revisions). Changes no accounting total, report or export. */
export default function OwnerControlsPage() {
  const { currentRestaurant, user } = useRestaurant();
  const { selectedLocationId } = useLocation();
  const range = useDateRange();
  const { data: locations = [] } = useLocations();
  const access = useOwnerAccess();
  const [params, setParams] = useSearchParams();
  const [progress, setProgress] = useState<[number, number]>([0, 0]);
  const rid = currentRestaurant?.id;
  const view = (VIEWS.includes(params.get("view") as OwnerView) ? params.get("view") : "refunds") as OwnerView;
  const focusDate = ISO.test(params.get("date") ?? "") ? params.get("date")! : null;
  const focusEvent = params.get("event");
  const focusLoc = params.get("loc");
  const focus = focusEvent ? { event: focusEvent, loc: focusLoc, date: focusDate } : null;
  const start = focus && focusDate ? focusDate : range.startDate, end = focus && focusDate ? focusDate : range.endDate;
  const scopeIds = useMemo(() => selectedLocationId ? [selectedLocationId] : locations.map((l) => l.id), [selectedLocationId, locations]);
  const today = todayIso();

  const q = useQuery({
    queryKey: ["owner-controls", rid, selectedLocationId ?? "all", start, end],
    enabled: !!rid && access.isOwner, staleTime: 60000,
    queryFn: async () => {
      const [pay, till] = await Promise.all([
        loadOwnerPayments(rid!, selectedLocationId ?? null, start, end, (a, b) => setProgress([a, b])),
        loadTillEvents(rid!, selectedLocationId ?? null, start, end),
      ]);
      return { pay, events: till.events };
    },
  });
  const days = useMemo(() => q.data ? buildOwnerDays(isoDays(start, end), scopeIds, q.data.pay.latest, q.data.pay.detail, today) : [], [q.data, start, end, scopeIds, today]);
  const journalEvents = useMemo(() => q.data ? cleanTillEvents(q.data.events, scopeIds, start, end) : [], [q.data, scopeIds, start, end]);
  const setParam = (patch: Record<string, string | null>) => setParams((prev) => { const n = new URLSearchParams(prev); Object.entries(patch).forEach(([k, v]) => v == null ? n.delete(k) : n.set(k, v)); return n; }, { replace: true });

  const suggest = (loc: string, date: string) => {
    const d = days.find((x) => x.location_id === loc && x.date === date);
    if (!d) return { cents: null, note: "Till suggestion unavailable: this date is outside the report period loaded on this page." };
    if (d.state !== "ready") return { cents: null, note: `Till suggestion unavailable: ${d.state === "pending" ? "payment detail pending" : "journal unavailable"} for this day.` };
    const cash = dailyTotals(d.orders).standard.cash;
    if (cash.noAmount) return { cents: null, note: `Till suggestion unavailable: ${cash.noAmount} cash row${cash.noAmount === 1 ? "" : "s"} have no amount.` };
    return { cents: cash.cents, note: `Till recorded ${formatCurrency(cash.cents / 100)} in ${cash.count} standard cash row${cash.count === 1 ? "" : "s"} for the whole day (not one shift). It is never filled in for you — check it first.` };
  };

  let body;
  if (access.isLoading) body = <p role="status">Checking access…</p>;
  else if (!access.isOwner) body = <p>Owner Controls is available only to an active Owner with full access.</p>;
  else body = <>
    <div className="flex flex-wrap items-center gap-2">
      {focus && focusDate ? <span className="text-sm">Showing the linked event's day only.</span> : <DateRangeSelector weekStartsOn={1} />}
    </div>
    {view !== "cash" && q.isLoading && <p role="status" className="text-sm">Loading payment detail{progress[1] ? ` — ${progress[0]} of ${progress[1]} days` : ""}…</p>}
    {view !== "cash" && q.isError && <div role="alert" className="space-y-2 rounded-lg border border-destructive p-3 text-sm"><p>Payment detail could not be loaded, so nothing is shown rather than zeros.</p><Button variant="outline" className="min-h-11" onClick={() => q.refetch()}>Try again</Button></div>}
    {(q.data || view === "cash") && <OwnerControlsView key={`${start}|${end}|${selectedLocationId ?? "all"}`}
      days={days} journalEvents={journalEvents} locations={locations} rangeLabel={formatOrdinalRange(start, end)} detailState={q.data?.pay.detailState ?? "ok"}
      focus={focus} onClearFocus={() => setParam({ event: null, loc: null, date: null })}
      view={view} onView={(v) => setParam({ view: v === "refunds" ? null : v })}
      cashCheck={<CashSheets key={`${rid}|${scopeIds.join()}`} restaurantId={rid!} ownerId={user?.id ?? ""} locations={locations.filter((l) => scopeIds.includes(l.id))} defaultDate={end > today ? today : end} suggest={suggest} />}
    />}
  </>;
  return <PageLayout title="Owner Controls" subtitle="Review refund records against payments and keep your nightly cash sheets. The review is read-only; cash sheets are stored only when you press Save sheet. Nothing here changes a report.">
    <div className="min-w-0 space-y-4">{body}</div>
  </PageLayout>;
}
