import { describe, expect, it } from "vitest";
import type { ProbeStatus } from "@/shared/api/probeStatusTypes";
import {
  describeCheckedAt,
  isPortDown,
  isLiveStatusOn,
  portStatusOf,
  statusAriaLabel,
  summarizeServerStatus,
} from "./probeStatusView";

function row(overrides: Partial<ProbeStatus> = {}): ProbeStatus {
  return {
    portMappingId: "port-1",
    serverId: "server-1",
    applicationId: "app-1",
    portNumber: 8080,
    protocol: "TCP",
    probeEnabled: true,
    probeKind: "TCP",
    probeHttpPath: null,
    status: "UP",
    latencyMs: 12,
    checkedAt: "2026-12-13T12:00:00.000Z",
    canEdit: true,
    ...overrides,
  };
}

describe("portStatusOf", () => {
  it("treats a mapping without a row as unknown", () => {
    expect(portStatusOf(undefined)).toBe("UNKNOWN");
  });

  it("maps the API values onto the three dot states", () => {
    expect(portStatusOf(row({ status: "UP" }))).toBe("UP");
    expect(portStatusOf(row({ status: "DOWN" }))).toBe("DOWN");
    expect(portStatusOf(row({ status: "UNKNOWN" }))).toBe("UNKNOWN");
    expect(portStatusOf(row({ status: "SOMETHING_NEW" }))).toBe("UNKNOWN");
  });
});

describe("isLiveStatusOn", () => {
  it("is off while no visible port has probing enabled", () => {
    expect(isLiveStatusOn([])).toBe(false);
    expect(isLiveStatusOn([row({ probeEnabled: false })])).toBe(false);
  });

  it("is on as soon as one port is probed", () => {
    expect(isLiveStatusOn([row({ probeEnabled: false }), row({ portMappingId: "port-2" })])).toBe(true);
  });
});

describe("summarizeServerStatus", () => {
  it("is green when every probed port answers", () => {
    expect(summarizeServerStatus([row(), row({ portMappingId: "port-2", portNumber: 9090 })]))
      .toEqual({ status: "UP", upCount: 2, downCount: 0, probedCount: 2 });
  });

  it("is amber when some probed ports are down", () => {
    expect(summarizeServerStatus([row(), row({ portMappingId: "port-2", status: "DOWN" })]))
      .toEqual({ status: "DEGRADED", upCount: 1, downCount: 1, probedCount: 2 });
  });

  it("is red when every probed port is down", () => {
    expect(summarizeServerStatus([row({ status: "DOWN" }), row({ portMappingId: "port-2", status: "DOWN" })]))
      .toEqual({ status: "DOWN", upCount: 0, downCount: 2, probedCount: 2 });
  });

  it("is grey when nothing has been probed or probing is off", () => {
    expect(summarizeServerStatus([row({ probeEnabled: false })])).toEqual({ status: "UNKNOWN", upCount: 0, downCount: 0, probedCount: 0 });
    expect(summarizeServerStatus([row({ checkedAt: null, status: "UNKNOWN" })])).toEqual({ status: "UNKNOWN", upCount: 0, downCount: 0, probedCount: 0 });
  });
});

describe("describeCheckedAt", () => {
  const now = Date.parse("2026-12-13T12:00:12.000Z");

  it("says never checked when there is no timestamp", () => {
    expect(describeCheckedAt(null, now)).toBe("never checked");
  });

  it("counts seconds, minutes and hours", () => {
    expect(describeCheckedAt("2026-12-13T12:00:00.000Z", now)).toBe("checked 12 s ago");
    expect(describeCheckedAt("2026-12-13T11:59:07.000Z", now)).toBe("checked 1 min ago");
    expect(describeCheckedAt("2026-12-13T09:00:12.000Z", now)).toBe("checked 3 h ago");
  });

  it("never reports a negative age when a clock runs ahead", () => {
    expect(describeCheckedAt("2026-12-13T12:00:20.000Z", now)).toBe("checked 0 s ago");
  });
});

describe("statusAriaLabel", () => {
  it("names the port, the state, the latency and the age", () => {
    const now = Date.parse("2026-12-13T12:00:12.000Z");
    expect(statusAriaLabel(row(), now)).toBe("Port 8080 status UP, 12 ms, checked 12 s ago");
    expect(statusAriaLabel(row({ status: "DOWN", latencyMs: null, checkedAt: null }), now))
      .toBe("Port 8080 status DOWN, latency unknown, never checked");
  });
});

describe("isPortDown", () => {
  it("is true only for a probed port whose last result is DOWN", () => {
    expect(isPortDown(row({ status: "DOWN" }))).toBe(true);
  });

  it("is false once probing is turned off, even if the last result was DOWN", () => {
    expect(isPortDown(row({ status: "DOWN", probeEnabled: false }))).toBe(false);
  });

  it("is false for a port that is up or unknown", () => {
    expect(isPortDown(row({ status: "UP" }))).toBe(false);
    expect(isPortDown(row({ status: "UNKNOWN" }))).toBe(false);
    expect(isPortDown(undefined)).toBe(false);
  });
});
