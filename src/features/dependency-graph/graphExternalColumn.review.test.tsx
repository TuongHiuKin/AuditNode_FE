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
  rearrangeGraph,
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

/**
 * FE-224 second review round, points A and B.
 *
 * A. Rearrange also lays out what stands outside a server box: an application inside a group or
 *    frame gets rows of its own that no child box touches and the container's size counts it; an
 *    application without a parent forms an own block in rows, clear of every box and of the
 *    external column; a restricted resource is not covered either.
 *
 * B. An external service without a saved place takes the first free row of its column, where a
 *    row is free when its box touches no other external service box and no application without a
 *    parent.
 */

const REVIEW_APP_SIZE = { width: 240, height: 44 };
const REVIEW_EXTERNAL_SIZE = { width: 220, height: 64 };

type LayoutBox = { x: number; y: number; width: number; height: number };

function reviewBoxNode(
  id: string,
  type: "serverNode" | "groupNode" | "boundaryFrame",
  x: number,
  y: number,
  width = 120,
  height = 90,
  extra: Partial<Node> = {},
): Node {
  return {
    id,
    type,
    position: { x, y },
    style: { width, height },
    data: type === "serverNode"
      ? { server: { serverId: id, hostname: `${id}-host`, ipAddress: "10.0.0.1" }, width, height }
      : type === "boundaryFrame"
        ? { name: id }
        : { label: id },
    ...extra,
  };
}

function reviewAppNode(id: string, parentId: string | undefined, x = 0, y = 0): Node {
  return {
    id,
    type: "appNode",
    position: { x, y },
    ...(parentId ? { parentId, extent: "parent" as const } : {}),
    data: {
      app: {
        id,
        appId: `app-${id}`,
        serverId: "srv-owner",
        portMappingId: id,
        appName: `App ${id}`,
        portNumber: 8000,
        protocol: "TCP",
      },
    },
  };
}

function reviewExternalNode(id: string, serviceId: string, name: string, x: number, y: number): Node {
  return {
    id,
    type: "externalServiceNode",
    position: { x, y },
    data: {
      service: {
        id: serviceId, name, kind: "SaaS", provider: name, endpoint: null, port: 443,
        environment: "Production", dependentApplicationCount: 1,
      },
    },
  };
}

function restrictedResourceNode(id: string, x: number, y: number, width = 220, height = 48): Node {
  return {
    id,
    type: "restricted",
    position: { x, y },
    style: { width, height },
    measured: { width, height },
    data: { label: "External Resource (Restricted)", isRestricted: true },
    draggable: false,
    connectable: false,
    deletable: false,
    selectable: true,
  };
}

function reviewNodeSize(node: Node): { width: number; height: number } {
  if (node.type === "appNode") return REVIEW_APP_SIZE;
  if (node.type === "externalServiceNode") return REVIEW_EXTERNAL_SIZE;
  const data = node.data as { width?: unknown; height?: unknown } | undefined;
  const width = Number(node.measured?.width ?? node.width ?? node.style?.width ?? data?.width ?? 0);
  const height = Number(node.measured?.height ?? node.height ?? node.style?.height ?? data?.height ?? 0);
  return {
    width: Number.isFinite(width) ? width : 0,
    height: Number.isFinite(height) ? height : 0,
  };
}

function reviewAbsoluteBox(node: Node, byId: Map<string, Node>): LayoutBox {
  let x = node.position.x;
  let y = node.position.y;
  let parentId = node.parentId;
  const seen = new Set<string>([node.id]);
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    parentId = parent.parentId;
  }
  const size = reviewNodeSize(node);
  return { x, y, width: size.width, height: size.height };
}

function reviewIntersects(left: LayoutBox, right: LayoutBox, epsilon = 0.5): boolean {
  return left.x < right.x + right.width - epsilon
    && left.x + left.width > right.x + epsilon
    && left.y < right.y + right.height - epsilon
    && left.y + left.height > right.y + epsilon;
}

function reviewContains(outer: LayoutBox, inner: LayoutBox, tolerance = 0.5): boolean {
  return inner.x >= outer.x - tolerance
    && inner.y >= outer.y - tolerance
    && inner.x + inner.width <= outer.x + outer.width + tolerance
    && inner.y + inner.height <= outer.y + outer.height + tolerance;
}

function reviewIsAncestor(candidateId: string, node: Node, byId: Map<string, Node>): boolean {
  let parentId = node.parentId;
  const seen = new Set<string>([node.id]);
  while (parentId && !seen.has(parentId)) {
    if (parentId === candidateId) return true;
    seen.add(parentId);
    parentId = byId.get(parentId)?.parentId;
  }
  return false;
}

function reviewBoxText(box: LayoutBox): string {
  return `x=${box.x} y=${box.y} w=${box.width} h=${box.height}`;
}

/** Every node that covers a node it does not hold, and every child outside its parent. */
function reviewLayoutProblems(nodes: Node[]): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const boxes = new Map(nodes.map((node) => [node.id, reviewAbsoluteBox(node, byId)]));
  const problems: string[] = [];

  nodes.forEach((node, index) => {
    for (const other of nodes.slice(index + 1)) {
      if (reviewIsAncestor(other.id, node, byId) || reviewIsAncestor(node.id, other, byId)) continue;
      const own = boxes.get(node.id)!;
      const theirs = boxes.get(other.id)!;
      if (reviewIntersects(own, theirs)) {
        problems.push(`${node.id} [${reviewBoxText(own)}] covers ${other.id} [${reviewBoxText(theirs)}]`);
      }
    }
  });

  for (const node of nodes) {
    if (!node.parentId) continue;
    const parent = byId.get(node.parentId);
    if (!parent) {
      problems.push(`${node.id} names parent ${node.parentId}, which is not on the canvas`);
      continue;
    }
    const outer = boxes.get(parent.id)!;
    const inner = boxes.get(node.id)!;
    if (!reviewContains(outer, inner)) {
      problems.push(`${node.id} [${reviewBoxText(inner)}] is outside its parent ${parent.id} [${reviewBoxText(outer)}]`);
    }
  }

  return problems;
}

/** Each node's place and size, so two layouts can be compared as a whole. */
function placementOf(nodes: Node[]): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return nodes
    .map((node) => {
      const box = reviewAbsoluteBox(node, byId);
      return `${node.id} x=${box.x} y=${box.y} w=${box.width} h=${box.height} parent=${node.parentId ?? "-"}`;
    })
    .sort();
}

describe("FE-224 review round A - Rearrange lays out what stands outside a server box", () => {
  function laidOut(nodes: Node[], name: string): Node[] {
    const arranged = rearrangeGraph(nodes);
    expect(arranged.map((node) => node.id).sort(), `${name}: every node is kept`)
      .toEqual(nodes.map((node) => node.id).sort());
    expect(reviewLayoutProblems(arranged), `${name}: no node covers another`).toEqual([]);
    expect(placementOf(rearrangeGraph(arranged)), `${name}: a second Rearrange gives the same layout`)
      .toEqual(placementOf(arranged));
    return arranged;
  }

  function expectInside(arranged: Node[], ids: string[], parentId: string) {
    const byId = new Map(arranged.map((node) => [node.id, node]));
    const parentBox = reviewAbsoluteBox(byId.get(parentId)!, byId);
    for (const id of ids) {
      expect(
        reviewContains(parentBox, reviewAbsoluteBox(byId.get(id)!, byId)),
        `${id} stays inside ${parentId}`,
      ).toBe(true);
    }
  }

  it("keeps three applications of a group clear of the two servers the group also holds", () => {
    const nodes: Node[] = [
      reviewBoxNode("group-1", "groupNode", 0, 0, 120, 90),
      reviewBoxNode("srv-in-1", "serverNode", 5, 5, 300, 200, { parentId: "group-1", extent: "parent" }),
      reviewAppNode("srv-in-1-app", "srv-in-1"),
      reviewBoxNode("srv-in-2", "serverNode", 5, 5, 300, 200, { parentId: "group-1", extent: "parent" }),
      reviewAppNode("srv-in-2-app", "srv-in-2"),
      reviewAppNode("group-app-1", "group-1", 5, 5),
      reviewAppNode("group-app-2", "group-1", 5, 5),
      reviewAppNode("group-app-3", "group-1", 5, 5),
    ];

    const arranged = laidOut(nodes, "group with two servers and three applications");
    expectInside(arranged, ["srv-in-1", "srv-in-2", "group-app-1", "group-app-2", "group-app-3"], "group-1");
  });

  it("puts the applications of a frame that holds no box in rows the frame can hold", () => {
    const nodes: Node[] = [
      reviewBoxNode("frame-1", "boundaryFrame", 0, 0, 120, 90),
      reviewAppNode("frame-app-1", "frame-1"),
      reviewAppNode("frame-app-2", "frame-1"),
      reviewAppNode("frame-app-3", "frame-1"),
    ];

    const arranged = laidOut(nodes, "frame with applications only");
    expectInside(arranged, ["frame-app-1", "frame-app-2", "frame-app-3"], "frame-1");
  });

  it("keeps an application inside a group inside a frame clear of the server that group holds", () => {
    const nodes: Node[] = [
      reviewBoxNode("frame-1", "boundaryFrame", 0, 0, 120, 90),
      reviewBoxNode("group-1", "groupNode", 5, 5, 100, 80, { parentId: "frame-1", extent: "parent" }),
      reviewBoxNode("srv-in", "serverNode", 5, 5, 300, 200, { parentId: "group-1", extent: "parent" }),
      reviewAppNode("srv-in-app", "srv-in"),
      reviewAppNode("group-app-1", "group-1", 5, 5),
      reviewAppNode("group-app-2", "group-1", 5, 5),
      reviewAppNode("frame-app-1", "frame-1", 5, 5),
    ];

    const arranged = laidOut(nodes, "frame holding a group that holds an application");
    expectInside(arranged, ["group-1", "frame-app-1"], "frame-1");
    expectInside(arranged, ["srv-in", "group-app-1", "group-app-2"], "group-1");
    expectInside(arranged, ["srv-in-app"], "srv-in");
  });

  it("gives applications without a parent an own block in rows, clear of every box and of the external column", () => {
    const nodes: Node[] = [
      reviewBoxNode("srv-1", "serverNode", 150, 150, 300, 200),
      reviewAppNode("loose-app-1", undefined, 0, 0),
      reviewAppNode("loose-app-2", undefined, 0, 0),
      reviewExternalNode("external-svc-1", "svc-1", "Stripe", 0, 0),
    ];

    const arranged = laidOut(nodes, "two applications without a parent");
    const byId = new Map(arranged.map((node) => [node.id, node]));
    const first = byId.get("loose-app-1")!;
    const second = byId.get("loose-app-2")!;
    expect(first.position.x, "the two applications without a parent form one block").toBe(second.position.x);
    expect(second.position.y, "the two applications without a parent stand in rows").toBeGreaterThan(first.position.y);

    const externalBox = reviewAbsoluteBox(byId.get("external-svc-1")!, byId);
    for (const id of ["loose-app-1", "loose-app-2"]) {
      expect(
        reviewIntersects(reviewAbsoluteBox(byId.get(id)!, byId), externalBox),
        `${id} is clear of the external column`,
      ).toBe(false);
    }
  });

  it("moves a restricted resource out from under a server box", () => {
    const nodes: Node[] = [
      reviewBoxNode("srv-1", "serverNode", 100, 100, 300, 200),
      restrictedResourceNode("restricted-1", 150, 150),
      reviewExternalNode("external-svc-1", "svc-1", "Stripe", 0, 0),
    ];

    const arranged = laidOut(nodes, "one restricted resource");
    expect(
      arranged.find((node) => node.id === "restricted-1")!.position,
      "the restricted resource no longer stands under the server",
    ).not.toEqual({ x: 150, y: 150 });
  });
});

describe("FE-224 review round B - an external service without a saved place takes the first free row", () => {
  const savedId = (index: number) => `44444444-4444-4444-8444-${String(index).padStart(12, "0")}`;

  const savedServer: SavedNode = {
    id: "srv-1", nodeType: "server", label: "srv-1-host", x: 100, y: 100, width: 300, height: 200,
    parentNodeId: null, referenceId: "srv-1",
  };

  function savedExternal(index: number, serviceId: string, name: string, x: number, y: number): SavedNode {
    return {
      id: savedId(index), nodeType: "external", label: name, x, y, width: null, height: null,
      parentNodeId: null, referenceId: serviceId,
    };
  }

  function liveWith(serviceIds: string[]) {
    return mapDependencyGraph({
      servers: [serverDto("srv-1", 1)],
      externalServices: serviceIds.map((id) => externalDto(id, id === "svc-1" ? "Stripe" : id === "svc-2" ? "SendGrid" : `Service ${id}`)),
      connections: [],
    } as never);
  }

  /** The place each external service stands at, keyed by its service id. */
  function externalPlaces(nodes: Node[]): Record<string, { x: number; y: number }> {
    return Object.fromEntries(
      nodes
        .filter((node) => node.type === "externalServiceNode")
        .map((node) => [(node.data as { service: { id: string } }).service.id, node.position]),
    ) as Record<string, { x: number; y: number }>;
  }

  it("puts an unplaced external service in the next free row below a saved one", () => {
    const restored = restoreTopologyState({
      version: 3,
      nodes: [savedServer, savedExternal(1, "svc-1", "Stripe", 520, 120)],
      edges: [],
    }, liveWith(["svc-1", "svc-2"]));

    const places = externalPlaces(restored.nodes);
    expect(Object.keys(places).sort(), "both external services are on the canvas").toEqual(["svc-1", "svc-2"]);
    expect(places["svc-1"], "the saved place is kept").toEqual({ x: 520, y: 120 });
    expect(places["svc-2"], "the unplaced service takes row 1, the first free row").toEqual({ x: 520, y: 230 });
    expect(
      reviewIntersects(
        { ...places["svc-1"], ...REVIEW_EXTERNAL_SIZE },
        { ...places["svc-2"], ...REVIEW_EXTERNAL_SIZE },
      ),
      "the two external services do not stand on each other",
    ).toBe(false);
  });

  it("gives two unplaced services the free rows between and after the saved ones", () => {
    const restored = restoreTopologyState({
      version: 3,
      nodes: [
        savedServer,
        savedExternal(1, "svc-1", "Stripe", 520, 120),
        savedExternal(2, "svc-2", "SendGrid", 520, 340),
      ],
      edges: [],
    }, liveWith(["svc-1", "svc-2", "svc-3", "svc-4"]));

    const places = externalPlaces(restored.nodes);
    expect(Object.keys(places).sort(), "all four external services are on the canvas")
      .toEqual(["svc-1", "svc-2", "svc-3", "svc-4"]);
    expect(places["svc-1"], "row 0 stays saved").toEqual({ x: 520, y: 120 });
    expect(places["svc-2"], "row 2 stays saved").toEqual({ x: 520, y: 340 });
    expect(places["svc-3"], "the first unplaced service takes the free row 1").toEqual({ x: 520, y: 230 });
    expect(places["svc-4"], "the second unplaced service takes the free row 3").toEqual({ x: 520, y: 450 });
  });

  it("keeps a saved place dragged half over row 1 and skips the row it touches", () => {
    const restored = restoreTopologyState({
      version: 3,
      nodes: [savedServer, savedExternal(1, "svc-1", "Stripe", 520, 215)],
      edges: [],
    }, liveWith(["svc-1", "svc-2", "svc-3"]));

    const places = externalPlaces(restored.nodes);
    expect(places["svc-1"], "the dragged place is kept as saved").toEqual({ x: 520, y: 215 });
    expect(places["svc-2"], "row 0 is the first free row").toEqual({ x: 520, y: 120 });
    expect(places["svc-3"], "row 1 is touched by the dragged box, so the service takes row 2")
      .toEqual({ x: 520, y: 340 });
    for (const serviceId of ["svc-2", "svc-3"]) {
      expect(
        reviewIntersects(
          { ...places["svc-1"], ...REVIEW_EXTERNAL_SIZE },
          { ...places[serviceId], ...REVIEW_EXTERNAL_SIZE },
        ),
        `${serviceId} does not land on the dragged one`,
      ).toBe(false);
    }
  });

  it("skips a row an application without a parent stands in", () => {
    const restored = restoreTopologyState({
      version: 3,
      nodes: [
        savedServer,
        savedExternal(1, "svc-1", "Stripe", 520, 120),
        {
          id: "mapping-srv-1-1", nodeType: "application", label: "srv-1 app 1", x: 520, y: 230,
          width: null, height: null, parentNodeId: null, referenceId: "mapping-srv-1-1",
        },
      ],
      edges: [],
    }, liveWith(["svc-1", "svc-2"]));

    const looseApp = restored.nodes.find((node) => node.id === "mapping-srv-1-1");
    expect(looseApp, "the application without a parent is on the canvas").toBeTruthy();
    expect(looseApp!.parentId, "the application has no parent").toBeUndefined();
    expect(looseApp!.position, "the application stands in row 1 of the column").toEqual({ x: 520, y: 230 });

    const places = externalPlaces(restored.nodes);
    expect(places["svc-1"], "row 0 stays saved").toEqual({ x: 520, y: 120 });
    expect(places["svc-2"], "row 1 is touched by the application, so the service takes row 2")
      .toEqual({ x: 520, y: 340 });
  });
});
