import { renderHook, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EdgeChangeset, NodeChangeset, ReactFlowProvider, type Edge, type Node } from "@xyflow/react";
import React from "react";
import apiClient from "@/shared/api/client";
import { toast } from "sonner";
import { mergeUnsavedAdditions } from "@/features/dependency-graph/graphContract";
import { useDependencyLogic } from "@/features/dependency-graph/hooks/useDependencyLogic";
import { CatalogAccessProvider, useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
import { emptyCatalogFilters } from "@/shared/catalog/types";

/**
 * The behaviour the dependency graph brief asks for beyond the visit and the conflict:
 * a failed save reports the API's reason, a save after a success uses the version the server
 * holds, a drop into a box or a frame links the app to the innermost box, and every reload
 * (Auto-Map, refresh, scope change) keeps or clears the user's additions as the brief says.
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

const savedTopologyNodes = [
  { id: "srv-1", nodeType: "server", label: "server-01", x: 100, y: 100, width: 300, height: 200, parentNodeId: null, referenceId: "srv-1" },
  { id: "mapping-1", nodeType: "application", label: "App One", x: 40, y: 60, width: null, height: null, parentNodeId: "srv-1", referenceId: "mapping-1" },
  { id: "mapping-2", nodeType: "application", label: "App Two", x: 40, y: 120, width: null, height: null, parentNodeId: "srv-1", referenceId: "mapping-2" },
];

const loadedServers = [
  {
    id: "srv-1",
    serverId: "srv-1",
    hostname: "server-01",
    ipAddress: "10.0.0.1",
    labels: [],
    canEdit: true,
    applications: [
      { id: "mapping-1", appId: "app-1", serverId: "srv-1", portMappingId: "mapping-1", name: "App One", port: 8080, protocol: "HTTP", riskLevel: "Low", canEdit: true },
      { id: "mapping-2", appId: "app-2", serverId: "srv-1", portMappingId: "mapping-2", name: "App Two", port: 8081, protocol: "HTTP", riskLevel: "Low", canEdit: true },
    ],
  },
];

const secondServer = {
  id: "srv-2",
  serverId: "srv-2",
  hostname: "server-02",
  ipAddress: "10.0.0.2",
  labels: [],
  canEdit: true,
  applications: [],
};

/** The palette application "Billing API" lives on srv-1 and is not part of the saved graph. */
const paletteApps = [
  {
    id: "app-9",
    appName: "Billing API",
    ownerTeam: "Platform",
    risk: "LOW",
    icon: "",
    techStack: "",
    labels: [],
    servers: [
      { id: "srv-1", portMappingId: "mapping-9", hostname: "server-01", ipAddress: "10.0.0.1", portNumber: 9000, protocol: "TCP" },
    ],
  },
];

const emptyCatalog = { data: { items: [], nextCursor: null, hasNextPage: false } };

/** The saved state of the fixture also on the fixture's own edge. */
const savedTopologyEdges = [
  {
    id: "edge-1",
    sourceNodeId: "mapping-1",
    targetNodeId: "mapping-2",
    sourceHandle: "",
    targetHandle: "",
    edgeType: "floatingSmooth",
    label: "TCP",
    referenceId: null,
  },
];

/** A third-party service the palette offers and the map never returns: nothing stores it. */
const thirdPartyServices = [
  {
    id: "stripe-1",
    name: "Stripe",
    kind: "SaaS",
    endpoint: "https://api.stripe.com",
    provider: "Stripe",
    protocol: "HTTPS",
    port: 443,
    environment: "Production",
    notes: null,
    ownerUserId: "11111111-1111-4111-8111-111111111111",
    dependentApplicationCount: 0,
  },
];

type GraphMockOptions = {
  versions?: number[];
  servers?: unknown[];
  topologyNodes?: unknown[];
  topologyEdges?: unknown[];
  applications?: unknown[];
  externalServices?: unknown[];
};

function mockGraphApi(options: GraphMockOptions = {}) {
  const versions = options.versions ?? [1];
  const servers = options.servers ?? loadedServers;
  const topologyNodes = options.topologyNodes ?? savedTopologyNodes;
  const topologyEdges = options.topologyEdges ?? [];
  const applications = options.applications ?? [];
  const externalServices = options.externalServices ?? [];
  const calls = { map: 0, state: 0 };
  let stateReads = 0;
  vi.mocked(apiClient.get).mockImplementation((url: string) => {
    if (url === "/api/v1/topology/map") {
      calls.map += 1;
      return Promise.resolve({ data: { servers, connections: [] } });
    }
    if (url === "/api/v1/topology/state") {
      calls.state += 1;
      const version = versions[Math.min(stateReads, versions.length - 1)];
      stateReads += 1;
      return Promise.resolve({ data: { version, nodes: topologyNodes, edges: topologyEdges } });
    }
    if (url === "/api/v1/applications") {
      return Promise.resolve({ data: { items: applications, nextCursor: null, hasNextPage: false } });
    }
    if (url === "/api/v1/servers" || url === "/api/v1/datacenters") return Promise.resolve(emptyCatalog);
    if (url === "/api/v1/external-services") return Promise.resolve({ data: externalServices });
    return Promise.reject(new Error(`Unknown URL: ${url}`));
  });
  return calls;
}

const boxNode = (id: string, label: string): Node => ({
  id,
  type: "groupNode",
  position: { x: 620, y: 420 },
  style: { width: 320, height: 240 },
  data: { label },
});

function dropEvent(appId: string, x: number, y: number) {
  return {
    preventDefault: vi.fn(),
    clientX: x,
    clientY: y,
    dataTransfer: { getData: (type: string) => (type === "application/reactflow" ? appId : "") },
  } as unknown as React.DragEvent;
}

function externalDropEvent(serviceId: string, x: number, y: number) {
  return {
    preventDefault: vi.fn(),
    clientX: x,
    clientY: y,
    dataTransfer: { getData: (type: string) => (type === "external-service/reactflow" ? serviceId : "") },
  } as unknown as React.DragEvent;
}

/** Lets the palette refetch timer of `onDrop` run inside act. */
async function flushDropTimer() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
}

describe("mergeUnsavedAdditions edge cases", () => {
  const server: Node = { id: "srv-1", type: "serverNode", position: { x: 100, y: 100 }, style: { width: 300, height: 200 }, data: { server: { serverId: "srv-1", hostname: "server-01" } } };
  const firstApp: Node = { id: "mapping-1", type: "appNode", position: { x: 40, y: 60 }, parentId: "srv-1", data: { app: { id: "mapping-1", portMappingId: "mapping-1", appName: "App One" } } };
  const secondApp: Node = { id: "mapping-2", type: "appNode", position: { x: 40, y: 120 }, parentId: "srv-1", data: { app: { id: "mapping-2", portMappingId: "mapping-2", appName: "App Two" } } };
  const baseline = { nodes: [server, firstApp, secondApp], edges: [] as Edge[] };

  it("does not draw an app twice when the loaded graph also carries it", () => {
    const dropped: Node = { id: "mapping-3", type: "appNode", position: { x: 20, y: 20 }, parentId: "srv-1", data: { app: { id: "mapping-3", portMappingId: "mapping-3", appName: "Dropped app" } } };
    const loaded = { nodes: [...baseline.nodes, dropped], edges: [] as Edge[] };
    const canvas = { nodes: [...baseline.nodes, dropped], edges: [] as Edge[] };

    const result = mergeUnsavedAdditions({ loaded, baseline, canvas });

    expect(result.nodes.filter((node) => node.id === "mapping-3")).toHaveLength(1);
    expect(result.dropped).toEqual([]);
  });

  it("brings back nodes the canvas deleted since the last load", () => {
    const canvas = { nodes: [server], edges: [] as Edge[] };

    const result = mergeUnsavedAdditions({ loaded: baseline, baseline, canvas });

    expect(result.nodes.map((node) => node.id)).toEqual(["srv-1", "mapping-1", "mapping-2"]);
    expect(result.dropped).toEqual([]);
  });

  const savedEdge: Edge = { id: "edge-1", source: "mapping-1", target: "mapping-2", data: { dependencyId: "dep-1" } };
  const graphWithEdge = { nodes: [server, firstApp, secondApp], edges: [savedEdge] };

  it("keeps the moved node and the deletions when the version is unchanged", () => {
    const movedApp: Node = { ...firstApp, position: { x: 220, y: 300 } };
    const canvas = { nodes: [server, movedApp], edges: [] as Edge[] };

    const result = mergeUnsavedAdditions({ loaded: graphWithEdge, baseline: graphWithEdge, canvas, sameVersion: true });

    expect(result.nodes.map((node) => node.id), "the deleted app stays deleted").toEqual(["srv-1", "mapping-1"]);
    expect(result.nodes.find((node) => node.id === "mapping-1")?.position, "the moved app keeps its place").toEqual({ x: 220, y: 300 });
    expect(result.edges.map((edge) => edge.id), "the deleted edge stays deleted").toEqual([]);
    expect(result.dropped).toEqual([]);
  });

  it("keeps the loaded node data while the place comes from the canvas when the version is unchanged", () => {
    const renamedApp: Node = {
      ...firstApp,
      data: { app: { id: "mapping-1", portMappingId: "mapping-1", appName: "App One (renamed)", risk: "HIGH" } },
    };
    const loaded = { nodes: [server, renamedApp, secondApp], edges: [savedEdge] };
    const movedApp: Node = { ...firstApp, position: { x: 220, y: 300 } };
    const canvas = { nodes: [server, movedApp, secondApp], edges: [savedEdge] };

    const result = mergeUnsavedAdditions({ loaded, baseline: graphWithEdge, canvas, sameVersion: true });

    const kept = result.nodes.find((node) => node.id === "mapping-1");
    expect(kept?.position).toEqual({ x: 220, y: 300 });
    expect((kept?.data as { app: { appName: string } }).app.appName).toBe("App One (renamed)");
  });

  it("takes the loaded place and brings the deleted node and edge back when the version is newer", () => {
    const movedApp: Node = { ...firstApp, position: { x: 220, y: 300 } };
    const canvas = { nodes: [server, movedApp], edges: [] as Edge[] };

    const result = mergeUnsavedAdditions({ loaded: graphWithEdge, baseline: graphWithEdge, canvas });

    expect(result.nodes.map((node) => node.id)).toEqual(["srv-1", "mapping-1", "mapping-2"]);
    expect(result.nodes.find((node) => node.id === "mapping-1")?.position).toEqual({ x: 40, y: 60 });
    expect(result.edges.map((edge) => edge.id)).toEqual(["edge-1"]);
  });
});

describe("dependency graph save and reload flows", () => {
  let queryClient: QueryClient;
  let setCatalogOwner: (ownerUserId: string) => void = () => undefined;

  function CaptureCatalogControls() {
    const { setFilters } = useCatalogAccess();
    setCatalogOwner = (ownerUserId) => setFilters({ ownerUserId });
    return null;
  }

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <CatalogAccessProvider>
        <CaptureCatalogControls />
        <ReactFlowProvider>{children}</ReactFlowProvider>
      </CatalogAccessProvider>
    </QueryClientProvider>
  );

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  it("saves with the version the server holds after a success and keeps the canvas with the API title when a save fails", async () => {
    mockGraphApi({ versions: [2] });
    vi.mocked(apiClient.put).mockResolvedValue({ data: {} });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    const savedBox = boxNode("box-saved", "Saved cluster");
    act(() => { result.current.setNodes((current) => [...current, savedBox]); });
    await act(async () => { await result.current.handleSaveNetworkState(); });

    let statePuts = vi.mocked(apiClient.put).mock.calls.filter(([url]) => url === "/api/v1/topology/state");
    expect(statePuts).toHaveLength(1);
    expect((statePuts[0][1] as { version: number }).version).toBe(2);
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith("Network state saved successfully!");

    await act(async () => { await result.current.handleSaveNetworkState(); });
    statePuts = vi.mocked(apiClient.put).mock.calls.filter(([url]) => url === "/api/v1/topology/state");
    expect(statePuts).toHaveLength(2);
    expect((statePuts[1][1] as { version: number }).version, "the next save uses the version the server holds").toBe(3);

    // A failed save shows the reason the API gives and leaves the canvas as it is.
    vi.mocked(toast.error).mockClear();
    vi.mocked(apiClient.put).mockRejectedValue({ response: { status: 500, data: { title: "The graph could not be stored." } } });
    const unsavedBox = boxNode("box-unsaved", "Unsaved cluster");
    act(() => { result.current.setNodes((current) => [...current, unsavedBox]); });
    await act(async () => { await result.current.handleSaveNetworkState(); });

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith("The graph could not be stored.");
    expect(result.current.nodes.some((node) => node.id === "box-saved")).toBe(true);
    expect(result.current.nodes.some((node) => node.id === "box-unsaved")).toBe(true);

    // The saved graph is the base of the next reload: the reload the mock serves is the graph
    // from before the save, so the saved box is not treated as an unsaved addition, while the
    // box added after the save is kept.
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(result.current.nodes.some((node) => node.id === "box-saved")).toBe(false));
    expect(result.current.nodes.some((node) => node.id === "box-unsaved"), "the addition made after the save is kept").toBe(true);
  });

  it("links an app dropped on a group box inside a boundary frame to the innermost box with a relative position", async () => {
    mockGraphApi({ applications: paletteApps });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.availableApps).toHaveLength(1));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    const frame: Node = { id: "frame-1", type: "boundaryFrame", position: { x: 500, y: 100 }, style: { width: 420, height: 320 }, data: { name: "Zone" } };
    const innerBox: Node = { id: "box-1", type: "groupNode", position: { x: 60, y: 50 }, parentId: "frame-1", style: { width: 300, height: 200 }, data: { label: "Cluster" } };
    act(() => { result.current.setNodes((current) => [...current, frame, innerBox]); });

    // The inner box sits at (560, 150) in flow coordinates; dropping at (700, 230) lands inside both.
    act(() => { result.current.onDrop(dropEvent("mapping-9", 700, 230)); });
    await flushDropTimer();

    const dropped = result.current.nodes.find((node) => node.id === "mapping-9");
    expect(dropped, "the dropped app is on the canvas").toBeDefined();
    expect(dropped?.parentId, "the innermost box is the parent").toBe("box-1");
    expect(dropped?.extent).toBe("parent");
    expect(dropped?.position).toEqual({ x: 20, y: 58 });
  });

  it("places nothing and says so when an app is dropped on the server box of another server", async () => {
    mockGraphApi({
      servers: [...loadedServers, secondServer],
      topologyNodes: [
        ...savedTopologyNodes,
        { id: "srv-2", nodeType: "server", label: "server-02", x: 700, y: 100, width: 300, height: 200, parentNodeId: null, referenceId: "srv-2" },
      ],
      applications: paletteApps,
    });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.availableApps).toHaveLength(1));
    await waitFor(() => expect(result.current.nodes.some((node) => node.id === "srv-2")).toBe(true));

    const before = result.current.nodes.length;
    // The palette app lives on srv-1; (800, 180) is inside the srv-2 box.
    act(() => { result.current.onDrop(dropEvent("mapping-9", 800, 180)); });
    await flushDropTimer();

    expect(result.current.nodes.some((node) => node.id === "mapping-9")).toBe(false);
    expect(result.current.nodes.length).toBe(before);
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(expect.stringMatching(/another server/i));
  });

  it("says the app is already on the canvas and brings its node into view", async () => {
    mockGraphApi({ applications: paletteApps });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.availableApps).toHaveLength(1));
    await waitFor(() => expect(result.current.nodes.some((node) => node.id === "mapping-9")).toBe(false));
    // Put the palette app on the canvas, then drop it again.
    act(() => { result.current.onDrop(dropEvent("mapping-9", 20, 20)); });
    await flushDropTimer();
    expect(result.current.nodes.filter((node) => node.id === "mapping-9")).toHaveLength(1);

    vi.mocked(toast.error).mockClear();
    flowMocks.fitView.mockClear();
    act(() => { result.current.onDrop(dropEvent("mapping-9", 40, 40)); });
    await flushDropTimer();

    expect(result.current.nodes.filter((node) => node.id === "mapping-9")).toHaveLength(1);
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(expect.stringMatching(/already on the canvas/i));
    expect(flowMocks.fitView).toHaveBeenCalledWith(expect.objectContaining({ nodes: [{ id: "mapping-9" }] }));
  });

  it("keeps unsaved additions when Auto-Map from DB reloads the graph", async () => {
    const calls = mockGraphApi({ versions: [1, 2] });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    const unsavedBox = boxNode("box-new", "New cluster");
    act(() => { result.current.setNodes((current) => [...current, unsavedBox]); });

    await act(async () => { await result.current.handleAutoMap("production"); });
    await waitFor(() => expect(calls.map).toBe(2));
    await act(async () => { await Promise.resolve(); });

    expect(result.current.nodes.some((node) => node.id === "box-new"), "the drawn box survives the Auto-Map reload").toBe(true);
    expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2);
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));
  });

  it("keeps unsaved additions when a cached graph refetches", async () => {
    const calls = mockGraphApi();
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    const unsavedBox = boxNode("box-new", "New cluster");
    act(() => { result.current.setNodes((current) => [...current, unsavedBox]); });

    await act(async () => { await queryClient.invalidateQueries({ queryKey: ["catalog-graph"] }); });
    await waitFor(() => expect(calls.map).toBe(2));
    await act(async () => { await Promise.resolve(); });

    expect(result.current.nodes.some((node) => node.id === "box-new"), "the drawn box survives the refetch").toBe(true);
    expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2);
  });

  it("clears unsaved additions when the catalog scope changes", async () => {
    mockGraphApi();
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    const unsavedBox = boxNode("box-new", "New cluster");
    act(() => { result.current.setNodes((current) => [...current, unsavedBox]); });
    expect(result.current.nodes.some((node) => node.id === "box-new")).toBe(true);

    act(() => { setCatalogOwner("22222222-2222-4222-8222-222222222222"); });
    await waitFor(() => expect(result.current.nodes.some((node) => node.id === "box-new")).toBe(false));
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2));
    expect(result.current.nodes.some((node) => node.id === "box-new"), "the other scope's additions are gone").toBe(false);
  });

  it("keeps a moved node and the deleted node and edge when a reload carries the same version", async () => {
    mockGraphApi({ topologyEdges: savedTopologyEdges });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));
    expect(result.current.edges.map((edge) => edge.id)).toEqual(["edge-1"]);

    act(() => {
      result.current.onNodesChange(new NodeChangeset([
        { type: "position", id: "mapping-1", position: { x: 220, y: 300 }, dragging: false },
        { type: "remove", id: "mapping-2" },
      ]));
    });
    act(() => { result.current.onEdgesChange(new EdgeChangeset([{ type: "remove", id: "edge-1" }])); });
    expect(result.current.nodes.some((node) => node.id === "mapping-2")).toBe(false);

    const beforeReload = result.current.nodes;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(result.current.nodes).not.toBe(beforeReload));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    expect(result.current.nodes.find((node) => node.id === "mapping-1")?.position, "the moved node keeps its place").toEqual({ x: 220, y: 300 });
    expect(result.current.nodes.some((node) => node.id === "mapping-2"), "the deleted node stays deleted").toBe(false);
    expect(result.current.edges.some((edge) => edge.id === "edge-1"), "the deleted edge stays deleted").toBe(false);
  });

  it("takes the loaded graph again when a reload carries a newer version", async () => {
    mockGraphApi({ versions: [1, 2], topologyEdges: savedTopologyEdges });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    act(() => {
      result.current.onNodesChange(new NodeChangeset([
        { type: "position", id: "mapping-1", position: { x: 220, y: 300 }, dragging: false },
        { type: "remove", id: "mapping-2" },
      ]));
    });
    act(() => { result.current.onEdgesChange(new EdgeChangeset([{ type: "remove", id: "edge-1" }])); });

    const beforeReload = result.current.nodes;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(result.current.nodes).not.toBe(beforeReload));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    expect(result.current.nodes.find((node) => node.id === "mapping-1")?.position, "the newer version wins the layout").toEqual({ x: 40, y: 60 });
    expect(result.current.nodes.some((node) => node.id === "mapping-2"), "the deleted node comes back").toBe(true);
    expect(result.current.edges.some((edge) => edge.id === "edge-1"), "the deleted edge comes back").toBe(true);
  });

  it("keeps the pending scoped move when a shared view reload carries the same version", async () => {
    mockGraphApi();
    const sharedWrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <CatalogAccessProvider
          principalId="shared-viewer"
          initialView="shared"
          initialFilters={{ ...emptyCatalogFilters, ownerUserId: "11111111-1111-4111-8111-111111111111" }}
        >
          <ReactFlowProvider>{children}</ReactFlowProvider>
        </CatalogAccessProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(() => useDependencyLogic(), { wrapper: sharedWrapper });
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));
    expect(result.current.nodes.find((node) => node.id === "mapping-1")?.data?.canEdit, "the viewer edits this deployment").toBe(true);

    act(() => result.current.onNodesChange(new NodeChangeset([
      { type: "position", id: "mapping-1", position: { x: 40, y: 50 }, dragging: false },
    ])));
    const beforeReload = result.current.nodes;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(result.current.nodes).not.toBe(beforeReload));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    expect(result.current.nodes.find((node) => node.id === "mapping-1")?.position).toEqual({ x: 40, y: 50 });
    await act(async () => { await result.current.handleSaveNetworkState(); });

    expect(apiClient.post).toHaveBeenCalledWith(
      "/api/v1/topology/commands",
      {
        version: 1,
        operations: [expect.objectContaining({ type: "moveNode", nodeId: "mapping-1", x: 40, y: 50 })],
      },
      expect.objectContaining({ catalogView: "shared" }),
    );
  });

  it("keeps an external service with no connection after a save and a reload", async () => {
    const calls = mockGraphApi({ versions: [1, 2], externalServices: thirdPartyServices });
    vi.mocked(apiClient.put).mockResolvedValue({ data: {} });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.availableExternalServices).toHaveLength(1));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    act(() => { result.current.onDrop(externalDropEvent("stripe-1", 500, 300)); });
    await waitFor(() => expect(result.current.nodes.some((node) => node.id === "external-stripe-1")).toBe(true));

    await act(async () => { await result.current.handleSaveNetworkState(); });
    expect(vi.mocked(apiClient.put).mock.calls.some(([url]) => url === "/api/v1/topology/state")).toBe(true);

    const beforeReload = result.current.nodes;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] }); });
    await waitFor(() => expect(result.current.nodes).not.toBe(beforeReload));
    await waitFor(() => expect(calls.map).toBe(2));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    expect(result.current.nodes.some((node) => node.id === "external-stripe-1"), "the dropped external service survives the reload").toBe(true);
  });
});
