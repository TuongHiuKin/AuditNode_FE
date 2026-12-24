import { render, screen, act, renderHook, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NodeChangeset, ReactFlow, ReactFlowProvider, type Node } from "@xyflow/react";
import React from "react";
import apiClient from "@/shared/api/client";
import { toast } from "sonner";
import { useDependencyLogic } from "@/features/dependency-graph/hooks/useDependencyLogic";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";
import {
  buildTopologyCommandBatch,
  mapDependencyGraph,
  restoreTopologyState,
} from "@/features/dependency-graph/graphContract";
import { GraphToolbar } from "@/features/dependency-graph/components/GraphToolbar";
import { FlowCanvas } from "@/features/dependency-graph/components/FlowCanvas";

/**
 * FE-224 GREEN: the points the RED review added on top of the approved tests. They live in a file
 * of their own so the approved test files stay byte-identical to the TEST_BASELINE.
 *
 * 1. The scoped (shared view) command batch never turns an external service into a moveNode.
 * 2. The Rearrange button exists only where the structure may be edited.
 * 3. A dropped external service with no connection still counts as an unsaved addition.
 * 4. A connection made while a loaded graph waits keeps the new line and the moved box; two loads
 *    during one drag apply only the newest.
 * 5. A drag that is cancelled or whose node is removed ends, so the waiting graph is applied.
 * 7. The column is computed from the boxes after their saved sizes and places were applied.
 */

const flowMocks = vi.hoisted(() => ({
  fitView: vi.fn(),
  screenToFlowPosition: vi.fn(({ x, y }: { x: number; y: number }) => ({ x, y })),
}));

vi.mock("html-to-image", () => ({ toPng: vi.fn() }));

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

function externalDto(id: string, name: string) {
  return {
    id,
    name,
    kind: "SaaS",
    provider: name,
    endpoint: null,
    protocol: "HTTPS",
    port: 443,
    environment: "Production",
    dependentApplicationCount: 1,
  };
}

type Logic = ReturnType<typeof useDependencyLogic> & {
  onConnectStart?: (...args: unknown[]) => void;
  onConnectEnd?: (...args: unknown[]) => void;
};
const logicOf = (value: ReturnType<typeof useDependencyLogic>) => value as Logic;

type SavedNode = {
  id: string;
  nodeType: string;
  label: string;
  x: number;
  y: number;
  width: number | null;
  height: number | null;
  parentNodeId: string | null;
  referenceId: string | null;
};
type SavedState = { version: number; nodes: SavedNode[]; edges: unknown[] };

describe("FE-224 review points on graphContract", () => {
  it("never turns an external service into a moveNode command in the shared view", () => {
    const serverId = "11111111-1111-4111-8111-111111111111";
    const nodes: Node[] = [
      {
        id: serverId, type: "serverNode", position: { x: 20, y: 30 }, style: { width: 300, height: 200 },
        data: { server: { serverId } },
      },
      {
        id: "external-svc-1", type: "externalServiceNode", position: { x: 520, y: 120 },
        data: {
          service: {
            id: "svc-1", name: "Stripe", kind: "SaaS", provider: "Stripe", endpoint: null, port: 443,
            environment: "Production", dependentApplicationCount: 1,
          },
        },
      },
    ];

    const batch = buildTopologyCommandBatch(4, {
      changedNodeIds: new Set(["external-svc-1", serverId]),
      deletedNodeIds: new Set(),
      createdEdgeIds: new Set(),
      changedEdgeIds: new Set(),
      deletedEdgeIds: new Set(),
    }, nodes, []);

    expect(batch.operations).toEqual([expect.objectContaining({ type: "moveNode", nodeId: serverId, x: 20, y: 30 })]);
  });

  it("reads the column from the saved size of a restored server box", () => {
    const live = mapDependencyGraph({
      servers: [serverDto("srv-1", 1)],
      externalServices: [externalDto("svc-1", "Stripe")],
      connections: [],
    } as never);

    const restored = restoreTopologyState({
      version: 2,
      nodes: [{
        id: "srv-1", nodeType: "server", label: "srv-1-host", x: 700, y: 100, width: 500, height: 300,
        parentNodeId: null, referenceId: "srv-1",
      }],
      edges: [],
    }, live);

    const externals = restored.nodes.filter((node) => node.type === "externalServiceNode");
    expect(externals).toHaveLength(1);
    expect(externals[0].position, "700 + saved width 500 + 120").toEqual({ x: 700 + 500 + 120, y: 120 });
  });

  it("offers no Rearrange button on a toolbar that gets no onRearrange handler", () => {
    render(
      <ReactFlowProvider>
        <div style={{ width: 1200, height: 800 }}>
          <ReactFlow nodes={[]} edges={[]} />
          <GraphToolbar canEditStructure={false} />
        </div>
      </ReactFlowProvider>,
    );

    expect(screen.queryByRole("button", { name: /rearrange/i })).toBeNull();
  });

  it("hands onRearrange to the toolbar only when the structure may be edited", () => {
    const onRearrange = vi.fn();
    const canvas = (canEditStructure: boolean) => (
      <ReactFlowProvider>
        <div style={{ width: 1200, height: 800 }}>
          <FlowCanvas
            nodes={[]}
            edges={[]}
            onNodesChange={vi.fn()}
            onEdgesChange={vi.fn()}
            onConnect={vi.fn()}
            onConnectStart={vi.fn()}
            onConnectEnd={vi.fn()}
            onDrop={vi.fn()}
            onDragOver={vi.fn()}
            onSelectionChange={vi.fn()}
            isLoading={false}
            onRearrange={onRearrange}
            canEditStructure={canEditStructure}
          />
        </div>
      </ReactFlowProvider>
    );

    const readOnly = render(canvas(false));
    expect(screen.queryByRole("button", { name: /rearrange/i })).toBeNull();
    readOnly.unmount();

    render(canvas(true));
    expect(screen.getByRole("button", { name: /rearrange/i })).toBeVisible();
  });
});

describe("FE-224 review points on useDependencyLogic", () => {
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

  /** Waits until the dependency-map query has finished the reload it was asked for. */
  async function settleGraphQuery() {
    await waitFor(() => {
      const queries = queryClient.getQueryCache()
        .findAll({ queryKey: ["catalog-graph", "dependency-map"], exact: false })
        .filter((query) => query.queryKey[1] === "dependency-map");
      expect(queries.length, "the dependency-map query exists").toBeGreaterThan(0);
      expect(
        queries.every((query) => query.state.status === "success" && query.state.fetchStatus === "idle"),
        "the reload has answered and the query is idle again",
      ).toBe(true);
    });
  }

  function commonGets(url: string): Promise<{ data: unknown }> | null {
    if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") {
      return Promise.resolve(emptyCatalog);
    }
    if (url === "/api/v1/external-services") return Promise.resolve({ data: [] });
    return null;
  }

  /** A backend whose second and later graph reads wait for the test to answer them. */
  function scriptedReloadBackend() {
    let mapCalls = 0;
    const answers: Array<(servers: unknown[]) => void> = [];
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      const common = commonGets(url);
      if (common) return common;
      if (url === "/api/v1/topology/map") {
        mapCalls += 1;
        if (mapCalls === 1) return Promise.resolve({ data: { servers: [serverDto("srv-1", 2)], connections: [] } });
        return new Promise((resolve) => {
          answers.push((servers) => resolve({ data: { servers, connections: [] } }));
        });
      }
      if (url === "/api/v1/topology/state") {
        return Promise.resolve({ data: { version: mapCalls >= 2 ? 10 + mapCalls : 1, nodes: [], edges: [] } });
      }
      return Promise.reject(new Error(`Unknown URL: ${url}`));
    });
    return {
      mapCalls: () => mapCalls,
      answer: async (servers: unknown[]) => {
        const resolve = answers.shift();
        expect(resolve, "a pending graph read is waiting for its answer").toBeTruthy();
        await act(async () => {
          resolve!(servers);
          await Promise.resolve();
        });
      },
    };
  }

  it("applies only the newest of two reloads that arrive during one box drag", async () => {
    const backend = scriptedReloadBackend();
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    act(() => {
      result.current.onNodesChange(new NodeChangeset([
        { type: "position", id: "mapping-srv-1-1", position: { x: 10, y: 10 }, dragging: true },
      ]));
    });

    act(() => { void queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(backend.mapCalls()).toBe(2));
    await backend.answer([serverDto("srv-1", 3)]);
    await settleGraphQuery();
    await act(async () => { await Promise.resolve(); });

    act(() => { void queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(backend.mapCalls()).toBe(3));
    await backend.answer([serverDto("srv-1", 4)]);
    await settleGraphQuery();
    await act(async () => { await Promise.resolve(); });

    expect(result.current.nodes.some((node) => node.id === "mapping-srv-1-3"), "no answer is applied during the drag").toBe(false);
    expect(result.current.nodes.some((node) => node.id === "mapping-srv-1-4"), "no answer is applied during the drag").toBe(false);

    act(() => {
      result.current.onNodesChange(new NodeChangeset([
        { type: "position", id: "mapping-srv-1-1", position: { x: 10, y: 10 }, dragging: false },
      ]));
    });

    await waitFor(() => expect(
      result.current.nodes.filter((node) => node.type === "appNode"),
      "the newest answer (4 applications) is the one applied",
    ).toHaveLength(4));
  });

  it("keeps the new line and the moved box when a connection is made before the drag ends", async () => {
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

    // The user moves one of the two boxes and then starts pulling a connection out of it.
    act(() => {
      result.current.onNodesChange(new NodeChangeset([
        { type: "position", id: "mapping-srv-1-1", position: { x: 10, y: 10 }, dragging: false },
      ]));
    });
    const api = logicOf(result.current);
    expect(typeof api.onConnectStart, "FE-224 returns onConnectStart from useDependencyLogic").toBe("function");
    act(() => {
      api.onConnectStart!(new MouseEvent("mousedown"), { nodeId: "mapping-srv-1-1", handleId: null, handleType: "source" });
    });

    act(() => { void queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(mapCalls).toBe(2));
    await act(async () => {
      resolveSecond({ data: { servers: [serverDto("srv-1", 2)], connections: [] } });
      await secondMap;
    });
    await settleGraphQuery();
    await act(async () => { await Promise.resolve(); });

    // The connection is made while the loaded graph is still waiting for the drag to end.
    act(() => {
      result.current.onConnect({ source: "mapping-srv-1-1", target: "mapping-srv-1-2", sourceHandle: null, targetHandle: null });
    });
    expect(result.current.edges, "the connection is on the canvas before the drag ends").toHaveLength(1);

    const beforeDragEnd = result.current.nodes;
    act(() => { logicOf(result.current).onConnectEnd!(new MouseEvent("mouseup"), {}); });

    await waitFor(() => expect(result.current.nodes, "the waiting graph is applied when the drag ends").not.toBe(beforeDragEnd));
    expect(
      result.current.nodes.find((node) => node.id === "mapping-srv-1-1")?.position,
      "the moved box survives the waiting graph",
    ).toEqual({ x: 10, y: 10 });
    expect(
      result.current.edges.find((edge) => edge.source === "mapping-srv-1-1" && edge.target === "mapping-srv-1-2"),
      "the new line survives the waiting graph",
    ).toBeTruthy();
  });

  it("ends the box drag when the dragged node is removed so the waiting reload is applied", async () => {
    const backend = scriptedReloadBackend();
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    act(() => {
      result.current.onNodesChange(new NodeChangeset([
        { type: "position", id: "mapping-srv-1-1", position: { x: 10, y: 10 }, dragging: true },
      ]));
    });

    act(() => { void queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(backend.mapCalls()).toBe(2));
    await backend.answer([serverDto("srv-1", 3)]);
    await settleGraphQuery();
    await act(async () => { await Promise.resolve(); });

    expect(result.current.nodes.some((node) => node.id === "mapping-srv-1-3"), "the reload waits for the drag").toBe(false);

    // The node being dragged is removed (Backspace) instead of being dropped back onto the canvas.
    act(() => {
      result.current.onNodesChange(new NodeChangeset([{ type: "remove", id: "mapping-srv-1-1" }]));
    });

    await waitFor(() => expect(
      result.current.nodes.some((node) => node.id === "mapping-srv-1-3"),
      "the waiting reload is applied once the dragged node is gone",
    ).toBe(true));
  });

  it("keeps a dropped external service with no connection on the canvas after a save and a reload", async () => {
    const backend: { state: SavedState; putCalls: Array<{ version: number; nodes: SavedNode[]; edges: unknown[] }> } = {
      state: { version: 1, nodes: [], edges: [] },
      putCalls: [],
    };
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") {
        // The map answer only names an external service that has a connection.
        return Promise.resolve({ data: { servers: [serverDto("srv-1", 1)], externalServices: [], connections: [] } });
      }
      if (url === "/api/v1/topology/state") {
        return Promise.resolve({ data: { ...backend.state, nodes: [...backend.state.nodes], edges: [...backend.state.edges] } });
      }
      if (url === "/api/v1/external-services") return Promise.resolve({ data: [externalDto("svc-1", "Stripe")] });
      if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") {
        return Promise.resolve(emptyCatalog);
      }
      return Promise.reject(new Error(`Unknown URL: ${url}`));
    });
    vi.mocked(apiClient.put).mockImplementation(((url: string, body: unknown) => {
      if (url !== "/api/v1/topology/state") return Promise.reject(new Error(`Unknown PUT ${url}`));
      const payload = body as { version: number; nodes: SavedNode[]; edges: unknown[] };
      backend.putCalls.push(payload);
      backend.state = { version: payload.version + 1, nodes: payload.nodes, edges: payload.edges };
      return Promise.resolve({ data: {} });
    }) as never);

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.availableExternalServices).toHaveLength(1));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    const dropEvent = {
      preventDefault: vi.fn(),
      clientX: 500,
      clientY: 300,
      dataTransfer: { getData: (type: string) => (type === "external-service/reactflow" ? "svc-1" : "") },
    } as unknown as React.DragEvent;
    act(() => { result.current.onDrop(dropEvent); });
    await waitFor(() => expect(result.current.nodes.some((node) => node.id === "external-svc-1")).toBe(true));

    await act(async () => { await result.current.handleSaveNetworkState(); });
    expect(backend.putCalls, "the save reached the API").toHaveLength(1);
    expect(
      backend.putCalls[0].nodes.some((node) => node.nodeType === "external" && node.referenceId === "svc-1"),
      "the service with no connection is stored with the graph",
    ).toBe(true);

    vi.mocked(toast.error).mockClear();
    const beforeReload = result.current.nodes;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(result.current.nodes).not.toBe(beforeReload));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    expect(
      result.current.nodes.some((node) => node.id === "external-svc-1"),
      "the dropped external service stays on the canvas as an unsaved addition",
    ).toBe(true);
    expect(
      result.current.nodes.filter((node) => node.type === "externalServiceNode"),
      "the service is drawn once",
    ).toHaveLength(1);
    expect(vi.mocked(toast.error), "nothing is reported as dropped").not.toHaveBeenCalled();
  });
});
