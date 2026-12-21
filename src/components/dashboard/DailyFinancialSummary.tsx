import { AlertTriangle, TrendingUp } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useDailyFinancialSummary } from "@/hooks/useDailyFinancialSummary";
import { useOperationalSales } from "@/hooks/useOperationalSales";
import { aovText, coverageText, grossText, postedIncompleteReason, postedRevenueIncomplete } from "@/lib/operationalSalesText";
import { formatCurrency } from "@/lib/currency";
import { cn } from "@/lib/utils";

function Stat({
  label,
  value,
  sub,
  tone,
  size = "md",
  estimated,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "default" | "cost" | "profit-positive" | "profit-negative";
  size?: "sm" | "md" | "hero";
  estimated?: boolean;
}) {
  return (
    <div
      className={cn(
        "rounded-lg border bg-muted/30 p-3",
        size === "hero" && "bg-card border-primary/30 p-4",
        estimated && "border-dashed border-warning/60 bg-warning/5"
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <p
          className={cn(
            "text-xs text-muted-foreground",
            size === "hero" && "text-sm font-medium text-foreground"
          )}
        >
          {label}
        </p>
        {estimated && (
          <Badge variant="outline" className="text-[10px] border-warning/60 text-warning">
            Estimated
          </Badge>
        )}
      </div>
      <p
        className={cn(
          "font-semibold mt-1 break-words",
          size === "hero" ? "text-3xl" : size === "sm" ? "text-base" : "text-lg",
          tone === "cost" && "text-foreground/80",
          tone === "profit-positive" && "text-success",
          tone === "profit-negative" && "text-destructive"
        )}
      >
        {value}
      </p>
      {sub && <p className="text-[11px] text-muted-foreground mt-0.5">{sub}</p>}
    </div>
  );
}

interface Props {
  startDate: string;
  endDate: string;
  locationId: string | null;
  periodLabel: string;
}

export function DailyFinancialSummary({ startDate, endDate, locationId, periodLabel }: Props) {
  const { data, isLoading, isError, error } = useDailyFinancialSummary(startDate, endDate, locationId);
  // Shared operational daily sales (each location-day once). Costs, percentages and profit below stay on posted revenue only.
  const opsQuery = useOperationalSales(startDate, endDate, locationId);
  const ops = opsQuery.data?.summary;
  const postedIncomplete = postedRevenueIncomplete(ops);

  if (isError) {
    return (
      <Card className="mt-4">
        <CardContent role="alert" className="p-4 sm:p-5 flex items-start gap-2 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span>Financial Summary could not be loaded, so no figures are shown. {(error as Error)?.message}</span>
        </CardContent>
      </Card>
    );
  }

  if (isLoading || !data) {
    return (
      <Card className="mt-4">
        <CardContent className="p-4 sm:p-5 space-y-3">
          <Skeleton className="h-4 w-40" />
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-16 w-full" />
            ))}
          </div>
        </CardContent>
      </Card>
    );
  }

  // Result is only "confirmed" when the essential inputs are sufficiently complete:
  // real revenue, real (non-estimated) food cost, labour cost present and reviewed,
  // and overheads configured.
  const isIndicative =
    !data.isComplete ||
    data.foodCostIsEstimated ||
    data.labourCost <= 0 ||
    data.labourStatus !== "entered" ||
    data.marginBasis !== "net" ||
    !data.labourConfirmed ||
    !data.hasOverheads;

  const profitTone = isIndicative
    ? "default"
    : data.operatingProfit >= 0
      ? "profit-positive"
      : "profit-negative";

  return (
    <Card className="mt-4">
      <CardContent className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-semibold">Financial Summary · {periodLabel}</h3>
          </div>
          {data.isComplete ? (
            <Badge variant="outline" className="text-[11px]">
              Complete
            </Badge>
          ) : (
            <Badge variant="secondary" className="text-[11px]">
              Incomplete / estimated
            </Badge>
          )}
        </div>

        {/* 1. Revenue — the headline figure */}
        <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 [&>*]:min-w-0">
          <Stat
            label="Sales (gross incl. VAT)"
            value={opsQuery.isError ? "Unavailable" : opsQuery.isLoading ? "…" : ops?.gross != null ? grossText(ops) : "—"}
            size="hero"
            sub={
              opsQuery.isError ? "Daily sales could not be loaded — not shown as €0"
                : !ops ? undefined
                : [
                    ops.gross == null ? (ops.pendingDays > 0 && ops.missingDays === 0 ? "Not in yet" : "No sales figure — unknown, not €0") : coverageText(ops),
                    ops.provisionalDays > 0 ? "provisional Captiva days are not approved" : null,
                  ].filter(Boolean).join(" • ")
            }
          />
          <Stat
            label="Posted revenue (books)"
            value={data.revenueKnown ? formatCurrency(data.revenue) : "Nothing posted"}
            size="sm"
            sub={
              !data.revenueKnown
                ? "Costs and profit below use posted revenue only"
                : [
                    ops ? `${ops.postedDays} of ${ops.grossDays} days with sales` : null,
                    data.revenueNet != null
                      ? `Net ${formatCurrency(data.revenueNet)}${data.vat != null ? ` · VAT ${formatCurrency(data.vat)}` : ""}`
                      : data.netCoverage === "partial"
                        ? "Net known for some days only"
                        : "Net / VAT not available",
                    data.revenueSources.manual > 0 ? `${data.revenueSources.manual} manual day${data.revenueSources.manual === 1 ? "" : "s"}` : null,
                    "used for costs and profit",
                  ].filter(Boolean).join(" • ")
            }
          />
          <Stat
            label="Orders"
            value={ops ? (ops.orders != null ? String(ops.orders) : "—") : data.orders != null ? String(data.orders) : "—"}
            size="sm"
            sub={ops
              ? [ops.aov != null ? `Avg order ${aovText(ops)}${ops.aovPartial ? ` (${ops.aovDays} of ${ops.grossDays} days)` : ""}` : "Average order not known",
                 ops.orders != null && ops.orderDays < ops.grossDays ? `orders known for ${ops.orderDays} of ${ops.grossDays} days` : null].filter(Boolean).join(" • ")
              : data.aov != null ? `AOV ${formatCurrency(data.aov)} (posted)` : "AOV —"}
          />
          <Stat
            label="Covers"
            size="sm"
            value={data.covers != null ? String(data.covers) : "—"}
            sub="From posted records only"
          />
        </div>

        {/* 2. Costs in order of impact: Labour → Food/COGS → Expenses → Overheads */}
        <p className="mt-4 mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Costs
        </p>
        <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4">
          <Stat
            label="Labour Cost"
            value={data.labourStatus === "not_entered" ? "Not entered" : data.labourCost > 0 ? formatCurrency(data.labourCost) : "—"}
            tone="cost"
            estimated={data.labourSource === "manual" || (data.labourSource === "attendance" && !data.labourConfirmed)}
            sub={[
              data.labourHours > 0 ? `${data.labourHours.toFixed(1)}h` : null,
              data.labourPct != null && !postedIncomplete ? `${data.labourPct.toFixed(1)}% of ${data.marginBasis} sales` : null,
              data.labourStatus === "partial" ? "Some hours not priced — cost incomplete" : null,
              data.missingPayRateStaff > 0 ? `${data.missingPayRateStaff} staff missing pay rate — cost incomplete` : null,
              data.salariedLabourCost > 0
                ? `${formatCurrency(data.hourlyLabourCost)} hourly + ${formatCurrency(data.salariedLabourCost)} salary`
                : null,
              data.labourSource === "manual"
                ? "Manual hours"
                : data.labourSource === "attendance"
                  ? data.labourConfirmed
                    ? "Attendance confirmed"
                    : "Attendance not reviewed"
                  : "No labour data",
            ]

              .filter(Boolean)
              .join(" • ")}
          />
          <Stat
            label={data.foodCostIsEstimated ? "Estimated Food Cost" : "Theoretical Food Cost"}
            value={formatCurrency(data.foodCost)}
            tone="cost"
            estimated={data.foodCostIsEstimated}
            sub={[
              data.foodCostPct != null && !postedIncomplete ? `${data.foodCostPct.toFixed(1)}% of ${data.marginBasis} sales` : null,
              postedIncomplete ? "Covers posted sales only" : null,
              !data.foodCostIsEstimated ? "From recipes, not stock counts" : null,
              data.foodCostIsEstimated
                ? "Estimated — recipe data incomplete"
                : data.recipeCoveragePct != null
                  ? `${data.recipeCoveragePct.toFixed(0)}% recipe coverage`
                  : null,
              data.uncostedDishCount > 0
                ? `${data.uncostedDishCount} uncosted dish${data.uncostedDishCount === 1 ? "" : "es"} (${formatCurrency(data.uncostedRevenue)} sales)`
                : null,
            ]
              .filter(Boolean)
              .join(" • ")}
          />
          <Stat
            label="Other Daily Expenses"
            value={formatCurrency(data.dailyExpenses)}
            tone="cost"
            sub={
              data.dailyExpenseCount > 0
                ? `${data.dailyExpenseCount} entr${data.dailyExpenseCount === 1 ? "y" : "ies"}`
                : "No detailed entries"
            }
          />
          <Stat
            label="Bills (actual)"
            value={data.actualExpenseCount > 0 ? formatCurrency(data.actualExpenses) : "None recorded"}
            tone="cost"
            sub={
              data.actualExpenseCount > 0
                ? `${Object.entries(data.actualExpenseByCategory).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, v]) => `${c} ${formatCurrency(v)}`).join(" · ")} — monthly bills, share for these dates${data.actualWageBillsExcluded > 0 ? "; wage bills counted under labour" : ""}${data.actualVatUnclear > 0 ? `; VAT unclear on ${data.actualVatUnclear}` : ""}`
                : data.actualWageBillsExcluded > 0 ? "Wage bills counted under labour" : "No imported bills for these months"
            }
          />
          <Stat
            label="Allocated Overheads (estimates)"
            value={formatCurrency(data.overheads)}
            tone="cost"
            sub={data.hasOverheads ? "Recurring estimates; any replaced by a real bill are left out" : "No overheads configured"}
          />
        </div>

        {/* 3. Result */}
        <div className="grid gap-3 grid-cols-1 lg:grid-cols-3 mt-4">
          {postedIncomplete && ops ? (
            <>
              <Stat
                label="Profit"
                value="Not shown"
                size="hero"
                sub={`Posted revenue is incomplete for this period: ${postedIncompleteReason(ops)}. Costs cover the whole period, so a profit would mislead.`}
              />
              <Stat label="Margin" value="—" sub="Not shown until the period's sales are posted" />
            </>
          ) : (
            <>
              <Stat
                label={isIndicative ? "Indicative Profit" : "Operating Profit"}
                value={formatCurrency(data.operatingProfit)}
                tone={profitTone}
                size="hero"
                estimated={isIndicative}
                sub={
                  isIndicative
                    ? `Indicative — ${data.missing.length > 0 ? data.missing.slice(0, 3).join(", ") : "some inputs incomplete or estimated"}`
                    : `${data.marginBasis === "net" ? "Net sales" : "Gross sales"} − theoretical food cost − labour − daily expenses − bills − remaining estimates`
                }
              />
              <Stat
                label={isIndicative ? "Indicative Margin" : "Operating Margin"}
                value={
                  data.operatingMarginPct != null ? `${data.operatingMarginPct.toFixed(1)}%` : "—"
                }
                tone={profitTone}
                estimated={isIndicative}
              />
            </>
          )}

          <Stat
            label="Supplier Purchases"
            value={data.purchaseOrderCount > 0 ? formatCurrency(data.purchases) : "—"}
            tone="cost"
            size="sm"
            sub={
              data.purchaseOrderCount > 0
                ? `${data.purchaseOrderCount} received order${data.purchaseOrderCount > 1 ? "s" : ""} (not in profit)`
                : "No received purchase orders"
            }
          />
        </div>

        {data.foodCostIsEstimated && (
          <div className="mt-3 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs text-foreground">
            <AlertTriangle className="h-4 w-4 text-warning shrink-0 mt-0.5" />
            <span>
              Margin incomplete — food cost data missing. Showing an estimated food cost at 30% of
              revenue until recipes cover more sold items.
            </span>
          </div>
        )}

        {!data.isComplete && !postedIncomplete && (
          <p className="mt-2 text-xs text-muted-foreground">
            Profit is indicative only. Outstanding: {data.missing.join(", ")}.
          </p>
        )}

        {data.unvaluedSupplierDocs > 0 && (
          <p className="mt-1 text-xs text-muted-foreground">
            {data.unvaluedSupplierDocs} supplier document
            {data.unvaluedSupplierDocs > 1 ? "s" : ""} not linked to a purchase order — excluded from
            costs to avoid double counting.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
