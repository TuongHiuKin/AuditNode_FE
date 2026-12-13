import { useMemo, useSyncExternalStore } from "react";
import type { ProbeStatus } from "@/shared/api/probeStatusTypes";
import { getProbeStatusSnapshot, subscribeToProbeStatuses } from "@/services/probeStatusStore";
import { isLiveStatusOn } from "./probeStatusView";

export interface ProbeStatusView {
  rows: ProbeStatus[];
  /** The REST snapshot and the hub both write here; look a row up by its port mapping id. */
  byPort: Map<string, ProbeStatus>;
  /** False until a visible port has probing enabled, which is the default. */
  live: boolean;
  stale: boolean;
}

/**
 * Reads the one status list FE-107 shares. Views never fetch their own copy: the snapshot is
 * filled by the REST call and updated in place by the hub, so a push re-renders the readers.
 */
export function useProbeStatusView(): ProbeStatusView {
  const snapshot = useSyncExternalStore(
    subscribeToProbeStatuses,
    getProbeStatusSnapshot,
    getProbeStatusSnapshot,
  );

  return useMemo(
    () => ({
      rows: snapshot.rows,
      byPort: new Map(snapshot.rows.map((row) => [row.portMappingId, row])),
      live: isLiveStatusOn(snapshot.rows),
      stale: snapshot.stale,
    }),
    [snapshot],
  );
} 
