// Shared, dependency-free report email logic used by the `report-email` edge
// function (Deno) and by the app/tests (Bun/Vite). No I/O except the injected
// fetch in sendReportEmails.

export const REPORT_TYPES = ["period_daily", "period_monthly", "pnl", "cashflow", "reconciliation", "voids", "refunds"] as const;
export type ReportType = typeof REPORT_TYPES[number];
export const REPORT_TYPE_LABEL: Record<ReportType, string> = {
  period_daily: "Period Summary — Daily",
  period_monthly: "Period Summary — Monthly",
  pnl: "Profit & Loss",
  cashflow: "Cash Flow",
  reconciliation: "Reconciliation",
  voids: "Till void register",
  refunds: "Till refund register",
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
  /** Server-built void register content. Other report types never use this. */
  voidReport?: VoidReportContent;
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
  if (snap.reportType === "voids") {
    if (!snap.voidReport) throw new Error("Void report content is missing.");
    return renderVoidReportEmail(snap, meta);
  }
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

export interface VoidJournalDay { location_id: string; trading_date: string; journal_coverage: string | null }
export interface VoidAggregate {
  count: number; value: number; knownAmountCount: number; unknownAmountCount: number; unresolved: number;
}
export interface VoidMonthSummary extends VoidAggregate {
  month: number; future: boolean; coverageLabel: string; coverageComplete: boolean;
}
export interface VoidYearSummary { year: number; label: string; total: VoidAggregate; months: VoidMonthSummary[] }
export interface VoidLocationReport {
  locationId: string; locationName: string; selected: VoidAggregate; years: VoidYearSummary[];
  dates: { date: string; events: VoidEventRow[] }[];
}
export interface VoidReportContent { detailLabel: string; contextLabel: string; locations: VoidLocationReport[] }

const uniqueEvents = (events: VoidEventRow[]) => [...new Map(events.map((e) => [e.id, e])).values()];
const eventSort = (a: VoidEventRow, b: VoidEventRow) => a.trading_date.localeCompare(b.trading_date) || (a.source_time_text ?? "").localeCompare(b.source_time_text ?? "") || a.id.localeCompare(b.id);
function summariseVoids(events: VoidEventRow[]): VoidAggregate {
  const unique = uniqueEvents(events);
  const amounts = unique.map((e) => voidFields(e).value);
  const known = amounts.filter((v): v is number => v != null);
  return {
    count: unique.length,
    value: known.reduce((sum, v) => sum + v, 0),
    knownAmountCount: known.length,
    unknownAmountCount: unique.length - known.length,
    unresolved: unique.filter((e) => e.review_status !== "resolved").length,
  };
}
function aggregateAmount(a: VoidAggregate, uncertainZero = false): string {
  if (!a.count) return uncertainZero ? "€0.00 recorded — not confirmed zero" : fmtEur(0);
  if (!a.knownAmountCount) return "Unknown";
  return `${fmtEur(a.value)}${a.unknownAmountCount ? ` + ${a.unknownAmountCount} unknown amount${a.unknownAmountCount === 1 ? "" : "s"}` : ""}`;
}
function monthJournal(locationId: string, year: number, month: number, days: VoidJournalDay[] | null | undefined, today: string) {
  const currentYear = Number(today.slice(0, 4)); const currentMonth = Number(today.slice(5, 7));
  const future = year > currentYear || (year === currentYear && month > currentMonth);
  if (future) return { future, coverageLabel: "Future month", coverageComplete: false };
  if (days == null) return { future, coverageLabel: "Journal coverage not checked", coverageComplete: false };
  const expected = year === currentYear && month === currentMonth
    ? Number(today.slice(8, 10))
    : new Date(Date.UTC(year, month, 0)).getUTCDate();
  const prefix = `${year}-${String(month).padStart(2, "0")}`;
  const complete = new Set(days.filter((d) => d.location_id === locationId && d.trading_date.startsWith(prefix) && d.journal_coverage === "complete").map((d) => d.trading_date)).size;
  const coverageComplete = expected > 0 && complete === expected;
  return { future, coverageLabel: coverageComplete ? "Journal complete" : `Journal ${complete}/${expected} days — incomplete`, coverageComplete };
}
function voidYearLabel(year: number, today: string): string {
  const currentYear = Number(today.slice(0, 4));
  if (year < currentYear) return `Full calendar year ${year}`;
  if (year === currentYear) return `Year to date ${year} · through ${ordinalDate(today)}`;
  return `Future year ${year}`;
}

export function buildVoidsSnapshot(input: {
  events: VoidEventRow[]; locationNames: Map<string, string>; periodLabel: string;
  coverage: { completeDays: number; expectedDays: number } | null;
  /** Events used only for monthly/yearly context; selected events remain the detail below. */
  contextEvents?: VoidEventRow[];
  /** Latest journal state per location/day; null or omitted means coverage was not checked. */
  journalDays?: VoidJournalDay[] | null;
  contextYears?: number[];
  today?: string;
}): ReportSnapshot {
  const allowed = new Set(input.locationNames.keys());
  const ev = uniqueEvents(input.events).filter((e) => allowed.has(e.location_id)).sort(eventSort);
  const context = uniqueEvents(input.contextEvents ?? input.events).filter((e) => allowed.has(e.location_id));
  const today = input.today ?? new Date().toISOString().slice(0, 10);
  const years = [...new Set(input.contextYears?.length ? input.contextYears : context.map((e) => Number(e.trading_date.slice(0, 4))))].sort((a, b) => a - b);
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
    "Monthly and yearly totals count each VOID event once. Item and till-history lines never add to those totals.",
  ];
  if (diffLogin) notes.push(`${diffLogin} void${diffLogin === 1 ? " was" : "s were"} recorded under a different till login from the one that opened the order (or one of the logins is not recorded).`);
  if (noJournal) notes.push(`${noJournal} void${noJournal === 1 ? " has" : "s have"} no detailed order journal: the order number, who opened it, items and till history are unknown.`);
  if (unknownAmt) notes.push(`${unknownAmt} void${unknownAmt === 1 ? " has" : "s have"} no recorded amount and ${unknownAmt === 1 ? "is" : "are"} not included in the value (not counted as €0).`);
  if (cov && cov.completeDays < cov.expectedDays) notes.push(`A complete till journal is confirmed for ${cov.completeDays} of ${cov.expectedDays} restaurant-days in this period. Voids on the other days may be missing, so a low count is not proof of zero voids.`);
  if (!cov) notes.push("This covers all recorded dates. Month charts show journal coverage where daily source records are available.");
  const headline: Headline[] = [
    { label: "Voids recorded", value: String(ev.length), note: `${resolved} resolved · ${reviewing} under review · ${ev.length - resolved - reviewing} not reviewed` },
    { label: "Unresolved", value: String(open.length), tone: open.length ? "bad" : "good", note: open.length ? `${openKnown.length < open.length ? "≥ " : ""}${fmtEur(openValue)} recorded value still open` : "Every void is resolved" },
    { label: "Recorded void value", value: known.length ? fmtEur(total) : ev.length ? "Unknown" : fmtEur(0), note: unknownAmt ? `${unknownAmt} without an amount excluded` : "Till value, not a confirmed loss" },
    { label: "Voided by a different login", value: String(diffLogin), tone: diffLogin ? "warn" : undefined, note: "Order opener ≠ void recorder" },
    { label: "Journal coverage", value: cov ? `${cov.completeDays}/${cov.expectedDays} days` : "Not checked", tone: cov && cov.completeDays < cov.expectedDays ? "warn" : undefined, note: cov ? (cov.completeDays < cov.expectedDays ? "Partial — voids may be missing" : "Complete for every day") : "All recorded dates" },
  ];
  const locations: VoidLocationReport[] = [...input.locationNames.entries()].map(([locationId, locationName]) => {
    const selectedEvents = ev.filter((e) => e.location_id === locationId);
    const contextEvents = context.filter((e) => e.location_id === locationId);
    const byDate = new Map<string, VoidEventRow[]>();
    selectedEvents.forEach((e) => byDate.set(e.trading_date, [...(byDate.get(e.trading_date) ?? []), e]));
    return {
      locationId, locationName, selected: summariseVoids(selectedEvents),
      years: years.map((year) => {
        const yearEvents = contextEvents.filter((e) => Number(e.trading_date.slice(0, 4)) === year);
        return {
          year, label: voidYearLabel(year, today), total: summariseVoids(yearEvents),
          months: MONTHS.map((_, i) => {
            const month = i + 1;
            const prefix = `${year}-${String(month).padStart(2, "0")}`;
            return { month, ...summariseVoids(yearEvents.filter((e) => e.trading_date.startsWith(prefix))), ...monthJournal(locationId, year, month, input.journalDays, today) };
          }),
        };
      }),
      dates: [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, events]) => ({ date, events: events.sort(eventSort) })),
    };
  });
  return {
    reportType: "voids", periodLabel: input.periodLabel, headline, notes, sections: [],
    voidReport: {
      detailLabel: `Selected detail · ${input.periodLabel}`,
      contextLabel: input.contextEvents ? "Full calendar-year or year-to-date context for every year touched by the selected dates. Detail below stays within the selected dates." : "Recorded void context by calendar year, for the same authorised locations.",
      locations,
    },
  };
}

function renderVoidReportEmail(snap: ReportSnapshot, meta: RenderMeta): RenderedEmail {
  const content = snap.voidReport!;
  const label = REPORT_TYPE_LABEL.voids;
  const subject = oneLine(`${label} · ${meta.restaurantName} · ${meta.scopeLabel} · ${snap.periodLabel}`).slice(0, 200);
  const e = escapeHtml;
  const kpis = snap.headline.map((h) => `<td class="void-half" style="padding:4px;vertical-align:top;width:50%"><div style="border:1px solid ${C.line};border-radius:8px;padding:10px"><div style="font-size:12px;color:${C.muted}">${e(h.label)}</div><div style="font-size:19px;font-weight:700;color:${h.tone ? C[h.tone] : C.ink}">${e(h.value)}</div>${h.note ? `<div style="font-size:12px;color:${C.muted}">${e(h.note)}</div>` : ""}</div></td>`);
  const kpiRows: string[] = [];
  for (let i = 0; i < kpis.length; i += 2) kpiRows.push(`<tr>${kpis[i]}${kpis[i + 1] ?? '<td class="void-half" style="width:50%"></td>'}</tr>`);
  const snapshotCells = content.locations.map((l) => `<td class="void-half" style="padding:4px;vertical-align:top;width:50%"><div style="border:1px solid ${C.line};border-radius:8px;padding:11px"><div style="font-size:16px;font-weight:700">${e(l.locationName)}</div><div style="font-size:13px;margin-top:5px"><strong>${l.selected.count}</strong> void${l.selected.count === 1 ? "" : "s"} · <strong>${l.selected.unresolved}</strong> unresolved</div><div style="font-size:13px;margin-top:2px">Recorded value (not a loss): <strong>${e(aggregateAmount(l.selected, true))}</strong></div></div></td>`);
  const snapshotRows: string[] = [];
  for (let i = 0; i < snapshotCells.length; i += 2) snapshotRows.push(`<tr>${snapshotCells[i]}${snapshotCells[i + 1] ?? '<td class="void-half"></td>'}</tr>`);
  const notes = `<div style="margin:12px 0;padding:10px 12px;border-left:3px solid ${C.warn};background:${C.soft};font-size:12px"><strong>Read before using these figures</strong><ul style="margin:5px 0 0;padding-left:17px">${snap.notes.map((n) => `<li>${e(n)}</li>`).join("")}</ul></div>`;
  const monthChart = (year: VoidYearSummary) => {
    const max = Math.max(1, ...year.months.map((m) => m.count));
    const cells = year.months.map((m) => {
      const value = m.future ? "Future" : aggregateAmount(m, !m.coverageComplete);
      return `<td class="void-half" style="width:50%;padding:3px;vertical-align:top"><div style="border:1px solid ${C.line};border-radius:6px;padding:7px"><div style="font-size:12px"><strong>${MONTHS[m.month - 1].slice(0, 3)}</strong> · ${m.count} void${m.count === 1 ? "" : "s"}</div><div style="font-size:12px">${e(value)}</div><div style="height:4px;background:${C.soft};margin:5px 0"><div style="height:4px;width:${m.future ? 0 : Math.round(m.count / max * 100)}%;background:${C.brand}"></div></div><div style="font-size:10px;color:${C.muted}">${e(m.coverageLabel)}</div></div></td>`;
    });
    const rows: string[] = [];
    for (let i = 0; i < cells.length; i += 2) rows.push(`<tr>${cells[i]}${cells[i + 1]}</tr>`);
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed">${rows.join("")}</table>`;
  };
  const charts = content.locations.map((l) => `<section style="margin:14px 0"><h3 style="font-size:16px;margin:0 0 6px">${e(l.locationName)}</h3>${l.years.length ? l.years.map((y) => `<div style="margin:10px 0"><h4 style="font-size:14px;margin:0 0 3px">${e(y.label)}</h4><p style="font-size:13px;margin:0 0 5px"><strong>Year total: ${y.total.count} void${y.total.count === 1 ? "" : "s"} · ${e(aggregateAmount(y.total, y.months.some((m) => !m.future && !m.coverageComplete)))}</strong></p>${monthChart(y)}</div>`).join("") : `<p style="font-size:12px;color:${C.muted}">No recorded years in this report.</p>`}</section>`).join("");
  const caseHtml = (event: VoidEventRow) => {
    const x = voidFields(event);
    const items = event.order ? [...event.order.items].sort((a, b) => a.line_index - b.line_index).map((i) => {
      const q = num(i.quantity); const u = num(i.unit_price); const v = num(i.line_value_not_loss);
      return `<li style="margin:2px 0">${i.line_index}. ${q == null ? "Qty not recorded" : e(String(q))} × ${e((i.description?.trim() || i.product_id || NOT_RECORDED).slice(0, 200))} · Unit ${u == null ? NOT_RECORDED : fmtEur(u)} · Line value ${v == null ? NOT_RECORDED : fmtEur(v)}</li>`;
    }).join("") : "";
    const history = event.order ? [...event.order.history].sort((a, b) => a.event_index - b.event_index).map((h) => {
      const v = num(h.recorded_value);
      return `<li style="margin:2px 0">${h.event_index}. ${e(dt(h.date_text, h.time_text))} · ${e(h.code?.trim() || NOT_RECORDED)} · Till login: ${e(login(h.operator))} · ${v == null ? NOT_RECORDED : fmtEur(v)}</li>`;
    }).join("") : "";
    return `<article style="border:1px solid ${C.line};border-radius:8px;padding:11px;margin:9px 0;page-break-inside:avoid"><div style="font-size:15px;font-weight:700">Order / receipt: ${e(x.orderNumber)} · ${e(x.value == null ? "Unknown amount" : fmtEur(x.value))}</div><div style="font-size:12px;margin:3px 0 7px;color:${x.review.startsWith("Resolved") ? C.good : C.bad}">${e(x.review)}</div><div style="font-size:12px;line-height:1.5"><strong>Trading date:</strong> ${e(ordinalDate(event.trading_date))}<br><strong>Void recorded:</strong> ${e(x.voidRecordedAt)}<br><strong>Void recorded by (till login):</strong> ${e(x.voidRecordedBy)}<br><strong>Order opened:</strong> ${e(x.orderOpenedAt)}<br><strong>Order opened by (till login):</strong> ${e(x.orderOpenedBy)}${x.hasJournal && !x.sameLogin ? " · Different login from order" : ""}<br><strong>${e(x.reason)}</strong><br><strong>Reviewed by (manager):</strong> ${e(x.reviewer)}${event.reviewed_at ? ` · ${e(event.reviewed_at)}` : ""}<br><strong>Manager note:</strong> ${e(event.last_note?.trim() || "None recorded")}</div>${event.order ? `<div style="font-size:12px;margin-top:7px"><strong>Items on the order</strong><ul style="margin:3px 0 7px;padding-left:19px">${items || "<li>No item lines recorded.</li>"}</ul><strong>Till history</strong><ol style="margin:3px 0 0;padding-left:19px;list-style:none">${history || "<li>No till-history lines recorded.</li>"}</ol></div>` : `<p style="font-size:12px;color:${C.muted};margin-bottom:0">Detailed order journal unavailable. Items and till history are unknown.</p>`}</article>`;
  };
  const details = content.locations.map((l) => `<section style="margin:18px 0"><h3 style="font-size:18px;margin:0 0 4px;border-top:2px solid ${C.brand};padding-top:10px">${e(l.locationName)}</h3>${l.dates.length ? l.dates.map((d) => `<div style="margin:12px 0"><h4 style="font-size:15px;margin:0 0 4px">${e(ordinalDate(d.date))}</h4>${d.events.map(caseHtml).join("")}</div>`).join("") : '<p style="font-size:12px">No recorded voids in the selected dates. Incomplete journal coverage means this is not proof of zero voids.</p>'}</section>`).join("");
  const footer = `Sent by ${meta.requestedBy} from RestaurantAI on ${meta.generatedAt}. Figures reflect the records available at that time; later imports or corrections can change them.`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${e(subject)}</title><style>@media (max-width:520px){td.void-half{display:block;width:100%!important}}</style></head><body style="margin:0;background:${C.soft};font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;color:${C.ink}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:12px 6px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;background:#ffffff;border:1px solid ${C.line};border-radius:10px"><tr><td style="padding:16px;background:${C.brand};color:#ffffff;border-radius:10px 10px 0 0"><div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase">RestaurantAI report</div><div style="font-size:20px;font-weight:700">${e(label)}</div><div style="font-size:13px;margin-top:3px">${e(meta.restaurantName)} · ${e(meta.scopeLabel)} · ${e(snap.periodLabel)}</div></td></tr><tr><td style="padding:12px 10px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${kpiRows.join("")}</table><h2 style="font-size:16px;margin:14px 0 4px">Location snapshot · selected period</h2><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed">${snapshotRows.join("")}</table>${notes}<h2 style="font-size:16px;margin:16px 0 3px">Monthly and yearly context</h2><p style="font-size:12px;color:${C.muted};margin:0">${e(content.contextLabel)}</p>${charts}<h2 style="font-size:17px;margin:20px 0 2px">${e(content.detailLabel)}</h2><p style="font-size:12px;color:${C.muted};margin:0">Every recorded case, item and till-history line is inline. No attachments.</p>${details}<p style="font-size:11px;color:${C.muted};margin-top:20px">${e(footer)}</p></td></tr></table></td></tr></table></body></html>`;
  const text: string[] = [label, `${meta.restaurantName} · ${meta.scopeLabel} · ${snap.periodLabel}`, "", ...snap.headline.map((h) => `${h.label}: ${h.value}${h.note ? ` (${h.note})` : ""}`), "", "LOCATION SNAPSHOT — SELECTED PERIOD"];
  content.locations.forEach((l) => text.push(`${l.locationName}: ${l.selected.count} voids · ${l.selected.unresolved} unresolved · Recorded value (not a loss): ${aggregateAmount(l.selected, true)}`));
  text.push("", "READ BEFORE USING THESE FIGURES", ...snap.notes.map((n) => `- ${n}`), "", "MONTHLY AND YEARLY CONTEXT", content.contextLabel);
  content.locations.forEach((l) => {
    text.push("", l.locationName.toUpperCase());
    l.years.forEach((y) => {
      text.push(y.label, `Year total: ${y.total.count} voids · ${aggregateAmount(y.total, y.months.some((m) => !m.future && !m.coverageComplete))}`);
      y.months.forEach((m) => text.push(`${MONTHS[m.month - 1]}: ${m.count} voids · ${m.future ? "Future" : aggregateAmount(m, !m.coverageComplete)} · ${m.coverageLabel}`));
    });
  });
  text.push("", content.detailLabel.toUpperCase(), "Every recorded case, item and till-history line is inline. No attachments.");
  content.locations.forEach((l) => {
    text.push("", l.locationName.toUpperCase());
    if (!l.dates.length) text.push("No recorded voids in the selected dates. Incomplete journal coverage means this is not proof of zero voids.");
    l.dates.forEach((d) => {
      text.push("", ordinalDate(d.date));
      d.events.forEach((event) => {
        const x = voidFields(event);
        text.push(`Order / receipt: ${x.orderNumber} · ${x.value == null ? "Unknown amount" : fmtEur(x.value)}`, `Trading date: ${ordinalDate(event.trading_date)}`, `Void recorded: ${x.voidRecordedAt}`, `Void recorded by (till login): ${x.voidRecordedBy}`, `Order opened: ${x.orderOpenedAt}`, `Order opened by (till login): ${x.orderOpenedBy}${x.hasJournal && !x.sameLogin ? " · Different login from order" : ""}`, x.reason, `Review: ${x.review}`, `Reviewed by (manager): ${x.reviewer}${event.reviewed_at ? ` · ${event.reviewed_at}` : ""}`, `Manager note: ${event.last_note?.trim() || "None recorded"}`);
        if (!event.order) text.push("Detailed order journal unavailable. Items and till history are unknown.");
        else {
          text.push("Items on the order:");
          const items = [...event.order.items].sort((a, b) => a.line_index - b.line_index);
          if (!items.length) text.push("- No item lines recorded.");
          items.forEach((i) => { const q = num(i.quantity); const u = num(i.unit_price); const v = num(i.line_value_not_loss); text.push(`- ${i.line_index}. ${q == null ? "Qty not recorded" : q} × ${i.description?.trim() || i.product_id || NOT_RECORDED} · Unit ${u == null ? NOT_RECORDED : fmtEur(u)} · Line value ${v == null ? NOT_RECORDED : fmtEur(v)}`); });
          text.push("Till history:");
          const history = [...event.order.history].sort((a, b) => a.event_index - b.event_index);
          if (!history.length) text.push("- No till-history lines recorded.");
          history.forEach((h) => { const v = num(h.recorded_value); text.push(`- ${h.event_index}. ${dt(h.date_text, h.time_text)} · ${h.code?.trim() || NOT_RECORDED} · Till login: ${login(h.operator)} · ${v == null ? NOT_RECORDED : fmtEur(v)}`); });
        }
      });
    });
  });
  text.push("", footer);
  return { subject, html, text: text.join("\n"), attachments: [] };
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
