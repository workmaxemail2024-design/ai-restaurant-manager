import { useState } from "react";
import { useProductsSold } from "@/hooks/useProductsSold";
import { SegmentedControl } from "@/components/common/SegmentedControl";
import { formatOrdinalRange } from "@/lib/ordinalDate";
import { rankProducts, rankingProducts, type RankingKind, type RankingMetric } from "@/lib/productsSold";
import { formatCurrency } from "@/lib/currency";

/** Reports keeps compact dish/drink rankings for its chosen reporting range only. */
export function ProductsSoldPanel({ start, end }: { start: string; end: string }) {
  const query = useProductsSold(start, end);
  const data = query.data;

  if (query.isError) return <p role="alert" className="text-sm text-destructive">Dish and drink rankings could not be loaded.</p>;
  if (query.isLoading) return <p className="text-sm text-muted-foreground">Loading dish and drink rankings…</p>;
  if (!data) return null;
  return <ProductsSoldRankings start={start} end={end} data={data} />;
}

export function ProductsSoldRankings({ start, end, data }: { start: string; end: string; data: NonNullable<ReturnType<typeof useProductsSold>["data"]> }) {
  const [kind, setKind] = useState<RankingKind>("both");
  const [metric, setMetric] = useState<RankingMetric>("units");
  const eligible = rankingProducts(data.products, kind);
  const priced = eligible.filter(p => p.knownGross != null);
  const coveredUnits = priced.reduce((sum, p) => sum + (p.pricedQuantity ?? 0), 0);
  const totalUnits = eligible.reduce((sum, p) => sum + (p.quantity ?? 0), 0);
  const top = rankProducts(data.products, kind, "top", 10, metric);
  const bottom = rankProducts(data.products, kind, "bottom", 10, metric);
  const multipleLocations = data.locations.length > 1;
  const locationName = (id: string) => data.locations.find(location => location.id === id)?.name ?? "Restaurant";

  return <section aria-label="Top and bottom dishes and drinks" className="min-w-0 space-y-3 rounded-lg border border-border p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 className="text-base font-semibold">Top & bottom dishes and drinks</h2><p className="text-xs text-muted-foreground">{formatOrdinalRange(start, end)}</p></div>
      <SegmentedControl value={kind} onChange={(value: RankingKind) => setKind(value)} ariaLabel="Ranking products" className="w-full max-w-sm"
        options={[{ value: "food", label: "Food" }, { value: "drinks", label: "Drinks" }, { value: "both", label: "Both" }]} />
    </div>
    <div className="space-y-1"><p className="text-xs font-medium">Rank by</p>
      <SegmentedControl<RankingMetric> value={metric} onChange={setMetric} ariaLabel="Rank by" className="w-full max-w-sm"
        options={[{ value: "units", label: "Units sold" }, { value: "revenue", label: "Revenue (€)" }]} />
    </div>
    <p className="text-xs text-muted-foreground">Posted gross coverage: {coveredUnits} of {totalUnits} eligible units; {priced.length} of {eligible.length} products have recorded revenue. Revenue ranking uses known posted subtotals only and is partial where units are unpriced. Provisional journal units have no revenue; unknown amounts are excluded, recorded zero is retained.</p>
    {data.rankingMismatches.length > 0 && <details className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
      <summary className="cursor-pointer font-medium">Ranking revenue excluded for {data.rankingMismatches.length} location-day{data.rankingMismatches.length === 1 ? "" : "s"} — totals differ</summary>
      <p className="mt-2 text-muted-foreground">All posted POS line gross differs from the latest Captiva official gross on these days. Their revenue is excluded from rankings; retained units are provisional and may include voids. This comparison does not establish the cause or a loss. Booked figures are unchanged.</p>
      <ul className="mt-2 space-y-2">{data.rankingMismatches.map(day => <li key={`${day.locationId}|${day.date}`} className="flex flex-wrap justify-between gap-x-3 gap-y-1">
        <span>{formatOrdinalRange(day.date, day.date)} · {locationName(day.locationId)}</span>
        <span className="tabular-nums">Posted POS lines {formatCurrency(day.postedCents / 100)} · Captiva official {formatCurrency(day.officialCents / 100)}</span>
      </li>)}</ul>
    </details>}
    {!top.length ? <p className="text-sm text-muted-foreground">{metric === "revenue" ? "No recorded posted revenue for this selection. Try Units sold or another reporting period; missing revenue is not zero." : "No rankable quantities for this selection. Missing detail is not zero."}</p>
      : <div className="grid gap-4 md:grid-cols-2">
        {([[`Top 10 by ${metric === "units" ? "units sold" : "revenue"}`, top], [`Bottom 10 by ${metric === "units" ? "units sold" : "revenue"}`, bottom]] as const).map(([title, list]) => <div key={title} className="min-w-0 rounded-md border border-border">
          <h3 className="border-b border-border px-3 py-2 text-sm font-medium">{title}</h3>
          <div aria-hidden="true" className="grid grid-cols-[minmax(0,1fr)_4.5rem_7rem] gap-2 border-b border-border px-3 py-2 text-right text-xs text-muted-foreground"><span /><span>Units sold</span><span>Revenue (€)</span></div>
          <ol className="divide-y divide-border text-sm">{list.map((product, index) => <li key={product.key} className="grid grid-cols-[minmax(0,1fr)_4.5rem_7rem] gap-2 px-3 py-2">
            <span className="min-w-0 break-words">{index + 1}. {product.name}{multipleLocations && <span className="block text-xs text-muted-foreground">{locationName(product.locationId)}</span>}</span>
            <span className="text-right tabular-nums"><span className="sr-only">Units sold: </span>{product.quantity}{(product.source !== "Posted" || product.rankingWithheld) && <span className="block text-xs text-muted-foreground">provisional</span>}{product.rankingWithheld && <span className="block text-xs text-muted-foreground">may include voids</span>}</span>
            <span className="text-right tabular-nums"><span className="sr-only">Revenue: </span>{product.knownGross == null ? "—" : formatCurrency(product.knownGross)}{product.knownGross != null && <span className="block text-xs text-muted-foreground">{(product.unpricedRows ?? 0) > 0 ? "Partial · " : ""}{product.pricedQuantity} of {product.quantity} units priced</span>}</span>
          </li>)}</ol>
        </div>)}
      </div>}
    <p className="text-xs text-muted-foreground">Known positive units only; notes, modifiers, identified void/refund rows and unknown quantities are excluded.</p>
  </section>;
}
