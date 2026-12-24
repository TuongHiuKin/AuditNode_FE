import { renderHook, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReactFlowProvider } from "@xyflow/react";
import React from "react";
import apiClient from "@/shared/api/client";
import { useDependencyLogic } from "@/features/dependency-graph/hooks/useDependencyLogic";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";

/**
 * FE-224 review point 3: the graph answer that arrives between the last mouse move of a
 * connection drag and its release must not cost the connection. The reloaded graph is applied
 * after the drag, and the new line is still on the canvas afterwards.
 */

const flowMocks = vi.hoisted(() => ({
  fitView: vi.fn(),
  screenToFlowPosition: vi.fn(({ x, y }: { x: number; y: number }) => ({ x, y })),
}));

vi.mock("@/shared/api/client", () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@xyflow/react", async () => {
  const actual = await vi.importActual("@xyflow/react");
  return {
    ...actual,
    useReactFlow: () => ({
      fitView: flowMocks.fitView,
      screenToFlowPosition: flowMocks.screenToFlowPosition,
      getNode: vi.fn(),
      getNodes: vi.fn(() => []),
      getEdges: vi.fn(() => []),
    }),
  };
});

type Logic = ReturnType<typeof useDependencyLogic> & {
  onConnectStart?: (...args: unknown[]) => void;
  onConnectEnd?: (...args: unknown[]) => void;
};
const logicOf = (value: ReturnType<typeof useDependencyLogic>) => value as Logic;

const emptyCatalog = { data: { items: [], nextCursor: null, hasNextPage: false } };

function serverDto(id: string, applicationCount: number) {
  return {
    id,
    serverId: id,
    hostname: `${id}-host`,
    ipAddress: "10.0.0.1",
    labels: [],
    canEdit: true,
    applications: Array.from({ length: applicationCount }, (_, index) => ({
      id: `mapping-${id}-${index + 1}`,
      appId: `app-${id}-${index + 1}`,
      serverId: id,
      portMappingId: `mapping-${id}-${index + 1}`,
      name: `${id} app ${index + 1}`,
      port: 8000 + index,
      protocol: "TCP",
      canEdit: true,
    })),
  };
}

describe("FE-224 a reload answering inside a connection drag", () => {
  let queryClient: QueryClient;

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <CatalogAccessProvider>
        <ReactFlowProvider>{children}</ReactFlowProvider>
      </CatalogAccessProvider>
    </QueryClientProvider>
  );

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  function commonGets(url: string): Promise<{ data: unknown }> | null {
    if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") {
      return Promise.resolve(emptyCatalog);
    }
    if (url === "/api/v1/external-services") return Promise.resolve({ data: [] });
    return null;
  }

  it("keeps the new connection when the graph answer arrives between the last mouse move and the release", async () => {
    let mapCalls = 0;
    let resolveSecond!: (value: { data: unknown }) => void;
    const secondMap = new Promise<{ data: unknown }>((resolve) => { resolveSecond = resolve; });
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      const common = commonGets(url);
      if (common) return common;
      if (url === "/api/v1/topology/map") {
        mapCalls += 1;
        if (mapCalls === 1) return Promise.resolve({ data: { servers: [serverDto("srv-1", 2)], connections: [] } });
        return secondMap;
      }
      if (url === "/api/v1/topology/state") return Promise.resolve({ data: { version: 1, nodes: [], edges: [] } });
      return Promise.reject(new Error(`Unknown URL: ${url}`));
    });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    // The user starts pulling a connection out of an application.
    act(() => {
      logicOf(result.current).onConnectStart!(new MouseEvent("mousedown"), {
        nodeId: "mapping-srv-1-1", handleId: null, handleType: "source",
      });
    });

    act(() => { void queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(mapCalls).toBe(2));

    // The answer arrives while the pointer is still held down: it waits for the release.
    await act(async () => {
      resolveSecond({ data: { servers: [serverDto("srv-1", 3)], connections: [] } });
      await secondMap;
    });
    await waitFor(() => {
      const queries = queryClient.getQueryCache()
        .findAll({ queryKey: ["catalog-graph", "dependency-map"], exact: false })
        .filter((query) => query.queryKey[1] === "dependency-map");
      expect(queries.every((query) => query.state.status === "success" && query.state.fetchStatus === "idle")).toBe(true);
    });
    await act(async () => { await Promise.resolve(); });
    expect(
      result.current.nodes.some((node) => node.id === "mapping-srv-1-3"),
      "the reloaded graph waits while the connection drag is going on",
    ).toBe(false);

    // The release makes the connection; React Flow runs onConnect before onConnectEnd.
    act(() => {
      result.current.onConnect({ source: "mapping-srv-1-1", target: "mapping-srv-1-2", sourceHandle: null, targetHandle: null });
    });
    expect(
      result.current.edges.find((edge) => edge.source === "mapping-srv-1-1" && edge.target === "mapping-srv-1-2"),
      "the connection is on the canvas right after the release",
    ).toBeTruthy();

    const beforeReload = result.current.nodes;
    act(() => { logicOf(result.current).onConnectEnd!(new MouseEvent("mouseup"), {}); });

    await waitFor(() => expect(result.current.nodes, "the reloaded graph is applied when the drag ends").not.toBe(beforeReload));
    expect(
      result.current.nodes.some((node) => node.id === "mapping-srv-1-3"),
      "the reloaded data is applied after the connection",
    ).toBe(true);
    expect(
      result.current.edges.find((edge) => edge.source === "mapping-srv-1-1" && edge.target === "mapping-srv-1-2"),
      "the new connection survives the reloaded graph",
    ).toBeTruthy();
    expect(result.current.edges, "the connection is drawn once").toHaveLength(1);
  });
});
