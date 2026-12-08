import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { formatOrdinalDate, monthLabel } from "@/lib/ordinalDate";
import { monthGrid } from "@/lib/voidCalendar";
import { cn } from "@/lib/utils";

export type RegisterPeriod = "calendar" | "range" | "all";

export function EventRegisterControls({ period, onPeriodChange, rangeControl }: {
  period: RegisterPeriod;
  onPeriodChange: (period: RegisterPeriod) => void;
  rangeControl: ReactNode;
}) {
  return <div className="flex flex-wrap items-center gap-2">
    <div className="inline-flex rounded-lg border bg-background p-1" role="group" aria-label="Register view">
      <Button type="button" size="sm" variant={period === "calendar" ? "default" : "ghost"} aria-pressed={period === "calendar"} onClick={() => onPeriodChange("calendar")}>Month</Button>
      <Button type="button" size="sm" variant={period === "range" ? "default" : "ghost"} aria-pressed={period === "range"} onClick={() => onPeriodChange("range")}>Date range</Button>
    </div>
    {period === "range" && rangeControl}
    <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" aria-pressed={period === "all"} onClick={() => onPeriodChange("all")}>All recorded</Button>
  </div>;
}

export function EventMonthCalendar({ month, selectedDay, eventNoun, onMonthChange, onSelectDay, countForDay, loading = false }: {
  month: string;
  selectedDay: string;
  eventNoun: { singular: string; plural: string };
  onMonthChange: (month: string) => void;
  onSelectDay: (day: string) => void;
  countForDay: (day: string) => number;
  loading?: boolean;
}) {
  const [year, monthNumber] = month.split("-").map(Number);
  const shift = (amount: number) => {
    const next = new Date(year, monthNumber - 1 + amount, 1);
    onMonthChange(`${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`);
  };

  return <div className="w-full max-w-sm rounded-xl border bg-card p-3" aria-busy={loading}>
    <div className="mb-2 flex items-center justify-between">
      <Button variant="ghost" className="h-11 w-11 p-0" aria-label="Previous month" onClick={() => shift(-1)}>‹</Button>
      <strong>{monthLabel(year, monthNumber - 1)}</strong>
      <Button variant="ghost" className="h-11 w-11 p-0" aria-label="Next month" onClick={() => shift(1)}>›</Button>
    </div>
    <div className="grid grid-cols-7 gap-1 text-center text-xs text-muted-foreground" aria-hidden="true">
      {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((day) => <span key={day}>{day}</span>)}
    </div>
    {monthGrid(year, monthNumber - 1).map((week, weekIndex) => <div key={weekIndex} className="mt-1 grid grid-cols-7 gap-1">
      {week.map((date, dayIndex) => {
        if (!date) return <span key={dayIndex} aria-hidden="true" />;
        const count = loading ? 0 : countForDay(date);
        const selected = selectedDay === date;
        const dateLabel = formatOrdinalDate(date, true);
        const label = count > 0 ? `${dateLabel}: ${count} ${count === 1 ? eventNoun.singular : eventNoun.plural}` : dateLabel;
        return <button
          key={date}
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={selected}
          onClick={() => onSelectDay(date)}
          className={cn(
            "flex h-11 flex-col items-center justify-center rounded-md border border-border bg-background text-sm font-normal leading-none text-foreground",
            count > 0 && "border-primary bg-primary font-semibold text-primary-foreground",
            selected && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
          )}
        >
          <span>{Number(date.slice(8))}</span>
          {count > 0 && <span className="mt-0.5 text-[10px]" aria-hidden="true">{count}</span>}
        </button>;
      })}
    </div>)}
  </div>;
}
