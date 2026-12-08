import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import {
  REPORT_TYPES, buildVoidsSnapshot, normaliseRecipients, ordinalDate, renderReportEmail, sendReportEmails, validateSnapshot,
  type ReportSnapshot, type ReportType, type VoidEventRow,
} from "../_shared/reportEmail.ts";

const GATEWAY_URL = "https://connector-gateway.lovable.dev/resend";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

type Perm = { view?: boolean; edit?: boolean; admin?: boolean };
type Perms = { full_access?: boolean; pages?: Record<string, Perm> } & Record<string, unknown>;
const canView = (p: Perms | null, resource: string, page?: string) => {
  if (!p) return false;
  if (p.full_access) return true;
  const e = (page && p.pages?.[page]) || (p[resource] as Perm | undefined);
  return !!(e && (e.view || e.edit || e.admin));
};

function daysBetween(start: string, end: string): string[] {
  const out: string[] = []; const d = new Date(`${start}T00:00:00Z`); const e = new Date(`${end}T00:00:00Z`);
  while (d <= e && out.length < 1200) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const auth = req.headers.get("Authorization") ?? "";
    if (!auth.startsWith("Bearer ")) return json({ error: "Sign in required" }, 401);
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
    const { data: claims, error: claimsErr } = await db.auth.getClaims(auth.slice(7));
    if (claimsErr || !claims?.claims?.sub) return json({ error: "Sign in required" }, 401);
    const userEmail = String(claims.claims.email ?? "");

    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return json({ error: "Invalid request" }, 400); }
    if (JSON.stringify(body).length > 1_500_000) return json({ error: "Report is too large to email." }, 413);
    const mode = body.mode;
    const reportType = body.reportType as ReportType;
    const restaurantId = body.restaurantId;
    const locationId = body.locationId ?? null;
    if (mode !== "preview" && mode !== "send") return json({ error: "Invalid mode" }, 400);
    if (!REPORT_TYPES.includes(reportType)) return json({ error: "Unknown report type" }, 400);
    if (typeof restaurantId !== "string" || !UUID.test(restaurantId)) return json({ error: "Invalid restaurant" }, 400);
    if (locationId !== null && (typeof locationId !== "string" || !UUID.test(locationId))) return json({ error: "Invalid location" }, 400);
    const rec = normaliseRecipients(body.recipients);
    if (!rec.ok) return json({ error: rec.error }, 400);
    const idem = body.idempotencyKey;
    if (mode === "send" && (typeof idem !== "string" || !UUID.test(idem))) return json({ error: "Missing send reference" }, 400);

    // ---- authorization: active restaurant, Reports view (+ POS view for voids), location scope ----
    const [{ data: activeRid }, { data: perms }, { data: locIds, error: locErr }] = await Promise.all([
      db.rpc("get_user_restaurant_id"), db.rpc("get_user_permissions"), db.rpc("get_user_location_ids"),
    ]);
    if (activeRid !== restaurantId) return json({ error: "Switch to this restaurant before emailing its reports." }, 403);
    if (!canView(perms as Perms, "reports", "/reports")) return json({ error: "Reports viewing permission is required." }, 403);
    if (reportType === "refunds" && !canView(perms as Perms, "pos")) return json({ error: "POS viewing permission is required for refunds." }, 403);
    if (reportType === "voids" && !canView(perms as Perms, "pos")) return json({ error: "POS viewing permission is required for voids." }, 403);
    if (locErr) return json({ error: "Could not confirm location access." }, 500);
    const allowed = new Set(((locIds ?? []) as unknown[]).map((r) => typeof r === "string" ? r : (r as { get_user_location_ids: string }).get_user_location_ids));
    const { data: locRows, error: lErr } = await db.from("locations").select("id,name").eq("restaurant_id", restaurantId);
    if (lErr) return json({ error: "Could not load locations." }, 500);
    const scopeLocs = (locRows ?? []).filter((l) => allowed.has(l.id) && (!locationId || l.id === locationId));
    if (locationId && scopeLocs.length === 0) return json({ error: "You do not have access to this location." }, 403);
    const { data: rest } = await db.from("restaurants").select("name").eq("id", restaurantId).maybeSingle();
    const restaurantName = rest?.name ?? "Restaurant";
    const scopeLabel = locationId ? scopeLocs[0].name : (scopeLocs.length === (locRows ?? []).length ? "All locations" : `${scopeLocs.length} accessible locations`);

    // ---- content ----
    let snapshot: ReportSnapshot;
    if (reportType === "voids") {
      const range = body.range as { start?: string; end?: string } | null;
      if (range !== null && (!range || !DATE.test(range.start ?? "") || !DATE.test(range.end ?? "") || range.start! > range.end!)) return json({ error: "Invalid date range" }, 400);
      const ids = scopeLocs.map((l) => l.id);
      const today = new Date().toISOString().slice(0, 10);
      const loadEvents = async (dates: { start: string; end: string } | null): Promise<VoidEventRow[]> => {
        const rows: VoidEventRow[] = [];
        if (!ids.length) return rows;
        for (let offset = 0; ; offset += 1000) {
          let q = db.from("pos_exception_events").select("id,location_id,trading_date,source_time_text,source_operator,original_amount,removed_item_count,source_event_key")
            .eq("restaurant_id", restaurantId).eq("event_code", "VOID").in("location_id", ids).order("trading_date").order("id").range(offset, offset + 999);
          if (dates) q = q.gte("trading_date", dates.start).lte("trading_date", dates.end);
          const r = await q; if (r.error) throw new Error(`Could not load voids: ${r.error.message}`);
          rows.push(...r.data.map((e) => ({ ...e, review_status: null, resolution: null, last_note: null, order: null })));
          if (r.data.length < 1000) break;
        }
        return rows;
      };
      const selectedBase = await loadEvents(range ? { start: range.start!, end: range.end! } : null);
      const selectedYears = range
        ? Array.from({ length: Number(range.end!.slice(0, 4)) - Number(range.start!.slice(0, 4)) + 1 }, (_, i) => Number(range.start!.slice(0, 4)) + i)
        : [...new Set(selectedBase.map((e) => Number(e.trading_date.slice(0, 4))))].sort((a, b) => a - b);
      const firstYear = selectedYears[0]; const lastYear = selectedYears[selectedYears.length - 1];
      const contextRange = firstYear == null ? null : {
        start: `${firstYear}-01-01`,
        end: lastYear < Number(today.slice(0, 4)) ? `${lastYear}-12-31` : today,
      };
      const usableContextRange = contextRange && contextRange.start <= contextRange.end ? contextRange : null;
      const contextBase = range ? await loadEvents(usableContextRange) : selectedBase;
      const combined = new Map([...contextBase, ...selectedBase].map((e) => [e.id, e]));
      const hydrated = [...combined.values()];
      const byKey = new Map(hydrated.map((e) => [`${e.location_id}|${e.source_event_key}`, e]));
      for (let i = 0; i < hydrated.length; i += 200) {
        const chunk = hydrated.slice(i, i + 200);
        const rv = await db.from("pos_exception_reviews").select("event_id,review_status,resolution,last_note,reviewed_by,reviewed_at").in("event_id", chunk.map((e) => e.id));
        if (rv.error) return json({ error: "Could not load void reviews", details: rv.error.message }, 500);
        const reviewerIds = [...new Set(rv.data.map((x) => x.reviewed_by).filter(Boolean))] as string[];
        const names = new Map<string, string>();
        if (reviewerIds.length) {
          const p = await db.from("profiles").select("id,full_name,email").in("id", reviewerIds);
          if (!p.error) p.data.forEach((x) => names.set(x.id, x.full_name || x.email || ""));
        }
        const m = new Map(rv.data.map((x) => [x.event_id, x]));
        chunk.forEach((e) => { const x = m.get(e.id); if (x) { e.review_status = x.review_status; e.resolution = x.resolution; e.last_note = x.last_note; e.reviewed_at = x.reviewed_at;
          e.reviewer = x.reviewed_by ? (names.get(x.reviewed_by) || "Reviewer name unavailable") : null; } });
        const h = await db.from("pos_void_order_history").select("location_id,void_order_id,source_event_key").eq("restaurant_id", restaurantId).in("location_id", ids).in("source_event_key", chunk.map((e) => e.source_event_key));
        if (h.error) return json({ error: "Could not load void details", details: h.error.message }, 500);
        const orderIds = [...new Set(h.data.map((x) => x.void_order_id))];
        if (!orderIds.length) continue;
        const o = await db.from("pos_void_orders")
          .select("id,location_id,order_number,sale_date_text,sale_time_text,order_operator,void_operator,void_date_text,void_time_text,recorded_void_value_not_loss,void_reason,void_category,pos_void_order_items(line_index,product_id,description,quantity,unit_price,line_value_not_loss),pos_void_order_history(event_index,code,date_text,time_text,operator,recorded_value)")
          .eq("restaurant_id", restaurantId).in("location_id", ids).in("id", orderIds);
        if (o.error) return json({ error: "Could not load void details", details: o.error.message }, 500);
        const orders = new Map(o.data.map((x) => [x.id, x]));
        h.data.forEach((x) => { const e = byKey.get(`${x.location_id}|${x.source_event_key}`); const ord = orders.get(x.void_order_id);
          if (e && ord && ord.location_id === e.location_id) e.order = { ...ord, items: ord.pos_void_order_items ?? [], history: ord.pos_void_order_history ?? [] }; });
      }
      const loadJournalDays = async (dates: { start: string; end: string } | null) => {
        const latest = new Map<string, string | null>();
        if (!ids.length || !dates) return [] as { location_id: string; trading_date: string; journal_coverage: string | null }[];
        for (let offset = 0; ; offset += 1000) {
          const s = await db.from("pos_captiva_daily_sources").select("location_id,trading_date,journal_coverage,observed_at").eq("restaurant_id", restaurantId).in("location_id", ids)
            .gte("trading_date", dates.start).lte("trading_date", dates.end).order("observed_at", { ascending: false }).order("id").range(offset, offset + 999);
          if (s.error) throw new Error(`Could not load journal coverage: ${s.error.message}`);
          s.data.forEach((x) => { const k = `${x.location_id}|${x.trading_date}`; if (!latest.has(k)) latest.set(k, x.journal_coverage); });
          if (s.data.length < 1000) break;
        }
        return [...latest.entries()].map(([key, journal_coverage]) => { const [location_id, trading_date] = key.split("|"); return { location_id, trading_date, journal_coverage }; });
      };
      const journalDays = await loadJournalDays(usableContextRange);
      const events = selectedBase.map((e) => combined.get(e.id)!);
      const contextEvents = range ? contextBase.map((e) => combined.get(e.id)!) : events;
      let coverage: { completeDays: number; expectedDays: number } | null = null;
      if (range) {
        const days = daysBetween(range.start!, range.end! < today ? range.end! : today);
        const selectedDays = journalDays.filter((d) => d.trading_date >= range.start! && d.trading_date <= range.end!);
        coverage = { expectedDays: days.length * ids.length, completeDays: selectedDays.filter((d) => d.journal_coverage === "complete").length };
      }
      const periodLabel = range ? (range.start === range.end ? ordinalDate(range.start!) : `${ordinalDate(range.start!)} – ${ordinalDate(range.end!)}`) : "All recorded dates";
      const orderedLocations = [...scopeLocs].sort((a, b) => a.name.localeCompare(b.name));
      snapshot = buildVoidsSnapshot({ events, contextEvents, contextYears: selectedYears, journalDays, today, locationNames: new Map(orderedLocations.map((l) => [l.id, l.name])), periodLabel, coverage });
    } else {
      const v = validateSnapshot(body.snapshot);
      if (!v.ok) return json({ error: v.error }, 400);
      if (v.snapshot.reportType !== reportType) return json({ error: "Report type mismatch" }, 400);
      snapshot = v.snapshot;
    }

    const generatedAt = new Date().toLocaleString("en-GB", { timeZone: "Europe/Madrid", dateStyle: "long", timeStyle: "short" }) + " (Madrid)";
    const email = renderReportEmail(snapshot, { restaurantName, scopeLabel, requestedBy: userEmail || "a RestaurantAI user", generatedAt });
    const attachmentsInfo = email.attachments.map((a) => ({ filename: a.filename, bytes: Math.floor(a.content.length * 3 / 4) }));

    const missing = ["LOVABLE_API_KEY", "RESEND_API_KEY"].filter((k) => !Deno.env.get(k));
    // No verified sender configured yet: Resend's shared test sender, which only delivers to the Resend account owner.
    const configuredFrom = Deno.env.get("REPORT_EMAIL_FROM")?.trim();
    const testMode = !configuredFrom;
    const fromAddress = configuredFrom || "RestaurantAI Reports <onboarding@resend.dev>";
    if (mode === "preview") return json({ subject: email.subject, html: email.html, text: email.text, recipients: rec.recipients, attachments: attachmentsInfo, deliveryReady: missing.length === 0, missing, testMode, from: fromAddress });
    if (missing.length) return json({ error: "Email sending is not set up yet, so nothing was sent.", code: "email_not_configured", missing }, 503);

    const results = await sendReportEmails(fetch, {
      gatewayUrl: GATEWAY_URL, lovableApiKey: Deno.env.get("LOVABLE_API_KEY")!, resendApiKey: Deno.env.get("RESEND_API_KEY")!,
      from: fromAddress, replyTo: userEmail || undefined,
    }, rec.recipients, email, idem as string);
    const failed = results.filter((r) => !r.accepted);
    if (failed.length) console.error("report-email provider failures", JSON.stringify(failed.map((f) => ({ status: f.status, error: f.error }))));
    return json({ results, accepted: results.length - failed.length, failed: failed.length }, failed.length === results.length ? 502 : 200);
  } catch (err) {
    console.error("report-email error", err);
    return json({ error: "Unexpected error — nothing was confirmed as sent." }, 500);
  }
});
