import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ReactFlowProvider, useReactFlow } from "@xyflow/react";
import React from "react";
import { TopologyServerNode } from "@/features/dependency-graph/components/TopologyServerNode";
import { TopologyEmptyState } from "@/features/dependency-graph/components/TopologyEmptyState";
import { serverNodeBox } from "@/features/dependency-graph/utils/topologyNodeSize";

vi.mock("@xyflow/react", async () => {
  const actual = await vi.importActual<typeof import("@xyflow/react")>("@xyflow/react");
  return { ...actual, useReactFlow: vi.fn() };
});

const appsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `mapping-${index + 1}`,
    appId: `app-${index + 1}`,
    serverId: "srv-1",
    portMappingId: `mapping-${index + 1}`,
    appName: `App ${index + 1}`,
    portNumber: 8000 + index,
    protocol: "TCP",
  }));

describe("TopologyServerNode box sizing", () => {
  const setNodesMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useReactFlow).mockReturnValue({ setNodes: setNodesMock } as any);
  });

  const propsFor = (appCount: number, isExpanded: boolean) => ({
    id: "srv-1",
    data: {
      server: { hostname: "srv-01", ipAddress: "10.0.0.1", environment: "PROD" },
      apps: appsOf(appCount),
      appCount,
      isExpanded,
      width: isExpanded ? 400 : 280,
      height: isExpanded ? 200 : 80,
    },
  } as any);

  const wrap = (ui: React.ReactElement) =>
    render(<ReactFlowProvider>{ui}</ReactFlowProvider>);

  it("draws the expanded box the shared helper computes", () => {
    wrap(<TopologyServerNode {...propsFor(3, false)} />);
    fireEvent.click(screen.getByText("srv-01"));

    expect(setNodesMock).toHaveBeenCalled();
    const update = setNodesMock.mock.calls[0][0];
    const next = update([{ id: "srv-1", data: propsFor(3, false).data }]);
    expect(next[0].data.width).toBe(serverNodeBox(3, true).width);
    expect(next[0].data.height).toBe(serverNodeBox(3, true).height);
    expect(next[0].data.height).toBe(260);
  });

  it("keeps a server without applications collapsed and opens no empty application area", () => {
    wrap(<TopologyServerNode {...propsFor(0, false)} />);
    fireEvent.click(screen.getByText("srv-01"));
    expect(setNodesMock).not.toHaveBeenCalled();

    const expanded = wrap(<TopologyServerNode {...propsFor(0, true)} />);
    expect(expanded.queryByText("No applications registered")).toBeNull();
  });
});

describe("serverNodeBox", () => {
  it("keeps a collapsed server at the compact box", () => {
    expect(serverNodeBox(0, false)).toEqual({ width: 280, height: 80 });
    expect(serverNodeBox(9, false)).toEqual({ width: 280, height: 80 });
  });

  it("sizes an expanded server from the two-column application grid it draws", () => {
    expect(serverNodeBox(1, true)).toEqual({ width: 400, height: 200 });
    expect(serverNodeBox(3, true)).toEqual({ width: 400, height: 260 });
    expect(serverNodeBox(5, true)).toEqual({ width: 400, height: 332 });
    expect(serverNodeBox(9, true)).toEqual({ width: 400, height: 476 });
  });
});

describe("TopologyEmptyState", () => {
  it("tells an empty inventory apart from a filter that matches nothing", () => {
    const { rerender } = render(<TopologyEmptyState reason="no-servers" />);
    expect(screen.getByText(/no servers recorded yet/i)).toBeDefined();
    expect(screen.queryByText(/no server matches the filter/i)).toBeNull();

    rerender(<TopologyEmptyState reason="no-matches" />);
    expect(screen.getByText(/no server matches the filter/i)).toBeDefined();
    expect(screen.queryByText(/no servers recorded yet/i)).toBeNull();
  });
});
