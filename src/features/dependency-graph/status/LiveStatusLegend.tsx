import type { ProbeStatus } from "@/shared/api/probeStatusTypes";
import { portStatusOf, type PortStatus } from "./probeStatusView";

const DOT_COLOR: Record<PortStatus, string> = {
  UP: "bg-success",
  DOWN: "bg-danger",
  UNKNOWN: "bg-muted-foreground/50",
};

const LEGEND: Array<{ status: PortStatus; label: string }> = [
  { status: "UP", label: "Up" },
  { status: "DOWN", label: "Down" },
  { status: "UNKNOWN", label: "Unknown" },
];

/**
 * The canvas badge: a muted "off" chip while no port is probed, and the legend once one is.
 * Every colour is paired with its word, so the legend also reads in a monochrome render.
 */
export function LiveStatusLegend({ rows, stale = false }: { rows: ProbeStatus[]; stale?: boolean }) {
  const live = rows.some((row) => row.probeEnabled);

  if (!live) {
    return (
      <div
        className="flex items-center gap-1.5 rounded-md border border-border/60 bg-surface/80 px-2 py-1 text-[10px] font-label uppercase tracking-wider text-muted-foreground"
        title="Live status is off: no port has probing enabled."
      >
        <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/40" aria-hidden="true" />
        Live status off
      </div>
    );
  }

  const counts = rows.reduce<Record<PortStatus, number>>(
    (totals, row) => {
      if (!row.probeEnabled) return totals;
      totals[portStatusOf(row)] += 1;
      return totals;
    },
    { UP: 0, DOWN: 0, UNKNOWN: 0 },
  );

  return (
    <div
      className="flex items-center gap-3 rounded-md border border-border/60 bg-surface/80 px-2 py-1 text-[10px] font-label uppercase tracking-wider text-muted-foreground"
      role="group"
      aria-label="Live status legend"
    >
      <span className="flex items-center gap-1 text-foreground/80">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success motion-reduce:animate-none" aria-hidden="true" />
        {stale ? "Live status (last snapshot)" : "Live status"}
      </span>
      {LEGEND.map(({ status, label }) => (
        <span key={status} className="flex items-center gap-1">
          <span className={`h-1.5 w-1.5 rounded-full ${DOT_COLOR[status]}`} aria-hidden="true" />
          {label}
          <span className="text-muted-foreground">{counts[status]}</span>
        </span>
      ))}
    </div>
  );
} 
