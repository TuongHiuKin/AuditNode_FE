import { PROBE_STATUSES, type ProbeStatus } from "@/shared/api/probeStatusTypes";

/** A probe result counts as recent while it is no older than five minutes. */
export const RECENT_RESULT_WINDOW_MS = 5 * 60 * 1000;

export type SystemVerdict = "Down" | "Partly down" | "Not enough data" | "Working";

export interface SystemVerdictSummary {
  verdict: SystemVerdict;
  /** Monitored ports whose recent result is UP. */
  answering: number;
  /** Ports with probing switched on. */
  monitored: number;
  /** Ports with probing switched off. */
  notMonitored: number;
}

/** True when the row carries a check result that is at most five minutes old. A future time counts. */
export function isRecentResult(
  row: Pick<ProbeStatus, "checkedAt">,
  now: number = Date.now(),
): boolean {
  if (!row.checkedAt) return false;
  const checked = Date.parse(row.checkedAt);
  if (Number.isNaN(checked)) return false;
  return now - checked <= RECENT_RESULT_WINDOW_MS;
}

/**
 * The one verdict rule of the Systems page. Only ports with probing enabled count; a result
 * older than the recency window counts as no result at all.
 */
export function systemVerdict(
  ports: readonly ProbeStatus[],
  now: number = Date.now(),
): SystemVerdictSummary {
  let monitored = 0;
  let notMonitored = 0;
  let answering = 0;
  let recentDown = 0;

  for (const port of ports) {
    if (!port.probeEnabled) {
      notMonitored += 1;
      continue;
    }
    monitored += 1;
    if (!isRecentResult(port, now)) continue;
    if (port.status === PROBE_STATUSES.UP) answering += 1;
    else if (port.status === PROBE_STATUSES.DOWN) recentDown += 1;
  }

  let verdict: SystemVerdict;
  if (monitored === 0) verdict = "Not enough data";
  else if (recentDown > 0 && answering === 0) verdict = "Down";
  else if (recentDown > 0) verdict = "Partly down";
  else if (answering < monitored) verdict = "Not enough data";
  else verdict = "Working";

  return { verdict, answering, monitored, notMonitored };
}
