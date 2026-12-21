import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { PermissionFilteredSidebar } from "@/components/dashboard/PermissionFilteredSidebar";
import { Header } from "@/components/dashboard/Header";
import { MetricCard } from "@/components/dashboard/MetricCard";
import { LocationCard } from "@/components/dashboard/LocationCard";
import { ActionRequiredPanel } from "@/components/dashboard/ActionRequiredPanel";
import { YesterdaySummaryWidget } from "@/components/dashboard/YesterdaySummaryWidget";
import { Euro, ShoppingBag, Users, Clock, MapPin, ChevronDown } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useOperationalSales } from "@/hooks/useOperationalSales";
import { groupOperational } from "@/lib/operationalSales";
import { aovText, coverageText, grossText } from "@/lib/operationalSalesText";
import { QuickSupplierDocDialog } from "@/components/dashboard/QuickSupplierDocDialog";
import { QuickExpenseDialog } from "@/components/dashboard/QuickExpenseDialog";
import { LabourReviewDialog } from "@/components/dashboard/LabourReviewDialog";
import { StockWastageDialog } from "@/components/dashboard/StockWastageDialog";
import { useLocation } from "@/contexts/LocationContext";
import { useDateRange } from "@/contexts/DateRangeContext";
import { useLocations } from "@/hooks/useLocations";
import { useStaff } from "@/hooks/useStaff";
import { useDashboardOverview } from "@/hooks/useDashboardOverview";
import { formatCurrency } from "@/lib/currency";
import { Card, CardContent } from "@/components/ui/card";
import { DataHealthPanel } from "@/components/dashboard/DataHealthPanel";
import { DailyControlCentre, useSelectedPeriodLabel } from "@/components/dashboard/DailyControlCentre";
import { DailyCompletionStrip } from "@/components/dashboard/DailyCompletionStrip";
import { DailyFinancialSummary } from "@/components/dashboard/DailyFinancialSummary";
import { DailyActionsBar } from "@/components/dashboard/DailyActionsBar";
import { DailyBookingsWidget } from "@/components/dashboard/DailyBookingsWidget";

import { OwnerInsightsPanel } from "@/components/dashboard/OwnerInsightsPanel";
import { useLocationAccess } from "@/hooks/useLocationAccess";

const Index = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { selectedLocationId } = useLocation();
  const { data: locations = [] } = useLocations();
  const { data: staff = [] } = useStaff(selectedLocationId);
  const { startDate, endDate } = useDateRange();
  const { isSingleDay, label: periodLabel } = useSelectedPeriodLabel();
  const [quickDocOpen, setQuickDocOpen] = useState(false);
  const [quickExpenseOpen, setQuickExpenseOpen] = useState(false);
  const [labourReviewOpen, setLabourReviewOpen] = useState(false);
  const [stockReviewOpen, setStockReviewOpen] = useState(false);
  const [overviewOpen, setOverviewOpen] = useState(false);


  // Refresh dashboard data on mount
  useEffect(() => {
    queryClient.invalidateQueries({
      predicate: (query) => {
        const key = query.queryKey[0];
        return typeof key === 'string' && ['dashboard-overview', 'sales', 'operational-sales'].includes(key);
      }
    });
  }, [queryClient]);

  // Dashboard overview - scoped to selected date range + location
  const { data: overview, isLoading: overviewLoading, isError: overviewError } = useDashboardOverview(selectedLocationId);

  const activeStaffCount = staff.filter(s => s.status === "active").length;

  // Same sales source + restaurant/date scoping as the Financial Summary,
  // so Location Status revenue can never disagree with the headline figures.
  const { canViewAllLocations } = useLocationAccess();
  // One shared operational daily sales figure (each location-day once) for the headline and the location cards.
  const opsQuery = useOperationalSales(startDate, endDate, selectedLocationId);
  const ops = opsQuery.data?.summary;
  const allOpsQuery = useOperationalSales(startDate, endDate, null);
  const opsByLocation = new Map(groupOperational(allOpsQuery.data?.days ?? [], "location").map((g) => [g.key, g.summary]));
  const locationRevenueLoading = allOpsQuery.isLoading;
  const locationRevenueError = allOpsQuery.isError;

  // When a specific location is selected, cross-location cards are not shown.
  const visibleLocations = selectedLocationId
    ? locations.filter((l) => l.id === selectedLocationId)
    : locations.slice(0, 4);


  return (
    <div className="min-h-screen bg-background">
      <div className="fixed inset-0 bg-[radial-gradient(ellipse_at_top,_hsl(30_100%_50%_/_0.08),_transparent_50%)] pointer-events-none z-0" />

      <PermissionFilteredSidebar className="hidden lg:flex" />

      <main className="lg:ml-64 p-4 sm:p-6 lg:p-8 max-w-full overflow-x-hidden">
        <Header showRestaurantSwitcher={false} showScopeSelectors={false} />

        {/* 1. Where am I? What date? — single primary location + date control */}
        <DailyControlCentre />

        {/* 2. What is missing? */}
        {isSingleDay && <DailyCompletionStrip date={startDate} />}

        {/* 3. What do I need to do? */}
        <DailyActionsBar
          locationId={selectedLocationId}
          onSupplierDoc={() => setQuickDocOpen(true)}
          onExpense={() => setQuickExpenseOpen(true)}
          onLabour={() => setLabourReviewOpen(true)}
          onStock={() => setStockReviewOpen(true)}
        />

        {/* 4. How did we perform? */}
        <DailyFinancialSummary
          startDate={startDate}
          endDate={endDate}
          locationId={selectedLocationId}
          periodLabel={periodLabel}
        />

        <div className="mt-4">
          <DailyBookingsWidget
            startDate={startDate}
            endDate={endDate}
            locationId={selectedLocationId}
            periodLabel={periodLabel}
            isSingleDay={isSingleDay}
          />
        </div>

        <StockWastageDialog
          open={stockReviewOpen}
          onOpenChange={setStockReviewOpen}
          date={startDate}
          locationId={selectedLocationId}
        />

        <LabourReviewDialog
          open={labourReviewOpen}
          onOpenChange={setLabourReviewOpen}
          date={startDate}
          locationId={selectedLocationId}
        />

        <QuickExpenseDialog
          open={quickExpenseOpen}
          onOpenChange={setQuickExpenseOpen}
          date={startDate}
          locationId={selectedLocationId}
        />

        <QuickSupplierDocDialog
          open={quickDocOpen}
          onOpenChange={setQuickDocOpen}
          date={startDate}
          locationId={selectedLocationId}
        />

        {/* 5. Owner / System Overview — secondary, collapsed by default */}
        <Collapsible open={overviewOpen} onOpenChange={setOverviewOpen} className="mt-8">
          <div className="rounded-xl border border-border bg-card/40">
            <CollapsibleTrigger className="w-full flex items-center justify-between gap-3 p-4 min-h-[56px] text-left">
              <div>
                <h2 className="text-base font-semibold">Owner / System Overview</h2>
                <p className="text-xs text-muted-foreground">
                  Operational snapshot, location status, intelligence and system health
                </p>
              </div>
              <ChevronDown
                className={`h-5 w-5 shrink-0 text-muted-foreground transition-transform ${overviewOpen ? "rotate-180" : ""}`}
              />
            </CollapsibleTrigger>

            <CollapsibleContent className="p-4 pt-0">
              {/* Operational Snapshot (secondary — duplicates daily metrics above) */}
              <div className="flex items-center justify-between mt-2">
                <h3 className="text-sm font-semibold">Operational Snapshot</h3>
                <span className="text-xs text-muted-foreground">
                  {selectedLocationId ? "Filtered by location" : "All locations"} • {periodLabel}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mt-4">
                <MetricCard
                  title={isSingleDay ? "Sales (gross)" : "Sales (gross, period)"}
                  value={opsQuery.isLoading ? "..." : opsQuery.isError ? "Not loaded" : ops?.gross != null ? grossText(ops) : "—"}
                  change={
                    !ops ? "Each location-day counted once"
                      : ops.gross == null ? (ops.pendingDays > 0 && ops.missingDays === 0 ? "Not in yet" : "No sales figure — unknown, not €0")
                      : `${coverageText(ops)}${ops.postedGross != null ? ` · posted ${formatCurrency(ops.postedGross)}` : " · nothing posted"}`
                  }
                  changeType="neutral"
                  icon={Euro}
                  delay={0}
                />
                <MetricCard
                  title={isSingleDay ? "Orders" : "Orders (period)"}
                  value={opsQuery.isLoading ? "..." : opsQuery.isError ? "Not loaded" : ops?.orders != null ? String(ops.orders) : "—"}
                  change={
                    !ops || ops.aov == null ? "Average order not known"
                      : `Avg order ${aovText(ops)}${ops.aovPartial ? ` · ${ops.aovDays} of ${ops.grossDays} days` : ""}`
                  }
                  changeType="neutral"
                  icon={ShoppingBag}
                  delay={100}
                />
                <MetricCard
                  title={isSingleDay ? "Labour Cost" : "Labour Cost (period)"}
                  value={
                    overviewLoading
                      ? "..."
                      : overview?.hasLabourToday
                        ? formatCurrency(overview.labourTodayCost)
                        : "—"
                  }
                  change={
                    overview?.hasLabourToday
                      ? (overview.labourTodayPct !== null
                        ? `${overview.labourTodayPct.toFixed(1)}% of posted revenue`
                        : "No posted revenue yet")
                      : "Log attendance"
                  }
                  changeType="neutral"
                  icon={Clock}
                  delay={200}
                />
                <MetricCard
                  title="Active Staff"
                  value={String(activeStaffCount)}
                  change={selectedLocationId ? "At this location" : "All locations"}
                  changeType="neutral"
                  icon={Users}
                  delay={300}
                />
              </div>

              {ops && (ops.conflictDays > 0 || ops.missingDays > 0 || ops.provisionalDays > 0) && (
                <p className="mt-3 text-xs text-muted-foreground">
                  {[
                    ops.provisionalDays > 0 ? `${ops.provisionalDays} location-day${ops.provisionalDays === 1 ? "" : "s"} use provisional Captiva figures (not approved, not in profit)` : null,
                    ops.conflictDays > 0 ? `${ops.conflictDays} differ from the posted figure` : null,
                    ops.missingDays > 0 ? `${ops.missingDays} have no sales figure` : null,
                  ].filter(Boolean).join(" · ")}.{" "}
                  <button type="button" className="text-primary underline" onClick={() => navigate(`/sales?salesFilter=${ops.conflictDays > 0 ? "conflict" : ops.missingDays > 0 ? "missing" : "provisional"}`)}>
                    Review in Sales
                  </button>
                </p>
              )}

              <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 mt-6">
                <div className="xl:col-span-2 space-y-6">
                  {/* Location Status */}
                  <div>
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex items-center gap-2">
                        <MapPin className="h-4 w-4 text-primary" />
                        <h3 className="text-sm font-semibold">Location Status</h3>
                      </div>
                      {canViewAllLocations && (
                        <button className="text-sm text-primary hover:underline" onClick={() => navigate('/locations')}>View All</button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {visibleLocations.map((location, index) => (
                        <LocationCard
                          key={location.id}
                          name={location.name}
                          address={location.address || ""}
                          status="open"
                          revenue={
                            locationRevenueLoading
                              ? "..."
                              : locationRevenueError
                                ? "Not loaded"
                                : opsByLocation.get(location.id)?.gross != null
                                  ? grossText(opsByLocation.get(location.id))
                                  : "—"
                          }
                          revenueNote={(() => {
                            const l = opsByLocation.get(location.id);
                            if (!l) return undefined;
                            return [
                              l.provisionalDays ? `${l.provisionalDays} provisional` : null,
                              l.conflictDays ? `${l.conflictDays} to review` : null,
                              l.missingDays ? `${l.missingDays} missing` : null,
                            ].filter(Boolean).join(" · ") || undefined;
                          })()}
                          staff={staff.filter(s => s.location_id === location.id && s.status === "active").length}
                          waitTime="--"
                          delay={index * 100 + 200}
                        />
                      ))}
                    </div>
                    {selectedLocationId && canViewAllLocations && (
                      <p className="mt-2 text-xs text-muted-foreground">
                        Showing the selected location only. Switch to All Locations for cross-location status.
                      </p>
                    )}
                  </div>
                </div>

                <div className="space-y-6">
                  {canViewAllLocations && <OwnerInsightsPanel />}
                  <DataHealthPanel locationId={selectedLocationId} />
                  <YesterdaySummaryWidget />
                  <ActionRequiredPanel locationId={selectedLocationId} />
                </div>
              </div>
            </CollapsibleContent>
          </div>
        </Collapsible>

      </main>
    </div>
  );
};

export default Index;
