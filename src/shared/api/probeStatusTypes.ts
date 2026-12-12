/**
 * The probe status read model. These types mirror the probe routes in the API's `docs/API.md`;
 * the generated contract is pinned to an older backend commit, so they live here until the
 * contract is regenerated.
 */

export const PROBE_KINDS = {
  TCP: "TCP",
  HTTP: "HTTP",
} as const;

export type ProbeKind = (typeof PROBE_KINDS)[keyof typeof PROBE_KINDS];

export const PROBE_STATUSES = {
  UNKNOWN: "UNKNOWN",
  UP: "UP",
  DOWN: "DOWN",
} as const;

export type ProbeStatusValue = (typeof PROBE_STATUSES)[keyof typeof PROBE_STATUSES];

/** One port mapping the caller can read, with its latest probe result. */
export interface ProbeStatus {
  portMappingId: string;
  serverId: string;
  serverHostname?: string;
  serverIpAddress?: string;
  applicationId: string;
  appCode?: string;
  appName?: string;
  portNumber: number;
  protocol: string;
  probeEnabled: boolean;
  probeKind: string;
  probeHttpPath: string | null;
  status: string;
  latencyMs: number | null;
  checkedAt: string | null;
  changedAt?: string | null;
  canEdit: boolean;
}

/** What `PUT /api/v1/probe-status/{id}/settings` accepts. */
export interface ProbeSettingsInput {
  enabled: boolean;
  kind: ProbeKind;
  httpPath: string | null;
}

/** A mapping that has never produced a check, which can also mean the address is out of range. */
export function hasNeverBeenChecked(row: ProbeStatus): boolean {
  return row.status === PROBE_STATUSES.UNKNOWN && !row.checkedAt;
}

/** One transition pushed on the hub's `probeStatusChanged` event. */
export interface ProbeStatusChange {
  portMappingId: string;
  oldStatus: string;
  newStatus: string;
  latencyMs: number | null;
  checkedAt: string | null;
  changedAt: string | null;
}
