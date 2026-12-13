import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ReactFlowProvider } from "@xyflow/react";
import { AppNode } from "@/features/dependency-graph/components/AppNode";
import { TopologyAppCard } from "@/features/dependency-graph/components/TopologyAppCard";
import { TopologyServerNode } from "@/features/dependency-graph/components/TopologyServerNode";
import { replaceProbeStatuses, resetProbeStatuses } from "@/services/probeStatusStore";
import type { ProbeStatus } from "@/shared/api/probeStatusTypes";

function row(overrides: Partial<ProbeStatus> = {}): ProbeStatus {
  return {
    portMappingId: "port-1",
    serverId: "srv-1",
    applicationId: "app-1",
    portNumber: 8080,
    protocol: "TCP",
    probeEnabled: true,
    probeKind: "TCP",
    probeHttpPath: null,
    status: "UP",
    latencyMs: 12,
    checkedAt: new Date(Date.now() - 5_000).toISOString(),
    canEdit: true,
    ...overrides,
  };
}

const wrap = (ui: React.ReactElement) => render(<ReactFlowProvider>{ui}</ReactFlowProvider>);

function serverProps(portMappingIds: string[]): any {
  return {
    id: "srv-1",
    data: {
      server: { hostname: "srv-01", ipAddress: "10.0.0.5" },
      apps: portMappingIds.map((portMappingId, index) => ({ id: `app-${index}`, portMappingId })),
      isExpanded: false,
      width: 280,
      height: 80,
    },
  };
}

afterEach(() => {
  resetProbeStatuses();
});

describe("status on the topology cards", () => {
  it("puts a dot on the app card of a probed port only", () => {
    replaceProbeStatuses([row()]);
    wrap(<TopologyAppCard app={{ id: "app-1", portMappingId: "port-1", appName: "Payments", portNumber: 8080, protocol: "TCP" }} />);
    expect(screen.getByRole("img", { name: /Port 8080 status UP/ })).toBeInTheDocument();

    resetProbeStatuses();
    const { container } = render(<TopologyAppCard app={{ id: "app-2", portMappingId: "port-2", appName: "Ledger", portNumber: 9090, protocol: "TCP" }} />);
    expect(within(container).queryByRole("img")).not.toBeInTheDocument();
  });

  it("summarises the server as amber when one of its ports is down", () => {
    replaceProbeStatuses([row(), row({ portMappingId: "port-2", portNumber: 9090, status: "DOWN" })]);
    wrap(<TopologyServerNode {...serverProps(["port-1", "port-2"])} />);
    expect(screen.getByRole("img", { name: /Server status DEGRADED/ })).toHaveTextContent("DEGRADED");
  });

  it("shows no server badge while probing is off", () => {
    replaceProbeStatuses([row({ probeEnabled: false })]);
    const { container } = wrap(<TopologyServerNode {...serverProps(["port-1"])} />);
    expect(within(container).queryByRole("img", { name: /Server status/ })).not.toBeInTheDocument();
  });
});

describe("status on the dependency app node", () => {
  it("shows the dot next to the port", () => {
    replaceProbeStatuses([row({ portNumber: 443, status: "DOWN" })]);
    const props: any = {
      id: "n1",
      selected: false,
      data: { app: { id: "a", appId: "app-1", serverId: "srv-1", portMappingId: "port-1", appName: "Payments", ownerId: "o", portNumber: 443, protocol: "HTTPS", icon: "Shield", techStack: "" } },
    };
    wrap(<AppNode {...props} />);
    expect(screen.getByRole("img", { name: /Port 443 status DOWN/ })).toBeInTheDocument();
  });
});
