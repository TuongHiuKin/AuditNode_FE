import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProbeStatus } from "@/shared/api/probeStatusTypes";
import { DetailsPanel } from "@/features/dependency-graph/components/DetailsPanel";
import { replaceProbeStatuses, resetProbeStatuses } from "@/services/probeStatusStore";

vi.mock("@/services/probeStatusService", () => ({
  ProbeStatusService: { getStatuses: vi.fn(), updateSettings: vi.fn(), getHistory: vi.fn() },
  probeErrorStatus: () => undefined,
  probeSettingsErrorMessage: () => "",
}));

function probeRow(overrides: Partial<ProbeStatus> = {}): ProbeStatus {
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
    checkedAt: "2026-12-13T12:00:00.000Z",
    canEdit: false,
    ...overrides,
  };
}

/** The app-node section the dependency manager fills for a selected application node. */
const appNodeData = {
  app: {
    id: "app-1",
    appId: "app-1",
    serverId: "server-1",
    portMappingId: "mapping-1",
    appName: "Billing",
    ownerId: "Team A",
    portNumber: 8080,
    protocol: "TCP",
    icon: "",
    techStack: "React",
  },
  server: { hostname: "srv-01", ipAddress: "10.0.0.1" },
};

function renderDetailsPanel() {
  return render(
    <DetailsPanel
      selectedItem={{ type: "node", id: "app-1" }}
      rightPanelData={appNodeData}
      onClose={vi.fn()}
    />,
  );
}

describe("DetailsPanel status history", () => {
  beforeEach(() => resetProbeStatuses());

  it("offers the status history of a probed port to a reader who may only view it", () => {
    replaceProbeStatuses([probeRow({ probeEnabled: true, canEdit: false })]);

    renderDetailsPanel();

    expect(screen.getByRole("button", { name: /status history/i })).toBeInTheDocument();
  });

  it("leaves the control out when probing is off for that port", () => {
    replaceProbeStatuses([probeRow({ probeEnabled: false })]);

    renderDetailsPanel();

    expect(screen.queryByRole("button", { name: /status history/i })).not.toBeInTheDocument();
  });

  it("leaves the control out when the shared store holds no status for that port", () => {
    renderDetailsPanel();

    expect(screen.queryByRole("button", { name: /status history/i })).not.toBeInTheDocument();
  });
});
