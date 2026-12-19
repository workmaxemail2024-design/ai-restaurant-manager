import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatCurrency } from "@/lib/currency";
import { formatOrdinalDate } from "@/lib/ordinalDate";
import { CASH_FIELD_LABEL, EMPTY_CASH_CHECK, parseAmount, shiftCashCheck, type CashCheckInputs } from "@/lib/shiftCashCheck";
import { cn } from "@/lib/utils";

type Field = keyof typeof CASH_FIELD_LABEL;
export interface CashSuggestion { cents: number | null; note: string }
const eur = (c: number) => formatCurrency(c / 100);
const HINT: Partial<Record<Field, string>> = {
  drawerRefunds: "Only refunds handed back in cash and not already taken off the receipts above.",
  payouts: "Only payouts you hold a receipt or note for.",
  dropsInBag: "The part of the safe drops that went into the same bank bag. Enter 0 if none.",
  retainedFloat: "Cash left in the till for the next shift.",
};

/** One location, one date. Works on this screen only: nothing is saved, sent or added to any report. */
export function ShiftCashCheck({ locations, defaultDate, suggest }: {
  locations: { id: string; name: string }[]; defaultDate: string; suggest: (locationId: string, date: string) => CashSuggestion;
}) {
  const [loc, setLoc] = useState(locations[0]?.id ?? "");
  const [date, setDate] = useState(defaultDate);
  const [v, setV] = useState<CashCheckInputs>(EMPTY_CASH_CHECK);
  const res = useMemo(() => shiftCashCheck(v), [v]);
  const s = loc && date ? suggest(loc, date) : { cents: null, note: "Choose a location and date." };
  const dirty = (Object.keys(CASH_FIELD_LABEL) as Field[]).some((k) => v[k] !== "") || v.bankMatched;
  const field = (k: Field, extra?: React.ReactNode) => { const bad = parseAmount(v[k]).invalid; return (
    <div key={k} className="space-y-1">
      <Label htmlFor={`cc-${k}`}>{CASH_FIELD_LABEL[k]} (€)</Label>
      <Input id={`cc-${k}`} inputMode="decimal" autoComplete="off" placeholder="Blank = unknown" className="h-11" value={v[k]} aria-invalid={bad}
        aria-describedby={`cc-${k}-h`} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
      <p id={`cc-${k}-h`} className={cn("text-xs", bad ? "text-destructive" : "text-muted-foreground")}>{bad ? "Enter a positive amount such as 120.50." : HINT[k] ?? ""}</p>
      {extra}
    </div>); };
  const line = (label: string, value: string, strong = false) => <div className="flex flex-wrap items-baseline justify-between gap-x-4"><dt className="text-muted-foreground">{label}</dt><dd className={cn("tabular-nums", strong && "text-base font-semibold")}>{value}</dd></div>;
  const gaps = (list: string[]) => list.length > 0 && <p className="text-sm">Still unknown: {list.join(", ")}.</p>;

  return <section className="space-y-4" aria-labelledby="cc-title">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="cc-title" className="text-lg font-semibold">Shift cash check</h2>
      <span className="rounded-md border border-dashed px-2 py-1 text-xs font-medium" role="status">{dirty ? "Unsaved inputs — kept on this screen only" : "Nothing is saved — calculator only"}</span>
    </div>
    <p className="text-sm text-muted-foreground">A working sheet for one till shift. Figures you type here are not stored and do not change any report or total. Leave a box blank when you do not know the figure; type 0 only when it really was nil.</p>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="space-y-1"><Label htmlFor="cc-loc">Location</Label>
        <Select value={loc || "_none"} onValueChange={(x) => setLoc(x === "_none" ? "" : x)}>
          <SelectTrigger id="cc-loc" className="h-11"><SelectValue placeholder="Choose a location" /></SelectTrigger>
          <SelectContent>{locations.length ? locations.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>) : <SelectItem value="_none">No location</SelectItem>}</SelectContent>
        </Select></div>
      <div className="space-y-1"><Label htmlFor="cc-date">Trading date</Label><Input id="cc-date" type="date" className="h-11" value={date} onChange={(e) => setDate(e.target.value)} /></div>
    </div>
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <fieldset className="space-y-3 rounded-xl border bg-card p-4">
        <legend className="px-1 text-sm font-semibold">Drawer</legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {field("openingFloat")}
          {field("cashReceipts", <div className="text-xs">
            <p className="text-muted-foreground">{s.note}</p>
            {s.cents != null && <Button type="button" variant="outline" size="sm" className="mt-1 min-h-11" onClick={() => setV({ ...v, cashReceipts: (s.cents! / 100).toFixed(2) })}>Use {eur(s.cents)}</Button>}
          </div>)}
          {(["payIns", "drawerRefunds", "payouts", "safeDrops", "closingCount"] as Field[]).map((k) => field(k))}
        </div>
      </fieldset>
      <fieldset className="space-y-3 rounded-xl border bg-card p-4">
        <legend className="px-1 text-sm font-semibold">Deposit</legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {field("retainedFloat")}{field("dropsInBag")}{field("bankCredit")}
          <label className="flex min-h-11 items-start gap-2 text-sm sm:col-span-2">
            <Checkbox className="mt-0.5" checked={v.bankMatched} onCheckedChange={(c) => setV({ ...v, bankMatched: c === true })} />
            <span>I have matched this bank credit to this bag (same deposit slip or reference)</span>
          </label>
        </div>
      </fieldset>
    </div>
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" aria-live="polite">
      <div className="space-y-2 rounded-xl border p-4 text-sm">
        <h3 className="font-semibold">Drawer result{loc && date ? ` · ${locations.find((l) => l.id === loc)?.name ?? ""} · ${formatOrdinalDate(date, true)}` : ""}</h3>
        <dl className="space-y-1">
          {line("Expected in drawer", res.expectedDrawer == null ? "Unknown" : eur(res.expectedDrawer))}
          {line("Counted", parseAmount(v.closingCount).cents == null ? "Unknown" : eur(parseAmount(v.closingCount).cents!))}
          {line(res.varianceLabel ? `${res.varianceLabel}${res.varianceLabel === "Balanced" ? "" : " (counted − expected)"}` : "Short / over", res.variance == null ? "Unknown" : `${res.variance > 0 ? "+" : res.variance < 0 ? "−" : ""}${eur(Math.abs(res.variance))}`, true)}
        </dl>
        <p className="text-xs text-muted-foreground">Float + receipts + pay-ins − payouts − drawer refunds − safe drops.</p>
        {gaps(res.drawerGaps)}
      </div>
      <div className="space-y-2 rounded-xl border p-4 text-sm">
        <h3 className="font-semibold">Deposit result</h3>
        <dl className="space-y-1">
          {line("Expected in bag", res.expectedBag == null ? "Unknown" : eur(res.expectedBag))}
          {line("Bank credit − expected bag", res.bankDifference == null ? "Not compared" : `${res.bankDifference > 0 ? "+" : res.bankDifference < 0 ? "−" : ""}${eur(Math.abs(res.bankDifference))}`, true)}
        </dl>
        <p className="text-xs text-muted-foreground">Closing count − float kept + drops in the same bag. Drops already taken off the drawer are added here once only.</p>
        <p>{res.bankNote}</p>
        {gaps(res.bagGaps)}
        {res.warnings.map((w) => <p key={w} className="font-medium text-destructive">{w}</p>)}
      </div>
    </div>
    {res.invalid.length > 0 && <p className="text-sm text-destructive" role="alert">Not a valid amount: {res.invalid.join(", ")}.</p>}
    <Button type="button" variant="ghost" className="min-h-11" disabled={!dirty} onClick={() => setV(EMPTY_CASH_CHECK)}>Clear inputs</Button>
  </section>;
}
