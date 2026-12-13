import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ProbeStatus } from "@/shared/api/probeStatusTypes";
import { LiveStatusLegend } from "./LiveStatusLegend";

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

describe("LiveStatusLegend", () => {
  it("is a muted off chip while no port is probed", () => {
    render(<LiveStatusLegend rows={[row({ probeEnabled: false })]} />);
    expect(screen.getByText("Live status off")).toBeInTheDocument();
    expect(screen.queryByLabelText("Live status legend")).not.toBeInTheDocument();
  });

  it("explains every colour with its word and counts the visible ports", () => {
    render(<LiveStatusLegend rows={[row(), row({ portMappingId: "p2", portNumber: 9090, status: "DOWN" }), row({ portMappingId: "p3", portNumber: 7070, status: "UNKNOWN", checkedAt: null })]} />);
    const legend = screen.getByLabelText("Live status legend");
    expect(legend).toHaveTextContent("Live status");
    expect(legend).toHaveTextContent("Up1");
    expect(legend).toHaveTextContent("Down1");
    expect(legend).toHaveTextContent("Unknown1");
  });

  it("says so when the last reload failed", () => {
    render(<LiveStatusLegend rows={[row()]} stale />);
    expect(screen.getByText("Live status (last snapshot)")).toBeInTheDocument();
  });
});
