// Shared, dependency-free report email logic used by the `report-email` edge
// function (Deno) and by the app/tests (Bun/Vite). No I/O except the injected
// fetch in sendReportEmails.

export const REPORT_TYPES = ["period_daily", "period_monthly", "pnl", "cashflow", "reconciliation", "voids"] as const;
export type ReportType = typeof REPORT_TYPES[number];
export const REPORT_TYPE_LABEL: Record<ReportType, string> = {
  period_daily: "Period Summary — Daily",
  period_monthly: "Period Summary — Monthly",
  pnl: "Profit & Loss",
  cashflow: "Cash Flow",
  reconciliation: "Reconciliation",
  voids: "Till void register",
};

export const MAX_RECIPIENTS = 20;
export const LIMITS = { headline: 16, notes: 20, sections: 12, columns: 14, rows: 20000, cell: 500, title: 160 };
export const HTML_ROW_LIMIT = 200;

export interface Headline { label: string; value: string; note?: string; tone?: "good" | "bad" | "warn" }
export interface Section { title: string; description?: string; columns: string[]; rows: string[][] }
export interface ReportSnapshot {
  reportType: ReportType;
  periodLabel: string;
  headline: Headline[];
  notes: string[];
  sections: Section[];
}
export interface RenderMeta { restaurantName: string; scopeLabel: string; requestedBy: string; generatedAt: string }
export interface Attachment { filename: string; content: string /* base64 */ }
export interface RenderedEmail { subject: string; html: string; text: string; attachments: Attachment[] }

// ---------- recipients ----------
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export function isValidEmail(v: string): boolean {
  return v.length <= 254 && EMAIL_RE.test(v) && !v.includes("..");
}
/** Split pasted text (commas, semicolons, spaces, new lines, "Name <a@b>") into valid, deduped and invalid entries. */
export function parseRecipients(input: string, existing: string[] = []): { valid: string[]; invalid: string[]; duplicates: string[] } {
  const seen = new Set(existing.map((e) => e.toLowerCase()));
  const valid: string[] = []; const invalid: string[] = []; const duplicates: string[] = [];
  for (const raw of input.split(/[\s,;]+/)) {
    const token = raw.replace(/^[<("']+|[>)"']+$/g, "").trim();
    if (!token) continue;
    const e = token.toLowerCase();
    if (!isValidEmail(e)) { invalid.push(token); continue; }
    if (seen.has(e)) { duplicates.push(e); continue; }
    seen.add(e); valid.push(e);
  }
  return { valid, invalid, duplicates };
}
export function normaliseRecipients(list: unknown): { ok: true; recipients: string[] } | { ok: false; error: string } {
  if (!Array.isArray(list) || list.length === 0) return { ok: false, error: "Add at least one email address." };
  const out: string[] = [];
  for (const r of list) {
    if (typeof r !== "string") return { ok: false, error: "Invalid recipient." };
    const e = r.trim().toLowerCase();
    if (!isValidEmail(e)) return { ok: false, error: `Invalid email address: ${r.slice(0, 80)}` };
    if (!out.includes(e)) out.push(e);
  }
  if (out.length > MAX_RECIPIENTS) return { ok: false, error: `At most ${MAX_RECIPIENTS} recipients per send.` };
  return { ok: true, recipients: out };
}

// ---------- snapshot validation ----------
const str = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
export function validateSnapshot(v: unknown): { ok: true; snapshot: ReportSnapshot } | { ok: false; error: string } {
  const s = v as ReportSnapshot;
  if (!s || typeof s !== "object") return { ok: false, error: "Missing report content." };
  if (!REPORT_TYPES.includes(s.reportType)) return { ok: false, error: "Unknown report type." };
  if (!str(s.periodLabel, LIMITS.title)) return { ok: false, error: "Invalid period." };
  if (!Array.isArray(s.headline) || s.headline.length > LIMITS.headline) return { ok: false, error: "Invalid headline figures." };
  for (const h of s.headline) {
    if (!str(h?.label, LIMITS.title) || !str(h?.value, LIMITS.title) || (h.note != null && !str(h.note, LIMITS.cell))) return { ok: false, error: "Invalid headline figure." };
    if (h.tone != null && !["good", "bad", "warn"].includes(h.tone)) return { ok: false, error: "Invalid headline tone." };
  }
  if (!Array.isArray(s.notes) || s.notes.length > LIMITS.notes || !s.notes.every((n) => str(n, 1000))) return { ok: false, error: "Invalid notes." };
  if (!Array.isArray(s.sections) || s.sections.length > LIMITS.sections) return { ok: false, error: "Invalid sections." };
  for (const sec of s.sections) {
    if (!str(sec?.title, LIMITS.title) || (sec.description != null && !str(sec.description, 1000))) return { ok: false, error: "Invalid section." };
    if (!Array.isArray(sec.columns) || sec.columns.length === 0 || sec.columns.length > LIMITS.columns || !sec.columns.every((c) => str(c, 80))) return { ok: false, error: "Invalid section columns." };
    if (!Array.isArray(sec.rows) || sec.rows.length > LIMITS.rows) return { ok: false, error: "Too many rows." };
    for (const r of sec.rows) if (!Array.isArray(r) || r.length !== sec.columns.length || !r.every((c) => str(c, LIMITS.cell))) return { ok: false, error: "Invalid table row." };
  }
  return { ok: true, snapshot: { reportType: s.reportType, periodLabel: s.periodLabel, headline: s.headline.map((h) => ({ label: h.label, value: h.value, note: h.note, tone: h.tone })), notes: [...s.notes], sections: s.sections.map((x) => ({ title: x.title, description: x.description, columns: [...x.columns], rows: x.rows.map((r) => [...r]) })) } };
}

// ---------- rendering ----------
export function escapeHtml(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
const oneLine = (v: string) => v.replace(/[\r\n\t]+/g, " ").trim();
export function toCsv(sec: Section): string {
  const q = (c: string) => /[",\n\r]/.test(c) || /^[=+\-@]/.test(c) ? `"${(/^[=+\-@]/.test(c) ? "'" : "") + c.replace(/"/g, '""')}"` : c;
  return [sec.columns, ...sec.rows].map((r) => r.map(q).join(",")).join("\r\n") + "\r\n";
}
function base64Utf8(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "report";

const C = { ink: "#1f2421", muted: "#5d665f", line: "#dfe3dc", brand: "#2f5d46", soft: "#f4f6f2", bad: "#a3322a", warn: "#8a5a00", good: "#2f6b3a" };
export function renderReportEmail(snap: ReportSnapshot, meta: RenderMeta): RenderedEmail {
  const label = REPORT_TYPE_LABEL[snap.reportType];
  const subject = oneLine(`${label} · ${meta.restaurantName} · ${meta.scopeLabel} · ${snap.periodLabel}`).slice(0, 200);
  const attachments: Attachment[] = [];
  const e = (v: string) => escapeHtml(v);
  const headline = snap.headline.map((h) => `<td class="kpi" style="padding:6px;vertical-align:top;width:50%"><div style="border:1px solid ${C.line};border-radius:10px;padding:12px;background:#ffffff"><div style="font-size:12px;color:${C.muted}">${e(h.label)}</div><div style="font-size:20px;font-weight:700;color:${h.tone ? C[h.tone] : C.ink};margin-top:2px">${e(h.value)}</div>${h.note ? `<div style="font-size:12px;color:${C.muted};margin-top:2px">${e(h.note)}</div>` : ""}</div></td>`);
  const kpiRows: string[] = [];
  for (let i = 0; i < headline.length; i += 2) kpiRows.push(`<tr>${headline[i]}${headline[i + 1] ?? '<td class="kpi" style="width:50%"></td>'}</tr>`);
  const sections = snap.sections.map((sec) => {
    let extra = "";
    if (sec.rows.length > HTML_ROW_LIMIT) {
      const filename = `${slug(label)}-${slug(sec.title)}.csv`;
      attachments.push({ filename, content: base64Utf8(toCsv(sec)) });
      extra = `<p style="font-size:12px;color:${C.muted}">Showing the first ${HTML_ROW_LIMIT} of ${sec.rows.length} rows. All ${sec.rows.length} rows are in the attached file ${e(filename)}.</p>`;
    }
    const rows = sec.rows.slice(0, HTML_ROW_LIMIT).map((r) => `<tr>${r.map((c, i) => `<td style="padding:6px 8px;border-top:1px solid ${C.line};font-size:13px;${i ? "text-align:right;" : ""}">${e(c)}</td>`).join("")}</tr>`).join("");
    return `<h2 style="font-size:16px;margin:24px 0 4px;color:${C.ink}">${e(sec.title)}</h2>${sec.description ? `<p style="font-size:13px;color:${C.muted};margin:0 0 8px">${e(sec.description)}</p>` : ""}
<div style="overflow-x:auto"><table role="table" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;border:1px solid ${C.line};border-radius:8px"><thead><tr>${sec.columns.map((c, i) => `<th style="padding:6px 8px;background:${C.soft};font-size:12px;color:${C.muted};${i ? "text-align:right;" : "text-align:left;"}">${e(c)}</th>`).join("")}</tr></thead><tbody>${rows || `<tr><td colspan="${sec.columns.length}" style="padding:8px;font-size:13px;color:${C.muted}">No rows in this period.</td></tr>`}</tbody></table></div>${extra}`;
  }).join("");
  const notes = snap.notes.length ? `<div style="margin-top:16px;padding:12px;border-left:3px solid ${C.warn};background:${C.soft};font-size:13px;color:${C.ink}"><strong>Read before using these figures</strong><ul style="margin:6px 0 0;padding-left:18px">${snap.notes.map((n) => `<li>${e(n)}</li>`).join("")}</ul></div>` : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title><style>@media (max-width:520px){td.kpi{display:block;width:100%!important}}</style></head>
<body style="margin:0;background:${C.soft};font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:${C.ink}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:16px 8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:720px;background:#ffffff;border-radius:12px;border:1px solid ${C.line}">
<tr><td style="padding:18px 20px;background:${C.brand};color:#ffffff;border-radius:12px 12px 0 0"><div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;opacity:.85">RestaurantAI report</div><div style="font-size:20px;font-weight:700;margin-top:2px">${e(label)}</div><div style="font-size:13px;margin-top:4px">${e(meta.restaurantName)} · ${e(meta.scopeLabel)} · ${e(snap.periodLabel)}</div></td></tr>
<tr><td style="padding:16px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${kpiRows.join("")}</table>
${notes}${sections}
<p style="font-size:12px;color:${C.muted};margin-top:24px">Sent by ${e(meta.requestedBy)} from RestaurantAI on ${e(meta.generatedAt)}. Figures reflect the records available at that time; later imports or corrections can change them.</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [
    `${label}`, `${meta.restaurantName} · ${meta.scopeLabel} · ${snap.periodLabel}`, "",
    ...snap.headline.map((h) => `${h.label}: ${h.value}${h.note ? ` (${h.note})` : ""}`),
    ...(snap.notes.length ? ["", "Read before using these figures:", ...snap.notes.map((n) => `- ${n}`)] : []),
    ...snap.sections.flatMap((sec) => ["", sec.title.toUpperCase(), ...(sec.description ? [sec.description] : []), sec.columns.join(" | "),
      ...(sec.rows.length ? sec.rows.slice(0, HTML_ROW_LIMIT).map((r) => r.map(oneLine).join(" | ")) : ["No rows in this period."]),
      ...(sec.rows.length > HTML_ROW_LIMIT ? [`(first ${HTML_ROW_LIMIT} of ${sec.rows.length} rows — full list attached as CSV)`] : [])]),
    "", `Sent by ${meta.requestedBy} from RestaurantAI on ${meta.generatedAt}.`,
  ].join("\n");
  return { subject, html, text, attachments };
}

// ---------- voids (built server-side from records) ----------
export interface VoidOrderDetail {
  order_number: string | null; sale_date_text: string | null; sale_time_text: string | null; order_operator: string | null;
  void_operator: string | null; void_date_text: string | null; void_time_text: string | null;
  recorded_void_value_not_loss: number | string | null; void_reason: string | null; void_category: string | null;
  items: { line_index: number; product_id: string | null; description: string | null; quantity: number | string | null; unit_price: number | string | null; line_value_not_loss: number | string | null }[];
  history: { event_index: number; code: string | null; date_text: string | null; time_text: string | null; operator: string | null; recorded_value: number | string | null }[];
}
export interface VoidEventRow {
  id: string; location_id: string; trading_date: string; source_time_text: string | null; source_operator: string | null;
  original_amount: number | string | null; removed_item_count: number | null; source_event_key: string;
  review_status: string | null; resolution: string | null; last_note: string | null;
  /** Display name of the manager who reviewed; null = no reviewer recorded. Never used as a till operator. */
  reviewer?: string | null; reviewed_at?: string | null;
  order?: VoidOrderDetail | null;
}
export function fmtEur(n: number): string {
  return new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format(n);
}
function ordinal(n: number) { const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"; return `${n}${s}`; }
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function ordinalDate(iso: string): string { const [y, m, d] = iso.split("-").map(Number); return `${ordinal(d)} ${MONTHS[m - 1]} ${y}`; }
export function reviewLabel(status: string | null, resolution: string | null): string {
  if (status === "resolved") return `Resolved${resolution ? ` · ${resolution.replace(/_/g, " ")}` : ""}`;
  if (status === "reviewing") return "Under review";
  return "Not reviewed";
}
export const NOT_RECORDED = "Not recorded";
const num = (v: number | string | null | undefined) => v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
const dt = (d: string | null | undefined, t: string | null | undefined) => [d, t].filter((x) => x && String(x).trim()).join(" ") || NOT_RECORDED;
const login = (v: string | null | undefined) => (v && v.trim()) ? v.trim() : NOT_RECORDED;

/**
 * Field-by-field view of one void, taken only from the register records.
 * Order opener and void recorder are separate till logins; missing logins stay "Not recorded".
 * Without an order journal, the void time/login come from the VOID event itself; the opener stays unknown.
 */
export function voidFields(e: VoidEventRow) {
  const o = e.order ?? null;
  const value = o ? num(o.recorded_void_value_not_loss) ?? num(e.original_amount) : num(e.original_amount);
  return {
    hasJournal: !!o,
    orderNumber: o?.order_number?.trim() || (o ? NOT_RECORDED : "Order journal unavailable"),
    orderOpenedAt: o ? dt(o.sale_date_text, o.sale_time_text) : "Unknown — order journal unavailable",
    orderOpenedBy: o ? login(o.order_operator) : "Unknown — order journal unavailable",
    voidRecordedAt: o ? dt(o.void_date_text, o.void_time_text) : dt(ordinalDate(e.trading_date), e.source_time_text),
    voidRecordedBy: login(o ? o.void_operator : e.source_operator),
    sameLogin: !!o && !!o.order_operator?.trim() && o.order_operator.trim() === o.void_operator?.trim(),
    value,
    reason: o ? [o.void_reason?.trim() ? `Reason: ${o.void_reason.trim()}` : "Reason: not recorded", o.void_category?.trim() ? `Category: ${o.void_category.trim()}` : "Category: not recorded"].join(" · ") : "Unknown — order journal unavailable",
    review: reviewLabel(e.review_status, e.resolution),
    reviewer: e.reviewer?.trim() || (e.review_status ? "Reviewer not recorded" : "—"),
  };
}

export function buildVoidsSnapshot(input: {
  events: VoidEventRow[]; locationNames: Map<string, string>; periodLabel: string;
  coverage: { completeDays: number; expectedDays: number } | null;
}): ReportSnapshot {
  const ev = [...input.events].sort((a, b) => a.trading_date.localeCompare(b.trading_date) || (a.source_time_text ?? "").localeCompare(b.source_time_text ?? "") || a.id.localeCompare(b.id));
  const f = new Map(ev.map((e) => [e.id, voidFields(e)]));
  const amt = (e: VoidEventRow) => f.get(e.id)!.value;
  const known = ev.filter((e) => amt(e) != null);
  const total = known.reduce((s, e) => s + amt(e)!, 0);
  const open = ev.filter((e) => e.review_status !== "resolved");
  const openKnown = open.filter((e) => amt(e) != null);
  const openValue = openKnown.reduce((s, e) => s + amt(e)!, 0);
  const reviewing = ev.filter((e) => e.review_status === "reviewing").length;
  const resolved = ev.length - open.length;
  const unknownAmt = ev.length - known.length;
  const noJournal = ev.filter((e) => !e.order).length;
  const diffLogin = ev.filter((e) => e.order && !f.get(e.id)!.sameLogin).length;
  const cov = input.coverage;
  const notes: string[] = [
    "Recorded void value = the sum of the till-recorded void value (recorded_void_value_not_loss) of every void in this period, including reviewed and resolved ones. It is the value removed at the till, not a confirmed loss.",
    "“Order opened by” and “Void recorded by” are the till logins exactly as Captiva recorded them. A shared or generic login cannot identify a person, and the reviewer is never shown as a till operator.",
  ];
  if (diffLogin) notes.push(`${diffLogin} void${diffLogin === 1 ? " was" : "s were"} recorded under a different till login from the one that opened the order (or one of the logins is not recorded).`);
  if (noJournal) notes.push(`${noJournal} void${noJournal === 1 ? " has" : "s have"} no detailed order journal: the order number, who opened it, items and till history are unknown.`);
  if (unknownAmt) notes.push(`${unknownAmt} void${unknownAmt === 1 ? " has" : "s have"} no recorded amount and ${unknownAmt === 1 ? "is" : "are"} not included in the value (not counted as €0).`);
  if (cov && cov.completeDays < cov.expectedDays) notes.push(`A complete till journal is confirmed for ${cov.completeDays} of ${cov.expectedDays} restaurant-days in this period. Voids on the other days may be missing, so a low count is not proof of zero voids.`);
  if (!cov) notes.push("This covers all recorded dates; journal completeness is not checked across all history.");
  const headline: Headline[] = [
    { label: "Voids recorded", value: String(ev.length), note: `${resolved} resolved · ${reviewing} under review · ${ev.length - resolved - reviewing} not reviewed` },
    { label: "Unresolved", value: String(open.length), tone: open.length ? "bad" : "good", note: open.length ? `${openKnown.length < open.length ? "≥ " : ""}${fmtEur(openValue)} recorded value still open` : "Every void is resolved" },
    { label: "Recorded void value", value: known.length ? fmtEur(total) : ev.length ? "Unknown" : fmtEur(0), note: unknownAmt ? `${unknownAmt} without an amount excluded` : "Till value, not a confirmed loss" },
    { label: "Voided by a different login", value: String(diffLogin), tone: diffLogin ? "warn" : undefined, note: "Order opener ≠ void recorder" },
    { label: "Journal coverage", value: cov ? `${cov.completeDays}/${cov.expectedDays} days` : "Not checked", tone: cov && cov.completeDays < cov.expectedDays ? "warn" : undefined, note: cov ? (cov.completeDays < cov.expectedDays ? "Partial — voids may be missing" : "Complete for every day") : "All recorded dates" },
  ];
  const ref = (e: VoidEventRow) => `${input.locationNames.get(e.location_id) ?? "Location"} · ${ordinalDate(e.trading_date)} · ${f.get(e.id)!.orderNumber}`;
  const rows = ev.map((e) => { const x = f.get(e.id)!; return [
    input.locationNames.get(e.location_id) ?? "Location", ordinalDate(e.trading_date), x.orderNumber,
    x.orderOpenedAt, x.orderOpenedBy, x.voidRecordedAt, x.voidRecordedBy,
    x.value == null ? "Unknown" : fmtEur(x.value), x.reason, x.review, x.reviewer, (e.last_note ?? "").slice(0, 300),
  ]; });
  const itemRows: string[][] = []; const histRows: string[][] = [];
  for (const e of ev) {
    if (!e.order) continue;
    for (const i of [...e.order.items].sort((a, b) => a.line_index - b.line_index)) {
      const q = num(i.quantity); const u = num(i.unit_price); const v = num(i.line_value_not_loss);
      itemRows.push([ref(e), String(i.line_index), q == null ? NOT_RECORDED : String(q), (i.description?.trim() || i.product_id || NOT_RECORDED).slice(0, 200), u == null ? NOT_RECORDED : fmtEur(u), v == null ? NOT_RECORDED : fmtEur(v)]);
    }
    for (const h of [...e.order.history].sort((a, b) => a.event_index - b.event_index)) {
      const v = num(h.recorded_value);
      histRows.push([ref(e), String(h.event_index), dt(h.date_text, h.time_text), h.code?.trim() || NOT_RECORDED, login(h.operator), v == null ? NOT_RECORDED : fmtEur(v)]);
    }
  }
  return {
    reportType: "voids", periodLabel: input.periodLabel, headline, notes,
    sections: [
      { title: "Every recorded void", description: "Oldest first. Includes reviewed and resolved voids. Times are as recorded by the till.",
        columns: ["Restaurant", "Trading date", "Order / receipt", "Order opened (date/time)", "Order opened by (till login)", "Void recorded (date/time)", "Void recorded by (till login)", "Recorded void value (not a loss)", "Reason / category", "Review", "Reviewed by", "Manager note"], rows },
      { title: "Items on voided orders", description: "Every item line from the order journal. Line values are till values, not losses.",
        columns: ["Void", "Line", "Qty", "Item", "Unit price", "Line value (not a loss)"], rows: itemRows },
      { title: "Till history of voided orders", description: "Every till action on each order, in the order Captiva recorded them.",
        columns: ["Void", "Step", "Date/time", "Code", "Till login", "Recorded value"], rows: histRows },
    ],
  };
}

// ---------- delivery ----------
export interface SendConfig { gatewayUrl: string; lovableApiKey: string; resendApiKey: string; from: string; replyTo?: string }
export interface RecipientResult { email: string; accepted: boolean; id?: string; status?: number; error?: string }
export async function sendReportEmails(fetchImpl: typeof fetch, cfg: SendConfig, recipients: string[], email: RenderedEmail, idempotencyKey: string): Promise<RecipientResult[]> {
  const out: RecipientResult[] = [];
  for (const to of recipients) {
    try {
      const res = await fetchImpl(`${cfg.gatewayUrl}/emails`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.lovableApiKey}`, "X-Connection-Api-Key": cfg.resendApiKey, "Idempotency-Key": `${idempotencyKey}:${to}`.slice(0, 256) },
        // One message per recipient keeps every address private.
        body: JSON.stringify({ from: cfg.from, to: [to], subject: email.subject, html: email.html, text: email.text, ...(cfg.replyTo ? { reply_to: cfg.replyTo } : {}), ...(email.attachments.length ? { attachments: email.attachments } : {}) }),
      });
      const body = await res.text();
      if (!res.ok) { out.push({ email: to, accepted: false, status: res.status, error: body.slice(0, 500) || res.statusText }); continue; }
      let id: string | undefined; try { id = JSON.parse(body)?.id; } catch { /* ignore */ }
      if (!id) { out.push({ email: to, accepted: false, status: res.status, error: "Provider response did not confirm the message." }); continue; }
      out.push({ email: to, accepted: true, id, status: res.status });
    } catch (err) {
      out.push({ email: to, accepted: false, error: err instanceof Error ? err.message : "Network error" });
    }
  }
  return out;
}
