import { useEffect, useMemo, useReducer, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { loadMonthSheets, saveSheetVersion, type MonthSheets } from "@/components/reports/owner/cashSheetStore";
import { formatCurrency } from "@/lib/currency";
import { formatOrdinalDate, monthLabel } from "@/lib/ordinalDate";
import {
  EMPTY_SHEET, SAVE_FAILURE_TEXT, STATUS_SHORT, STATUS_TEXT, TEXT_LIMIT, createDraftStore, draftKey, historyFor, irelandToday, isIsoDate, isStale, latestRevisions, nextRevision,
  readSheet, sameSheet, saveFailure, sheetChanges, sheetStatus, validateSheet, type CashSheet, type MoneyKey, type SheetStatus,
} from "@/lib/ownerCashSheet";
import { CASH_FIELD_LABEL, parseAmount, shiftCashCheck } from "@/lib/shiftCashCheck";
import { monthGrid } from "@/lib/voidCalendar";
import { cn } from "@/lib/utils";

export interface CashSuggestion { cents: number | null; note: string }
/** Unsaved figures live here, in memory only — never in browser storage — until they are saved or discarded. */
const drafts = createDraftStore();
const eur = (c: number) => formatCurrency(c / 100);
const signed = (c: number) => `${c > 0 ? "+" : c < 0 ? "−" : ""}${eur(Math.abs(c))}`;
const savedAt = (iso: string) => new Date(iso).toLocaleString("en-IE", { timeZone: "Europe/Dublin", dateStyle: "medium", timeStyle: "short" });
const HINT: Partial<Record<MoneyKey, string>> = {
  drawerRefunds: "Only refunds handed back in cash and not already taken off the receipts. Till rows marked refund are never taken off automatically.",
  payouts: "Only payouts you hold a receipt or note for.",
  dropsInBag: "The part of the safe drops that went into the same bank bag. Enter 0 if none.",
  retainedFloat: "Cash left in the till for the next shift.",
  closingCount: "The manager's counted cash at close.",
};
const STATUS_STYLE: Record<SheetStatus, string> = {
  none: "", partial: "border-dashed border-foreground/50", counted: "border-foreground/60 font-medium", bank_matched: "border-foreground font-semibold",
  difference: "border-primary bg-primary font-semibold text-primary-foreground",
};

/** Owner cash sheets: one sheet per location and trading date, saved only by "Save sheet" as a new revision. Changes no report or total. */
export function CashSheets({ restaurantId, ownerId, locations, defaultDate, suggest }: {
  restaurantId: string; ownerId: string; locations: { id: string; name: string }[]; defaultDate: string; suggest: (locationId: string, date: string) => CashSuggestion;
}) {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const today = irelandToday();
  const pLoc = params.get("sheetLoc"), pDate = params.get("sheetDate") ?? "";
  const loc = locations.some((l) => l.id === pLoc) ? pLoc! : locations[0]?.id ?? "";
  const date = isIsoDate(pDate) && pDate <= today ? pDate : defaultDate > today ? today : defaultDate;
  const [viewMonth, setViewMonth] = useState(date.slice(0, 7));
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const [editing, setEditing] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string; reload?: boolean } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const owner = `${restaurantId}|${ownerId}`, key = draftKey(owner, loc, date);
  const locName = (id: string) => locations.find((l) => l.id === id)?.name ?? "Location";

  const monthQuery = (m: string) => ({ queryKey: ["owner-cash-sheets", restaurantId, loc, m], enabled: !!loc, staleTime: 30000, queryFn: () => loadMonthSheets(restaurantId, loc, m) });
  const view = useQuery(monthQuery(viewMonth)), cur = useQuery(monthQuery(date.slice(0, 7)));
  const viewLatest = useMemo(() => latestRevisions(view.data?.rows ?? []), [view.data]);
  const latest = useMemo(() => latestRevisions(cur.data?.rows ?? []).get(date), [cur.data, date]);
  const history = useMemo(() => historyFor(cur.data?.rows ?? [], date), [cur.data, date]);
  const saved = useMemo(() => latest ? readSheet(latest.sheet) : null, [latest]);
  const draft = drafts.get(key);
  const v: CashSheet = draft?.sheet ?? saved ?? EMPTY_SHEET;
  const ready = !!loc && !!cur.data, storeOk = cur.data?.state === "ok";
  const canEdit = ready && (!!draft || !saved || editing);
  const stale = isStale(draft, latest);
  const status = sheetStatus(saved);
  const res = useMemo(() => shiftCashCheck(v), [v]);
  const s = loc ? suggest(loc, date) : { cents: null, note: "Choose a location." };
  const otherDrafts = drafts.keys(`${owner}|`).filter((k) => k !== key).map((k) => { const [l, d] = k.slice(owner.length + 1).split("|"); return { k, l, d }; });
  const anyDraft = drafts.keys(`${owner}|`).length > 0;

  useEffect(() => {
    if (!anyDraft) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [anyDraft]);

  const go = (nextLoc: string, nextDate: string) => {
    if (!isIsoDate(nextDate) || nextDate > today) return;
    setParams((prev) => { const n = new URLSearchParams(prev); n.set("sheetLoc", nextLoc); n.set("sheetDate", nextDate); return n; }, { replace: true });
    setViewMonth(nextDate.slice(0, 7)); setEditing(false); setMsg(null); setErrors([]);
  };
  const shiftMonth = (by: number) => { const [y, m] = viewMonth.split("-").map(Number), d = new Date(y, m - 1 + by, 1); setViewMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`); };
  const change = <K extends keyof CashSheet>(k: K, value: CashSheet[K]) => {
    const next = { ...v, [k]: value };
    if (sameSheet(next, saved ?? EMPTY_SHEET)) drafts.drop(key); else drafts.set(key, { sheet: next, baseRevision: draft?.baseRevision ?? latest?.revision ?? 0 });
    setEditing(true); setErrors([]); setMsg(null); bump();
  };
  const discard = () => { drafts.drop(key); setEditing(false); setErrors([]); setMsg(null); bump(); };
  const keepMine = () => { if (draft && latest) { drafts.set(key, { sheet: draft.sheet, baseRevision: latest.revision }); bump(); } };
  const save = async () => {
    if (!draft || stale || saving) return;
    const r = validateSheet(draft.sheet, date, today);
    if (!r.sheet) { setErrors(r.errors); return; }
    setSaving(true); setErrors([]); setMsg(null);
    const qk = ["owner-cash-sheets", restaurantId, loc, date.slice(0, 7)];
    try {
      const row = await saveSheetVersion(restaurantId, loc, date, nextRevision(latest), r.sheet);
      qc.setQueryData<MonthSheets>(qk, (old) => old ? { ...old, rows: [...old.rows, row] } : old);
      drafts.drop(key); setEditing(false);
      setMsg({ tone: "ok", text: `Saved as revision ${row.revision} · ${savedAt(row.created_at)}.` });
      qc.invalidateQueries({ queryKey: qk });
    } catch (e: any) {
      const f = saveFailure(e);
      setMsg({ tone: "bad", text: SAVE_FAILURE_TEXT[f], reload: f === "conflict" });
    } finally { setSaving(false); }
  };

  const money = (k: MoneyKey, extra?: ReactNode) => { const bad = parseAmount(v[k]).invalid; return (
    <div key={k} className="space-y-1">
      <Label htmlFor={`cs-${k}`}>{CASH_FIELD_LABEL[k]} (€)</Label>
      <Input id={`cs-${k}`} inputMode="decimal" autoComplete="off" placeholder={canEdit ? "Blank = unknown" : "Unknown"} className="h-11 disabled:opacity-90" value={v[k]} disabled={!canEdit} aria-invalid={bad}
        aria-describedby={`cs-${k}-h`} onChange={(e) => change(k, e.target.value)} />
      <p id={`cs-${k}-h`} className={cn("text-xs", bad ? "text-destructive" : "text-muted-foreground")}>{bad ? "Enter an amount such as 123.45 or 123,45." : HINT[k] ?? ""}</p>
      {extra}
    </div>); };
  const line = (label: string, value: string, strong = false) => <div className="flex flex-wrap items-baseline justify-between gap-x-4"><dt className="text-muted-foreground">{label}</dt><dd className={cn("tabular-nums", strong && "text-base font-semibold")}>{value}</dd></div>;
  const gaps = (list: string[]) => list.length > 0 && <p className="text-sm">Still unknown: {list.join(", ")}.</p>;
  const actions = (id: string) => <div className="flex flex-wrap items-center gap-2" data-testid={`cs-actions-${id}`}>
    {saved && !draft && !editing && <Button type="button" className="min-h-11" disabled={!ready} onClick={() => setEditing(true)}>Edit sheet</Button>}
    {canEdit && <Button type="button" className="min-h-11" disabled={!draft || stale || saving || !storeOk} onClick={save}>{saving ? "Saving…" : "Save sheet"}</Button>}
    {(draft || (editing && saved)) && <Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={discard}>{draft ? "Discard unsaved changes" : "Stop editing"}</Button>}
    <span className={cn("text-sm", draft ? "font-medium" : "text-muted-foreground")} role="status">
      {draft ? "Unsaved changes — not stored until you press Save sheet" : saved && latest ? `Saved · revision ${latest.revision} · ${savedAt(latest.created_at)}` : ready ? "No sheet saved for this day" : ""}</span>
  </div>;

  const [vy, vm] = viewMonth.split("-").map(Number);
  const nextDisabled = viewMonth >= today.slice(0, 7);
  return <section className="space-y-4" aria-labelledby="cs-title">
    <div>
      <h2 id="cs-title" className="text-lg font-semibold">Cash sheets</h2>
      <p className="text-sm text-muted-foreground">Copy the manager's nightly cash record here, one sheet per location and trading date. A sheet is stored only when you press Save sheet, each save is kept as a new revision, and nothing here changes a report or total. Leave a box blank when the figure is unknown; type 0 only when it really was nil.</p>
    </div>

    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <div className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-1">
          <div className="space-y-1"><Label htmlFor="cs-loc">Location</Label>
            <Select value={loc || "_none"} onValueChange={(x) => x !== "_none" && go(x, date)}>
              <SelectTrigger id="cs-loc" className="h-11"><SelectValue placeholder="Choose a location" /></SelectTrigger>
              <SelectContent>{locations.length ? locations.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>) : <SelectItem value="_none">No location</SelectItem>}</SelectContent>
            </Select></div>
          <div className="space-y-1"><Label htmlFor="cs-date">Go to trading date</Label>
            <Input id="cs-date" type="date" className="h-11 disabled:opacity-90" max={today} value={date} onChange={(e) => loc && go(loc, e.target.value)} /></div>
        </div>
        <div className="w-full max-w-sm rounded-xl border bg-card p-3" aria-busy={view.isLoading}>
          <div className="mb-2 flex items-center justify-between">
            <Button variant="ghost" className="h-11 w-11 p-0" aria-label="Previous month" onClick={() => shiftMonth(-1)}>‹</Button>
            <strong>{monthLabel(vy, vm - 1)}</strong>
            <Button variant="ghost" className="h-11 w-11 p-0" aria-label="Next month" disabled={nextDisabled} onClick={() => shiftMonth(1)}>›</Button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center text-xs text-muted-foreground" aria-hidden="true">{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <span key={d}>{d}</span>)}</div>
          {monthGrid(vy, vm - 1).map((week, wi) => <div key={wi} className="mt-1 grid grid-cols-7 gap-1">
            {week.map((d, di) => {
              if (!d) return <span key={di} aria-hidden="true" />;
              const future = d > today, row = viewLatest.get(d), known = view.data?.state === "ok";
              const st: SheetStatus = row ? sheetStatus(readSheet(row.sheet)) : "none", hasDraft = !!drafts.get(draftKey(owner, loc, d));
              const label = `${formatOrdinalDate(d, true)}${future ? ": future date" : known ? `: ${STATUS_TEXT[st]}` : ""}${hasDraft ? ", unsaved changes" : ""}`;
              return <button key={d} type="button" disabled={future || !loc} aria-label={label} title={label} aria-pressed={d === date} onClick={() => go(loc, d)}
                className={cn("flex h-12 flex-col items-center justify-center rounded-md border border-border bg-background text-sm leading-none text-foreground disabled:opacity-40",
                  known && STATUS_STYLE[st], d === date && "ring-2 ring-foreground ring-offset-2 ring-offset-background")}>
                <span>{Number(d.slice(8))}</span>
                <span className="mt-0.5 h-3 text-[10px]" aria-hidden="true">{hasDraft ? "Draft" : known ? STATUS_SHORT[st] : ""}</span>
              </button>;
            })}
          </div>)}
          <p className="mt-2 text-xs text-muted-foreground">Part = partial · Count = counted · Diff = difference to review · Bank = bank matched · Draft = unsaved on this screen. No word = no sheet.</p>
          {view.isError && <p className="mt-1 text-xs text-destructive" role="alert">Saved sheets for this month could not be loaded. <button type="button" className="underline" onClick={() => view.refetch()}>Try again</button></p>}
        </div>
        {otherDrafts.length > 0 && <div className="rounded-lg border p-3 text-sm" role="status">
          <p className="font-medium">Unsaved figures on other sheets</p>
          <ul className="mt-1 space-y-1">{otherDrafts.map((o) => <li key={o.k}><button type="button" className="min-h-11 text-left text-primary underline underline-offset-2" onClick={() => go(o.l, o.d)}>{formatOrdinalDate(o.d, true)} · {locName(o.l)}</button></li>)}</ul>
          <p className="text-xs text-muted-foreground">Kept on this screen only until you save or discard them. They are lost if you close or reload the page.</p>
        </div>}
      </div>

      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold">{loc ? `${formatOrdinalDate(date, true)} · ${locName(loc)}` : "Choose a location"}</h3>
          {ready && storeOk && <span className={cn("rounded-full border px-2.5 py-1 text-xs font-medium", STATUS_STYLE[status])} data-testid="cs-status">{STATUS_TEXT[status]}{draft ? " · unsaved changes" : ""}</span>}
        </div>
        {cur.isLoading && <p role="status" className="text-sm">Loading the saved sheet…</p>}
        {cur.isError && <div role="alert" className="space-y-2 rounded-lg border border-destructive p-3 text-sm"><p>The saved sheet could not be loaded, so the boxes are locked rather than shown as blank.</p><Button variant="outline" className="min-h-11" onClick={() => cur.refetch()}>Try again</Button></div>}
        {ready && !storeOk && <div role="status" className="space-y-2 rounded-lg border p-3 text-sm">
          <p>{cur.data!.state === "not_available" ? "Saved cash sheets are not available yet. You can work figures out below, but they cannot be saved and nothing saved can be shown." : "This sign-in cannot read saved cash sheets for this location. Figures below cannot be saved."}</p>
          <Button variant="outline" className="min-h-11" onClick={() => cur.refetch()}>Check again</Button></div>}
        {stale && latest && <div role="alert" className="space-y-2 rounded-lg border-2 border-foreground p-3 text-sm">
          <p><strong>A newer version was saved</strong> (revision {latest.revision}, {savedAt(latest.created_at)}) after you started these changes. Your figures are still in the boxes and nothing has been overwritten. Compare with the revision history below, then choose.</p>
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11" onClick={keepMine}>Keep my figures and continue</Button>
            <Button variant="outline" className="min-h-11" onClick={discard}>Discard my figures and show revision {latest.revision}</Button>
          </div></div>}
        {msg && <div role={msg.tone === "bad" ? "alert" : "status"} className={cn("space-y-2 rounded-lg border p-3 text-sm", msg.tone === "bad" && "border-destructive")}>
          <p>{msg.text}</p>
          {msg.reload && <Button variant="outline" className="min-h-11" onClick={() => { cur.refetch(); setMsg(null); }}>Reload the saved sheet (keeps my figures)</Button>}</div>}
        {errors.length > 0 && <ul role="alert" className="list-disc space-y-0.5 rounded-lg border border-destructive p-3 pl-7 text-sm text-destructive">{errors.map((e) => <li key={e}>{e}</li>)}</ul>}

        <fieldset className="space-y-3 rounded-xl border bg-card p-4">
          <legend className="px-1 text-sm font-semibold">Nightly count</legend>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {money("closingCount")}
            <div className="space-y-1"><Label htmlFor="cs-manager">Manager (optional)</Label>
              <Input id="cs-manager" className="h-11 disabled:opacity-90" autoComplete="off" maxLength={TEXT_LIMIT.manager} value={v.manager} disabled={!canEdit} onChange={(e) => change("manager", e.target.value)} /></div>
            <div className="space-y-1 sm:col-span-2"><Label htmlFor="cs-notes">Notes (optional)</Label>
              <Textarea id="cs-notes" rows={2} className="disabled:opacity-90" maxLength={TEXT_LIMIT.notes} value={v.notes} disabled={!canEdit} onChange={(e) => change("notes", e.target.value)} /></div>
          </div>
          {actions("top")}
          <p className="text-xs text-muted-foreground">You can save with only some boxes filled and add the rest later.</p>
        </fieldset>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <fieldset className="space-y-3 rounded-xl border bg-card p-4">
            <legend className="px-1 text-sm font-semibold">Drawer</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {money("openingFloat")}
              {money("cashReceipts", <div className="text-xs">
                <p className="text-muted-foreground">{s.note}</p>
                {s.cents != null && canEdit && <Button type="button" variant="outline" size="sm" className="mt-1 min-h-11" onClick={() => change("cashReceipts", (s.cents! / 100).toFixed(2))}>Use {eur(s.cents)}</Button>}
              </div>)}
              {(["payIns", "drawerRefunds", "payouts", "safeDrops"] as MoneyKey[]).map((k) => money(k))}
            </div>
          </fieldset>
          <fieldset className="space-y-3 rounded-xl border bg-card p-4">
            <legend className="px-1 text-sm font-semibold">Deposit and bank</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {money("retainedFloat")}{money("dropsInBag")}{money("bankCredit")}
              <div className="space-y-1"><Label htmlFor="cs-bankdate">Bank date</Label>
                <Input id="cs-bankdate" type="date" className="h-11 disabled:opacity-90" value={v.bankDate} disabled={!canEdit} onChange={(e) => change("bankDate", e.target.value)} /></div>
              <div className="space-y-1 sm:col-span-2"><Label htmlFor="cs-bankref">Lodgement reference</Label>
                <Input id="cs-bankref" className="h-11 disabled:opacity-90" autoComplete="off" maxLength={TEXT_LIMIT.bankReference} value={v.bankReference} disabled={!canEdit} onChange={(e) => change("bankReference", e.target.value)} /></div>
              <label className="flex min-h-11 items-start gap-2 text-sm sm:col-span-2">
                <Checkbox className="mt-0.5" checked={v.bankMatched} disabled={!canEdit || (!v.bankMatched && parseAmount(v.bankCredit).cents == null)} onCheckedChange={(c) => change("bankMatched", c === true)} />
                <span>I have matched this bank credit to this bag (same lodgement slip or reference)<span className="block text-xs text-muted-foreground">Needs a bank credit amount. The bank is compared only when this is ticked.</span></span>
              </label>
            </div>
          </fieldset>
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2" aria-live="polite">
          <div className="space-y-2 rounded-xl border p-4 text-sm">
            <h3 className="font-semibold">Drawer result</h3>
            <dl className="space-y-1">
              {line("Expected in drawer", res.expectedDrawer == null ? "Unknown" : eur(res.expectedDrawer))}
              {line("Counted", parseAmount(v.closingCount).cents == null ? "Unknown" : eur(parseAmount(v.closingCount).cents!))}
              {line(res.varianceLabel ? `${res.varianceLabel}${res.varianceLabel === "Balanced" ? "" : " (counted − expected)"}` : "Short / over", res.variance == null ? "Unknown" : signed(res.variance), true)}
            </dl>
            <p className="text-xs text-muted-foreground">Float + receipts + pay-ins − payouts − drawer refunds − safe drops.</p>
            {gaps(res.drawerGaps)}
          </div>
          <div className="space-y-2 rounded-xl border p-4 text-sm">
            <h3 className="font-semibold">Deposit result</h3>
            <dl className="space-y-1">
              {line("Expected in bag", res.expectedBag == null ? "Unknown" : eur(res.expectedBag))}
              {line("Bank credit − expected bag", res.bankDifference == null ? "Not compared" : signed(res.bankDifference), true)}
            </dl>
            <p className="text-xs text-muted-foreground">Closing count − float kept + drops in the same bag. Drops already taken off the drawer are added here once only.</p>
            <p>{res.bankNote}</p>
            {gaps(res.bagGaps)}
            {res.warnings.map((w) => <p key={w} className="font-medium text-destructive">{w}</p>)}
          </div>
        </div>
        {res.invalid.length > 0 && <p className="text-sm text-destructive" role="alert">Not a valid amount: {res.invalid.join(", ")}.</p>}
        {actions("bottom")}

        {history.length > 0 && <details className="rounded-lg border p-3 text-sm">
          <summary className="min-h-11 cursor-pointer py-2 font-medium">Revision history ({history.length}) — read-only</summary>
          <ol className="space-y-3">{history.map((h, i) => { const prev = history[i + 1], ch = sheetChanges(prev ? readSheet(prev.sheet) : null, readSheet(h.sheet)); return (
            <li key={h.revision} className="rounded-md border p-2">
              <p><strong>Revision {h.revision}</strong>{i === 0 ? " · current" : ""} · saved {savedAt(h.created_at)} · {h.created_by === ownerId ? "by this sign-in" : "by another sign-in"}</p>
              {ch.length === 0 ? <p className="text-muted-foreground">No change from the revision before.</p>
                : <ul className="mt-1 space-y-0.5">{ch.map((c) => <li key={c.label} className="break-words"><span className="text-muted-foreground">{c.label}:</span> {prev ? <>{c.from} → </> : ""}<strong>{c.to}</strong>{prev ? <span className="text-muted-foreground"> (was {c.from})</span> : ""}</li>)}</ul>}
            </li>); })}</ol>
        </details>}
      </div>
    </div>
  </section>;
}
