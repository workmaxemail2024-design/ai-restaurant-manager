import { useMemo, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, X, AlertTriangle, CheckCircle2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { MAX_RECIPIENTS, REPORT_TYPE_LABEL, parseRecipients, type ReportType } from "../../../../supabase/functions/_shared/reportEmail";
import { callReportEmail, type PreviewResult, type SendResult } from "@/lib/reportEmailClient";
import type { ReportEmailSource } from "./ReportEmailContext";
import { usePermissions } from "@/hooks/usePermissions";

const RESEND_SETUP_URL = "https://lovable.dev/connectors/resend/connect?workspace=tfIwbVj886wZCdGVbSig";

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  reportType: ReportType;
  source: ReportEmailSource | undefined;
  restaurantId: string | undefined;
  locationId: string | null;
}

export function EmailReportDialog({ open, onOpenChange, reportType, source, restaurantId, locationId }: Props) {
  const [recipients, setRecipients] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [inputIssue, setInputIssue] = useState("");
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [view, setView] = useState<"html" | "text">("html");
  const [busy, setBusy] = useState<"preview" | "send" | null>(null);
  const [error, setError] = useState("");
  const [sendKey, setSendKey] = useState<string>(() => crypto.randomUUID());
  const [result, setResult] = useState<SendResult | null>(null);

  const { hasFullAccess } = usePermissions();
  const deliveryBlocked = !!preview && !preview.deliveryReady;
  const notReady = !restaurantId ? "Select a restaurant first." : !source ? "This report has not finished loading." : source.kind === "snapshot" && !source.snapshot ? (source.notReadyReason ?? "This report has no figures to send yet.") : "";
  const allAccepted = !!result && result.failed === 0;

  const resetPreview = () => { setPreview(null); setResult(null); setError(""); setSendKey(crypto.randomUUID()); };
  const addFrom = (text: string) => {
    const { valid, invalid, duplicates } = parseRecipients(text, recipients);
    const room = MAX_RECIPIENTS - recipients.length;
    const added = valid.slice(0, Math.max(0, room));
    if (added.length) { setRecipients((r) => [...r, ...added]); resetPreview(); }
    const issues = [
      invalid.length ? `Not a valid address: ${invalid.join(", ")}` : "",
      duplicates.length ? `Already added: ${duplicates.join(", ")}` : "",
      valid.length > room ? `Limit is ${MAX_RECIPIENTS} recipients.` : "",
    ].filter(Boolean).join(" · ");
    setInputIssue(issues);
    setDraft(invalid.join(", "));
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (["Enter", ",", ";", " "].includes(e.key) && draft.trim()) { e.preventDefault(); addFrom(draft); }
    else if (e.key === "Backspace" && !draft && recipients.length) { setRecipients((r) => r.slice(0, -1)); resetPreview(); }
  };
  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => { e.preventDefault(); addFrom(`${draft} ${e.clipboardData.getData("text")}`); };

  const body = useMemo(() => {
    if (!source || !restaurantId) return null;
    return { reportType, restaurantId, locationId, recipients,
      ...(source.kind === "voids" ? { range: source.range } : { snapshot: source.snapshot ?? undefined }) };
  }, [source, restaurantId, locationId, recipients, reportType]);

  const doPreview = async () => {
    if (!body) return;
    setBusy("preview"); setError(""); setResult(null);
    const r = await callReportEmail<PreviewResult>(supabase.functions.invoke.bind(supabase.functions), { ...body, mode: "preview" });
    setBusy(null);
    if (r.ok === false) { setError(r.error); setPreview(null); return; }
    setPreview(r.data); setSendKey(crypto.randomUUID());
  };
  const doSend = async () => {
    if (!body || !preview || busy) return;
    setBusy("send"); setError("");
    // Same key on retry → the provider will not deliver a second copy to anyone already accepted.
    const r = await callReportEmail<SendResult>(supabase.functions.invoke.bind(supabase.functions), { ...body, mode: "send", idempotencyKey: sendKey });
    setBusy(null);
    if (r.ok === true) { setResult(r.data); if (r.data.failed) setError(`${r.data.failed} of ${r.data.results.length} recipients were not accepted by the email provider.`); return; }
    const f = r.data;
    if (f?.results) setResult(f as SendResult);
    setError(r.code === "email_not_configured" ? `Nothing was sent: email sending is not set up yet (missing: ${(f?.missing ?? []).join(", ")}).` : f?.results ? `None of the recipients were accepted: ${r.error}` : `Nothing was confirmed as sent: ${r.error}`);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Email report — {REPORT_TYPE_LABEL[reportType]}</DialogTitle>
          <DialogDescription>Sends the report for the selected restaurant, location and dates. Each recipient receives a separate email, so addresses stay private.</DialogDescription>
        </DialogHeader>
        {notReady ? <p role="alert" className="text-sm text-muted-foreground">{notReady}</p> : <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="report-email-to">Recipients</Label>
            <div className="flex min-h-11 flex-wrap items-center gap-1.5 rounded-md border border-input bg-background p-1.5">
              {recipients.map((r) => (
                <span key={r} className="inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-1 text-sm text-secondary-foreground">
                  {r}
                  <button type="button" className="inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-muted" aria-label={`Remove ${r}`} disabled={!!busy}
                    onClick={() => { setRecipients((x) => x.filter((y) => y !== r)); resetPreview(); }}><X className="h-3.5 w-3.5" /></button>
                </span>
              ))}
              <Input id="report-email-to" value={draft} disabled={!!busy || recipients.length >= MAX_RECIPIENTS} inputMode="email" autoComplete="off"
                placeholder={recipients.length ? "Add another…" : "name@example.com, other@example.com"}
                className="h-9 min-w-[12rem] flex-1 border-0 shadow-none focus-visible:ring-0"
                onChange={(e) => { setDraft(e.target.value); setInputIssue(""); }} onKeyDown={onKey} onPaste={onPaste} onBlur={() => draft.trim() && addFrom(draft)} />
            </div>
            <p className="text-xs text-muted-foreground">Type or paste addresses separated by commas, spaces or new lines. Up to {MAX_RECIPIENTS}.</p>
            {inputIssue && <p role="alert" className="text-xs text-destructive">{inputIssue}</p>}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button variant="outline" className="h-11" disabled={!recipients.length || !!busy} onClick={doPreview}>
              {busy === "preview" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{preview ? "Refresh preview" : "Preview email"}
            </Button>
          </div>

          {preview && <div className="space-y-2 rounded-lg border p-3">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Subject</dt><dd className="break-words">{preview.subject}</dd>
              <dt className="text-muted-foreground">To</dt><dd className="break-words">{preview.recipients.join(", ")} <span className="text-muted-foreground">(sent individually)</span></dd>
              <dt className="text-muted-foreground">Attachments</dt><dd>{reportType === "voids" ? "None — every case, item and till-history line is included inline." : preview.attachments.length ? preview.attachments.map((a) => `${a.filename} (${Math.ceil(a.bytes / 1024)} KB)`).join(", ") : "None"}</dd>
            </dl>
            <div className="flex gap-2" role="group" aria-label="Preview format">
              <Button size="sm" className="h-9" variant={view === "html" ? "default" : "outline"} onClick={() => setView("html")}>Email view</Button>
              <Button size="sm" className="h-9" variant={view === "text" ? "default" : "outline"} onClick={() => setView("text")}>Plain text</Button>
            </div>
            {view === "html"
              ? <iframe title="Email preview" sandbox="" srcDoc={preview.html} className="h-[50vh] w-full rounded border bg-background" />
              : <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap rounded border bg-muted/40 p-3 text-xs">{preview.text}</pre>}
            {!preview.deliveryReady && <div className="flex items-start gap-2 text-sm text-warning"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><div className="space-y-1">
              <p>Email sending is not set up yet, so sending is turned off. The preview above is exactly what will be sent once it is.</p>
              {hasFullAccess()
                ? <p className="text-foreground">One-time setup: <a href={RESEND_SETUP_URL} target="_blank" rel="noopener noreferrer" className="font-medium underline">connect Resend</a>, verify your sending domain in Resend, then add the sender address as <code>REPORT_EMAIL_FROM</code> in Project Settings → Secrets. Missing: {preview.missing.join(", ")}.</p>
                : <p className="text-muted-foreground">Ask the restaurant owner to finish email setup.</p>}
            </div></div>}
            {preview.deliveryReady && preview.testMode && <p className="flex items-start gap-2 text-sm text-warning"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />Test mode: sent from {preview.from}. Resend only delivers this to the email address that owns the Resend account; other recipients will be refused. A verified sending domain is needed to email anyone else.</p>}
          </div>}

          {error && <p role="alert" className="flex items-start gap-2 text-sm text-destructive"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>}
          {result && <ul className="space-y-1 text-sm" aria-label="Delivery results">
            {result.results.map((r) => <li key={r.email} className="flex items-start gap-2">
              {r.accepted ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />}
              <span className="break-words">{r.email} — {r.accepted ? "accepted by the email provider" : `not accepted${r.status ? ` (${r.status})` : ""}: ${r.error ?? "unknown error"}`}</span>
            </li>)}
          </ul>}
        </div>}
        <DialogFooter className="gap-2">
          <Button variant="outline" className="h-11" disabled={!!busy} onClick={() => onOpenChange(false)}>{allAccepted ? "Close" : "Cancel"}</Button>
          {!notReady && <Button className="h-11" disabled={!preview || deliveryBlocked || !!busy || allAccepted} onClick={doSend}>
            {busy === "send" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{result && !allAccepted ? "Retry send" : allAccepted ? "Sent" : `Send to ${recipients.length} recipient${recipients.length === 1 ? "" : "s"}`}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
