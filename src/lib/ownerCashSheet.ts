/**
 * Owner cash sheets (pure): the owner's transcription of the manager's nightly cash record, one sheet per location + trading date.
 * Saved as insert-only revisions in `owner_cash_sheet_versions`; nothing here touches a report, a journal or an accounting total.
 * Blank = unknown and is stored as "", never as 0.
 */
import { CASH_FIELD_LABEL, EMPTY_CASH_CHECK, parseAmount, shiftCashCheck, type CashCheckInputs } from "./shiftCashCheck";

export type MoneyKey = keyof typeof CASH_FIELD_LABEL;
export const MONEY_KEYS = Object.keys(CASH_FIELD_LABEL) as MoneyKey[];
export interface CashSheet extends CashCheckInputs { manager: string; notes: string; bankReference: string; bankDate: string }
export const EMPTY_SHEET: CashSheet = { ...EMPTY_CASH_CHECK, manager: "", notes: "", bankReference: "", bankDate: "" };
/** Exactly the 15 keys the store accepts. */
export const SHEET_KEYS = [...MONEY_KEYS, "bankMatched", "manager", "notes", "bankReference", "bankDate"] as (keyof CashSheet)[];
export const TEXT_LIMIT = { manager: 100, notes: 2000, bankReference: 150 } as const;
export const TEXT_LABEL = { manager: "Manager", notes: "Notes", bankReference: "Lodgement reference", bankDate: "Bank date" } as const;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDate = (s: string) => ISO.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** Today's date in Ireland, whatever the device's clock zone. */
export function irelandToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Dublin", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
/** "" stays "" (unknown); a valid amount becomes "123.45"; an invalid one is returned as null. */
export function canonicalAmount(text: string): string | null {
  const p = parseAmount(text);
  return p.invalid ? null : p.cents == null ? "" : (p.cents / 100).toFixed(2);
}
/** Defensive reader for a stored sheet: unknown shapes become blanks, never zeros. */
export function readSheet(raw: unknown): CashSheet {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const text = (k: string) => (typeof o[k] === "string" ? o[k] as string : "");
  const s = { ...EMPTY_SHEET };
  MONEY_KEYS.forEach((k) => { s[k] = text(k); });
  s.bankMatched = o.bankMatched === true; s.manager = text("manager"); s.notes = text("notes"); s.bankReference = text("bankReference");
  s.bankDate = isIsoDate(text("bankDate")) ? text("bankDate") : "";
  return s;
}
export const sameSheet = (a: CashSheet, b: CashSheet) => SHEET_KEYS.every((k) => a[k] === b[k]);
export const hasContent = (s: CashSheet) => MONEY_KEYS.some((k) => s[k].trim() !== "") || s.bankMatched || [s.manager, s.notes, s.bankReference, s.bankDate].some((x) => x.trim() !== "");

/** Checks a draft and builds the payload: amounts as canonical euro strings, text trimmed, exactly SHEET_KEYS. */
export function validateSheet(draft: CashSheet, tradingDate: string, today: string): { errors: string[]; sheet: CashSheet | null } {
  const errors: string[] = [], out = { ...EMPTY_SHEET };
  if (!isIsoDate(tradingDate)) errors.push("Choose a valid trading date.");
  else if (tradingDate > today) errors.push("A cash sheet cannot be saved for a future date.");
  for (const k of MONEY_KEYS) { const c = canonicalAmount(draft[k]); if (c == null) errors.push(`${CASH_FIELD_LABEL[k]}: enter an amount such as 123.45 or 123,45 (no more than 99,999,999.99).`); else out[k] = c; }
  (Object.keys(TEXT_LIMIT) as (keyof typeof TEXT_LIMIT)[]).forEach((k) => {
    out[k] = draft[k].trim();
    if (out[k].length > TEXT_LIMIT[k]) errors.push(`${TEXT_LABEL[k]} is too long (${out[k].length} of ${TEXT_LIMIT[k]} characters).`);
  });
  out.bankDate = draft.bankDate.trim();
  if (out.bankDate && !isIsoDate(out.bankDate)) errors.push("Bank date is not a valid date.");
  out.bankMatched = draft.bankMatched;
  if (out.bankMatched && out.bankCredit === "") errors.push("Bank matched can only be ticked when a bank credit amount is entered.");
  if (!errors.length && !hasContent(out)) errors.push("Enter at least one figure, a manager or a note before saving.");
  return { errors, sheet: errors.length ? null : out };
}

export type SheetStatus = "none" | "partial" | "counted" | "difference" | "bank_matched";
export const STATUS_TEXT: Record<SheetStatus, string> = { none: "No sheet", partial: "Partial", counted: "Counted", difference: "Difference to review", bank_matched: "Bank matched" };
export const STATUS_SHORT: Record<SheetStatus, string> = { none: "", partial: "Part", counted: "Count", difference: "Diff", bank_matched: "Bank" };
/**
 * Status of a SAVED sheet. Difference = a known drawer short/over or a confirmed bank credit that differs from the expected bag.
 * Bank matched = the owner confirmed the bank credit for this bag and nothing differs. Counted = a closing count is recorded. Otherwise partial.
 */
export function sheetStatus(sheet: CashSheet | null): SheetStatus {
  if (!sheet) return "none";
  const r = shiftCashCheck(sheet);
  if ((r.variance != null && r.variance !== 0) || (r.bankDifference != null && r.bankDifference !== 0)) return "difference";
  if (sheet.bankMatched && parseAmount(sheet.bankCredit).cents != null) return "bank_matched";
  return parseAmount(sheet.closingCount).cents != null ? "counted" : "partial";
}

export interface SheetVersion { restaurant_id: string; location_id: string; trading_date: string; revision: number; created_at: string; created_by: string | null; sheet: unknown }
/** Highest revision per trading date. */
export function latestRevisions(rows: SheetVersion[]): Map<string, SheetVersion> {
  const m = new Map<string, SheetVersion>();
  for (const r of rows) { const c = m.get(r.trading_date); if (!c || r.revision > c.revision) m.set(r.trading_date, r); }
  return m;
}
/** All revisions of one date, newest first. */
export const historyFor = (rows: SheetVersion[], date: string) => rows.filter((r) => r.trading_date === date).sort((a, b) => b.revision - a.revision);
export const nextRevision = (latest: SheetVersion | null | undefined) => (latest ? latest.revision + 1 : 1);

const shown = (k: keyof CashSheet, s: CashSheet) => k === "bankMatched" ? (s.bankMatched ? "Yes" : "No") : (s[k] as string) === "" ? "Blank" : (MONEY_KEYS as string[]).includes(k) ? `€${s[k]}` : s[k] as string;
export const fieldLabel = (k: keyof CashSheet) => k === "bankMatched" ? "Bank matched" : (CASH_FIELD_LABEL as Record<string, string>)[k] ?? (TEXT_LABEL as Record<string, string>)[k];
/** What one revision changed against the one before it (or against a blank sheet), with the previous value. */
export function sheetChanges(prev: CashSheet | null, cur: CashSheet): { label: string; from: string; to: string }[] {
  const p = prev ?? EMPTY_SHEET;
  return SHEET_KEYS.filter((k) => p[k] !== cur[k]).map((k) => ({ label: fieldLabel(k), from: shown(k, p), to: shown(k, cur) }));
}

export type SaveFailure = "conflict" | "not_available" | "not_allowed" | "rejected" | "failed";
/** Classifies a failed insert. A conflict (same revision already saved) never overwrites anything — the draft is kept. */
export function saveFailure(e: { code?: string; message?: string } | null | undefined): SaveFailure {
  const code = e?.code ?? "", msg = e?.message ?? "";
  if (code === "23505" || /stale|revision|duplicate key/i.test(msg)) return "conflict";
  if (code === "PGRST205" || code === "42P01" || /could not find the table|does not exist/i.test(msg)) return "not_available";
  if (code === "42501" || /permission denied|row-level security/i.test(msg)) return "not_allowed";
  if (code === "23514" || code === "P0001" || code === "22023") return "rejected";
  return "failed";
}
export const SAVE_FAILURE_TEXT: Record<SaveFailure, string> = {
  conflict: "Not saved: a newer version of this sheet was saved while you were editing. Your figures are still here. Reload the saved sheet to compare before saving again.",
  not_available: "Not saved: saved cash sheets are not available yet. Your figures are still here.",
  not_allowed: "Not saved: this sign-in is not allowed to save cash sheets for this location. Your figures are still here.",
  rejected: "Not saved: the sheet was refused as invalid. Check the amounts, dates and text lengths. Your figures are still here.",
  failed: "Not saved: the sheet could not be sent. Your figures are still here — try again.",
};

/** Unsaved drafts, held in memory only (never in browser storage) and keyed by owner + location + date so they cannot move to another sheet. */
export interface Draft { sheet: CashSheet; baseRevision: number }
export const draftKey = (owner: string, locationId: string, date: string) => `${owner}|${locationId}|${date}`;
export function createDraftStore() {
  const m = new Map<string, Draft>();
  return {
    get: (k: string) => m.get(k) ?? null,
    set: (k: string, d: Draft) => { m.set(k, d); },
    drop: (k: string) => { m.delete(k); },
    keys: (prefix = "") => [...m.keys()].filter((k) => k.startsWith(prefix)),
  };
}
/** A draft is stale when a newer revision than the one it started from has been saved. */
export const isStale = (d: Draft | null, latest: SheetVersion | null | undefined) => !!d && (latest?.revision ?? 0) > d.baseRevision;
