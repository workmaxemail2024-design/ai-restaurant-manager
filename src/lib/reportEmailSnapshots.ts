import type { ReportSnapshot } from "../../supabase/functions/_shared/reportEmail";
import type { DailyMetrics } from "@/hooks/useDailyBreakdown";
import type { ReportsPeriodSummary } from "@/lib/reportsMonthly";
import type { MonthFinancials } from "@/lib/monthlyFinancials";
import type { FoodCostView } from "@/lib/foodCosting";
import { formatCurrency } from "@/lib/currency";
import { formatOrdinalDate } from "@/lib/ordinalDate";

type LedgerLike = { manual_revenue?: number | null; location_manual_revenue?: number | null; manual_orders?: number | null };

export interface PeriodDailyInput {
  periodLabel: string;
  summary: {
    revenue: number; orders: number | null; qtySold: number; visitors: number | null; aov: number | null; profit: number;
    totalLabourCost: number; labourPct: number | null; labourRateMissingDays: number; foodCostIsEstimated: boolean; costing: FoodCostView;
  };
  days: DailyMetrics[];
  ledger: Map<string, LedgerLike>;
  postedRevenueKnown: boolean;
  postedRevenueDays: number;
  postedDetailKnown: boolean;
  ordersCoverageComplete: boolean;
  visitorsCoverageComplete: boolean;
  profitIsEstimated: boolean;
  missingDaysCount: number;
}

/** Same rules as the Period Summary cards: unknown stays unknown, never €0. */
export function buildPeriodDailySnapshot(i: PeriodDailyInput): ReportSnapshot {
  const s = i.summary;
  const n = i.days.length;
  const fc = s.costing;
  const notes: string[] = [
    "Profit (before overheads) = posted revenue − food cost − labour − daily expenses. Monthly bills and overhead estimates are not included.",
  ];
  if (i.postedRevenueDays < n) notes.push(`Revenue is posted for ${i.postedRevenueDays} of ${n} days; the other days have no posted or manual revenue and are not counted as €0 sales.`);
  if (s.foodCostIsEstimated) notes.push("Food cost is incomplete: revenue without a usable recipe cost uses an estimated 30% food cost.");
  if (s.labourRateMissingDays) notes.push(`${s.labourRateMissingDays} day(s) of manual labour hours are not costed because no hourly rate is set.`);
  if (!i.ordersCoverageComplete && s.orders != null) notes.push("Orders are partial: not every day has a receipt count.");
  if (!i.visitorsCoverageComplete && s.visitors != null) notes.push("Covers are partial: not every day has a visitor count from Captiva.");
  if (i.missingDaysCount) notes.push(`${i.missingDaysCount} day(s) need attention in the daily journal.`);
  const revDay = (d: DailyMetrics) => {
    const l = i.ledger.get(d.date);
    const manual = (!d.hasData && l?.manual_revenue != null ? l.manual_revenue : 0) + (l?.location_manual_revenue ?? 0);
    const has = d.hasData || l?.manual_revenue != null || l?.location_manual_revenue != null;
    return has ? d.revenue + manual : null;
  };
  return {
    reportType: "period_daily",
    periodLabel: i.periodLabel,
    headline: [
      { label: "Posted gross revenue", value: i.postedRevenueKnown ? formatCurrency(s.revenue) : "No revenue posted", note: `${i.postedRevenueDays}/${n} days with posted or manual revenue${i.postedRevenueDays < n ? " · partial" : ""}` },
      { label: "Posted orders", value: s.orders == null ? "—" : String(s.orders), note: `receipts${!i.ordersCoverageComplete && s.orders != null ? " · partial coverage" : ""}` },
      { label: "AOV", value: i.ordersCoverageComplete && s.aov != null ? formatCurrency(s.aov) : "—", note: i.ordersCoverageComplete ? "Revenue ÷ orders" : "Not shown — orders incomplete" },
      { label: "Covers / visitors", value: s.visitors == null ? "—" : String(s.visitors), note: !i.visitorsCoverageComplete && s.visitors != null ? "Partial covers coverage" : "From Captiva" },
      { label: "Posted qty sold", value: i.postedDetailKnown ? String(s.qtySold) : "Not posted", note: "item units" },
      { label: fc.isEstimated ? "Food cost (est.)" : "Food cost", value: !i.postedRevenueKnown ? "No posted revenue to cost" : `${formatCurrency(fc.blendedCost)}${fc.foodCostPct != null ? ` · ${fc.foodCostPct.toFixed(1)}%` : ""}`, tone: fc.isEstimated ? "warn" : undefined, note: i.postedRevenueKnown ? `${formatCurrency(fc.historicalCost)} historical · ${formatCurrency(fc.fallbackCost)} baseline · ${formatCurrency(fc.estimatedCost)} estimated (30%)` : undefined },
      { label: "Labour %", value: s.labourPct != null ? `${s.labourPct.toFixed(1)}%` : "Unknown", note: formatCurrency(s.totalLabourCost) },
      { label: `${i.profitIsEstimated ? "Est. profit" : "Profit"} (before overheads)`, value: i.postedRevenueKnown ? formatCurrency(s.profit) : "No revenue posted", tone: !i.postedRevenueKnown ? undefined : s.profit >= 0 ? "good" : "bad", note: i.profitIsEstimated ? "Estimate — see notes" : undefined },
    ],
    notes,
    sections: [{
      title: "Daily figures", description: "One row per trading day. “Not posted” means no figure was recorded — not zero.",
      columns: ["Day", "Posted revenue", "Orders", "Covers", "Qty sold", "Source"],
      rows: i.days.map((d) => {
        const r = revDay(d); const l = i.ledger.get(d.date);
        const orders = l?.manual_orders != null ? l.manual_orders : d.orders;
        return [formatOrdinalDate(d.date, true), r == null ? "Not posted" : formatCurrency(r), orders == null ? "—" : String(orders), d.visitors == null ? "—" : String(d.visitors),
          d.hasProductDetail ? String(d.qtySold) : "Not posted", d.hasData ? (d.hasSummary ? "POS summary" : "POS sales") : r != null ? "Manual entry" : "No data"];
      }),
    }],
  };
}

export function buildPeriodMonthlySnapshot(year: number, months: ReportsPeriodSummary[], fin?: Map<string, MonthFinancials>): ReportSnapshot {
  const revenue = months.reduce((a, m) => a + m.revenue, 0);
  const tradingDays = months.reduce((a, m) => a + m.tradingDays, 0);
  const attention = months.reduce((a, m) => a + m.needsAttentionDays, 0);
  const anyEstimated = months.some((m) => m.costing.isEstimated);
  const op = months.map((m) => fin?.get(m.key)?.operatingProfit ?? null);
  const opKnown = op.filter((v): v is number => v != null);
  return {
    reportType: "period_monthly",
    periodLabel: String(year),
    headline: [
      { label: "Revenue", value: formatCurrency(revenue), note: `${tradingDays} trading days with revenue` },
      { label: "Food cost", value: formatCurrency(months.reduce((a, m) => a + m.costing.blendedCost, 0)), tone: anyEstimated ? "warn" : undefined, note: anyEstimated ? "Partly estimated (30% on uncosted revenue)" : "From recipe costing" },
      { label: "Labour", value: formatCurrency(months.reduce((a, m) => a + m.totalLabourCost, 0)) },
      { label: "Profit before overheads", value: formatCurrency(months.reduce((a, m) => a + m.profit, 0)) },
      { label: "Operating profit", value: opKnown.length ? formatCurrency(opKnown.reduce((a, b) => a + b, 0)) : "Unknown", note: opKnown.length < months.length ? `Known for ${opKnown.length} of ${months.length} months` : "After overheads and bills" },
      { label: "Days needing attention", value: String(attention), tone: attention ? "warn" : "good" },
    ],
    notes: [
      "Profit before overheads = revenue − food cost − labour − daily expenses. Operating profit also deducts overheads and actual bills where recorded.",
      ...(anyEstimated ? ["Some food cost is estimated at 30% of revenue that has no usable recipe cost."] : []),
      ...months.flatMap((m) => (fin?.get(m.key)?.flags ?? []).map((f) => `${m.label}: ${f}`)).slice(0, 12),
    ],
    sections: [{
      title: `Months in ${year}`, columns: ["Month", "Revenue", "Trading days", "Orders", "Covers", "Food cost", "Labour", "Profit before overheads", "Operating profit", "Completeness"],
      rows: months.map((m, idx) => [m.label, formatCurrency(m.revenue), String(m.tradingDays), m.orders == null ? "—" : String(m.orders), m.visitors == null ? "—" : String(m.visitors),
        `${formatCurrency(m.costing.blendedCost)}${m.costing.isEstimated ? " (est.)" : ""}`, m.hasAnyLabour ? formatCurrency(m.totalLabourCost) : "Unknown", formatCurrency(m.profit),
        op[idx] == null ? "Unknown" : formatCurrency(op[idx]!), m.completenessPct == null ? "—" : `${Math.round(m.completenessPct)}%${m.needsAttentionDays ? ` · ${m.needsAttentionDays} need attention` : ""}`]),
    }],
  };
}
