/** yyyy-MM list: Jan..current month (ytd) or the last n months. */
export function pnlMonths(mode: "ytd" | number, now = new Date()): string[] {
  const y = now.getFullYear(), m = now.getMonth();
  const count = mode === "ytd" ? m + 1 : mode;
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) { const d = new Date(y, m - i, 1); out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`); }
  return out;
}

/** First and last calendar day covered by a yyyy-MM list. */
export function monthsBounds(months: string[]): { start: string; end: string } {
  const last = months[months.length - 1];
  const [y, m] = last.split("-").map(Number);
  return { start: `${months[0]}-01`, end: `${last}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}` };
}
