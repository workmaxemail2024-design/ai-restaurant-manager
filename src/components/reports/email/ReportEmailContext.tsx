import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import type { ReportSnapshot } from "../../../../supabase/functions/_shared/reportEmail";

/** What the active Reports tab can email. Voids are built server-side from records; other tabs send their on-screen figures. */
export type ReportEmailSource =
  | { kind: "snapshot"; snapshot: ReportSnapshot | null; notReadyReason?: string }
  | { kind: "voids"; range: { start: string; end: string } | null; periodLabel: string };

type Registry = { current: Map<string, ReportEmailSource> };
const Ctx = createContext<Registry | null>(null);

export function ReportEmailProvider({ children }: { children: ReactNode }) {
  const ref = useRef(new Map<string, ReportEmailSource>());
  return <Ctx.Provider value={ref}>{children}</Ctx.Provider>;
}

/** Register the email content for a Reports tab; read when the user opens Email report. */
export function useReportEmailSource(tab: string, source: ReportEmailSource) {
  const reg = useContext(Ctx);
  useEffect(() => {
    if (!reg) return;
    reg.current.set(tab, source);
  });
  useEffect(() => () => { reg?.current.delete(tab); }, [reg, tab]);
}

export function useReportEmailRegistry() {
  return useContext(Ctx);
}
