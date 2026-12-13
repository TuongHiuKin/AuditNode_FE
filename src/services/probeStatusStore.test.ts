import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyProbeStatusChange,
  getProbeStatusSnapshot,
  replaceProbeStatuses,
  resetProbeStatuses,
  subscribeToProbeStatuses,
} from "@/services/probeStatusStore";
import type { ProbeStatus } from "@/shared/api/probeStatusTypes";

function row(overrides: Partial<ProbeStatus> = {}): ProbeStatus {
  return {
    portMappingId: "mapping-1",
    serverId: "server-1",
    applicationId: "app-1",
    portNumber: 8080,
    protocol: "TCP",
    probeEnabled: true,
    probeKind: "TCP",
    probeHttpPath: null,
    status: "UP",
    latencyMs: 12,
    checkedAt: "2026-12-12T07:00:00Z",
    canEdit: true,
    ...overrides,
  };
}

describe("probe status store", () => {
  beforeEach(() => resetProbeStatuses());

  it("applies a change pushed for a port mapping it already holds", () => {
    replaceProbeStatuses([row()]);

    applyProbeStatusChange({
      portMappingId: "mapping-1",
      oldStatus: "UP",
      newStatus: "DOWN",
      latencyMs: null,
      checkedAt: "2026-12-12T07:05:00Z",
      changedAt: "2026-12-12T07:05:00Z",
    });

    const [updated] = getProbeStatusSnapshot().rows;
    expect(updated.status).toBe("DOWN");
    expect(updated.latencyMs).toBeNull();
    expect(updated.checkedAt).toBe("2026-12-12T07:05:00Z");
    expect(updated.changedAt).toBe("2026-12-12T07:05:00Z");
    expect(updated.portNumber).toBe(8080);
  });

  it("ignores a change for an id it does not hold", () => {
    replaceProbeStatuses([row()]);
    const before = getProbeStatusSnapshot().rows;

    applyProbeStatusChange({
      portMappingId: "mapping-unknown",
      oldStatus: "UP",
      newStatus: "DOWN",
      latencyMs: null,
      checkedAt: "2026-12-12T07:05:00Z",
      changedAt: "2026-12-12T07:05:00Z",
    });

    const after = getProbeStatusSnapshot().rows;
    expect(after).toBe(before);
    expect(after).toHaveLength(1);
    expect(after[0].portMappingId).toBe("mapping-1");
    expect(after[0].status).toBe("UP");
  });

  it("replaces the whole list on reload instead of merging it", () => {
    replaceProbeStatuses([row(), row({ portMappingId: "mapping-2", portNumber: 8081 })]);

    replaceProbeStatuses([row({ portMappingId: "mapping-3", portNumber: 9090, status: "UP" })]);

    const rows = getProbeStatusSnapshot().rows;
    expect(rows.map((candidate) => candidate.portMappingId)).toEqual(["mapping-3"]);
  });

  it("keeps listeners informed and stops after unsubscribe", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToProbeStatuses(listener);

    replaceProbeStatuses([row()]);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    resetProbeStatuses();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
