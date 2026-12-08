/**
 * Captiva "Cashpoint Report" (cash sheet) text parser + reconciliation view.
 * Pure: no network/DB. Rejects input with missing detail instead of guessing.
 * Tenders are a breakdown of payments only — never added to revenue.
 */
export interface CashsheetTender { tender: string; payments: number; declared: number; variance: number }
export interface CashsheetShift {
  store_id: string; store_name: string | null; trading_date: string; cashpoint: string; shift: string; currency: string;
  opened_time: string | null; closed_time: string | null; certified: boolean;
  cash_declared: number; noncash_declared: number; total_declared: number; total_payments: number; difference: number;
  status: string; status_amount: number | null; tenders: CashsheetTender[];
  /** Cash sheet "Cash Movements" summary; null = line not on the sheet (unknown), never zero. */
  payouts_count: number | null; payouts_amount: number | null; payins_count: number | null; payins_amount: number | null; cashdrops_count: number | null; cashdrops_amount: number | null;
}
export interface ParseResult { shifts: CashsheetShift[]; errors: string[] }

const MONEY = String.raw`€?\s*(-?€?\s*-?[\d,]+\.\d{2})`;
const money = (s: string) => Number(s.replace(/[€\s,]/g, ""));
const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

export function parseCaptivaDate(s: string): string | null {
  let m = s.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})\b/);
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, "0")}`;
  return null;
}

/** "Payouts/Drawings: (0) €0.00" → {count, amount}; absent → nulls. Only the summary line, never the drawer detail. */
export function movementAfter(text: string, label: RegExp): { count: number | null; amount: number | null } {
  const m = text.match(new RegExp(label.source + String.raw`\s*:\s*\((\d+)\)\s*` + MONEY, "i"));
  return m ? { count: Number(m[1]), amount: money(m[2]) } : { count: null, amount: null };
}

function amountAfter(text: string, label: RegExp): number | null {
  const m = text.match(new RegExp(label.source + String.raw`[^\d€-]*` + MONEY, "i"));
  return m ? money(m[1]) : null;
}

/** Split into blocks at each "Cashpoint Report" heading; blocks with the same store/date/cashpoint/shift (page continuations) are merged. */
export function parseCashsheetText(text: string): ParseResult {
  const errors: string[] = [];
  const norm = text.replace(/\r/g, "").replace(/[ \t\u00a0]+/g, " ");
  const parts = norm.split(/(?=Cashpoint Report)/i).filter(p => /Cashpoint Report/i.test(p));
  if (!parts.length) return { shifts: [], errors: ["This does not look like a Captiva Cashpoint Report (no 'Cashpoint Report' heading found)."] };

  const blocks = new Map<string, string[]>();
  let lastKey: string | null = null;
  for (const p of parts) {
    const store = p.match(/\b(?:Store|Site)\b[^\d]{0,10}(\d{5})/i)?.[1] ?? p.match(/\((\d{5})\)/)?.[1] ?? null;
    const date = parseCaptivaDate(p.match(/(?:Trading\s*)?Date[^\n]*/i)?.[0] ?? "") ?? parseCaptivaDate(p.split("\n").slice(0, 8).join(" "));
    const cp = p.match(/Cashpoint\s*(?:No\.?|#|:)?\s*(\d{1,3})\b/i)?.[1] ?? null;
    const sh = p.match(/Shift\s*(?:No\.?|#|:)?\s*(\d{1,4})\b/i)?.[1] ?? null;
    let key = store && date && cp && sh ? `${store}|${date}|${cp.padStart(2, "0")}|${sh.padStart(3, "0")}` : null;
    if (!key && lastKey) key = lastKey; // page continuation without full header
    if (!key) { errors.push("A report page is missing store, date, cashpoint or shift — rejected."); continue; }
    blocks.set(key, [...(blocks.get(key) ?? []), p]);
    lastKey = key;
  }

  const shifts: CashsheetShift[] = [];
  for (const [key, ps] of blocks) {
    const [store_id, trading_date, cashpoint, shift] = key.split("|");
    const t = ps.join("\n");
    const label = `${trading_date} cashpoint ${cashpoint} shift ${shift}`;
    // real Captiva layout labels the adjusted cash declaration "** Cash:" (footnote "** Cash Declared adjusted…")
    const cash = amountAfter(t, /\*\*\s*Cash(?=\s*:)/) ?? amountAfter(t, /Cash Declared(?:\s*\(Adjusted\))?(?!\s+adjusted\b)/);
    const nonCash = amountAfter(t, /Non[- ]?Cash Declarations?/);
    const totDecl = amountAfter(t, /Total Declarations?/);
    const totPay = amountAfter(t, /Total Payments?/);
    const diff = amountAfter(t, /\bDifference/);
    const statusM = t.match(/\b(SHORT|OVER|BALANCED|EXACT)\b\s*:?\s*(?:€?\s*(-?[\d,]+\.\d{2}))?/);
    const missing = [cash == null && "cash declared", nonCash == null && "non-cash declarations", totDecl == null && "total declarations", totPay == null && "total payments", diff == null && "difference"].filter(Boolean);
    const tenders: CashsheetTender[] = [];
    const seen = new Set<string>();
    const analysis = t.split(/Payment Analysis/i).slice(1).join("\n");
    const rowRe = new RegExp(String.raw`^\s*([A-Za-z][A-Za-z0-9 &'./-]*?)\s+` + MONEY + String.raw`\s+` + MONEY + String.raw`\s+` + MONEY + String.raw`(?:\s+(?:--|-?[\d.]+)\s*%)?\s*$`, "gm");
    for (const m of analysis.matchAll(rowRe)) {
      const name = m[1].trim();
      if (/^(Payment System|Total)/i.test(name)) continue; // repeated header / totals line
      const k = name.toLowerCase();
      if (seen.has(k)) continue; // same row repeated on a continuation page
      seen.add(k);
      tenders.push({ tender: name, payments: money(m[2]), declared: money(m[3]), variance: money(m[4]) });
    }
    if (!tenders.length) missing.push("payment analysis rows");
    if (missing.length) { errors.push(`${label}: missing ${missing.join(", ")} — rejected.`); continue; }
    const sum = round2(tenders.reduce((a, x) => a + x.payments, 0));
    if (Math.abs(sum - totPay!) > 0.01) { errors.push(`${label}: payment analysis adds to €${sum.toFixed(2)} but total payments is €${totPay!.toFixed(2)} — rejected.`); continue; }
    if (Math.abs(cash! + nonCash! - totDecl!) > 0.01) { errors.push(`${label}: declarations do not add up — rejected.`); continue; }
    if (Math.abs(totPay! - totDecl! - diff!) > 0.01) { errors.push(`${label}: difference does not equal payments minus declarations — rejected.`); continue; }
    shifts.push({
      store_id, store_name: t.match(/\b(?:Store|Site)\b[^\n]*?\d{5}\s*[-–:]?\s*([A-Za-z][^\n(]*)/i)?.[1]?.trim() ?? t.match(/^\s*([A-Za-z][^\n(]*?)\s*\(\d{5}\)/m)?.[1]?.trim() ?? null,
      trading_date, cashpoint, shift, currency: /\bEUR\b|€/.test(t) ? "EUR" : "EUR",
      opened_time: t.match(/Opened[^\d\n]*(\d{1,2}:\d{2}(?::\d{2})?)/i)?.[1] ?? null,
      closed_time: t.match(/Closed[^\d\n]*(\d{1,2}:\d{2}(?::\d{2})?)/i)?.[1] ?? null,
      certified: !/NOT\s+CERTIFIED/i.test(t) && /\bCERTIFIED\b/i.test(t),
      cash_declared: cash!, noncash_declared: nonCash!, total_declared: totDecl!, total_payments: totPay!, difference: diff!,
      status: statusM?.[1] ?? "UNKNOWN", status_amount: statusM?.[2] ? money(statusM[2]) : null, tenders,
      ...movements(t),
    });
  }
  return { shifts: shifts.sort((a, b) => (a.trading_date + a.cashpoint + a.shift).localeCompare(b.trading_date + b.cashpoint + b.shift)), errors };
}
function movements(t: string) {
  const po = movementAfter(t, /Payouts?\s*\/\s*Drawings/), pi = movementAfter(t, /Pay\s*-?ins/), cd = movementAfter(t, /Cash\s*drops/);
  return { payouts_count: po.count, payouts_amount: po.amount, payins_count: pi.count, payins_amount: pi.amount, cashdrops_count: cd.count, cashdrops_amount: cd.amount };
}
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Checks the file belongs to one store and that store is the selected location's binding. */
export function validateForLocation(r: ParseResult, boundStoreId: string | null): string[] {
  const errs = [...r.errors];
  const stores = new Set(r.shifts.map(s => s.store_id));
  if (!boundStoreId) errs.push("The selected location has no Captiva store binding.");
  else if (stores.size && (stores.size > 1 || !stores.has(boundStoreId))) errs.push(`File is for store ${[...stores].join(", ")}, but the selected location is store ${boundStoreId}. Nothing imported.`);
  return errs;
}

export type CountState = "counted_balanced" | "counted_variance" | "requires_count";
/** Uncertified or nothing declared = still needs a count. Never treated as a physical shortage. */
export function countState(s: { certified: boolean; total_declared: number; difference: number }): CountState {
  if (!s.certified || s.total_declared === 0) return "requires_count";
  return Math.abs(s.difference) < 0.005 ? "counted_balanced" : "counted_variance";
}

export interface DayCoverage { date: string; location_id: string; shifts: number; payments: number | null; officialGross: number | null; paymentsVsGross: number | null }
export function coverageByDay(dates: string[], locationIds: string[], shifts: { location_id: string; trading_date: string; total_payments: number }[], gross: { location_id: string; trading_date: string; official_gross: number | null }[]): DayCoverage[] {
  const out: DayCoverage[] = [];
  for (const loc of locationIds) for (const d of dates) {
    const ss = shifts.filter(s => s.location_id === loc && s.trading_date === d);
    const g = gross.find(x => x.location_id === loc && x.trading_date === d)?.official_gross ?? null;
    const payments = ss.length ? round2(ss.reduce((a, s) => a + Number(s.total_payments), 0)) : null;
    out.push({ date: d, location_id: loc, shifts: ss.length, payments, officialGross: g, paymentsVsGross: payments != null && g != null ? round2(payments - g) : null });
  }
  return out;
}
