import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { PageLayout } from "@/components/common/PageLayout";
import { DateRangeSelector } from "@/components/DateRangeSelector";
import { Button } from "@/components/ui/button";
import { OwnerControlsView, type OwnerView } from "@/components/reports/owner/OwnerControlsView";
import { CashSheets } from "@/components/reports/owner/CashSheets";
import { CaptivaSyncPanel } from "@/components/reports/owner/CaptivaSyncPanel";
import { DailyChecks } from "@/components/reports/owner/DailyChecks";
import { loadDailyChecks } from "@/components/reports/owner/loadDailyChecks";
import { CHECK_FILTERS, buildDailyChecks, buildLateChanges, snapshotHistory, type CheckFilter } from "@/lib/dailyChecks";
import { loadOperationalSales } from "@/lib/operationalSalesLoader";
import { loadOwnerPayments } from "@/components/reports/owner/loadOwnerPayments";
import { loadTillEvents } from "@/components/reports/removed/loadTillEvents";
import { useDateRange } from "@/contexts/DateRangeContext";
import { useLocation } from "@/contexts/LocationContext";
import { useRestaurant } from "@/contexts/RestaurantContext";
import { useLocations } from "@/hooks/useLocations";
import { useOwnerAccess } from "@/hooks/useOwnerAccess";
import { formatCurrency } from "@/lib/currency";
import { formatOrdinalRange } from "@/lib/ordinalDate";
import { buildOwnerDays, buildRefundQueue, dailyTotals } from "@/lib/ownerControls";
import { cleanTillEvents, isoDays } from "@/lib/removedItems";

const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const VIEWS: OwnerView[] = ["refunds", "payments", "cash", "checks"];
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
  // Daily checks: read-only extras, loaded only when that view is open. Sales reuse the shared operational daily sales read.
  const wantChecks = view === "checks" && !!rid && access.isOwner;
  const ops = useQuery({
    queryKey: ["operational-sales", rid, selectedLocationId ?? "all", start, end],
    enabled: wantChecks, staleTime: 30000, queryFn: () => loadOperationalSales(rid!, selectedLocationId ?? null, start, end),
  });
  const cq = useQuery({
    queryKey: ["owner-daily-checks", rid, selectedLocationId ?? "all", start, end, scopeIds.join()],
    enabled: wantChecks && scopeIds.length > 0, staleTime: 60000, queryFn: () => loadDailyChecks(rid!, selectedLocationId ?? null, scopeIds, start, end),
  });
  const checkData = useMemo(() => {
    if (!q.data || !cq.data || ops.isLoading) return null;
    const e = cq.data.earlier;
    const earlier = e ? cq.data.earlierDays.flatMap((d) => buildOwnerDays([d.date], [d.location_id], e.latest, e.detail, today)) : [];
    const { changes, undated } = buildLateChanges(cq.data.journal, [...days, ...earlier], scopeIds);
    const checks = buildDailyChecks({
      dates: isoDays(start, end), locationIds: scopeIds, today, ownerDays: days, sales: ops.data?.days ?? null,
      sheets: cq.data.sheets.state === "ok" ? cq.data.sheets.rows : null, snapshots: snapshotHistory(q.data.pay.rows), late: changes, queue: buildRefundQueue(days),
    });
    return { checks, changes, undated };
  }, [q.data, cq.data, ops.isLoading, ops.data, days, scopeIds, start, end, today]);
  const checkFilter = (CHECK_FILTERS.includes(params.get("check") as CheckFilter) ? params.get("check") : "attention") as CheckFilter;
  const checkFocus = ISO.test(params.get("checkDate") ?? "") && params.get("checkLoc") ? { loc: params.get("checkLoc")!, date: params.get("checkDate")! } : null;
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
    {!focus && rid && <CaptivaSyncPanel restaurantId={rid} locationId={selectedLocationId ?? null} scopeIds={scopeIds} locations={locations} start={range.startDate} end={range.endDate} onView={(v) => setParam({ view: v })} />}
    {view !== "cash" && q.isLoading && <p role="status" className="text-sm">Loading payment detail{progress[1] ? ` — ${progress[0]} of ${progress[1]} days` : ""}…</p>}
    {view !== "cash" && q.isError && <div role="alert" className="space-y-2 rounded-lg border border-destructive p-3 text-sm"><p>Payment detail could not be loaded, so nothing is shown rather than zeros.</p><Button variant="outline" className="min-h-11" onClick={() => q.refetch()}>Try again</Button></div>}
    {(q.data || view === "cash") && <OwnerControlsView key={`${start}|${end}|${selectedLocationId ?? "all"}`}
      days={days} journalEvents={journalEvents} locations={locations} rangeLabel={formatOrdinalRange(start, end)} detailState={q.data?.pay.detailState ?? "ok"}
      focus={focus} onClearFocus={() => setParam({ event: null, loc: null, date: null })}
      view={view} onView={(v) => setParam({ view: v === "refunds" ? null : v })}
      checks={<DailyChecks checks={checkData?.checks ?? []} late={checkData?.changes ?? []} undated={checkData?.undated ?? 0} locations={locations.filter((l) => scopeIds.includes(l.id))}
        rangeLabel={formatOrdinalRange(start, end)} start={start} end={end} loading={!checkData && !cq.isError} error={cq.isError} onRetry={() => cq.refetch()}
        salesError={ops.isError} sheetsState={cq.data?.sheets.state ?? "ok"} filter={checkFilter} lateBy={params.get("lateBy") === "trading" ? "trading" : "event"} focus={checkFocus}
        onParam={setParam} onShowDay={(d) => range.setCustomRange(d, d)} />}
      cashCheck={<CashSheets key={`${rid}|${scopeIds.join()}`} restaurantId={rid!} ownerId={user?.id ?? ""} locations={locations.filter((l) => scopeIds.includes(l.id))} defaultDate={end > today ? today : end} suggest={suggest} />}
    />}
  </>;
  return <PageLayout title="Owner Controls" subtitle="Check each day's cash, bank, card and voucher evidence, review refund records against payments and keep your nightly cash sheets. The review is read-only; cash sheets are stored only when you press Save sheet. Nothing here changes a report.">
    <div className="min-w-0 space-y-4">{body}</div>
  </PageLayout>;
}
