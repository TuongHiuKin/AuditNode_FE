import { ProbeStatusService } from "@/services/probeStatusService";
import type { ProbeStatus, ProbeStatusChange } from "@/shared/api/probeStatusTypes";

/**
 * The one copy of the probe status list the app keeps. The REST snapshot fills it, the hub
 * updates single rows in place, and every view reads from here instead of fetching its own.
 */
export interface ProbeStatusSnapshot {
  rows: ProbeStatus[];
  loadedAt: string | null;
  /** True when the last reload failed; the rows above are then the previous snapshot. */
  stale: boolean;
}

const listeners = new Set<() => void>();

let snapshot: ProbeStatusSnapshot = { rows: [], loadedAt: null, stale: false };

export function getProbeStatusSnapshot(): ProbeStatusSnapshot {
  return snapshot;
}

export function subscribeToProbeStatuses(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Replaces the whole list: a reload is the source of truth, not a merge with older rows. */
export function replaceProbeStatuses(rows: ProbeStatus[]) {
  update({ rows: [...rows], loadedAt: new Date().toISOString(), stale: false });
}

/** Applies one pushed transition to the row it names, and ignores a mapping not held yet. */
export function applyProbeStatusChange(change: ProbeStatusChange) {
  const index = snapshot.rows.findIndex((row) => row.portMappingId === change.portMappingId);
  if (index === -1) return;

  const rows = snapshot.rows.slice();
  rows[index] = {
    ...rows[index],
    status: change.newStatus,
    latencyMs: change.latencyMs,
    checkedAt: change.checkedAt,
    changedAt: change.changedAt,
  };
  update({ ...snapshot, rows });
}

/** Drops everything, so a signed-out browser never shows the previous principal's statuses. */
export function resetProbeStatuses() {
  update({ rows: [], loadedAt: null, stale: false });
}

/** Reads the REST snapshot into the store. A failed read keeps the rows already shown. */
export async function loadProbeStatuses(signal?: AbortSignal): Promise<void> {
  try {
    const rows = await ProbeStatusService.getStatuses(signal);
    replaceProbeStatuses(rows);
  } catch (error) {
    if (isAbort(error)) return;
    update({ ...snapshot, stale: true });
    throw error;
  }
}

function isAbort(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === "CanceledError"
    || (error as { name?: string } | null)?.name === "AbortError";
}

function update(next: ProbeStatusSnapshot) {
  snapshot = next;
  listeners.forEach((listener) => listener());
}
