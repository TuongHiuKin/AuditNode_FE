import { PROBE_STATUSES, type ProbeStatus } from "@/shared/api/probeStatusTypes";

/** The three dot states the canvases render. */
export type PortStatus = "UP" | "DOWN" | "UNKNOWN";

/** A server is green when every probed port answers, amber when only some do. */
export type ServerStatus = PortStatus | "DEGRADED";

export interface ServerStatusSummary {
  status: ServerStatus;
  upCount: number;
  downCount: number;
  probedCount: number;
}

/** An API value this build does not know is treated as unknown, never as up. */
export function portStatusOf(row: ProbeStatus | undefined): PortStatus {
  if (!row) return "UNKNOWN";
  if (row.status === PROBE_STATUSES.UP) return "UP";
  if (row.status === PROBE_STATUSES.DOWN) return "DOWN";
  return "UNKNOWN";
}

/** Red is only ever drawn for a port that is still probed and answered DOWN: turning probing
 * off keeps the last result in the row, and a hidden dot must not leave a red edge behind. */
export function isPortDown(row: ProbeStatus | undefined): boolean {
  if (!row) return false;
  return row.probeEnabled && portStatusOf(row) === "DOWN";
}

/** A port counts as probed only when probing is on and a result has arrived. */
export function isProbed(row: ProbeStatus): boolean {
  return row.probeEnabled && row.checkedAt !== null;
}

/** Live status is on as soon as one visible port has probing enabled; off is the default. */
export function isLiveStatusOn(rows: ProbeStatus[]): boolean {
  return rows.some((row) => row.probeEnabled);
}

export function summarizeServerStatus(rows: ProbeStatus[]): ServerStatusSummary {
  const probed = rows.filter(isProbed);
  const upCount = probed.filter((row) => row.status === PROBE_STATUSES.UP).length;
  const downCount = probed.filter((row) => row.status === PROBE_STATUSES.DOWN).length;
  const status: ServerStatus = probed.length === 0
    ? "UNKNOWN"
    : downCount === 0
      ? "UP"
      : upCount === 0
        ? "DOWN"
        : "DEGRADED";
  return { status, upCount, downCount, probedCount: probed.length };
}

/** "checked 12 s ago", "checked 3 min ago", "checked 5 h ago"; a future clock reads as 0 s. */
export function describeCheckedAt(checkedAt: string | null, now: number = Date.now()): string {
  if (!checkedAt) return "never checked";
  const checked = Date.parse(checkedAt);
  if (Number.isNaN(checked)) return "never checked";
  const seconds = Math.max(0, Math.round((now - checked) / 1000));
  if (seconds < 60) return `checked ${seconds} s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `checked ${minutes} min ago`;
  return `checked ${Math.floor(minutes / 60)} h ago`;
}

export function describeLatency(latencyMs: number | null | undefined): string {
  if (latencyMs === null || latencyMs === undefined) return "latency unknown";
  return `${Math.round(latencyMs)} ms`;
}

/** The accessible name of a port dot: state, latency and age, never colour alone. */
export function statusAriaLabel(row: ProbeStatus, now: number = Date.now()): string {
  return `Port ${row.portNumber} status ${portStatusOf(row)}, ${describeLatency(row.latencyMs)}, ${describeCheckedAt(row.checkedAt, now)}`;
} 
