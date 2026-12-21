import { RefundRegister } from "@/components/reports/refunds/RefundRegister";
import { RemovedItemsRegister } from "@/components/reports/removed/RemovedItemsRegister";
import { VoidRegister } from "@/components/pos/VoidRegister";
import { usePersistentState } from "@/hooks/usePersistentState";
import { formatOrdinalDate, formatOrdinalRange } from "@/lib/ordinalDate";
import { ProductsSoldPanel } from "@/components/sales/ProductsSoldPanel";
import { OperationalSalesPanel } from "@/components/sales/OperationalSalesPanel";
import { useOperationalSales } from "@/hooks/useOperationalSales";
import { groupOperational } from "@/lib/operationalSales";
import { postedIncompleteReason, postedRevenueIncomplete } from "@/lib/operationalSalesText";
import { getManualLabourRate, setManualLabourRate, manualLabourCost, parseLabourRate } from "@/lib/labourRate";
import { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { PageLayout } from "@/components/common/PageLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ReportEmailProvider, type ReportEmailSource } from "@/components/reports/email/ReportEmailContext";
import { ReportExportMenu } from "@/components/reports/email/ReportExportMenu";
import { buildPeriodDailySnapshot, buildPeriodMonthlySnapshot } from "@/lib/reportEmailSnapshots";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  TrendingUp,
  Percent,
  ShoppingBag,
  FileText,
  Wallet,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  Calendar,
  MapPin,
  Save,
  Users,
  AlertTriangle,
  XCircle,
  CheckCircle2,
  Clock,
  Check,
  X,
  CalendarDays,
  Receipt,
  Upload,
  Pencil,
  RotateCcw,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CaptivaXLSImportDialog } from "@/components/pos/CaptivaXLSImportDialog";
import { DateRangeSelector } from "@/components/DateRangeSelector";
import { reconcileGross, posReportAvailability } from "@/lib/posDailyCanonical";
import {
  effectiveOrders as computeEffectiveOrders,
  effectiveVisitors as computeEffectiveVisitors,
  effectiveAov,
  type EffectiveMetric,
} from "@/lib/effectiveOperationalMetrics";

import { useDailyBreakdown, type DailyMetrics } from "@/hooks/useDailyBreakdown";
import { useDailyFoodCosting, usePeriodFoodCosting } from "@/hooks/useFoodCosting";
import { buildFoodCostView, type FoodCostResolverRow } from "@/lib/foodCosting";
import { FoodCostBlock } from "@/components/reports/FoodCostBlock";
import { MissingCostsDialog } from "@/components/reports/MissingCostsDialog";
import { useDailyLedger, type LedgerEntry, type MissingField, type DayStatus, evaluateMissing } from "@/hooks/useDailyLedger";
import { useRestaurant } from "@/contexts/RestaurantContext";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useLocation } from "@/contexts/LocationContext";
import { useDateRange } from "@/contexts/DateRangeContext";
import { formatCurrency, currencySymbol } from "@/lib/currency";
import { ProfitLossReport } from "@/components/reports/ProfitLossReport";
import { ReportsAccuracyNote } from "@/components/reports/ReportsAccuracyNote";
import { MonthlyReportsView } from "@/components/reports/MonthlyReportsView";
import { useMonthlyFinancials } from "@/hooks/useMonthlyFinancials";
import { SegmentedControl } from "@/components/common/SegmentedControl";
import { CashFlowReport } from "@/components/reports/CashFlowReport";
import { ReconciliationReport } from "@/components/reports/ReconciliationReport";
import {
  format,
  parseISO,
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  addMonths,
  subMonths,
  isSameDay,
  isWithinInterval,
  getDay,
  startOfYear,
  endOfYear,
} from "date-fns";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { fetchSalaryAllocation, isSalariedStaffRow } from "@/hooks/useLabourCost";
import { ledgerDayRevenue, buildAllLocationsReadLedger, buildMonthSummaries, buildWeekSummaries, sumCanonicalRevenue, type ReportsPeriodSummary } from "@/lib/reportsMonthly";

// ─── Missing field labels ───
const MISSING_LABELS: Record<MissingField, string> = {
  SALES: "Sales",
  LABOUR_HOURS: "Labour",
  COVERS: "Covers",
  EXPENSES: "Expenses",
  BOOKINGS: "Bookings",
};

// ─── Health helpers ───
function getHealthColor(day: DailyMetrics, labourPct: number, ledger?: LedgerEntry): string {
  if (ledger?.is_closed) return "bg-muted-foreground/30";
  if (!day.hasData && !ledger?.is_closed && ledger?.manual_revenue == null) return "bg-muted-foreground/30";
  const fc = day.foodCostPercent;
  if (day.profit > 0 && fc <= 35 && labourPct <= 35) return "bg-success";
  if (fc > 40 || labourPct > 40 || day.profit < 0) return "bg-destructive";
  return "bg-warning";
}

function getStatusLabel(status: DayStatus, ledger?: LedgerEntry): string {
  if (ledger?.is_closed) return "Closed";
  switch (status) {
    case "accounted": return "Accounted";
    case "partial": return "Partial";
    case "needs_attention": return "Needs Attention";
    case "no_data": return "No posted data";
  }
}

function getStatusVariant(status: DayStatus): "default" | "secondary" | "outline" | "destructive" {
  switch (status) {
    case "accounted": return "default";
    case "partial": return "secondary";
    case "needs_attention": return "destructive";
    case "no_data": return "outline";
  }
}

function getDotClass(status: DayStatus): string {
  switch (status) {
    case "accounted": return "bg-success";
    case "partial": return "bg-warning";
    case "needs_attention": return "bg-destructive";
    case "no_data": return "bg-muted-foreground/40";
  }
}

// ─── POS source flags for a day (Sales Summary vs Products Sold) ───
export function posSourceFlags(day: DailyMetrics) {
  // Single shared rule: availability comes from stored report provenance only.
  return posReportAvailability(day.summary, day.hasProductDetail);
}

function StatusRow({
  label,
  state,
  value,
  action,
}: {
  label: string;
  state: "ok" | "missing" | "optional";
  value: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 text-xs min-h-[22px]">
      {state === "ok" ? (
        <Check className="h-3 w-3 text-success shrink-0" />
      ) : state === "optional" ? (
        <span className="h-3 w-3 rounded-full border border-muted-foreground/40 shrink-0" />
      ) : (
        <X className="h-3 w-3 text-destructive shrink-0" />
      )}
      <span className={state === "ok" ? "text-foreground" : "text-muted-foreground"}>{label}</span>
      <span className="text-muted-foreground/80 ml-auto">{value}</span>
      {action}
    </div>
  );
}

// ─── Data Completeness Checklist ───
function DataChecklist({
  checklist,
  day,
  isClosed,
}: {
  checklist: Record<MissingField, boolean>;
  day: DailyMetrics;
  isClosed?: boolean;
}) {
  const { selectedLocationId: locationId } = useLocation();
  const { productsUploaded, summaryUploaded } = posSourceFlags(day);
  const [uploadKind, setUploadKind] = useState<"summary" | "products" | null>(null);

  const reconciliation = (() => {
    if (!day.summary || !productsUploaded || !summaryUploaded) return null;
    return reconcileGross({
      locationId: null, reportDate: "", grossSales: null, netSales: null,
      vat: null, discounts: null, orderCount: null, visitorCount: null, aov: null,
      hasProductDetail: true, hasSummaryReport: true,
      productGross: day.summary.productGross, summaryGross: day.summary.summaryGross, providers: [],
    });
  })();

  const uploadAction = (kind: "summary" | "products") => (
    <Button
      variant="ghost"
      size="sm"
      className="h-6 px-1.5 text-[10px] gap-1 text-primary hover:text-primary"
      onClick={() => setUploadKind(kind)}
    >
      <Upload className="h-3 w-3" /> Upload
    </Button>
  );

  return (
    <div className="rounded-md border border-border bg-secondary/20 p-2.5 space-y-1">
      <h4 className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide mb-1.5">
        Data Completeness
      </h4>

      {uploadKind && (
        <CaptivaXLSImportDialog
          open
          onOpenChange={(o) => { if (!o) setUploadKind(null); }}
          trigger={<span className="hidden" />}
          presetType={uploadKind}
          presetDate={day.date}
          defaultLocationId={locationId || undefined}
        />
      )}

      <StatusRow
        label="Sales Summary"
        state={summaryUploaded ? "ok" : "optional"}
        value={summaryUploaded ? "Uploaded" : productsUploaded ? "Not uploaded (optional)" : "Not uploaded"}
        action={!summaryUploaded && !isClosed ? uploadAction("summary") : undefined}
      />
      <StatusRow
        label="Products Sold"
        state={productsUploaded ? "ok" : summaryUploaded ? "optional" : isClosed ? "optional" : "missing"}
        value={productsUploaded ? "Uploaded" : "Not uploaded"}
        action={!productsUploaded && !isClosed ? uploadAction("products") : undefined}
      />


      {reconciliation && (
        <div className="flex items-center gap-2 text-[11px] pl-5 pb-0.5">
          <Badge
            variant={
              reconciliation.status === "matched"
                ? "secondary"
                : reconciliation.status === "small_variance"
                ? "outline"
                : "destructive"
            }
            className="text-[10px]"
          >
            {reconciliation.status === "matched"
              ? "Matched"
              : reconciliation.status === "small_variance"
              ? "Small variance"
              : "Needs review"}
          </Badge>
          {reconciliation.status !== "matched" && (
            <span className="text-muted-foreground">
              {formatCurrency(reconciliation.productGross)} vs {formatCurrency(reconciliation.summaryGross)} · diff{" "}
              {formatCurrency(reconciliation.diff)} ({reconciliation.pct.toFixed(1)}%)
            </span>
          )}
        </div>
      )}

      <StatusRow
        label="Labour"
        state={checklist.LABOUR_HOURS ? "ok" : "missing"}
        value={checklist.LABOUR_HOURS ? "Uploaded" : "Missing"}
      />
      <StatusRow
        label="Covers / Visitors"
        state={checklist.COVERS ? "ok" : "missing"}
        value={checklist.COVERS ? "Known" : "Unknown"}
      />
      <StatusRow
        label="Expenses"
        state={checklist.EXPENSES ? "ok" : "missing"}
        value={checklist.EXPENSES ? "Available" : "Missing"}
      />
      <StatusRow
        label="Bookings"
        state={checklist.BOOKINGS ? "ok" : "optional"}
        value={checklist.BOOKINGS ? "Available" : "Optional"}
      />
    </div>
  );
}


// ─── Missing badge (compact) ───
function MissingBadge({ missing }: { missing: MissingField[] }) {
  if (missing.length === 0) return null;
  // Only show critical missing in badge
  const critical = missing.filter(f => f === "SALES" || f === "LABOUR_HOURS");
  if (critical.length === 0) return null;
  const shown = critical.map((f) => MISSING_LABELS[f]);
  return (
    <Badge variant="secondary" className="text-[10px] px-1.5 py-0 gap-1">
      <AlertTriangle className="h-2.5 w-2.5" />
      {shown.join(", ")}
    </Badge>
  );
}

// ─── Calendar Navigation Strip ───
function CalendarStrip({
  selectedStart,
  selectedEnd,
  onDayClick,
  dailyData,
  ledgerEntries,
  focusedDate,
  bookingDays,
}: {
  selectedStart: string;
  selectedEnd: string;
  onDayClick: (dateStr: string) => void;
  dailyData: DailyMetrics[];
  ledgerEntries: Map<string, LedgerEntry>;
  focusedDate?: string;
  bookingDays: Set<string>;
}) {
  const rangeStart = parseISO(selectedStart);
  const rangeEnd = parseISO(selectedEnd);
  const [viewMonth, setViewMonth] = useState(() => startOfMonth(rangeStart));

  const monthStart = startOfMonth(viewMonth);
  const monthEnd = endOfMonth(viewMonth);
  const daysInMonth = eachDayOfInterval({ start: monthStart, end: monthEnd });

  const coverageMap = useMemo(() => {
    const m = new Map<string, DailyMetrics>();
    dailyData.forEach((d) => m.set(d.date, d));
    return m;
  }, [dailyData]);

  const weekDays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const firstDayOffset = (getDay(monthStart) + 6) % 7;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Button variant="ghost" size="sm" onClick={() => setViewMonth(subMonths(viewMonth, 1))}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <span className="text-sm font-medium">{format(viewMonth, "MMMM yyyy")}</span>
        <Button variant="ghost" size="sm" onClick={() => setViewMonth(addMonths(viewMonth, 1))}>
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      <div className="grid grid-cols-7 gap-1">
        {weekDays.map((wd) => (
          <div key={wd} className="text-[10px] text-center text-muted-foreground font-medium">
            {wd}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: firstDayOffset }).map((_, i) => (
          <div key={`empty-${i}`} />
        ))}
        {daysInMonth.map((day) => {
          const dateStr = format(day, "yyyy-MM-dd");
          const coverage = coverageMap.get(dateStr);
          const ledger = ledgerEntries.get(dateStr);
          const isInRange = isWithinInterval(day, { start: rangeStart, end: rangeEnd });
          const isSelected = isSameDay(day, rangeStart) || isSameDay(day, rangeEnd);
          const isFocused = focusedDate === dateStr;

          const { status } = evaluateMissing(coverage?.hasData || false, ledger, bookingDays.has(dateStr), coverage?.visitors ?? null);
          const dotClass = getDotClass(status);
          // A day with POS sales but no product detail is NOT the same as a day
          // with no POS sales at all — show a hollow marker instead of red.
          const sources = coverage ? posSourceFlags(coverage) : null;
          const salesNoProductDetail = !!sources?.hasAnyPos && !sources.productsUploaded;

          return (
            <button
              key={dateStr}
              onClick={() => onDayClick(dateStr)}
              title={salesNoProductDetail ? "Sales recorded — product detail not uploaded" : undefined}
              className={cn(
                "relative flex flex-col items-center justify-center rounded-md p-1 text-xs transition-colors",
                "hover:bg-secondary",
                isFocused && "ring-2 ring-primary",
                isSelected && "bg-primary text-primary-foreground",
                isInRange && !isSelected && "bg-secondary/60",
                !isInRange && "text-muted-foreground"
              )}
            >
              <span>{format(day, "d")}</span>
              <div className="flex gap-0.5 mt-0.5 h-1.5">
                <span className={cn("w-1.5 h-1.5 rounded-full", dotClass)} />
                {salesNoProductDetail && (
                  <span className="w-1.5 h-1.5 rounded-full border border-muted-foreground/60" />
                )}
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex gap-3 text-[10px] text-muted-foreground pt-1">
        <span className="flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-success" /> Accounted
        </span>
        <span className="flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-warning" /> Partial
        </span>
        <span className="flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-destructive" /> Needs attention
        </span>
        <span className="flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/40" /> No posted data
        </span>
        <span className="flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full border border-muted-foreground/60" /> No product detail
        </span>
      </div>
    </div>
  );
}

// ─── Editable operational metric (Orders, Covers / Visitors) ───
function EditableMetric({
  label,
  metric,
  onSave,
  onReset,
  disabled,
}: {
  label: string;
  metric: EffectiveMetric;
  onSave: (value: number) => void;
  onReset: () => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string>(metric.value != null ? String(metric.value) : "");

  useEffect(() => {
    if (open) setDraft(metric.value != null ? String(metric.value) : "");
  }, [open, metric.value]);

  const display = metric.value != null ? String(metric.value) : "—";

  return (
    <div className="flex justify-between items-center gap-1">
      <span className="text-muted-foreground">{label}</span>
      <span className="flex items-center gap-1">
        <span className="font-medium">{display}</span>
        {metric.source === "pos" && (
          <Badge variant="outline" className="text-[9px] px-1 py-0 font-normal text-muted-foreground">POS</Badge>
        )}
        {metric.source === "manual" && (
          <Badge variant="secondary" className="text-[9px] px-1 py-0 font-normal">
            {metric.adjusted ? "Adjusted" : "Manual"}
          </Badge>
        )}
        {!disabled && (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon" className="h-6 w-6 text-muted-foreground hover:text-foreground" aria-label={`Edit ${label}`}>
                <Pencil className="h-3 w-3" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-60 space-y-2 z-[60]">
              <p className="text-xs font-medium">{label}</p>
              {metric.posValue != null && (
                <p className="text-[11px] text-muted-foreground">
                  Imported from POS: {metric.posValue}
                  {metric.adjusted ? " (kept for audit)" : ""}
                </p>
              )}
              <Input
                type="number"
                min={0}
                inputMode="numeric"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                className="h-9 text-sm"
                placeholder="—"
              />
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  className="h-8 text-xs flex-1"
                  onClick={() => {
                    const n = Number(draft);
                    if (draft === "" || Number.isNaN(n) || n < 0) return;
                    onSave(Math.round(n));
                    setOpen(false);
                  }}
                >
                  Save
                </Button>
                {metric.source === "manual" && metric.posValue != null && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 text-xs gap-1"
                    onClick={() => {
                      onReset();
                      setOpen(false);
                    }}
                  >
                    <RotateCcw className="h-3 w-3" /> Reset to POS
                  </Button>
                )}
              </div>
            </PopoverContent>
          </Popover>
        )}
      </span>
    </div>
  );
}

// ─── Day Card ───
function DayCard({
  day,
  ledger,
  readLedger,
  onSaveLedger,
  isSaving,
  avgHourlyRate,
  isFocused,
  cardRef,
  hasBookings,
  actualAttendance,
  plannedShiftHours,
  costRow,
  locationId,
}: {
  day: DailyMetrics;
  ledger?: LedgerEntry;
  /** All locations: same day with per-location corrections folded in (read-only). */
  readLedger?: LedgerEntry;
  onSaveLedger: (entry: LedgerEntry) => void;
  isSaving: boolean;
  avgHourlyRate: number | null;
  isFocused: boolean;
  cardRef?: React.Ref<HTMLDivElement>;
  hasBookings: boolean;
  actualAttendance?: { hours: number; cost: number };
  plannedShiftHours?: number;
  costRow?: FoodCostResolverRow;
  locationId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const { currentRestaurant } = useRestaurant();
  const auditRestaurantId = currentRestaurant?.id;
  const dateObj = parseISO(day.date);
  const label = formatOrdinalDate(format(dateObj, "yyyy-MM-dd"), true);

  // Auto-open when focused
  useEffect(() => {
    if (isFocused) setOpen(true);
  }, [isFocused]);

  // Local form state
  const [covers, setCovers] = useState(ledger?.covers ?? 0);
  const [labourHours, setLabourHours] = useState(ledger?.labour_hours ?? 0);
  const [additionalExpenses, setAdditionalExpenses] = useState(ledger?.additional_expenses ?? 0);
  const [notes, setNotes] = useState(ledger?.notes ?? "");
  const [isClosed, setIsClosed] = useState(ledger?.is_closed ?? false);
  const [manualRevenue, setManualRevenue] = useState<number | null>(ledger?.manual_revenue ?? null);
  const [manualOrders, setManualOrders] = useState<number | null>(ledger?.manual_orders ?? null);
  const [coversUnknown, setCoversUnknown] = useState(ledger?.covers_unknown ?? false);

  useEffect(() => {
    if (ledger) {
      setCovers(ledger.covers);
      setLabourHours(ledger.labour_hours);
      setAdditionalExpenses(ledger.additional_expenses);
      setNotes(ledger.notes);
      setIsClosed(ledger.is_closed);
      setManualRevenue(ledger.manual_revenue);
      setManualOrders(ledger.manual_orders);
      setCoversUnknown(ledger.covers_unknown);
    }
  }, [ledger]);

  // "All locations": figures read the combined ledger (per-location corrections folded in);
  // the form below still edits only the location-less row.
  const rv = !locationId && readLedger ? readLedger : null;
  const vManualRevenue = rv ? rv.manual_revenue : manualRevenue;
  const vManualOrders = rv ? rv.manual_orders : manualOrders;
  const vCovers = rv ? rv.covers : covers;
  const vCoversUnknown = rv ? rv.covers_unknown : coversUnknown;
  const vLabourHours = rv ? rv.labour_hours : labourHours;
  const vAdditionalExpenses = rv ? rv.additional_expenses : additionalExpenses;
  // Effective revenue: use manual override if no actual sales data
  const effectiveRevenue = rv ? ledgerDayRevenue(day, rv) : day.hasData ? day.revenue : (manualRevenue ?? 0);
  // Orders = receipt count (from pos_daily_summaries), manual correction wins.
  // Qty sold is a separate product-line measure and is never used as orders.
  const ordersMetric = computeEffectiveOrders(day.orders, { manual_orders: vManualOrders });
  const visitorsMetric = computeEffectiveVisitors(day.visitors, { covers: vCovers, covers_unknown: vCoversUnknown });
  const effectiveOrders: number | null = ordersMetric.value;
  const grossForDisplay: number | null =
    day.summary?.grossSales != null ? day.summary.grossSales : day.hasData ? day.revenue : vManualRevenue;
  const aovForDisplay = effectiveAov(grossForDisplay, ordersMetric, day.summary?.aov ?? day.aov);
  // Food cost comes from the shared date-aware resolver; the 30% assumption is
  // applied only to revenue that genuinely cannot be costed.
  const costing = buildFoodCostView(costRow, effectiveRevenue);
  const effectiveFoodCost = costing.blendedCost;
  const effectiveFoodCostPct: number | null = costing.foodCostPct ?? null;
  const foodCostIsEstimated = costing.isEstimated;
  const [missingOpen, setMissingOpen] = useState(false);

  // Labour hierarchy: 1. actual attendance, 2. manual ledger, 3. planned shifts
  const hasActualAttendance = actualAttendance && actualAttendance.hours > 0;
  const hasManualLabour = vLabourHours > 0;
  const effectiveLabourHours = hasActualAttendance ? actualAttendance.hours : hasManualLabour ? vLabourHours : 0;
  // Manual hours without a valid rate → labour cost Unknown (null), never an assumed rate.
  const labourCost: number | null = hasActualAttendance ? actualAttendance.cost : manualLabourCost(effectiveLabourHours, avgHourlyRate);
  const labourSource = hasActualAttendance ? "attendance" : hasManualLabour ? "manual" : "none";
  // Unknown (no revenue or no labour source) stays null — never a verified 0%.
  const labourPct: number | null = effectiveRevenue > 0 && labourSource !== "none" ? (labourCost != null ? (labourCost / effectiveRevenue) * 100 : null) : null;
  const adjustedProfit = effectiveRevenue - effectiveFoodCost - (labourCost ?? 0) - vAdditionalExpenses;
  const profitIsEstimated = foodCostIsEstimated || labourSource === "none" || labourCost == null || costing.missingCostDishes > 0;

  // Variance between actual and planned
  const labourVariance = (plannedShiftHours != null && effectiveLabourHours > 0)
    ? effectiveLabourHours - plannedShiftHours : null;

  // Missing fields evaluation
  const actualHours = actualAttendance?.hours ?? 0;
  const { missing, status, checklist } = evaluateMissing(day.hasData, ledger, hasBookings, day.visitors, actualHours);
  // Re-evaluate with local state for live feedback
  const localLedger: LedgerEntry = {
    entry_date: day.date,
    location_id: null,
    covers,
    labour_hours: labourHours,
    additional_expenses: additionalExpenses,
    notes,
    is_closed: isClosed,
    manual_revenue: manualRevenue,
    manual_orders: manualOrders,
    covers_unknown: coversUnknown,
  };
  const liveMissing = evaluateMissing(day.hasData, localLedger, hasBookings, day.visitors, actualHours);

  const statusLabel = getStatusLabel(status, ledger);
  const healthColor = getHealthColor(day, labourPct ?? 0, ledger);

  const handleSave = () => {
    onSaveLedger({
      entry_date: day.date,
      location_id: null,
      covers,
      labour_hours: labourHours,
      additional_expenses: additionalExpenses,
      notes,
      is_closed: isClosed,
      manual_revenue: manualRevenue,
      manual_orders: manualOrders,
      covers_unknown: coversUnknown,
    });
    toast.success(`Saved ledger for ${label}`);
  };

  const handleMarkClosed = () => {
    setIsClosed(true);
    setManualRevenue(0);
    setManualOrders(0);
    onSaveLedger({
      entry_date: day.date,
      location_id: null,
      covers: 0,
      labour_hours: labourHours,
      additional_expenses: additionalExpenses,
      notes: notes || "Closed / No trading",
      is_closed: true,
      manual_revenue: 0,
      manual_orders: 0,
      covers_unknown: true,
    });
    toast.success(`${label} marked as closed`);
  };

  const handleMarkCoversUnknown = () => {
    setCoversUnknown(true);
    onSaveLedger({
      ...localLedger,
      covers_unknown: true,
    });
    toast.success(`Covers marked as unknown for ${label}`);
  };

  // ── Manual corrections of operational metrics ──
  // The POS value stays untouched in pos_daily_summaries; the correction is stored
  // in the existing daily-ledger fields and logged for audit.
  const logMetricAudit = (metricLabel: string, from: number | null, to: number | null) => {
    if (!auditRestaurantId) return;
    supabase
      .rpc("log_audit_event", {
        p_restaurant_id: auditRestaurantId,
        p_event_type: "daily_metric_adjusted",
        p_description: `${metricLabel} for ${day.date} changed from ${from ?? "unknown"} to ${to ?? "POS value"}`,
        p_data: { entry_date: day.date, metric: metricLabel, pos_value: from, new_value: to } as any,
      })
      .then(() => undefined, () => undefined);
  };

  const persistLedger = (patch: Partial<LedgerEntry>) => {
    onSaveLedger({ ...localLedger, ...patch });
  };

  const handleSaveOrders = (value: number) => {
    setManualOrders(value);
    persistLedger({ manual_orders: value });
    logMetricAudit("Orders", ordersMetric.posValue, value);
    toast.success(`Orders updated for ${label}`);
  };
  const handleResetOrders = () => {
    setManualOrders(null);
    persistLedger({ manual_orders: null });
    logMetricAudit("Orders", ordersMetric.posValue, null);
    toast.success(`Orders reset to the POS value for ${label}`);
  };
  const handleSaveVisitors = (value: number) => {
    setCovers(value);
    setCoversUnknown(false);
    persistLedger({ covers: value, covers_unknown: false });
    logMetricAudit("Covers / Visitors", visitorsMetric.posValue, value);
    toast.success(`Covers / Visitors updated for ${label}`);
  };
  const handleResetVisitors = () => {
    setCovers(0);
    persistLedger({ covers: 0 });
    logMetricAudit("Covers / Visitors", visitorsMetric.posValue, null);
    toast.success(`Covers / Visitors reset to the POS value for ${label}`);
  };

  const hasAnyData = day.hasData || isClosed || (manualRevenue != null && manualRevenue > 0);

  return (
    <div ref={cardRef}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <Card className={cn("overflow-hidden transition-colors", isFocused && "ring-2 ring-primary")}>
          <div className="flex">
            <div className={cn("w-1 shrink-0 rounded-l-lg", healthColor)} />
            <div className="flex-1">
              <CollapsibleTrigger asChild>
                <CardHeader className="cursor-pointer select-none py-3 px-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      {open ? (
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-muted-foreground" />
                      )}
                      <span className="font-medium text-sm">{label}</span>
                      <Badge variant={getStatusVariant(status)} className="text-[10px] px-1.5 py-0">
                        {statusLabel}
                      </Badge>
                      <MissingBadge missing={missing} />
                      {ledger?.manual_revenue != null && !day.hasData && (
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0">Manual</Badge>
                      )}
                    </div>
                    {hasAnyData && !isClosed ? (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                        <div className="text-right">
                          <span className="text-muted-foreground mr-1">Rev</span>
                          <span className="font-medium">{formatCurrency(effectiveRevenue)}</span>
                        </div>
                        <div className="text-right hidden sm:block">
                          <span className="text-muted-foreground mr-1">Orders</span>
                          <span className="font-medium">{effectiveOrders ?? "—"}</span>
                        </div>
                        <div className="text-right hidden sm:block">
                          <span className="text-muted-foreground mr-1">Qty</span>
                          <span className="font-medium">{day.hasProductDetail ? day.qtySold : "Not posted"}</span>
                        </div>
                        <div className="text-right hidden sm:block">
                          <span className="text-muted-foreground mr-1">{profitIsEstimated ? "Est. Profit" : "Profit"}</span>
                          <span className={cn("font-medium", adjustedProfit >= 0 ? "text-success" : "text-destructive")}>
                            {formatCurrency(adjustedProfit)}
                          </span>
                        </div>
                        <div className="text-right hidden md:block">
                          <span className="text-muted-foreground mr-1">FC%{foodCostIsEstimated ? "*" : ""}</span>
                          <span className="font-medium">{effectiveFoodCostPct != null ? `${effectiveFoodCostPct.toFixed(1)}%` : "Unknown"}</span>
                        </div>
                        <div className="text-right hidden md:block">
                          <span className="text-muted-foreground mr-1">Lab%</span>
                          <span className="font-medium">{labourPct != null ? `${labourPct.toFixed(1)}%` : "Unknown"}</span>
                        </div>
                      </div>
                    ) : isClosed ? (
                      <span className="text-sm text-muted-foreground flex items-center gap-1">
                        <XCircle className="h-3.5 w-3.5" /> No trading
                      </span>
                    ) : (
                      <span className="text-sm text-muted-foreground">—</span>
                    )}
                  </div>
                </CardHeader>
              </CollapsibleTrigger>

              <CollapsibleContent>
                <CardContent className="pt-0 pb-4 px-4 space-y-4">
                  {!locationId && (readLedger?.location_correction_count ?? 0) > 0 && (
                    <p className="rounded-md border border-border bg-muted/40 p-2 text-xs text-muted-foreground">
                      {readLedger!.location_correction_count} location{readLedger!.location_correction_count === 1 ? "" : "s"} have their own corrections for this day
                      {readLedger!.manual_orders != null ? ` (orders ${readLedger!.manual_orders})` : ""}
                      {(readLedger!.location_manual_revenue ?? 0) > 0 ? ` incl. ${formatCurrency(readLedger!.location_manual_revenue!)} manual revenue` : ""}.
                      Period totals include them; edit them by selecting that location.
                    </p>
                  )}
                  {/* Quick Fix Section */}
                  {liveMissing.missing.length > 0 && !isClosed && (
                    <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 space-y-3">
                      <h4 className="text-xs font-medium text-destructive uppercase tracking-wide flex items-center gap-1.5">
                        <AlertTriangle className="h-3 w-3" /> Quick Fix — Missing Data
                      </h4>

                      {/* SALES missing */}
                      {liveMissing.missing.includes("SALES") && (
                        <div className="space-y-2">
                          <p className="text-xs text-muted-foreground">No sales data for this day.</p>
                          <CaptivaXLSImportDialog
                            trigger={
                              <Button variant="secondary" size="sm" className="h-8 text-xs gap-1">
                                <Upload className="h-3 w-3" /> Import POS Data
                              </Button>
                            }
                          />
                          <p className="text-[10px] text-muted-foreground">
                            The trading date comes from the file (or your confirmation) — not from the day you opened here.
                          </p>
                          <div className="flex flex-wrap gap-2 items-end">

                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 text-xs gap-1"
                              onClick={handleMarkClosed}
                            >
                              <XCircle className="h-3 w-3" /> Mark Closed
                            </Button>
                            <div className="space-y-0.5">
                              <label className="text-[10px] text-muted-foreground">Revenue {currencySymbol}</label>
                              <Input
                                type="number"
                                min={0}
                                step={0.01}
                                value={manualRevenue ?? ""}
                                onChange={(e) => setManualRevenue(e.target.value ? Number(e.target.value) : null)}
                                className="h-7 text-xs w-24"
                                placeholder="0.00"
                              />
                            </div>
                            <div className="space-y-0.5">
                              <label className="text-[10px] text-muted-foreground">Orders</label>
                              <Input
                                type="number"
                                min={0}
                                value={manualOrders ?? ""}
                                onChange={(e) => setManualOrders(e.target.value ? Number(e.target.value) : null)}
                                className="h-7 text-xs w-20"
                                placeholder="0"
                              />
                            </div>
                          </div>
                        </div>
                      )}

                      {/* LABOUR_HOURS missing */}
                      {liveMissing.missing.includes("LABOUR_HOURS") && (
                        <div className="flex items-end gap-2">
                          <div className="space-y-0.5">
                            <label className="text-[10px] text-muted-foreground flex items-center gap-1">
                              <Clock className="h-2.5 w-2.5" /> Labour Hours
                            </label>
                            <Input
                              type="number"
                              min={0}
                              step={0.5}
                              value={labourHours || ""}
                              onChange={(e) => setLabourHours(Number(e.target.value) || 0)}
                              className="h-7 text-xs w-24"
                            />
                          </div>
                        </div>
                      )}

                      {/* COVERS missing */}
                      {liveMissing.missing.includes("COVERS") && (
                        <div className="flex items-end gap-2">
                          <div className="space-y-0.5">
                            <label className="text-[10px] text-muted-foreground flex items-center gap-1">
                              <Users className="h-2.5 w-2.5" /> Covers
                            </label>
                            <Input
                              type="number"
                              min={0}
                              value={covers || ""}
                              onChange={(e) => setCovers(Number(e.target.value) || 0)}
                              className="h-7 text-xs w-24"
                            />
                          </div>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 text-xs"
                            onClick={handleMarkCoversUnknown}
                          >
                            Mark unknown
                          </Button>
                          {day.visitors != null && day.visitors > 0 && covers !== day.visitors && (
                            <Button
                              variant="secondary"
                              size="sm"
                              className="h-7 text-xs"
                              onClick={() => setCovers(day.visitors!)}
                            >
                              Use Captiva ({day.visitors})
                            </Button>
                          )}
                        </div>
                      )}

                      <Button size="sm" className="h-7 text-xs gap-1" onClick={handleSave} disabled={isSaving}>
                        <Save className="h-3 w-3" /> Save Quick Fix
                      </Button>
                    </div>
                  )}

                  {/* Data Completeness Checklist */}
                  <DataChecklist checklist={liveMissing.checklist} day={day} isClosed={isClosed} />

                  {/* Completed indicator */}
                  {liveMissing.status === "accounted" && (
                    <div className="flex items-center gap-1.5 text-xs text-success">
                      <CheckCircle2 className="h-3.5 w-3.5" /> All required data present
                    </div>
                  )}

                  {/* Daily Performance — from Captiva import */}
                  {(day.hasData || posSourceFlags(day).hasAnyPos || ordersMetric.value != null || visitorsMetric.value != null) && (
                    <div className="rounded-md border border-border bg-secondary/10 p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                          Daily Performance
                        </h4>
                        {!day.hasSummary && (
                          <Badge variant="outline" className="text-[10px]">No POS summary</Badge>
                        )}
                      </div>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-1.5 text-xs">
                        <div className="flex justify-between"><span className="text-muted-foreground">Gross Revenue</span><span className="font-medium">{grossForDisplay != null ? formatCurrency(grossForDisplay) : "—"}</span></div>
                        <div className="flex justify-between"><span className="text-muted-foreground">Net Revenue</span><span className="font-medium">{day.summary?.netSales != null ? formatCurrency(day.summary.netSales) : "—"}</span></div>
                        <div className="flex justify-between"><span className="text-muted-foreground">VAT</span><span className="font-medium">{day.summary?.vat != null ? formatCurrency(day.summary.vat) : "—"}</span></div>
                        <div className="flex justify-between"><span className="text-muted-foreground">Discounts</span><span className="font-medium">{day.summary?.discounts != null ? formatCurrency(day.summary.discounts) : "—"}</span></div>
                        <EditableMetric
                          label="Orders / Receipts"
                          metric={ordersMetric}
                          onSave={handleSaveOrders}
                          onReset={handleResetOrders}
                          disabled={isSaving}
                        />
                        <div className="flex justify-between"><span className="text-muted-foreground">Average Order Value</span><span className="font-medium">{aovForDisplay != null ? formatCurrency(aovForDisplay) : "—"}</span></div>
                        <EditableMetric
                          label="Covers / Visitors"
                          metric={visitorsMetric}
                          onSave={handleSaveVisitors}
                          onReset={handleResetVisitors}
                          disabled={isSaving}
                        />
                        <div className="flex justify-between"><span className="text-muted-foreground">Qty Sold</span><span className="font-medium">{day.qtySold}</span></div>
                      </div>
                      {/* Product vs daily-summary reconciliation — shown only when both exist */}
                      {(() => {
                        if (!day.summary) return null;
                        const rec = reconcileGross({
                          locationId: null, reportDate: "", grossSales: null, netSales: null,
                          vat: null, discounts: null, orderCount: null, visitorCount: null, aov: null,
                          hasProductDetail: day.summary.hasProductDetail, hasSummaryReport: day.summary.hasSummaryReport,
                          productGross: day.summary.productGross, summaryGross: day.summary.summaryGross, providers: [],
                        });
                        if (!rec) return null;
                        const label = rec.status === "matched" ? "Matched" : rec.status === "small_variance" ? "Small variance" : "Needs review";
                        return (
                          <div className="pt-2 mt-1 border-t border-border/60 text-[11px] space-y-0.5">
                            <div className="flex items-center justify-between">
                              <span className="text-muted-foreground font-medium uppercase tracking-wide text-[10px]">POS reconciliation</span>
                              <Badge variant={rec.status === "matched" ? "secondary" : rec.status === "small_variance" ? "outline" : "destructive"} className="text-[10px]">{label}</Badge>
                            </div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Product lines gross</span><span className="font-medium">{formatCurrency(rec.productGross)}</span></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Daily summary gross</span><span className="font-medium">{formatCurrency(rec.summaryGross)}</span></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Difference</span><span className="font-medium">{formatCurrency(rec.diff)} ({rec.pct.toFixed(1)}%)</span></div>
                          </div>
                        );
                      })()}
                      {/* Summary-only day notice */}
                      {!day.hasProductDetail && day.hasSummary && (
                        <div className="pt-2 mt-1 border-t border-border/60 text-[11px] text-muted-foreground">
                          Sales summary imported. Product-level sales have not yet been imported for this day.
                        </div>
                      )}
                      {/* Revenue split — reconciles back to total item revenue */}
                      {day.hasProductDetail && (() => {
                        const rt = day.revenueByType;
                        const catTotal = rt.food + rt.alcoholic + rt.nonAlcoholic + rt.modifier + rt.other;
                        // Unclassified = any revenue we could not bucket at all (should be 0 after backfill).
                        const unclassified = Math.max(0, day.productRevenue - catTotal);
                        const totalReconciled = catTotal + unclassified;
                        return (
                          <div className="pt-2 mt-1 border-t border-border/60">
                            <div className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide mb-1">Revenue Split</div>
                            <div className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-1.5 text-xs">
                              <div className="flex justify-between"><span className="text-muted-foreground">Food</span><span className="font-medium">{formatCurrency(rt.food)}</span></div>
                              <div className="flex justify-between"><span className="text-muted-foreground">Alcoholic</span><span className="font-medium">{formatCurrency(rt.alcoholic)}</span></div>
                              <div className="flex justify-between"><span className="text-muted-foreground">Non-alcoholic</span><span className="font-medium">{formatCurrency(rt.nonAlcoholic)}</span></div>
                              <div className="flex justify-between"><span className="text-muted-foreground">Modifiers / Sides</span><span className="font-medium">{formatCurrency(rt.modifier)}</span></div>
                              <div className="flex justify-between"><span className="text-muted-foreground">Other / Unclassified</span><span className="font-medium">{formatCurrency(rt.other + unclassified)}</span></div>
                              {day.summary?.discounts != null && (
                                <div className="flex justify-between"><span className="text-muted-foreground">Discounts</span><span className="font-medium">−{formatCurrency(day.summary.discounts)}</span></div>
                              )}
                              <div className="flex justify-between col-span-2 md:col-span-2 border-t border-border/60 pt-1 mt-1">
                                <span className="text-muted-foreground font-medium">Total Item Revenue</span>
                                <span className="font-semibold">{formatCurrency(totalReconciled)}</span>
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                      <div className="pt-2 mt-1 border-t border-border/60">
                        <FoodCostBlock view={costing} onViewMissing={() => setMissingOpen(true)} />
                      </div>
                      <MissingCostsDialog
                        open={missingOpen}
                        onOpenChange={setMissingOpen}
                        startDate={day.date}
                        endDate={day.date}
                        locationId={locationId}
                        label={label}
                      />
                      {labourSource === "none" && (
                        <div className="pt-1.5 border-t border-border/60 text-[11px] text-muted-foreground space-y-0.5">
                          <div>Labour missing — profit shown as <span className="text-warning font-medium">estimated</span>.</div>
                        </div>
                      )}
                    </div>
                  )}


                  {/* Inline ledger editor */}
                  <div className="rounded-md border border-border p-3 space-y-3">
                    <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                      Daily Inputs
                    </h4>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      <div className="space-y-1">
                        <label className="text-xs text-muted-foreground flex items-center gap-1">
                          <Users className="h-3 w-3" />
                          {day.visitors != null && day.visitors > 0 ? "Override Covers" : "Covers"}
                        </label>
                        <Input
                          type="number"
                          min={0}
                          placeholder={day.visitors != null && day.visitors > 0 ? String(day.visitors) : ""}
                          value={covers || ""}
                          onChange={(e) => { setCovers(Number(e.target.value) || 0); setCoversUnknown(false); }}
                          className="h-8 text-sm"
                        />
                        {day.visitors != null && day.visitors > 0 ? (
                          <span className="text-[10px] text-muted-foreground">
                            Current Captiva covers: {day.visitors}. Only enter a value here to override.
                          </span>
                        ) : coversUnknown ? (
                          <span className="text-[10px] text-muted-foreground">Marked unknown</span>
                        ) : null}
                      </div>

                      <div className="space-y-1">
                        <label className="text-xs text-muted-foreground">Labour Hours</label>
                        <Input
                          type="number"
                          min={0}
                          step={0.5}
                          value={labourHours || ""}
                          onChange={(e) => setLabourHours(Number(e.target.value) || 0)}
                          className="h-8 text-sm"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs text-muted-foreground">
                          Add. Expenses {currencySymbol}
                        </label>
                        <Input
                          type="number"
                          min={0}
                          step={0.01}
                          value={additionalExpenses || ""}
                          onChange={(e) => setAdditionalExpenses(Number(e.target.value) || 0)}
                          className="h-8 text-sm"
                        />
                      </div>
                      <div className="flex items-end">
                        <Button
                          size="sm"
                          className="h-8 gap-1.5"
                          onClick={handleSave}
                          disabled={isSaving}
                        >
                          <Save className="h-3.5 w-3.5" />
                          Save
                        </Button>
                      </div>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs text-muted-foreground">Notes</label>
                      <Textarea
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        rows={2}
                        className="text-sm min-h-[48px]"
                        placeholder="Daily notes…"
                      />
                    </div>

                    {/* Manual revenue/orders if overridden */}
                    {!day.hasData && (
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label className="text-xs text-muted-foreground">Manual Revenue {currencySymbol}</label>
                          <Input
                            type="number"
                            min={0}
                            step={0.01}
                            value={manualRevenue ?? ""}
                            onChange={(e) => setManualRevenue(e.target.value ? Number(e.target.value) : null)}
                            className="h-8 text-sm"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs text-muted-foreground">Manual Orders</label>
                          <Input
                            type="number"
                            min={0}
                            value={manualOrders ?? ""}
                            onChange={(e) => setManualOrders(e.target.value ? Number(e.target.value) : null)}
                            className="h-8 text-sm"
                          />
                        </div>
                      </div>
                    )}

                    {/* Closed toggle */}
                    <div className="flex items-center gap-2">
                      <Button
                        variant={isClosed ? "default" : "outline"}
                        size="sm"
                        className="h-7 text-xs gap-1"
                        onClick={() => setIsClosed(!isClosed)}
                      >
                        <XCircle className="h-3 w-3" />
                        {isClosed ? "Marked Closed" : "Mark Closed"}
                      </Button>
                      {isClosed && (
                        <span className="text-[10px] text-muted-foreground">No trading day — sales requirement waived</span>
                      )}
                    </div>

                    {/* Computed metrics from inputs */}
                    {hasAnyData && (
                      <div className="flex flex-wrap gap-4 text-xs pt-1">
                        <span>
                          <span className="text-muted-foreground">Labour ({labourSource === "attendance" ? "Actual" : labourSource === "manual" ? "Manual" : "—"}):</span>{" "}
                          <span className="font-medium">{effectiveLabourHours.toFixed(1)}h · {labourCost != null ? formatCurrency(labourCost) : "cost unknown (no rate set)"}</span>
                        </span>
                        {plannedShiftHours != null && plannedShiftHours > 0 && (
                          <span>
                            <span className="text-muted-foreground">Planned:</span>{" "}
                            <span className="font-medium">{plannedShiftHours.toFixed(1)}h</span>
                          </span>
                        )}
                        {labourVariance !== null && Math.abs(labourVariance) >= 0.5 && (
                          <span className={cn("font-medium", labourVariance > 0 ? "text-destructive" : "text-success")}>
                            {labourVariance > 0 ? "+" : ""}{labourVariance.toFixed(1)}h variance
                          </span>
                        )}
                        <span>
                          <span className="text-muted-foreground">Labour %:</span>{" "}
                          <span className="font-medium">{labourPct != null ? `${labourPct.toFixed(1)}%` : "Unknown"}</span>
                        </span>
                        <span>
                          <span className="text-muted-foreground">Profit:</span>{" "}
                          <span className={cn("font-medium", adjustedProfit >= 0 ? "text-success" : "text-destructive")}>
                            {formatCurrency(adjustedProfit)}
                          </span>
                        </span>
                        {covers > 0 && (
                          <span>
                            <span className="text-muted-foreground">Rev/Cover:</span>{" "}
                            <span className="font-medium">{formatCurrency(effectiveRevenue / covers)}</span>
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Existing dish/location analytics */}
                  {day.hasProductDetail && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                          Top Dishes
                        </h4>
                        {day.topDishes.length === 0 ? (
                          <p className="text-sm text-muted-foreground">No posted dish detail. Received journal observations are separate in Products sold.</p>
                        ) : (
                          <div className="space-y-1.5">
                            {day.topDishes.map((dish, i) => (
                              <div key={i} className="flex justify-between items-center text-sm">
                                <span className="truncate mr-2">{dish.name}</span>
                                <div className="text-right shrink-0">
                                  <span className="font-medium">{dish.quantity} sold</span>
                                  <span className="text-muted-foreground ml-2">
                                    {formatCurrency(dish.revenue)}
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="space-y-2">
                        <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                          Bottom Dishes
                        </h4>
                        {day.worstDishes.length === 0 ? (
                          <p className="text-sm text-muted-foreground">No posted dish detail. Received journal observations are separate in Products sold.</p>
                        ) : (
                          <div className="space-y-1.5">
                            {day.worstDishes.map((dish, i) => (
                              <div key={i} className="flex justify-between items-center text-sm">
                                <span className="truncate mr-2">{dish.name}</span>
                                <div className="text-right shrink-0">
                                  <span className="font-medium">{dish.quantity} sold</span>
                                  <span className="text-muted-foreground ml-2">
                                    {formatCurrency(dish.revenue)}
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {day.hasProductDetail && day.locationPerformance.length > 1 && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                        Location Performance
                      </h4>
                      <div className="space-y-1.5">
                        {day.locationPerformance.map((loc, i) => (
                          <div
                            key={i}
                            className="flex justify-between items-center text-sm p-2 rounded-md bg-secondary/30"
                          >
                            <span className="font-medium">{loc.name}</span>
                            <div className="flex gap-6">
                              <span>
                                <span className="text-muted-foreground mr-1">Orders:</span>
                                {loc.orders}
                              </span>
                              <span>
                                <span className="text-muted-foreground mr-1">Rev:</span>
                                <span className="text-success">{formatCurrency(loc.revenue)}</span>
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {!day.hasData && !isClosed && manualRevenue == null && (
                    <p className="text-sm text-muted-foreground">No sales recorded for this day.</p>
                  )}
                  {day.hasData && !day.hasProductDetail && (
                    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                      <span>Sales summary available · Product detail missing.</span>
                      <CaptivaXLSImportDialog
                        trigger={
                          <Button size="sm" variant="outline" className="h-8 gap-1 text-xs">
                            <Upload className="h-3 w-3" /> Import POS Data
                          </Button>
                        }
                      />
                    </div>
                  )}
                </CardContent>
              </CollapsibleContent>
            </div>
          </div>
        </Card>
      </Collapsible>
    </div>
  );
}

// ─── Main Page ───
export default function ReportsPage() {
  const { selectedLocationId } = useLocation();
  const { currentRestaurant } = useRestaurant();
  const { startDate, endDate, presetLabel, setCustomRange } = useDateRange();
  const [reportView, setReportView] = usePersistentState<"daily" | "monthly">(`reports:view:${currentRestaurant?.id ?? "none"}`, "daily");
  const [reportsTab, setReportsTab] = usePersistentState<string>(`reports:tab:${currentRestaurant?.id ?? "none"}`, "daily");
  const [reportYear, setReportYear] = useState(() => parseISO(startDate).getFullYear());
  const reportStartDate = reportView === "monthly" ? format(startOfYear(new Date(reportYear, 0, 1)), "yyyy-MM-dd") : startDate;
  const currentYear = new Date().getFullYear();
  const reportEndDate = reportView === "monthly"
    ? format(reportYear === currentYear ? new Date() : endOfYear(new Date(reportYear, 0, 1)), "yyyy-MM-dd")
    : endDate;
  const { data: dailyData, isLoading: dailyLoading, canonicalDays, salesLocationDays, isError: dailyError, error: dailyErrorObj } = useDailyBreakdown(reportStartDate, reportEndDate, selectedLocationId);
  const { entries: editLedgerEntries, locationRows: ledgerLocationRows, upsert: upsertLedger, isSaving, isError: ledgerError } = useDailyLedger(reportStartDate, reportEndDate, selectedLocationId);
  // Totals read per-location corrections in "All locations"; day cards still edit the location-less row.
  const ledgerEntries = useMemo(
    () => (selectedLocationId ? editLedgerEntries : buildAllLocationsReadLedger(editLedgerEntries, ledgerLocationRows, canonicalDays, salesLocationDays)),
    [selectedLocationId, editLedgerEntries, ledgerLocationRows, canonicalDays, salesLocationDays],
  );
  // Single costing source — date-aware ingredient costs resolved server-side.
  const { data: dailyCostMap, isLoading: costingLoading } = useDailyFoodCosting(reportStartDate, reportEndDate, selectedLocationId);
  const { data: periodCostRow } = usePeriodFoodCosting(reportStartDate, reportEndDate, selectedLocationId);
  const [missingCostsOpen, setMissingCostsOpen] = useState(false);

  // Fetch actual attendance for date range
  const restaurantId = currentRestaurant?.id;
  const { data: attendanceData } = useQuery({
    queryKey: ["report-attendance", restaurantId, selectedLocationId ?? "all", reportStartDate, reportEndDate],
    queryFn: async () => {
      if (!restaurantId) return new Map<string, { hours: number; cost: number }>();
      let q = supabase
        .from("staff_attendance")
        .select("clock_in, clock_out, staff_id, staff(hourly_rate, pay_type, annual_salary)")
        .eq("restaurant_id", restaurantId)
        .gte("clock_in", `${reportStartDate}T00:00:00`)
        .lte("clock_in", `${reportEndDate}T23:59:59`)
        .not("clock_out", "is", null);
      if (selectedLocationId) q = q.eq("location_id", selectedLocationId);
      const { data } = await q;
      const dayMap = new Map<string, { hours: number; cost: number }>();
      for (const rec of data || []) {
        if (!rec.clock_in || !rec.clock_out) continue;
        if (isSalariedStaffRow(rec.staff)) continue;
        const day = rec.clock_in.split("T")[0];
        const hours = (new Date(rec.clock_out).getTime() - new Date(rec.clock_in).getTime()) / (1000 * 60 * 60);
        const rate = Number((rec.staff as any)?.hourly_rate) || 0;
        const existing = dayMap.get(day) || { hours: 0, cost: 0 };
        dayMap.set(day, { hours: existing.hours + hours, cost: existing.cost + hours * rate });
      }
      // Salaried staff: allocate an equal daily share to every day in the range.
      const alloc = await fetchSalaryAllocation(restaurantId, selectedLocationId ?? null, reportStartDate, reportEndDate);
      if (alloc.perDay > 0) {
        const cursor = new Date(`${reportStartDate}T00:00:00`);
        const last = new Date(`${reportEndDate}T00:00:00`);
        while (cursor <= last) {
          const day = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}-${String(cursor.getDate()).padStart(2, "0")}`;
          const existing = dayMap.get(day) || { hours: 0, cost: 0 };
          dayMap.set(day, { hours: existing.hours, cost: existing.cost + alloc.perDay });
          cursor.setDate(cursor.getDate() + 1);
        }
      }
      return dayMap;
    },
    enabled: !!restaurantId,
  });

  // Fetch planned shifts for date range
  const { data: shiftsData } = useQuery({
    queryKey: ["report-shifts", restaurantId, selectedLocationId ?? "all", reportStartDate, reportEndDate],
    queryFn: async () => {
      if (!restaurantId) return new Map<string, number>();
      let q = supabase
        .from("staff_shifts")
        .select("shift_start, shift_end")
        .eq("restaurant_id", restaurantId)
        .gte("shift_start", `${reportStartDate}T00:00:00`)
        .lte("shift_start", `${reportEndDate}T23:59:59`);
      if (selectedLocationId) q = q.eq("location_id", selectedLocationId);
      const { data } = await q;
      const dayMap = new Map<string, number>();
      for (const s of data || []) {
        const day = s.shift_start.split("T")[0];
        const hours = (new Date(s.shift_end).getTime() - new Date(s.shift_start).getTime()) / (1000 * 60 * 60);
        dayMap.set(day, (dayMap.get(day) || 0) + hours);
      }
      return dayMap;
    },
    enabled: !!restaurantId,
  });

  const attendanceMap = attendanceData ?? new Map<string, { hours: number; cost: number }>();
  const shiftsMap = shiftsData ?? new Map<string, number>();

  // Fetch reservation dates in range for bookings checklist
  const { data: bookingDays } = useQuery({
    queryKey: ["report-booking-days", restaurantId, selectedLocationId ?? "all", reportStartDate, reportEndDate],
    queryFn: async () => {
      if (!restaurantId) return new Set<string>();
      let q = supabase
        .from("reservations")
        .select("start_at")
        .eq("restaurant_id", restaurantId)
        .gte("start_at", `${reportStartDate}T00:00:00`)
        .lte("start_at", `${reportEndDate}T23:59:59`);
      if (selectedLocationId) q = q.eq("location_id", selectedLocationId);
      const { data } = await q;
      const days = new Set<string>();
      for (const row of data || []) {
        if (row.start_at) days.add(row.start_at.split("T")[0]);
      }
      return days;
    },
    enabled: !!restaurantId,
  });

  const bookingDaysSet = bookingDays ?? new Set<string>();

  // No assumed default rate: manual hours are priced only with a user-set rate.
  const [avgHourlyRate, setAvgHourlyRateState] = useState<number | null>(() => getManualLabourRate(restaurantId));
  useEffect(() => { setAvgHourlyRateState(getManualLabourRate(restaurantId)); }, [restaurantId]);
  const setAvgHourlyRate = (r: number | null) => { if (restaurantId) setManualLabourRate(restaurantId, r); setAvgHourlyRateState(r); };
  const [focusedDate, setFocusedDate] = useState<string | undefined>();
  const dayCardRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  // Period summary — orders/visitors from pos_daily_summaries (authoritative), qty from sales rows
  const periodSummary = useMemo(() => {
    const empty = {
      revenue: 0, orders: null as number | null, qtySold: 0, visitors: null as number | null,
      aov: null as number | null, foodCostPct: null as number | null, profit: 0,
      totalLabourCost: 0, labourPct: null as number | null,
      foodCostIsEstimated: true, itemsMissingCost: 0, hasAnyLabour: false, labourRateMissingDays: 0,
      costing: buildFoodCostView(null, 0),
    };
    if (!dailyData || dailyData.length === 0) return empty;

    let totalLabourCost = 0;
    let totalAdditionalExpenses = 0;
    let manualRevenueTotal = 0;
    let salesRevenue = 0;
    let qtySold = 0;
    let orderTotal: number | null = null;
    let visitorTotal: number | null = null;
    let itemsMissingCost = 0;
    let hasAnyLabour = false;
    let labourRateMissingDays = 0;
    for (const day of dailyData) {
      const ledger = ledgerEntries.get(day.date);
      const actual = attendanceMap.get(day.date);

      salesRevenue += day.revenue;
      qtySold += day.qtySold;
      // A manual order correction (including 0) replaces that day's POS receipts.
      const dayOrders = ledger?.manual_orders != null ? ledger.manual_orders : day.orders;
      if (dayOrders != null) orderTotal = (orderTotal ?? 0) + dayOrders;
      if (day.visitors != null) visitorTotal = (visitorTotal ?? 0) + day.visitors;

      if (actual && (actual.hours > 0 || actual.cost > 0)) {
        totalLabourCost += actual.cost;
        hasAnyLabour = true;
      } else if (ledger && ledger.labour_hours > 0) {
        const c = manualLabourCost(ledger.labour_hours, avgHourlyRate);
        if (c != null) { totalLabourCost += c; hasAnyLabour = true; }
        else labourRateMissingDays += 1;
      }

      if (ledger) {
        totalAdditionalExpenses += ledger.additional_expenses;
        if (!day.hasData && ledger.manual_revenue != null) {
          manualRevenueTotal += ledger.manual_revenue;
        }
        manualRevenueTotal += ledger.location_manual_revenue ?? 0;
      }
    }

    const revenue = salesRevenue + manualRevenueTotal;
    // Period food cost comes from the period resolver against period totals —
    // daily percentages are never averaged.
    const costing = buildFoodCostView(periodCostRow ?? null, revenue);
    const totalFoodCost = costing.blendedCost;
    itemsMissingCost = costing.missingCostDishes;
    const adjustedProfit = revenue - totalFoodCost - totalLabourCost - totalAdditionalExpenses;
    const labourPct: number | null = revenue > 0 && hasAnyLabour ? (totalLabourCost / revenue) * 100 : null;
    const foodCostPct: number | null = costing.foodCostPct ?? null;
    const aov = orderTotal && orderTotal > 0 ? revenue / orderTotal : null;
    const foodCostIsEstimated = costing.isEstimated;

    return {
      revenue, orders: orderTotal, qtySold, visitors: visitorTotal, aov,
      foodCostPct, profit: adjustedProfit, totalLabourCost, labourPct,
      foodCostIsEstimated, itemsMissingCost, hasAnyLabour, costing, labourRateMissingDays,
    };
  }, [dailyData, ledgerEntries, avgHourlyRate, attendanceMap, periodCostRow]);
  const profitIsEstimated = periodSummary.foodCostIsEstimated || !periodSummary.hasAnyLabour || periodSummary.labourRateMissingDays > 0;
  const postedRevenueKnown = dailyData?.some(day => day.hasData || ledgerEntries.get(day.date)?.manual_revenue != null || ledgerEntries.get(day.date)?.location_manual_revenue != null) ?? false;
  const postedDetailKnown = dailyData?.some(day => day.hasProductDetail) ?? false;
  const postedUnavailable = dailyError || ledgerError;
  // Shared operational daily sales (read-only). Used here only to say when posted revenue does not cover the period.
  const { data: opsSales } = useOperationalSales(reportStartDate, reportEndDate, selectedLocationId);
  const postedIncomplete = postedRevenueIncomplete(opsSales?.summary);
  const salesNotPostedByMonth = useMemo(() => new Map(
    groupOperational(opsSales?.days ?? [], "month").filter((g) => postedRevenueIncomplete(g.summary)).map((g) => [g.key, postedIncompleteReason(g.summary)] as [string, string]),
  ), [opsSales]);
  const postedRevenueDays = dailyData?.filter(day => day.hasData || ledgerEntries.get(day.date)?.manual_revenue != null || ledgerEntries.get(day.date)?.location_manual_revenue != null).length ?? 0;
  const ordersCoverageComplete = !!dailyData?.length && dailyData.every(day => (ledgerEntries.get(day.date)?.manual_orders ?? day.orders) != null);
  const visitorsCoverageComplete = !!dailyData?.length && dailyData.every(day => day.visitors != null);

  // Count days needing attention for summary
  const missingDaysCount = useMemo(() => {
    if (!dailyData) return 0;
    return dailyData.filter((day) => {
      const ledger = ledgerEntries.get(day.date);
      const actual = attendanceMap.get(day.date);
      const { status } = evaluateMissing(day.hasData, ledger, bookingDaysSet.has(day.date), day.visitors, actual?.hours);
      return status === "needs_attention";
    }).length;
  }, [dailyData, ledgerEntries, bookingDaysSet, attendanceMap]);

  const handleDayClick = useCallback(
    (dateStr: string) => {
      setFocusedDate(dateStr);
      // Scroll to the card
      setTimeout(() => {
        const el = dayCardRefs.current.get(dateStr);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }, 50);
    },
    []
  );

  const setDayCardRef = useCallback((dateStr: string, el: HTMLDivElement | null) => {
    if (el) {
      dayCardRefs.current.set(dateStr, el);
    } else {
      dayCardRefs.current.delete(dateStr);
    }
  }, []);

  const monthlyShared = useMemo(() => ({
    ledgerEntries,
    attendanceMap,
    bookingDays: bookingDaysSet,
    costMap: dailyCostMap ?? new Map<string, FoodCostResolverRow>(),
    avgHourlyRate,
  }), [ledgerEntries, attendanceMap, bookingDaysSet, dailyCostMap, avgHourlyRate]);

  const monthSummaries = useMemo(
    () => buildMonthSummaries(reportYear, dailyData ?? [], monthlyShared),
    [reportYear, dailyData, monthlyShared],
  );

  const { financials: monthFinancials } = useMonthlyFinancials(reportYear, monthSummaries);

  const monthlyRevenueReconciled = useMemo(
    () => monthSummaries.reduce((sum, month) => sum + month.revenue, 0) === sumCanonicalRevenue(dailyData ?? [], ledgerEntries),
    [monthSummaries, dailyData, ledgerEntries],
  );

  const weeksForMonth = useCallback(
    (month: ReportsPeriodSummary) => buildWeekSummaries(month, monthlyShared),
    [monthlyShared],
  );

  const availableYears = useMemo(() => {
    const currentYear = new Date().getFullYear();
    const first = Math.min(currentYear - 2, parseISO(startDate).getFullYear());
    return Array.from({ length: currentYear - first + 1 }, (_, index) => currentYear - index);
  }, [startDate]);

  const renderMonthlyDailyRows = useCallback((month: ReportsPeriodSummary) => (
    <div className="space-y-2">
      {month.days.map((day) => (
        <DayCard
          key={day.date}
          day={day}
          ledger={editLedgerEntries.get(day.date)}
          readLedger={ledgerEntries.get(day.date)}
          onSaveLedger={upsertLedger}
          isSaving={isSaving}
          avgHourlyRate={avgHourlyRate}
          isFocused={focusedDate === day.date}
          cardRef={(el) => setDayCardRef(day.date, el)}
          hasBookings={bookingDaysSet.has(day.date)}
          actualAttendance={attendanceMap.get(day.date)}
          plannedShiftHours={shiftsMap.get(day.date)}
          costRow={dailyCostMap?.get(day.date)}
          locationId={selectedLocationId}
        />
      ))}
    </div>
  ), [ledgerEntries, editLedgerEntries, upsertLedger, isSaving, avgHourlyRate, focusedDate, setDayCardRef, bookingDaysSet, attendanceMap, shiftsMap, dailyCostMap, selectedLocationId]);

  const dailyEmailSource: ReportEmailSource = reportView === "monthly"
    ? { kind: "snapshot", notReadyReason: "The monthly report is still loading.", snapshot: dailyLoading || costingLoading || !monthlyRevenueReconciled || postedUnavailable ? null : buildPeriodMonthlySnapshot(reportYear, monthSummaries, monthFinancials) }
    : { kind: "snapshot", notReadyReason: postedUnavailable ? "Period figures could not be loaded, so there is nothing reliable to send." : "Period figures are still loading.",
        snapshot: dailyLoading || postedUnavailable ? null : buildPeriodDailySnapshot({
          periodLabel: `${presetLabel} (${formatOrdinalRange(startDate, endDate)})`,
          summary: periodSummary, days: dailyData ?? [], ledger: ledgerEntries, postedRevenueKnown, postedRevenueDays, postedDetailKnown,
          ordersCoverageComplete, visitorsCoverageComplete, profitIsEstimated, missingDaysCount,
        }) };
  const emailReportType = reportsTab === "daily" ? (reportView === "monthly" ? "period_monthly" : "period_daily") : (reportsTab as "voids" | "refunds" | "pnl" | "cashflow" | "reconciliation");

  return (
    <PageLayout title="Reports" subtitle="Review revenue, costs and profit, and reconcile each trading day.">
      <ReportEmailProvider>
      <Tabs value={reportsTab} onValueChange={setReportsTab} className="min-w-0 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
        <TabsList className="flex flex-wrap h-auto justify-start">
          <TabsTrigger value="daily" className="gap-2">
            <ShoppingBag className="h-4 w-4" />
            Period Summary
          </TabsTrigger>
          <TabsTrigger value="voids">Voids</TabsTrigger>
          <TabsTrigger value="refunds">Refunds</TabsTrigger>
          <TabsTrigger value="removed">Removed Items</TabsTrigger>
          <TabsTrigger value="pnl" className="gap-2">
            <FileText className="h-4 w-4" />
            Profit & Loss
          </TabsTrigger>
          <TabsTrigger value="cashflow" className="gap-2">
            <Wallet className="h-4 w-4" />
            Cash Flow
          </TabsTrigger>
          <TabsTrigger value="reconciliation" className="gap-2">
            <TrendingUp className="h-4 w-4" />
            Reconciliation
          </TabsTrigger>
        </TabsList>
        {/* Removed Items has no email report; it offers its own filtered download, so no other tab's report can be sent from it. */}
        {reportsTab !== "removed" && <ReportExportMenu tab={reportsTab} reportType={emailReportType} restaurantId={restaurantId} locationId={selectedLocationId ?? null} localSources={{ daily: dailyEmailSource }} />}
        </div>

        <TabsContent value="voids"><VoidRegister /></TabsContent>
        <TabsContent value="refunds"><RefundRegister /></TabsContent>
        <TabsContent value="removed"><RemovedItemsRegister /></TabsContent>
        <TabsContent value="daily" className="space-y-4">
          <ProductsSoldPanel start={reportStartDate} end={reportEndDate} />
          <SegmentedControl
            value={reportView}
            onChange={(value: "daily" | "monthly") => setReportView(value)}
            ariaLabel="Reports view"
            className="w-full max-w-xs"
            options={[
              { value: "daily", label: "Daily", icon: <CalendarDays className="h-4 w-4" /> },
              { value: "monthly", label: "Monthly", icon: <Calendar className="h-4 w-4" /> },
            ] as const}
          />
          {reportView === "daily" ? (
            <>
          {/* Date range control */}
          <div className="flex flex-wrap items-center gap-2">
            <DateRangeSelector />
          </div>
          {/* Date Context Header */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <Calendar className="h-3.5 w-3.5" />
              <span className="font-medium text-foreground">{presetLabel}</span>
              {startDate !== endDate && (
                <span>
                  ({formatOrdinalRange(startDate, endDate)})
                </span>
              )}
            </div>
            {selectedLocationId && (
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <MapPin className="h-3.5 w-3.5" />
                <span>Filtered by location</span>
              </div>
            )}
            {missingDaysCount > 0 && (
              <Badge variant="destructive" className="text-[10px] gap-1">
                <AlertTriangle className="h-2.5 w-2.5" />
                {missingDaysCount} day{missingDaysCount > 1 ? "s" : ""} need attention
              </Badge>
            )}
          </div>

          {/* Accuracy Note */}
          <ReportsAccuracyNote locationId={selectedLocationId} />

          {/* One shared daily sales figure: each location-day once, Captiva and posted side by side. */}
          <OperationalSalesPanel start={startDate} end={endDate} locationId={selectedLocationId} />

          {dailyLoading ? (
            <div className="text-muted-foreground text-sm">Loading metrics…</div>
          ) : (
            <>
              {/* Period Summary Cards */}
              <div>
                <h2 className="text-base font-semibold">Posted figures (books)</h2>
                <p className="text-xs text-muted-foreground">Only what has been posted or entered by hand. Costs, percentages and profit below use these figures and never the provisional Captiva days above.</p>
              </div>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3 [&>*]:min-w-0 [&_input]:max-w-full [&_label]:flex-wrap [&_.text-xl]:break-words">
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between pb-1 pt-3 px-3">
                    <CardTitle className="text-xs font-medium text-muted-foreground">Posted gross revenue</CardTitle>
                    <span className="text-xs text-primary font-medium">{currencySymbol}</span>
                  </CardHeader>
                  <CardContent className="px-3 pb-3">
                    <div className="text-xl font-bold">{postedUnavailable ? "Unavailable" : postedRevenueKnown ? formatCurrency(periodSummary.revenue) : "No revenue posted"}</div>
                    <div className="text-[10px] text-muted-foreground">{postedRevenueDays}/{dailyData?.length ?? 0} days with posted or manual revenue{postedRevenueDays < (dailyData?.length ?? 0) ? " · partial" : ""}</div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between pb-1 pt-3 px-3">
                    <CardTitle className="text-xs font-medium text-muted-foreground">Posted orders</CardTitle>
                    <Receipt className="h-3.5 w-3.5 text-primary" />
                  </CardHeader>
                  <CardContent className="px-3 pb-3">
                    <div className="text-xl font-bold">{postedUnavailable ? "Unavailable" : periodSummary.orders ?? "—"}</div>
                    <div className="text-[10px] text-muted-foreground">receipts{!ordersCoverageComplete && periodSummary.orders != null ? " · partial coverage" : ""}</div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between pb-1 pt-3 px-3">
                    <CardTitle className="text-xs font-medium text-muted-foreground">AOV</CardTitle>
                    <span className="text-xs text-primary font-medium">{currencySymbol}</span>
                  </CardHeader>
                  <CardContent className="px-3 pb-3">
                    <div className="text-xl font-bold">{postedUnavailable ? "Unavailable" : ordersCoverageComplete && periodSummary.aov != null ? formatCurrency(periodSummary.aov) : "—"}</div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between pb-1 pt-3 px-3">
                    <CardTitle className="text-xs font-medium text-muted-foreground">Covers / Visitors</CardTitle>
                    <Users className="h-3.5 w-3.5 text-primary" />
                  </CardHeader>
                  <CardContent className="px-3 pb-3">
                    <div className="text-xl font-bold">{postedUnavailable ? "Unavailable" : periodSummary.visitors ?? "—"}</div>
                    {!visitorsCoverageComplete && periodSummary.visitors != null && <div className="text-[10px] text-muted-foreground">Partial covers coverage</div>}
                    {periodSummary.visitors != null && periodSummary.visitors > 0 && (
                      <div className="text-[10px] text-muted-foreground">from Captiva</div>
                    )}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between pb-1 pt-3 px-3">
                    <CardTitle className="text-xs font-medium text-muted-foreground">Posted qty sold</CardTitle>
                    <ShoppingBag className="h-3.5 w-3.5 text-primary" />
                  </CardHeader>
                  <CardContent className="px-3 pb-3">
                    <div className="text-xl font-bold">{postedUnavailable ? "Unavailable" : postedDetailKnown ? periodSummary.qtySold : "Not posted"}</div>
                    <div className="text-[10px] text-muted-foreground">item units</div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between pb-1 pt-3 px-3">
                    <CardTitle className="text-xs font-medium text-muted-foreground">
                      {periodSummary.costing.isEstimated ? "Food Cost (est.)" : "Food Cost"}
                    </CardTitle>
                    <Percent className="h-3.5 w-3.5 text-primary" />
                  </CardHeader>
                  <CardContent className="px-3 pb-3">
                    {!postedRevenueKnown || postedUnavailable ? <p className="text-sm text-muted-foreground">{postedUnavailable ? "Unavailable" : "No posted revenue to cost"}</p> : <FoodCostBlock
                      view={periodSummary.costing}
                      onViewMissing={() => setMissingCostsOpen(true)}
                    />}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between pb-1 pt-3 px-3">
                    <CardTitle className="text-xs font-medium text-muted-foreground">Labour %</CardTitle>
                    <Users className="h-3.5 w-3.5 text-primary" />
                  </CardHeader>
                  <CardContent className="px-3 pb-3">
                    <div className="text-xl font-bold">{postedUnavailable ? "Unavailable" : postedIncomplete ? "Not shown" : periodSummary.labourPct != null ? `${periodSummary.labourPct.toFixed(1)}%` : "Unknown"}</div>
                    {postedIncomplete && <div className="text-[10px] text-muted-foreground">Sales not fully posted, so a % of posted revenue would mislead</div>}
                    <div className="text-[10px] text-muted-foreground">{formatCurrency(periodSummary.totalLabourCost)}</div>
                    {periodSummary.labourRateMissingDays > 0 && (
                      <div className="text-[10px] text-warning">{periodSummary.labourRateMissingDays} day{periodSummary.labourRateMissingDays === 1 ? "" : "s"} of manual hours not costed — set a rate</div>
                    )}
                    <label className="mt-1 flex items-center gap-1 text-[10px] text-muted-foreground">
                      Manual-hours rate €/h
                      <input
                        type="number" inputMode="decimal" min="0" step="0.01"
                        aria-label="Hourly rate for manually entered labour hours"
                        className="h-7 w-16 rounded border border-input bg-background px-1 text-xs text-foreground"
                        defaultValue={avgHourlyRate ?? ""}
                        key={restaurantId ?? "none"}
                        placeholder="Not set"
                        onBlur={(e) => setAvgHourlyRate(parseLabourRate(e.target.value))}
                      />
                    </label>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between pb-1 pt-3 px-3">
                    <CardTitle className="text-xs font-medium text-muted-foreground">
                      <span title="Sales − food cost − labour − daily expenses. Monthly bills and overhead estimates are not included here; they are in the Financial Summary and the monthly report.">
                        {profitIsEstimated ? "Est. Profit" : "Profit"} (before overheads)
                      </span>
                    </CardTitle>
                    <TrendingUp className="h-3.5 w-3.5 text-success" />
                  </CardHeader>
                  <CardContent className="px-3 pb-3">
                    <div className={cn("text-xl font-bold", postedIncomplete ? "" : periodSummary.profit >= 0 ? "text-success" : "text-destructive")}>
                      {postedUnavailable ? "Unavailable" : !postedRevenueKnown ? "No revenue posted" : postedIncomplete ? "Not shown" : formatCurrency(periodSummary.profit)}
                    </div>
                    {postedIncomplete && postedRevenueKnown && opsSales && (
                      <div className="text-[10px] text-muted-foreground">Posted revenue is incomplete: {postedIncompleteReason(opsSales.summary)}.</div>
                    )}
                    <div className="space-y-0.5 mt-0.5">
                      {periodSummary.foodCostIsEstimated && (
                        <div className="text-[10px] text-warning">Margin incomplete — using est. 30% food cost</div>
                      )}
                      {periodSummary.itemsMissingCost > 0 && (
                        <div className="text-[10px] text-warning">{periodSummary.itemsMissingCost} items missing cost</div>
                      )}
                      {!periodSummary.hasAnyLabour && (
                        <div className="text-[10px] text-warning">Labour missing</div>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </div>


              {/* Calendar Navigation Strip */}
              <Card>
                <CardContent className="p-3">
                  <CalendarStrip
                    selectedStart={startDate}
                    selectedEnd={endDate}
                    onDayClick={handleDayClick}
                    dailyData={dailyData || []}
                    ledgerEntries={ledgerEntries}
                    focusedDate={focusedDate}
                    bookingDays={bookingDaysSet}
                  />
                </CardContent>
              </Card>

              {/* Daily Breakdown */}
              <div className="space-y-2">
                <h3 className="text-sm font-medium text-muted-foreground uppercase tracking-wide">
                  Daily Performance
                </h3>
                {dailyError || ledgerError ? (
                  <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                    <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                    <span>Daily figures could not be loaded, so totals are not shown as €0. {(dailyErrorObj as Error)?.message ?? ""}</span>
                  </div>
                ) : dailyLoading ? (
                  <div className="text-muted-foreground text-sm">Loading daily data…</div>
                ) : !dailyData || dailyData.length === 0 ? (
                  <p className="text-muted-foreground text-sm">No days in selected range.</p>
                ) : (
                  <div className="space-y-2">
                    {dailyData.map((day) => (
                      <DayCard
                        key={day.date}
                        day={day}
                        ledger={editLedgerEntries.get(day.date)}
                        readLedger={ledgerEntries.get(day.date)}
                        onSaveLedger={upsertLedger}
                        isSaving={isSaving}
                        avgHourlyRate={avgHourlyRate}
                        isFocused={focusedDate === day.date}
                        cardRef={(el) => setDayCardRef(day.date, el)}
                        hasBookings={bookingDaysSet.has(day.date)}
                        actualAttendance={attendanceMap.get(day.date)}
                        plannedShiftHours={shiftsMap.get(day.date)}
                        costRow={dailyCostMap?.get(day.date)}
                        locationId={selectedLocationId}
                      />
                    ))}
                  </div>
                )}
              </div>

              <MissingCostsDialog
                open={missingCostsOpen}
                onOpenChange={setMissingCostsOpen}
                startDate={startDate}
                endDate={endDate}
                locationId={selectedLocationId}
                label={startDate === endDate ? startDate : `${startDate} → ${endDate}`}
              />
            </>
          )}
            </>
          ) : (
            <>
            <OperationalSalesPanel byMonth title={`${reportYear} daily sales by month`} start={reportStartDate} end={reportEndDate} locationId={selectedLocationId} />
            <MonthlyReportsView
              salesNotPosted={salesNotPostedByMonth}
              year={reportYear}
              years={availableYears}
              onYearChange={setReportYear}
              months={monthSummaries}
              weeksFor={weeksForMonth}
              isLoading={dailyLoading || costingLoading || !monthlyRevenueReconciled}
              renderDailyRows={renderMonthlyDailyRows}
              financials={monthFinancials}
            />
            </>
          )}
        </TabsContent>

        <TabsContent value="pnl">
          <ProfitLossReport />
        </TabsContent>

        <TabsContent value="cashflow">
          <CashFlowReport />
        </TabsContent>

        <TabsContent value="reconciliation">
          <ReconciliationReport />
        </TabsContent>
      </Tabs>
      </ReportEmailProvider>
    </PageLayout>
  );
}
