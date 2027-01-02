import { describe, expect, it } from "vitest";
import type { ProbeStatus } from "@/shared/api/probeStatusTypes";

/**
 * The verdict rules of the Systems page, as one pure function.
 *
 * Loaded at run time, because the module does not exist yet: a static import would stop this
 * file from loading at all and the run would name no rule. Each test then fails on the rule it
 * is missing, and the file needs no edit when the function appears.
 */

type VerdictSummary = {
  verdict: string;
  answering: number;
  monitored: number;
  notMonitored: number;
};

const modulePath = "./systemVerdicts.ts";
const loaded = (await import(/* @vite-ignore */ modulePath).catch(() => ({}))) as {
  RECENT_RESULT_WINDOW_MS?: number;
  systemVerdict?: (ports: readonly ProbeStatus[], now?: number) => VerdictSummary;
};

const NOW = Date.parse("2026-12-13T12:00:00.000Z");
const MINUTE = 60 * 1000;

function at(msFromNow: number): string {
  return new Date(NOW + msFromNow).toISOString();
}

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
    checkedAt: at(-30_000),
    changedAt: null,
    canEdit: true,
    ...overrides,
  };
}

function verdictOf(ports: ProbeStatus[], now: number = NOW): VerdictSummary {
  if (typeof loaded.systemVerdict !== "function") {
    throw new Error("src/features/system-health/systemVerdicts.ts does not export systemVerdict yet");
  }
  return loaded.systemVerdict(ports, now);
}

describe("system verdict", () => {
  it("names the recency window in one constant of five minutes", () => {
    expect(loaded.RECENT_RESULT_WINDOW_MS).toBe(5 * MINUTE);
  });

  it("says Not enough data when the system has no monitored port", () => {
    expect(verdictOf([])).toEqual({
      verdict: "Not enough data",
      answering: 0,
      monitored: 0,
      notMonitored: 0,
    });

    expect(verdictOf([row({ probeEnabled: false, status: "UP", checkedAt: at(-1000) })])).toEqual({
      verdict: "Not enough data",
      answering: 0,
      monitored: 0,
      notMonitored: 1,
    });
  });

  it("says Not enough data when no monitored port has a recent result", () => {
    expect(verdictOf([row({ status: "UNKNOWN", checkedAt: null })]).verdict).toBe("Not enough data");
    expect(verdictOf([row({ status: "UP", checkedAt: at(-5 * MINUTE - 1) })]).verdict).toBe("Not enough data");
  });

  it("says Down when a recent DOWN has no recent UP beside it", () => {
    expect(verdictOf([row({ status: "DOWN", checkedAt: at(-1000) })]).verdict).toBe("Down");
    expect(
      verdictOf([
        row({ portMappingId: "port-down", status: "DOWN", checkedAt: at(-1000) }),
        row({ portMappingId: "port-old-up", status: "UP", checkedAt: at(-10 * MINUTE) }),
      ]).verdict,
    ).toBe("Down");
  });

  it("says Partly down when a recent DOWN sits beside a recent UP", () => {
    expect(
      verdictOf([
        row({ portMappingId: "port-up", status: "UP", checkedAt: at(-1000) }),
        row({ portMappingId: "port-down", status: "DOWN", checkedAt: at(-1000) }),
      ]).verdict,
    ).toBe("Partly down");
  });

  it("says Not enough data when there is no DOWN and a monitored port has no recent UP", () => {
    expect(
      verdictOf([
        row({ portMappingId: "port-up", status: "UP", checkedAt: at(-1000) }),
        row({ portMappingId: "port-old", status: "UP", checkedAt: at(-10 * MINUTE) }),
      ]).verdict,
    ).toBe("Not enough data");

    expect(
      verdictOf([
        row({ portMappingId: "port-up", status: "UP", checkedAt: at(-1000) }),
        row({ portMappingId: "port-never", status: "UNKNOWN", checkedAt: null }),
      ]).verdict,
    ).toBe("Not enough data");
  });

  it("says Working when every monitored port is recently UP", () => {
    const summary = verdictOf([
      row({ portMappingId: "port-1", status: "UP", checkedAt: at(-1000) }),
      row({ portMappingId: "port-2", status: "UP", checkedAt: at(-2 * MINUTE) }),
    ]);

    expect(summary).toEqual({ verdict: "Working", answering: 2, monitored: 2, notMonitored: 0 });
  });

  it("counts exactly five minutes old as recent and one millisecond more as not recent", () => {
    expect(verdictOf([row({ status: "UP", checkedAt: at(-5 * MINUTE) })]).verdict).toBe("Working");
    expect(verdictOf([row({ status: "UP", checkedAt: at(-5 * MINUTE - 1) })]).verdict).toBe(
      "Not enough data",
    );
  });

  it("treats a result timestamped in the future as recent", () => {
    expect(verdictOf([row({ status: "UP", checkedAt: at(MINUTE) })]).verdict).toBe("Working");
  });

  it("reads a status text it does not know as neither up nor down", () => {
    expect(verdictOf([row({ status: "UNKNOWN", checkedAt: at(-1000) })]).verdict).toBe("Not enough data");
    expect(verdictOf([row({ status: "PROBING", checkedAt: at(-1000) })]).verdict).toBe("Not enough data");
  });

  it("does not count a port whose probing is off, even with an old DOWN result", () => {
    const off = row({
      portMappingId: "port-off",
      probeEnabled: false,
      status: "DOWN",
      latencyMs: null,
      checkedAt: at(-10 * MINUTE),
      changedAt: at(-10 * MINUTE),
    });

    expect(verdictOf([off])).toEqual({
      verdict: "Not enough data",
      answering: 0,
      monitored: 0,
      notMonitored: 1,
    });

    expect(
      verdictOf([off, row({ portMappingId: "port-up", status: "UP", checkedAt: at(-1000) })]),
    ).toEqual({ verdict: "Working", answering: 1, monitored: 1, notMonitored: 1 });
  });

  it("counts the ports that answer beside the ports that are not monitored", () => {
    const ports = [
      row({ portMappingId: "port-1", status: "UP", checkedAt: at(-1000) }),
      row({ portMappingId: "port-2", status: "UP", checkedAt: at(-20_000) }),
      row({ portMappingId: "port-3", status: "UP", checkedAt: at(-40_000) }),
      row({ portMappingId: "port-4", status: "DOWN", latencyMs: null, checkedAt: at(-1000) }),
      row({ portMappingId: "port-5", probeEnabled: false, status: "UP", checkedAt: at(-1000) }),
    ];

    expect(verdictOf(ports)).toEqual({
      verdict: "Partly down",
      answering: 3,
      monitored: 4,
      notMonitored: 1,
    });
  });
});
