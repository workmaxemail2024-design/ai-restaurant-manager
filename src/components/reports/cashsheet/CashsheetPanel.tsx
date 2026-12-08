import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { eachDayOfInterval, parseISO, format } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { useRestaurant } from "@/contexts/RestaurantContext";
import { useLocation } from "@/contexts/LocationContext";
import { useDateRange } from "@/contexts/DateRangeContext";
import { usePermissions } from "@/hooks/usePermissions";
import { useLocations } from "@/hooks/useLocations";
import { formatCurrency } from "@/lib/currency";
import { formatOrdinalRange } from "@/lib/ordinalDate";
import { readAllProductPages } from "@/lib/productsSold";
import { parseCashsheetText, validateForLocation, countState, coverageByDay, type ParseResult } from "@/lib/captivaCashsheet";
import { toast } from "sonner";
import { FileUp } from "lucide-react";

const sb = supabase as any;

async function pdfToText(file: File): Promise<{ text: string; sha: string }> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf.slice(0));
  const sha = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  const pdfjs = await import("pdfjs-dist");
  const worker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = worker;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const c = await (await doc.getPage(i)).getTextContent();
    // rebuild lines from y positions
    const rows = new Map<number, { x: number; s: string }[]>();
    for (const it of c.items as any[]) {
      if (!("str" in it)) continue;
      const y = Math.round(it.transform[5]);
      rows.set(y, [...(rows.get(y) ?? []), { x: it.transform[4], s: it.str }]);
    }
    pages.push([...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, r]) => r.sort((a, b) => a.x - b.x).map(x => x.s).join(" ")).join("\n"));
  }
  return { text: pages.join("\n"), sha };
}

const STATE_LABEL = { requires_count: "Requires count", counted_balanced: "Counted · balanced", counted_variance: "Counted · variance" } as const;

export function CashsheetPanel() {
  const { currentRestaurant } = useRestaurant();
  const restaurantId = currentRestaurant?.id;
  const { selectedLocationId } = useLocation();
  const { startDate, endDate } = useDateRange();
  const { hasPermission, hasFullAccess } = usePermissions();
  const canImport = hasFullAccess() || hasPermission("finance", "edit");
  const { data: locations = [] } = useLocations();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<{ file: File; sha: string; result: ParseResult; errors: string[]; store: string | null } | null>(null);
  const [busy, setBusy] = useState(false);

  const key = ["captiva-cashsheets", restaurantId, selectedLocationId ?? "all", startDate, endDate];
  const { data, isLoading, error } = useQuery({
    queryKey: key, enabled: !!restaurantId,
    queryFn: async () => {
      const scope = (q: any) => { q = q.eq("restaurant_id", restaurantId); return selectedLocationId ? q.eq("location_id", selectedLocationId) : q; };
      const shifts = await readAllProductPages<any>(async (o, s) => await scope(sb.from("captiva_cashsheet_shifts")
        .select("id,location_id,store_id,trading_date,cashpoint,shift,opened_time,closed_time,certified,cash_declared,noncash_declared,total_declared,total_payments,difference,status,status_amount,import:captiva_cashsheet_imports(source_kind,file_name,file_sha256)"))
        .gte("trading_date", startDate).lte("trading_date", endDate).order("trading_date").order("id").range(o, o + s - 1));
      const ids = shifts.map((x: any) => x.id);
      const tenders = ids.length ? await readAllProductPages<any>(async (o, s) => await sb.from("captiva_cashsheet_tenders")
        .select("shift_id,tender,payments,declared,variance,position").in("shift_id", ids).order("position").order("id").range(o, o + s - 1)) : [];
      const gross = await readAllProductPages<any>(async (o, s) => await scope(sb.from("captiva_location_days").select("location_id,trading_date,official_gross"))
        .gte("trading_date", startDate).lte("trading_date", endDate).order("trading_date").order("location_id").range(o, o + s - 1));
      return { shifts, tenders, gross };
    },
  });

  const storeHint = useQuery({
    queryKey: ["captiva-store-hint", restaurantId, selectedLocationId ?? "all"], enabled: !!restaurantId && !!selectedLocationId,
    queryFn: async () => {
      const { data, error } = await sb.from("pos_captiva_daily_sources").select("store_id").eq("location_id", selectedLocationId).order("trading_date", { ascending: false }).limit(1);
      if (error) throw error;
      return (data?.[0]?.store_id as string) ?? null;
    },
  });

  const locIds = selectedLocationId ? [selectedLocationId] : locations.map((l: any) => l.id);
  const days = useMemo(() => eachDayOfInterval({ start: parseISO(startDate), end: parseISO(endDate) }).map(d => format(d, "yyyy-MM-dd")), [startDate, endDate]);
  const coverage = useMemo(() => data ? coverageByDay(days, locIds, data.shifts, data.gross) : [], [data, days, locIds.join()]);
  const locName = (id: string) => locations.find((l: any) => l.id === id)?.name ?? "Location";
  const covered = coverage.filter(c => c.shifts > 0).length;

  const totals = useMemo(() => {
    const t = { payments: 0, declared: 0, difference: 0, requiresCount: 0, tenders: new Map<string, number>() };
    for (const s of data?.shifts ?? []) {
      t.payments += Number(s.total_payments); t.declared += Number(s.total_declared); t.difference += Number(s.difference);
      if (countState(s) === "requires_count") t.requiresCount++;
    }
    for (const x of data?.tenders ?? []) t.tenders.set(x.tender, (t.tenders.get(x.tender) ?? 0) + Number(x.payments));
    return t;
  }, [data]);

  async function onFile(f: File) {
    if (!selectedLocationId) { toast.error("Choose one location before importing a cash sheet."); return; }
    if (f.type !== "application/pdf" || f.size > 10_000_000) { toast.error("Please choose a Captiva PDF under 10 MB."); return; }
    setBusy(true);
    try {
      const { text, sha } = await pdfToText(f);
      const result = parseCashsheetText(text);
      const store = storeHint.data ?? null;
      setPreview({ file: f, sha, result, errors: validateForLocation(result, store), store });
    } catch (e: any) {
      toast.error("Could not read this PDF. Only Captiva text PDFs are supported (not scans).");
    } finally { setBusy(false); if (fileRef.current) fileRef.current.value = ""; }
  }

  async function confirmImport() {
    if (!preview || preview.errors.length || !preview.store) return;
    setBusy(true);
    const { data: res, error } = await sb.rpc("import_captiva_cashsheet", {
      p_location_id: selectedLocationId, p_store_id: preview.store, p_source_kind: "pdf_upload",
      p_file_name: preview.file.name, p_file_sha256: preview.sha,
      p_shifts: preview.result.shifts.map(({ store_id, store_name, ...s }) => s),
    });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    toast.success(res.inserted ? `Imported ${res.inserted} shift${res.inserted === 1 ? "" : "s"}${res.skipped ? `, ${res.skipped} already stored` : ""}.` : "Already imported — nothing changed.");
    setPreview(null);
    qc.invalidateQueries({ queryKey: ["captiva-cashsheets"] });
  }

  return (
    <Card>
      <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-base">Captiva cash sheets</CardTitle>
          <p className="text-xs text-muted-foreground mt-0.5">{formatOrdinalRange(startDate, endDate)} · {covered} of {coverage.length} location-day{coverage.length === 1 ? "" : "s"} have a cash sheet</p>
        </div>
        {canImport && (
          <>
            <input ref={fileRef} type="file" accept="application/pdf" className="hidden" onChange={e => e.target.files?.[0] && onFile(e.target.files[0])} />
            <Button size="sm" variant="outline" className="h-10" disabled={busy || !selectedLocationId} title={selectedLocationId ? undefined : "Choose one location first"} onClick={() => fileRef.current?.click()}>
              <FileUp className="h-4 w-4 mr-1" />Import cash sheet PDF
            </Button>
          </>
        )}
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {isLoading ? <p className="text-muted-foreground">Loading cash sheets…</p> : error ? <p className="text-destructive">Could not load cash sheets.</p> : !data?.shifts.length ? (
          <p className="text-muted-foreground">No cash sheet for this period. Figures below are not zero — they are unknown until a cash sheet is imported.</p>
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
              <Stat label="Payments taken (till)" value={formatCurrency(totals.payments)} />
              <Stat label="Declared (counted)" value={formatCurrency(totals.declared)} />
              <Stat label="Payments − declared" value={formatCurrency(totals.difference)} />
              <Stat label="Shifts needing a count" value={`${totals.requiresCount} of ${data.shifts.length}`} />
            </div>
            <p className="text-xs text-muted-foreground">Payment types are a breakdown of payments taken, not extra revenue. A shift that is not certified or has nothing declared still needs a count — the difference is not a confirmed shortage or settlement.</p>
            <div className="flex flex-wrap gap-1.5">
              {[...totals.tenders.entries()].map(([k, v]) => <Badge key={k} variant="secondary">{k}: {formatCurrency(v)}</Badge>)}
            </div>
            <div className="divide-y divide-border border rounded-md">
              {data.shifts.map((s: any) => {
                const st = countState(s);
                const g = data.gross.find((x: any) => x.location_id === s.location_id && x.trading_date === s.trading_date)?.official_gross;
                return (
                  <div key={s.id} className="p-3 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{format(parseISO(s.trading_date), "EEE do MMM yyyy")}</span>
                      <span className="text-muted-foreground">{locName(s.location_id)} · store {s.store_id} · cashpoint {s.cashpoint} · shift {s.shift}</span>
                      <Badge variant={st === "counted_balanced" ? "default" : "outline"}>{STATE_LABEL[st]}</Badge>
                      {!s.certified && <Badge variant="outline">Not certified</Badge>}
                      <Badge variant="secondary">{s.import?.source_kind === "pdf_upload" ? "From uploaded PDF" : "Entered snapshot"}</Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">Opened {s.opened_time ?? "unknown"} · Closed {s.closed_time ?? "not recorded"} · Till status {s.status}{s.status_amount != null ? ` ${formatCurrency(s.status_amount)}` : ""}</p>
                    <p className="text-xs">Payments {formatCurrency(s.total_payments)} · Declared {formatCurrency(s.total_declared)} (cash {formatCurrency(s.cash_declared)}, non-cash {formatCurrency(s.noncash_declared)}) · Difference {formatCurrency(s.difference)} · Official gross {g != null ? formatCurrency(g) : "unknown"}</p>
                    <ul className="text-xs grid sm:grid-cols-3 gap-x-4">
                      {data.tenders.filter((t: any) => t.shift_id === s.id).map((t: any) => (
                        <li key={t.tender}>{t.tender}: {formatCurrency(t.payments)} · declared {formatCurrency(t.declared)} · variance {formatCurrency(t.variance)}</li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          </>
        )}
        {coverage.length > 0 && coverage.length <= 62 && covered < coverage.length && (
          <details className="text-xs"><summary className="cursor-pointer text-muted-foreground">Days without a cash sheet ({coverage.length - covered})</summary>
            <p className="mt-1 text-muted-foreground">{coverage.filter(c => !c.shifts).map(c => `${format(parseISO(c.date), "do MMM")}${selectedLocationId ? "" : ` (${locName(c.location_id)})`}`).join(", ")}</p>
          </details>
        )}
      </CardContent>

      <Dialog open={!!preview} onOpenChange={o => !o && setPreview(null)}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Cash sheet preview</DialogTitle></DialogHeader>
          {preview && (
            <div className="space-y-2 text-sm">
              <p className="text-muted-foreground">{preview.file.name} · for {locName(selectedLocationId!)} (store {preview.store ?? "unknown"})</p>
              {preview.errors.length > 0 && (
                <div className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-destructive text-xs space-y-1">
                  <p className="font-medium">Nothing can be imported from this file:</p>
                  {preview.errors.map((e, i) => <p key={i}>{e}</p>)}
                </div>
              )}
              {preview.result.shifts.map(s => (
                <div key={s.trading_date + s.cashpoint + s.shift} className="border rounded-md p-2 text-xs space-y-0.5">
                  <p className="font-medium">{format(parseISO(s.trading_date), "EEE do MMM yyyy")} · cashpoint {s.cashpoint} · shift {s.shift} · {s.certified ? "Certified" : "Not certified"}</p>
                  <p>Payments {formatCurrency(s.total_payments)} · Declared {formatCurrency(s.total_declared)} · Difference {formatCurrency(s.difference)} · {s.status}</p>
                  <p className="text-muted-foreground">{s.tenders.map(t => `${t.tender} ${formatCurrency(t.payments)}`).join(" · ")}</p>
                </div>
              ))}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" className="h-10" onClick={() => setPreview(null)}>Cancel</Button>
            <Button className="h-10" disabled={busy || !preview || preview.errors.length > 0 || !preview.result.shifts.length} onClick={confirmImport}>Import {preview?.result.shifts.length ?? 0} shift(s)</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="rounded-md border p-2"><p className="text-[11px] text-muted-foreground">{label}</p><p className="font-semibold">{value}</p></div>;
}
