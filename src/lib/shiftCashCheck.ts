/**
 * Shift cash check maths (pure). Blank = unknown, never zero; a result is shown only when every input it needs is known.
 * Expected drawer = float + cash receipts + pay-ins − payouts − refunds actually paid from the drawer − safe drops.
 * Short/over = counted − expected. Expected bag = closing count − retained float + drops put in the same bag.
 */
export interface CashCheckInputs {
  openingFloat: string; cashReceipts: string; payIns: string; drawerRefunds: string; payouts: string; safeDrops: string; closingCount: string;
  retainedFloat: string; dropsInBag: string; bankCredit: string; bankMatched: boolean;
}
export const EMPTY_CASH_CHECK: CashCheckInputs = {
  openingFloat: "", cashReceipts: "", payIns: "", drawerRefunds: "", payouts: "", safeDrops: "", closingCount: "", retainedFloat: "", dropsInBag: "", bankCredit: "", bankMatched: false,
};
export const CASH_FIELD_LABEL: Record<Exclude<keyof CashCheckInputs, "bankMatched">, string> = {
  openingFloat: "Opening float", cashReceipts: "Verified cash receipts", payIns: "Pay-ins", drawerRefunds: "Refunds actually paid from the drawer",
  payouts: "Documented payouts", safeDrops: "Safe drops", closingCount: "Actual closing count", retainedFloat: "Float kept in the till",
  dropsInBag: "Safe drops included in the same bag", bankCredit: "Bank credit",
};
type Field = keyof typeof CASH_FIELD_LABEL;

export const MAX_CENTS = 9999999999; // €99,999,999.99
/**
 * Text → cents. Blank → null (unknown). Accepts 1234.5, 1,234.50, a decimal comma (123,45) and 1.234,56.
 * A comma is never silently dropped: "123,45" is €123.45, not €12,345. Anything ambiguous, negative or above €99,999,999.99 is invalid.
 */
export function parseAmount(text: string): { cents: number | null; invalid: boolean } {
  const s = text.replace(/[€\s]/g, "");
  if (!s) return { cents: null, invalid: false };
  let n: string | null = null;
  if (/^\d+(\.\d{1,2})?$/.test(s)) n = s;
  else if (/^\d+,\d{1,2}$/.test(s)) n = s.replace(",", ".");
  else if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) n = s.replace(/,/g, "");
  else if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s)) n = s.replace(/\./g, "").replace(",", ".");
  if (n == null) return { cents: null, invalid: true };
  const cents = Math.round(Number(n) * 100);
  return cents > MAX_CENTS ? { cents: null, invalid: true } : { cents, invalid: false };
}

export interface CashCheckResult {
  expectedDrawer: number | null; variance: number | null; varianceLabel: "Short" | "Over" | "Balanced" | null;
  drawerGaps: string[]; expectedBag: number | null; bagGaps: string[];
  bankDifference: number | null; bankNote: string; invalid: string[]; warnings: string[];
}
export function shiftCashCheck(i: CashCheckInputs): CashCheckResult {
  const v = {} as Record<Field, number | null>, invalid: string[] = [];
  (Object.keys(CASH_FIELD_LABEL) as Field[]).forEach((k) => { const p = parseAmount(i[k]); v[k] = p.cents; if (p.invalid) invalid.push(CASH_FIELD_LABEL[k]); });
  const gaps = (keys: Field[]) => keys.filter((k) => v[k] == null).map((k) => CASH_FIELD_LABEL[k]);
  const drawerNeeds: Field[] = ["openingFloat", "cashReceipts", "payIns", "payouts", "drawerRefunds", "safeDrops"];
  const expGaps = gaps(drawerNeeds);
  const expectedDrawer = expGaps.length ? null : v.openingFloat! + v.cashReceipts! + v.payIns! - v.payouts! - v.drawerRefunds! - v.safeDrops!;
  const variance = expectedDrawer == null || v.closingCount == null ? null : v.closingCount - expectedDrawer;
  const bagGaps = gaps(["closingCount", "retainedFloat", "dropsInBag"]);
  const expectedBag = bagGaps.length ? null : v.closingCount! - v.retainedFloat! + v.dropsInBag!;
  const warnings: string[] = [];
  if (v.dropsInBag != null && v.safeDrops != null && v.dropsInBag > v.safeDrops) warnings.push("Drops in the bag are more than the safe drops entered — check a drop is not counted twice.");
  if (v.retainedFloat != null && v.closingCount != null && v.retainedFloat > v.closingCount) warnings.push("The float kept is more than the closing count.");
  let bankDifference: number | null = null, bankNote: string;
  if (v.bankCredit == null) bankNote = "No bank credit entered — deposit not compared.";
  else if (!i.bankMatched) bankNote = "Bank credit entered but not confirmed as this bag — not compared.";
  else if (expectedBag == null) bankNote = "Expected bag is unknown, so the bank credit cannot be compared.";
  else { bankDifference = v.bankCredit - expectedBag; bankNote = bankDifference === 0 ? "Bank credit matches the expected bag." : "Bank credit differs from the expected bag."; }
  return {
    expectedDrawer, variance, varianceLabel: variance == null ? null : variance < 0 ? "Short" : variance > 0 ? "Over" : "Balanced",
    drawerGaps: [...expGaps, ...gaps(["closingCount"])], expectedBag, bagGaps, bankDifference, bankNote, invalid, warnings,
  };
}
