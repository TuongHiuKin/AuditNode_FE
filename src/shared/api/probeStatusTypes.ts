/**
 * The probe status read model.
 *
 * The REST shapes are derived from `components["schemas"]` in the generated contract
 * (`v1-contract.ts`), which `contracts/openapi/auditnode-api-v1.metadata.json` pins to one backend
 * commit. The hub event `ProbeStatusChange` stays hand-written, because the OpenAPI document does
 * not describe it.
 */

import type { components } from "./v1-contract";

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

type ProbeStatusDto = components["schemas"]["ProbeStatusDto"];

/**
 * The three display-only columns, plus the two numbers, that this app narrows in one place.
 *
 * - `portNumber` / `latencyMs`: the generator describes an `int32` as `number | string`; this API
 *   writes a JSON number, and the canvases and the latency formatter only handle a number.
 * - `serverHostname`, `serverIpAddress`, `appCode`, `appName`, `changedAt`: the API always sends
 *   them, but no read model in `src/` reads them, so they stay optional as they were before the
 *   contract was pinned - a row built without them is still a valid row for every consumer.
 *
 * `status` and `probeKind` stay plain strings so a value a newer backend adds reads as unknown
 * instead of failing to type.
 */
type NarrowedProbeStatusField =
  | "appCode"
  | "appName"
  | "changedAt"
  | "latencyMs"
  | "portNumber"
  | "serverHostname"
  | "serverIpAddress";

/** One port mapping the caller can read, with its latest probe result. */
export type ProbeStatus = Omit<ProbeStatusDto, NarrowedProbeStatusField> &
  Partial<Pick<ProbeStatusDto, "appCode" | "appName" | "changedAt" | "serverHostname" | "serverIpAddress">> & {
    portNumber: number;
    latencyMs: number | null;
  };

/**
 * What `PUT /api/v1/probe-status/{id}/settings` accepts. The form always sends all three fields,
 * so the contract's optional properties are required here, and `kind` stays the app union.
 */
export type ProbeSettingsInput = Omit<
  Required<components["schemas"]["UpdateProbeSettingsDto"]>,
  "kind"
> & {
  kind: ProbeKind;
};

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
