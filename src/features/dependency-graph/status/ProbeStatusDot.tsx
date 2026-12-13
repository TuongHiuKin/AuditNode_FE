import { useEffect, useState } from "react";
import type { ProbeStatus } from "@/shared/api/probeStatusTypes";
import {
  describeCheckedAt,
  describeLatency,
  portStatusOf,
  statusAriaLabel,
  type PortStatus,
} from "./probeStatusView";

const DOT_COLOR: Record<PortStatus, string> = {
  UP: "bg-success",
  DOWN: "bg-danger",
  UNKNOWN: "bg-muted-foreground/50",
};

/**
 * One port dot. The tooltip reads the clock only while it is open, so a canvas with many ports
 * does not re-render every second just to keep "checked N s ago" moving.
 */
export function ProbeStatusDot({ row, className = "" }: { row: ProbeStatus; className?: string }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!open) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open]);

  if (!row.probeEnabled) return null;

  const status = portStatusOf(row);

  return (
    <span
      className="relative inline-flex items-center"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <span
        role="img"
        tabIndex={0}
        aria-label={statusAriaLabel(row, now)}
        data-probe-status={status}
        className={`inline-block h-2 w-2 rounded-full ring-2 ring-black/30 ${DOT_COLOR[status]} ${className}`}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      />
      {open && (
        <span
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-1 -translate-x-1/2 whitespace-nowrap rounded-md border border-border bg-panel px-2 py-1 text-[10px] font-label text-foreground shadow-lg"
        >
          {`${status} · ${describeLatency(row.latencyMs)} · ${describeCheckedAt(row.checkedAt, now)}`}
        </span>
      )}
    </span>
  );
} 
