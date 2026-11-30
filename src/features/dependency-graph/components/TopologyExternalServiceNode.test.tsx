import { render, screen } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import { TopologyExternalServiceNode } from "@/features/dependency-graph/components/TopologyExternalServiceNode";
import type { TopologyExternalServiceNodeData } from "@/features/dependency-graph/topology-types";

const service: TopologyExternalServiceNodeData["service"] = {
  id: "stripe-1",
  name: "Stripe",
  kind: "payment",
  provider: "Stripe",
  endpoint: "https://api.stripe.com",
  protocol: "https",
  port: 443,
  environment: "Production",
  dependentApplicationCount: 2,
};

function renderNode(data: TopologyExternalServiceNodeData) {
  return render(
    <ReactFlowProvider>
      <TopologyExternalServiceNode
        id="topology-external-stripe-1"
        type="topologyExternalServiceNode"
        data={data}
        selected={false}
        isConnectable
        draggable
        dragging={false}
        selectable
        deletable
        zIndex={0}
        positionAbsoluteX={0}
        positionAbsoluteY={0}
      />
    </ReactFlowProvider>
  );
}

describe("TopologyExternalServiceNode", () => {
  it("shows the service name, kind and endpoint with port", () => {
    renderNode({ service });

    expect(screen.getByText("Stripe")).toBeInTheDocument();
    expect(screen.getByText("payment")).toBeInTheDocument();
    expect(screen.getByText("https://api.stripe.com:443")).toBeInTheDocument();
  });

  it("shows how many applications depend on it", () => {
    renderNode({ service });
    expect(screen.getByText("2")).toBeInTheDocument();
  });

  it("renders without an endpoint when the service records none", () => {
    renderNode({
      service: { ...service, endpoint: null, port: null, dependentApplicationCount: 0 },
    });

    expect(screen.getByText("Stripe")).toBeInTheDocument();
    expect(screen.queryByText(/:443/)).not.toBeInTheDocument();
  });

  it("exposes the test id the topology canvas relies on", () => {
    renderNode({ service });
    expect(screen.getByTestId("external-service-node")).toBeInTheDocument();
  });
});
