import type { ReportType, ReportSnapshot } from "../../supabase/functions/_shared/reportEmail";

export interface ReportEmailRequest {
  mode: "preview" | "send";
  reportType: ReportType;
  restaurantId: string;
  locationId: string | null;
  recipients: string[];
  idempotencyKey?: string;
  snapshot?: ReportSnapshot;
  range?: { start: string; end: string } | null;
}
export interface PreviewResult { subject: string; html: string; text: string; recipients: string[]; attachments: { filename: string; bytes: number }[]; deliveryReady: boolean; missing: string[]; testMode?: boolean; from?: string }
export interface SendResult { results: { email: string; accepted: boolean; id?: string; status?: number; error?: string }[]; accepted: number; failed: number }
export type Outcome<T> = { ok: true; data: T } | { ok: false; error: string; code?: string; data?: Partial<SendResult> & { missing?: string[] } };

type Invoke = (name: string, opts: { body: unknown }) => Promise<{ data: unknown; error: unknown }>;

/** Calls the report-email function and surfaces the real server/provider error, never a fake success. */
export async function callReportEmail<T>(invoke: Invoke, body: ReportEmailRequest): Promise<Outcome<T>> {
  let res: { data: unknown; error: unknown };
  try { res = await invoke("report-email", { body }); } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "Network error — nothing was confirmed as sent." }; }
  if (res.error) {
    const err = res.error as { message?: string; context?: { json?: () => Promise<unknown>; text?: () => Promise<string> } };
    let parsed: Record<string, unknown> | null = null;
    try { if (err.context?.json) parsed = (await err.context.json()) as Record<string, unknown>; } catch { /* body not JSON */ }
    const msg = (parsed?.error as string) || err.message || "Request failed";
    return { ok: false, error: msg, code: parsed?.code as string | undefined, data: parsed ?? undefined };
  }
  return { ok: true, data: res.data as T };
}
