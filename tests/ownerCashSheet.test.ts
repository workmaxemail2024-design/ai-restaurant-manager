import { describe, it, expect } from "bun:test";
import { parseAmount } from "../src/lib/shiftCashCheck";
import {
  EMPTY_SHEET, SHEET_KEYS, canonicalAmount, createDraftStore, draftKey, historyFor, irelandToday, isStale, latestRevisions, nextRevision, readSheet, sameSheet, saveFailure,
  sheetChanges, sheetStatus, validateSheet, type CashSheet, type SheetVersion,
} from "../src/lib/ownerCashSheet";

const sheet = (p: Partial<CashSheet>): CashSheet => ({ ...EMPTY_SHEET, ...p });
const ver = (date: string, revision: number, s: Partial<CashSheet> = {}): SheetVersion => ({ restaurant_id: "R", location_id: "A", trading_date: date, revision, created_at: `${date}T23:00:0${revision}Z`, created_by: "u", sheet: sheet(s) });
const TODAY = "2030-03-10";

describe("cash sheet amounts", () => {
  it("reads a decimal comma as cents, never as hundreds, and rejects what is unclear", () => {
    expect(parseAmount("123,45").cents).toBe(12345);
    expect(parseAmount("123,4").cents).toBe(12340);
    expect(parseAmount("1,234").cents).toBe(123400);
    expect(parseAmount("1,234.50").cents).toBe(123450);
    expect(parseAmount("1.234,56").cents).toBe(123456);
    expect(parseAmount("€ 120").cents).toBe(12000);
    for (const bad of ["12,3456", "1,23,4", "1.234.567", "12,34.5", "abc", "-5", "1e3", "100000000"]) expect(parseAmount(bad)).toEqual({ cents: null, invalid: true });
    expect(parseAmount("99999999.99").cents).toBe(9999999999);
    expect(canonicalAmount("123,45")).toBe("123.45"); expect(canonicalAmount("7")).toBe("7.00"); expect(canonicalAmount("  ")).toBe(""); expect(canonicalAmount("x")).toBeNull();
  });
  it("keeps blank (unknown) apart from an explicit zero", () => {
    const { sheet: s } = validateSheet(sheet({ closingCount: "0", payouts: "" }), TODAY, TODAY);
    expect(s!.closingCount).toBe("0.00"); expect(s!.payouts).toBe("");
    expect(sheetStatus(sheet({ closingCount: "0.00" }))).toBe("counted");
    expect(sheetStatus(sheet({ payouts: "0.00" }))).toBe("partial");
  });
});

describe("cash sheet validation and payload", () => {
  it("sends exactly the 15 keys with canonical amounts and trimmed text, and saves an incomplete sheet", () => {
    const r = validateSheet(sheet({ closingCount: "1.234,5", manager: "  Sample Manager ", notes: "bag 2" }), TODAY, TODAY);
    expect(r.errors).toEqual([]);
    expect(Object.keys(r.sheet!).sort()).toEqual([...SHEET_KEYS].sort()); expect(SHEET_KEYS.length).toBe(15);
    expect(r.sheet).toEqual(sheet({ closingCount: "1234.50", manager: "Sample Manager", notes: "bag 2" }));
    expect(validateSheet(sheet({ notes: "only a note" }), TODAY, TODAY).errors).toEqual([]);
  });
  it("refuses empty sheets, future dates, bad amounts, long text, bad bank dates and bank matched without a credit", () => {
    const err = (p: Partial<CashSheet>, date = TODAY) => validateSheet(sheet(p), date, TODAY);
    expect(err({}).sheet).toBeNull(); expect(err({ manager: "   " }).errors[0]).toMatch(/at least one/);
    expect(err({ closingCount: "5" }, "2030-03-11").errors[0]).toMatch(/future/);
    expect(err({ closingCount: "5" }, TODAY).errors).toEqual([]);
    expect(err({ closingCount: "12,3456" }).errors[0]).toMatch(/Actual closing count/);
    expect(err({ closingCount: "5", manager: "m".repeat(101) }).errors[0]).toMatch(/Manager is too long/);
    expect(err({ closingCount: "5", notes: "n".repeat(2001) }).sheet).toBeNull();
    expect(err({ closingCount: "5", bankReference: "r".repeat(151) }).sheet).toBeNull();
    expect(err({ closingCount: "5", bankDate: "2030-02-31" }).errors[0]).toMatch(/Bank date/);
    expect(err({ closingCount: "5", bankMatched: true }).errors[0]).toMatch(/Bank matched/);
    expect(err({ bankCredit: "5", bankMatched: true, bankDate: "2030-03-12" }).errors).toEqual([]);
  });
  it("uses the Irish calendar day", () => {
    expect(irelandToday(new Date("2030-03-10T23:30:00Z"))).toBe("2030-03-10");
    expect(irelandToday(new Date("2030-07-10T23:30:00Z"))).toBe("2030-07-11"); // summer time
  });
});

describe("cash sheet status", () => {
  const full = { openingFloat: "100.00", cashReceipts: "500.00", payIns: "0.00", drawerRefunds: "0.00", payouts: "20.00", safeDrops: "0.00" };
  it("gives no sheet, partial, counted, difference to review and bank matched", () => {
    expect(sheetStatus(null)).toBe("none");
    expect(sheetStatus(sheet({ manager: "Sample Manager" }))).toBe("partial");
    expect(sheetStatus(sheet({ closingCount: "580.00" }))).toBe("counted");
    expect(sheetStatus(sheet({ ...full, closingCount: "580.00" }))).toBe("counted"); // balanced
    expect(sheetStatus(sheet({ ...full, closingCount: "570.00" }))).toBe("difference");
    const bag = { ...full, closingCount: "580.00", retainedFloat: "100.00", dropsInBag: "0.00" };
    expect(sheetStatus(sheet({ ...bag, bankCredit: "480.00" }))).toBe("counted"); // entered but not confirmed: not compared
    expect(sheetStatus(sheet({ ...bag, bankCredit: "480.00", bankMatched: true }))).toBe("bank_matched");
    expect(sheetStatus(sheet({ ...bag, bankCredit: "470.00", bankMatched: true }))).toBe("difference");
    expect(sheetStatus(sheet({ ...bag, bankCredit: "470.00" }))).toBe("counted");
  });
});

describe("revisions, reopening and drafts", () => {
  const rows = [ver("2030-03-01", 1, { closingCount: "10.00" }), ver("2030-03-01", 3, { closingCount: "30.00", manager: "Sample Manager" }), ver("2030-03-01", 2, { closingCount: "20.00" }), ver("2030-03-02", 1, { notes: "n" })];
  it("uses the highest revision per date and numbers the next one", () => {
    const latest = latestRevisions(rows);
    expect(latest.get("2030-03-01")!.revision).toBe(3); expect(latest.get("2030-03-02")!.revision).toBe(1); expect(latest.get("2030-03-03")).toBeUndefined();
    expect(nextRevision(latest.get("2030-03-01"))).toBe(4); expect(nextRevision(undefined)).toBe(1);
    expect(historyFor(rows, "2030-03-01").map((r) => r.revision)).toEqual([3, 2, 1]);
  });
  it("reopens a saved sheet exactly and reads odd stored shapes as blanks, not zeros", () => {
    const saved = validateSheet(sheet({ closingCount: "123,45", payouts: "0", manager: "Sample Manager", bankDate: "2030-03-11" }), TODAY, TODAY).sheet!;
    expect(sameSheet(readSheet(JSON.parse(JSON.stringify(saved))), saved)).toBe(true);
    expect(readSheet({ closingCount: 5, bankMatched: "yes", bankDate: "soon" })).toEqual(EMPTY_SHEET);
    expect(readSheet(null)).toEqual(EMPTY_SHEET);
  });
  it("lists what a revision changed with the previous values", () => {
    expect(sheetChanges(readSheet(rows[2].sheet), readSheet(rows[1].sheet))).toEqual([
      { label: "Actual closing count", from: "€20.00", to: "€30.00" }, { label: "Manager", from: "Blank", to: "Sample Manager" }]);
    expect(sheetChanges(null, sheet({ payouts: "0.00", bankMatched: true }))).toEqual([{ label: "Documented payouts", from: "Blank", to: "€0.00" }, { label: "Bank matched", from: "No", to: "Yes" }]);
  });
  it("keeps each draft under its own owner, location and date when switching", () => {
    const d = createDraftStore(), a = draftKey("R|u", "A", "2030-03-01"), b = draftKey("R|u", "A", "2030-03-02"), c = draftKey("R|u", "B", "2030-03-01");
    d.set(a, { sheet: sheet({ closingCount: "1" }), baseRevision: 3 });
    expect(d.get(b)).toBeNull(); expect(d.get(c)).toBeNull(); expect(d.get(draftKey("R|other", "A", "2030-03-01"))).toBeNull();
    d.set(b, { sheet: sheet({ closingCount: "2" }), baseRevision: 0 });
    expect(d.get(a)!.sheet.closingCount).toBe("1"); expect(d.keys("R|u|").length).toBe(2);
    d.drop(b); expect(d.get(a)!.sheet.closingCount).toBe("1"); expect(d.keys("R|u|")).toEqual([a]);
    const latest = latestRevisions(rows).get("2030-03-01");
    expect(isStale(d.get(a), latest)).toBe(false);
    expect(isStale({ sheet: EMPTY_SHEET, baseRevision: 2 }, latest)).toBe(true);
    expect(isStale({ sheet: EMPTY_SHEET, baseRevision: 0 }, undefined)).toBe(false);
  });
  it("classifies save failures; a duplicate revision is a conflict, never an overwrite", () => {
    expect(saveFailure({ code: "23505" })).toBe("conflict");
    expect(saveFailure({ code: "P0001", message: "stale revision" })).toBe("conflict");
    expect(saveFailure({ code: "PGRST205" })).toBe("not_available");
    expect(saveFailure({ code: "42501" })).toBe("not_allowed");
    expect(saveFailure({ code: "23514" })).toBe("rejected");
    expect(saveFailure({ message: "Failed to fetch" })).toBe("failed");
  });
});
