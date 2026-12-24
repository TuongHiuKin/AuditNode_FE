import { renderHook, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NodeChangeset, ReactFlowProvider, type Node } from "@xyflow/react";
import React from "react";
import apiClient from "@/shared/api/client";
import { toast } from "sonner";
import { useDependencyLogic } from "@/features/dependency-graph/hooks/useDependencyLogic";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";

/**
 * FE-224 on the dependency hook: the external service column, the saved place, Rearrange, the
 * refusal of a connection between two external services, and a reload that arrives while the
 * user is dragging.
 *
 * Names and signals this file pins for GREEN (also listed in the RED card's report):
 *
 * - `useDependencyLogic()` returns `handleRearrange()`: lays the canvas graph out again with
 *   `rearrangeGraph` from `graphContract.ts`, asks nothing (no `window.confirm`), stores nothing
 *   by itself (no API call), and fits the view afterwards. The new positions reach the API only
 *   through `handleSaveNetworkState()`.
 * - The hook still accepts `onConnectStart(event, params)` and `onConnectEnd(event, params)` -
 *   the names and signatures of React Flow's own props - and `FlowCanvas` passes them through to
 *   `<ReactFlow>` so the hook knows a connection drag is going on.
 * - A box drag is the React Flow signal `onNodesChange` with `{ type: "position", dragging }`: a
 *   drag starts with `dragging: true` and ends with `dragging: false`.
 * - A graph load that arrives while either drag is active is kept and applied when the drag ends;
 *   the canvas is not replaced mid-drag.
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
type SavedPayload = { version: number; nodes: SavedNode[]; edges: unknown[] };

type Logic = ReturnType<typeof useDependencyLogic> & {
  handleRearrange?: () => void;
  onConnectStart?: (...args: unknown[]) => void;
  onConnectEnd?: (...args: unknown[]) => void;
};
const logicOf = (value: ReturnType<typeof useDependencyLogic>) => value as Logic;

const TWO_EXTERNALS = "Two external services cannot be connected. Connect an application to an external service.";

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

const emptyCatalog = { data: { items: [], nextCursor: null, hasNextPage: false } };

type BackendOptions = {
  servers: unknown[];
  externalServices?: unknown[];
  connections?: unknown[];
  state: SavedState;
};

/** A fake API whose topology state is updated by every successful save, like the real one. */
function fakeBackend(options: BackendOptions) {
  const backend = {
    state: options.state,
    mapCalls: 0,
    stateReads: 0,
    putCalls: [] as SavedPayload[],
  };
  vi.mocked(apiClient.get).mockImplementation((url: string) => {
    if (url === "/api/v1/topology/map") {
      backend.mapCalls += 1;
      return Promise.resolve({
        data: {
          servers: options.servers,
          externalServices: options.externalServices ?? [],
          connections: options.connections ?? [],
        },
      });
    }
    if (url === "/api/v1/topology/state") {
      backend.stateReads += 1;
      return Promise.resolve({ data: { ...backend.state, nodes: [...backend.state.nodes], edges: [...backend.state.edges] } });
    }
    if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") {
      return Promise.resolve(emptyCatalog);
    }
    if (url === "/api/v1/external-services") return Promise.resolve({ data: options.externalServices ?? [] });
    return Promise.reject(new Error(`Unknown URL: ${url}`));
  });
  vi.mocked(apiClient.put).mockImplementation(((url: string, body: unknown) => {
    if (url !== "/api/v1/topology/state") return Promise.reject(new Error(`Unknown PUT ${url}`));
    const payload = body as SavedPayload;
    backend.putCalls.push(payload);
    backend.state = { version: payload.version + 1, nodes: payload.nodes, edges: payload.edges };
    return Promise.resolve({ data: {} });
  }) as never);
  return backend;
}

type Box = { x: number; y: number; width: number; height: number };
const APP_NODE_SIZE = { width: 240, height: 44 };
const EXTERNAL_NODE_SIZE = { width: 220, height: 64 };
const BOX_TYPES = new Set(["serverNode", "groupNode", "boundaryFrame"]);

function absoluteBox(node: Node, byId: Map<string, Node>): Box {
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
  if (node.type === "appNode") return { x, y, ...APP_NODE_SIZE };
  if (node.type === "externalServiceNode") return { x, y, ...EXTERNAL_NODE_SIZE };
  const data = node.data as { width?: unknown; height?: unknown } | undefined;
  const width = Number(node.measured?.width ?? node.width ?? node.style?.width ?? data?.width ?? 0);
  const height = Number(node.measured?.height ?? node.height ?? node.style?.height ?? data?.height ?? 0);
  return { x, y, width, height };
}

function intersects(left: Box, right: Box, epsilon = 0.5): boolean {
  return left.x < right.x + right.width - epsilon
    && left.x + left.width > right.x + epsilon
    && left.y < right.y + right.height - epsilon
    && left.y + left.height > right.y + epsilon;
}

/** What is still wrong with the canvas: a box covers another, or the external column is out of place. */
function graphProblems(nodes: Node[]): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const problems: string[] = [];
  const boxes = nodes.filter((node) => BOX_TYPES.has(node.type ?? ""));
  const externals = nodes.filter((node) => node.type === "externalServiceNode");
  const placed = new Map(boxes.map((box) => [box.id, absoluteBox(box, byId)]));

  boxes.forEach((box, index) => {
    for (const other of boxes.slice(index + 1)) {
      if (intersects(placed.get(box.id)!, placed.get(other.id)!)) {
        problems.push(`${box.id} overlaps ${other.id}`);
      }
    }
  });

  const farthestRight = Math.max(0, ...boxes.map((box) => placed.get(box.id)!.x + placed.get(box.id)!.width));
  externals.forEach((external, index) => {
    const box = absoluteBox(external, byId);
    for (const other of boxes) {
      if (intersects(box, placed.get(other.id)!)) problems.push(`external ${external.id} covers ${other.id}`);
    }
    if (box.x !== farthestRight + 120) {
      problems.push(`external ${external.id} stands at x ${box.x}, expected ${farthestRight + 120}`);
    }
    const expectedY = 120 + index * 110;
    if (box.y !== expectedY) problems.push(`external ${external.id} stands at y ${box.y}, expected ${expectedY}`);
  });

  return problems;
}

describe("useDependencyLogic external services", () => {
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

  it("puts a projected external service in the column beside the farthest server", async () => {
    fakeBackend({
      servers: [serverDto("srv-1", 1)],
      externalServices: [externalDto("svc-1", "Stripe")],
      state: { version: 1, nodes: [], edges: [] },
    });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.some((node) => node.id === "external-svc-1")).toBe(true));

    // srv-1 stands at x 100 and is 300 wide, so its right edge is 400 and the column is at 520.
    expect(result.current.nodes.find((node) => node.id === "external-svc-1")?.position).toEqual({ x: 520, y: 120 });
  });

  it("saves the place of an external service with the graph and brings it back on the next load", async () => {
    const backend = fakeBackend({
      servers: [serverDto("srv-1", 1)],
      externalServices: [externalDto("svc-1", "Stripe")],
      connections: [{
        id: "dep-1", sourceAppId: "app-srv-1-1", targetAppId: null, destinationPortMappingId: null,
        destinationServerId: null, externalServiceId: "svc-1", connectionType: "HTTPS", canEdit: true,
      }],
      state: { version: 1, nodes: [], edges: [] },
    });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));
    await waitFor(() => expect(result.current.nodes.some((node) => node.id === "external-svc-1")).toBe(true));

    // The user moves the external service to a place of its own and saves.
    act(() => {
      result.current.onNodesChange(new NodeChangeset([
        { type: "position", id: "external-svc-1", position: { x: 640, y: 380 }, dragging: false },
      ]));
    });
    expect(result.current.nodes.find((node) => node.id === "external-svc-1")?.position).toEqual({ x: 640, y: 380 });

    await act(async () => { await result.current.handleSaveNetworkState(); });

    expect(backend.putCalls, "the save reached the API").toHaveLength(1);
    const stored = backend.putCalls[0].nodes.filter((node) => node.nodeType === "external");
    expect(stored).toEqual([expect.objectContaining({
      nodeType: "external",
      referenceId: "svc-1",
      x: 640,
      y: 380,
    })]);

    // The next load reads the state the save wrote: the service stays where it was put.
    const beforeReload = result.current.nodes;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(result.current.nodes).not.toBe(beforeReload));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    const externals = result.current.nodes.filter((node) => node.type === "externalServiceNode");
    expect(externals).toHaveLength(1);
    expect(externals[0].position).toEqual({ x: 640, y: 380 });
  });

  it("places a saved-before external service without a position in the column and reports no unsaved addition", async () => {
    fakeBackend({
      servers: [serverDto("srv-1", 1)],
      externalServices: [externalDto("svc-1", "Stripe")],
      // A state written before this change: the server was moved to x 700, no external entry.
      state: {
        version: 3,
        nodes: [
          { id: "srv-1", nodeType: "server", label: "srv-1-host", x: 700, y: 100, width: 300, height: 200, parentNodeId: null, referenceId: "srv-1" },
          { id: "mapping-srv-1-1", nodeType: "application", label: "srv-1 app 1", x: 40, y: 60, width: null, height: null, parentNodeId: "srv-1", referenceId: "mapping-srv-1-1" },
        ],
        edges: [],
      },
    });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    const externals = result.current.nodes.filter((node) => node.type === "externalServiceNode");
    expect(externals).toHaveLength(1);
    expect(externals[0].position, "700 + 300 + 120, first row").toEqual({ x: 1120, y: 120 });

    vi.mocked(toast.error).mockClear();
    const beforeReload = result.current.nodes;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(result.current.nodes).not.toBe(beforeReload));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    expect(result.current.nodes.filter((node) => node.type === "externalServiceNode").map((node) => node.position))
      .toEqual([{ x: 1120, y: 120 }]);
    expect(vi.mocked(toast.error), "nothing was dropped and nothing is reported as unsaved").not.toHaveBeenCalled();
  });

  it("lays the boxes out again on Rearrange, asks nothing, stores nothing before Save, then saves the new places", async () => {
    const backend = fakeBackend({
      servers: [serverDto("srv-1", 3), serverDto("srv-2", 2)],
      externalServices: [externalDto("svc-1", "Stripe"), externalDto("svc-2", "SendGrid")],
      state: { version: 1, nodes: [], edges: [] },
    });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "externalServiceNode")).toHaveLength(2));

    // Dragging the boxes on top of each other is how the canvas got messy.
    act(() => {
      result.current.onNodesChange(new NodeChangeset([
        { type: "position", id: "srv-2", position: { x: 100, y: 100 }, dragging: false },
        { type: "position", id: "external-svc-1", position: { x: 120, y: 120 }, dragging: false },
        { type: "position", id: "external-svc-2", position: { x: 120, y: 130 }, dragging: false },
      ]));
    });
    expect(graphProblems(result.current.nodes).length, "precondition: the canvas is messy").toBeGreaterThan(0);

    expect(typeof logicOf(result.current).handleRearrange, "FE-224 returns handleRearrange from useDependencyLogic").toBe("function");
    const confirmSpy = vi.spyOn(window, "confirm").mockImplementation(() => true);
    try {
      await act(async () => { logicOf(result.current).handleRearrange!(); });
      expect(confirmSpy, "Rearrange asks nothing").not.toHaveBeenCalled();
    } finally {
      confirmSpy.mockRestore();
    }

    expect(graphProblems(result.current.nodes), "the rearranged graph has no box covering another").toEqual([]);
    await waitFor(() => expect(flowMocks.fitView, "the view is fitted after the layout").toHaveBeenCalled());
    expect(backend.putCalls, "nothing is stored before Save").toHaveLength(0);

    const arranged = result.current.nodes;
    const positionOf = (id: string) => arranged.find((node) => node.id === id)!.position;
    await act(async () => { await result.current.handleSaveNetworkState(); });

    expect(backend.putCalls).toHaveLength(1);
    const saved = backend.putCalls[0].nodes;
    expect(saved.find((node) => node.referenceId === "svc-1")).toEqual(expect.objectContaining({
      nodeType: "external", x: positionOf("external-svc-1").x, y: positionOf("external-svc-1").y,
    }));
    expect(saved.find((node) => node.referenceId === "srv-2")).toEqual(expect.objectContaining({
      x: positionOf("srv-2").x, y: positionOf("srv-2").y,
    }));
  });

  it("refuses a connection between two external services with the reason and draws no line", async () => {
    fakeBackend({
      servers: [serverDto("srv-1", 1)],
      externalServices: [externalDto("svc-1", "Stripe"), externalDto("svc-2", "SendGrid")],
      state: { version: 1, nodes: [], edges: [] },
    });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "externalServiceNode")).toHaveLength(2));
    const edgesBefore = result.current.edges.map((edge) => edge.id);

    act(() => {
      result.current.onConnect({ source: "external-svc-1", target: "external-svc-2", sourceHandle: null, targetHandle: null });
    });
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(TWO_EXTERNALS);
    expect(result.current.edges.map((edge) => edge.id), "a refused connection leaves no line").toEqual(edgesBefore);

    vi.mocked(toast.error).mockClear();
    act(() => {
      result.current.onConnect({
        source: "external-svc-1", target: "mapping-srv-1-1", sourceHandle: null, targetHandle: null,
      });
    });
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith("An external service cannot call into your infrastructure.");
    expect(result.current.edges.map((edge) => edge.id)).toEqual(edgesBefore);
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

  /** A backend whose second graph read waits for the test to answer it. */
  function pendingReloadBackend() {
    let mapCalls = 0;
    let resolveSecondMap!: (value: { data: unknown }) => void;
    const secondMap = new Promise<{ data: unknown }>((resolve) => { resolveSecondMap = resolve; });
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") {
        mapCalls += 1;
        if (mapCalls === 1) return Promise.resolve({ data: { servers: [serverDto("srv-1", 2)], connections: [] } });
        return secondMap;
      }
      if (url === "/api/v1/topology/state") {
        return Promise.resolve({ data: { version: mapCalls >= 2 ? 2 : 1, nodes: [], edges: [] } });
      }
      if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") {
        return Promise.resolve(emptyCatalog);
      }
      if (url === "/api/v1/external-services") return Promise.resolve({ data: [] });
      return Promise.reject(new Error(`Unknown URL: ${url}`));
    });
    return {
      mapCalls: () => mapCalls,
      answerSecondMap: async () => {
        await act(async () => {
          resolveSecondMap({ data: { servers: [serverDto("srv-1", 3)], connections: [] } });
          await secondMap;
        });
      },
    };
  }

  it("does not apply a reload that arrives during a box drag until the drag has ended", async () => {
    const backend = pendingReloadBackend();
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    // The user grabs an application node: React Flow reports the drag through onNodesChange.
    act(() => {
      result.current.onNodesChange(new NodeChangeset([
        { type: "position", id: "mapping-srv-1-1", position: { x: 10, y: 10 }, dragging: true },
      ]));
    });

    // The invalidate cannot be awaited: it resolves only when the pending reload answers.
    act(() => { void queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(backend.mapCalls()).toBe(2));
    await backend.answerSecondMap();
    await settleGraphQuery();
    await act(async () => { await Promise.resolve(); });

    expect(
      result.current.nodes.some((node) => node.id === "mapping-srv-1-3"),
      "the loaded graph waits while the box drag is going on",
    ).toBe(false);
    expect(result.current.nodes.find((node) => node.id === "mapping-srv-1-1")?.position).toEqual({ x: 10, y: 10 });

    // The user lets go of the box.
    act(() => {
      result.current.onNodesChange(new NodeChangeset([
        { type: "position", id: "mapping-srv-1-1", position: { x: 10, y: 10 }, dragging: false },
      ]));
    });

    await waitFor(() => expect(
      result.current.nodes.some((node) => node.id === "mapping-srv-1-3"),
      "the loaded graph is applied once the drag has ended",
    ).toBe(true));
  });

  it("does not apply a reload that arrives during a connection drag until the drag has ended", async () => {
    const backend = pendingReloadBackend();
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    const api = logicOf(result.current);
    expect(typeof api.onConnectStart, "FE-224 returns onConnectStart from useDependencyLogic").toBe("function");
    expect(typeof api.onConnectEnd, "FE-224 returns onConnectEnd from useDependencyLogic").toBe("function");

    act(() => {
      api.onConnectStart!(new MouseEvent("mousedown"), { nodeId: "mapping-srv-1-1", handleId: null, handleType: "source" });
    });

    // The invalidate cannot be awaited: it resolves only when the pending reload answers.
    act(() => { void queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(backend.mapCalls()).toBe(2));
    await backend.answerSecondMap();
    await settleGraphQuery();
    await act(async () => { await Promise.resolve(); });

    expect(
      result.current.nodes.some((node) => node.id === "mapping-srv-1-3"),
      "the loaded graph waits while the connection drag is going on",
    ).toBe(false);

    act(() => {
      logicOf(result.current).onConnectEnd!(new MouseEvent("mouseup"), {});
    });

    await waitFor(() => expect(
      result.current.nodes.some((node) => node.id === "mapping-srv-1-3"),
      "the loaded graph is applied once the connection drag has ended",
    ).toBe(true));
  });
});
