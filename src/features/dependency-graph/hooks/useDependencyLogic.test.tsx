import { renderHook, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useDependencyLogic } from "@/features/dependency-graph/hooks/useDependencyLogic";
import apiClient from "@/shared/api/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReactFlowProvider, type Node } from "@xyflow/react";
import React from "react";
import { toTopologyState } from "@/features/dependency-graph/graphContract";
import { CatalogAccessProvider, useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
import { invalidateSharedCatalog } from "@/shared/catalog/catalogCache";
import { toast } from "sonner";

// Mock apiClient
vi.mock("@/shared/api/client", () => ({
  default: {
    get: vi.fn(),
    put: vi.fn(),
  },
}));

// The conflict message and the save result are reported through toasts, so they are observable here.
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

// Mock useReactFlow
vi.mock("@xyflow/react", async () => {
  const actual = await vi.importActual("@xyflow/react");
  return {
    ...actual,
    useReactFlow: () => ({
      fitView: vi.fn(),
      screenToFlowPosition: vi.fn(({ x, y }) => ({ x, y })),
      getEdges: vi.fn(() => [
        { id: "e-1", source: "mapping-123", target: "mapping-789" }
      ]),
      getNode: vi.fn(),
      getNodes: vi.fn(() => [
        { id: "mapping-123", type: "appNode", position: { x: 0, y: 0 }, data: { app: { id: "mapping-123", appId: "app-123", serverId: "server-1", portMappingId: "mapping-123" } } },
        { id: "mapping-789", type: "appNode", position: { x: 0, y: 0 }, data: { app: { id: "mapping-789", appId: "app-789", serverId: "server-2", portMappingId: "mapping-789" } } },
      ]),
    }),
  };
});

const createTestQueryClient = () => new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
    },
  },
});

// FE-202: the same overlap facts the graph contract pins, measured on the nodes the hook draws
// after auto-map in the grid layout, in the label layout and in the frames of the label layout.
const APP_NODE_SIZE = { width: 240, height: 44 };

type Box = { x: number; y: number; width: number; height: number };

function nodeBoxSize(node: Node): { width: number; height: number } {
  if (node.type === "appNode") return APP_NODE_SIZE;
  return { width: Number(node.style?.width ?? 0), height: Number(node.style?.height ?? 0) };
}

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
  const size = nodeBoxSize(node);
  return { x, y, width: size.width, height: size.height };
}

function boxesIntersect(left: Box, right: Box): boolean {
  return left.x < right.x + right.width
    && left.x + left.width > right.x
    && left.y < right.y + right.height
    && left.y + left.height > right.y;
}

function boxInside(inner: Box, outer: Box): boolean {
  return inner.x >= outer.x
    && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height;
}

function describeBox(box: Box): string {
  return `x=${box.x} y=${box.y} w=${box.width} h=${box.height}`;
}

function expectedServerHeight(applicationCount: number): number {
  return Math.max(200, 80 + applicationCount * 60);
}

function layoutProblems(nodes: Node[]): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const problems: string[] = [];
  const servers = nodes.filter((node) => node.type === "serverNode");
  const applications = nodes.filter((node) => node.type === "appNode");
  const frames = nodes.filter((node) => node.type === "boundaryFrame");

  for (const server of servers) {
    const box = absoluteBox(server, byId);
    const own = applications.filter((application) => application.parentId === server.id);
    const styleHeight = Number(server.style?.height ?? 0);
    const dataHeight = (server.data as { height?: unknown }).height;
    if (styleHeight !== dataHeight) {
      problems.push(`server ${server.id} draws height ${styleHeight} but data.height is ${String(dataHeight)}`);
    }
    if (styleHeight !== expectedServerHeight(own.length)) {
      problems.push(`server ${server.id} with ${own.length} applications is ${styleHeight} tall, expected ${expectedServerHeight(own.length)}`);
    }
    own.forEach((application, index) => {
      const current = absoluteBox(application, byId);
      if (!boxInside(current, box)) {
        problems.push(`${application.id} [${describeBox(current)}] is outside server ${server.id} [${describeBox(box)}]`);
      }
      for (const other of own.slice(index + 1)) {
        const otherBox = absoluteBox(other, byId);
        if (boxesIntersect(current, otherBox)) {
          problems.push(`${application.id} [${describeBox(current)}] overlaps ${other.id} [${describeBox(otherBox)}]`);
        }
      }
    });
  }

  servers.forEach((server, index) => {
    const box = absoluteBox(server, byId);
    for (const other of servers.slice(index + 1)) {
      const otherBox = absoluteBox(other, byId);
      if (boxesIntersect(box, otherBox)) {
        problems.push(`server ${server.id} [${describeBox(box)}] overlaps server ${other.id} [${describeBox(otherBox)}]`);
      }
    }
  });

  for (const frame of frames) {
    const box = absoluteBox(frame, byId);
    for (const server of servers.filter((candidate) => candidate.parentId === frame.id)) {
      const serverBox = absoluteBox(server, byId);
      if (!boxInside(serverBox, box)) {
        problems.push(`server ${server.id} [${describeBox(serverBox)}] is outside frame ${frame.id} [${describeBox(box)}]`);
      }
    }
  }
  frames.forEach((frame, index) => {
    const box = absoluteBox(frame, byId);
    for (const other of frames.slice(index + 1)) {
      const otherBox = absoluteBox(other, byId);
      if (boxesIntersect(box, otherBox)) {
        problems.push(`frame ${frame.id} [${describeBox(box)}] overlaps frame ${other.id} [${describeBox(otherBox)}]`);
      }
    }
  });

  return problems;
}

function layoutApplications(serverId: string, applicationCount: number) {
  return Array.from({ length: applicationCount }, (_, index) => ({
    id: `mapping-${serverId}-${index + 1}`,
    appId: `app-${serverId}-${index + 1}`,
    serverId,
    portMappingId: `mapping-${serverId}-${index + 1}`,
    name: `${serverId} app ${index + 1}`,
    port: 8000 + index,
    protocol: "TCP",
    riskLevel: "Low",
    canEdit: true,
  }));
}

function layoutServer(
  serverId: string,
  applicationCount: number,
  labels: Array<{ key: string; value: string }> = [],
) {
  return {
    id: serverId,
    serverId,
    hostname: `${serverId}-host`,
    ipAddress: "10.0.0.1",
    labels,
    canEdit: true,
    applications: layoutApplications(serverId, applicationCount),
  };
}

function mockLayoutApi(servers: unknown[], onMapCall?: () => void, labels: Array<{ id: string; key: string; value: string }> = []) {
  vi.mocked(apiClient.get).mockImplementation((url: string) => {
    if (url === "/api/v1/topology/map") {
      onMapCall?.();
      return Promise.resolve({ data: { servers, connections: [] } });
    }
    if (url === "/api/v1/topology/state") return Promise.resolve({ data: { nodes: [], edges: [] } });
    if (url === "/api/v1/labels") return Promise.resolve({ data: { items: labels, nextCursor: null, hasNextPage: false } });
    if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") {
      return Promise.resolve({ data: { items: [], nextCursor: null, hasNextPage: false } });
    }
    if (url === "/api/v1/external-services") return Promise.resolve({ data: [] });
    return Promise.reject(new Error(`Unknown URL: ${url}`));
  });
}

describe("useDependencyLogic", () => {
  const ownerB = "22222222-2222-4222-8222-222222222222";
  let queryClient: QueryClient;
  let setCatalogOwner: (ownerUserId: string) => void = () => undefined;

  function CaptureCatalogControls() {
    const { setFilters } = useCatalogAccess();
    setCatalogOwner = (ownerUserId) => setFilters({ ownerUserId });
    return null;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = createTestQueryClient();
  });

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <CatalogAccessProvider>
        <CaptureCatalogControls />
        <ReactFlowProvider>
          {children}
        </ReactFlowProvider>
      </CatalogAccessProvider>
    </QueryClientProvider>
  );

  const sharedWrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <CatalogAccessProvider principalId="shared-viewer" initialView="shared">
        <ReactFlowProvider>{children}</ReactFlowProvider>
      </CatalogAccessProvider>
    </QueryClientProvider>
  );

  it("removes Shared graph cache and rendered nodes when access is invalidated", async () => {
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") {
        return Promise.resolve({ data: {
          servers: [{ id: "shared-server", serverId: "shared-server", hostname: "shared", ipAddress: "10.0.0.8", applications: [] }],
          connections: [],
        } });
      }
      if (url === "/api/v1/applications" || url === "/api/v1/servers") return Promise.resolve({ data: [] });
      return Promise.reject(new Error(`Unknown URL: ${url}`));
    });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper: sharedWrapper });
    await waitFor(() => expect(result.current.nodes.length).toBeGreaterThan(0));

    act(() => invalidateSharedCatalog());

    await waitFor(() => expect(result.current.nodes).toHaveLength(0));
    expect(queryClient.getQueriesData({ queryKey: ["catalog-graph"] })).toHaveLength(0);
  });

  it("fetches and maps initial data correctly", async () => {
    const mockDependencyMap = {
      servers: [
        {
          id: "srv-1",
          serverId: "srv-1",
          hostname: "server-01",
          ipAddress: "10.0.0.1",
          applications: [
            {
              id: "app-1",
              appId: "app-1",
              serverId: "srv-1",
              portMappingId: "mapping-1",
              name: "App 1",
              port: 80,
              protocol: "HTTP",
              riskLevel: "Low",
            },
          ],
        },
      ],
      connections: [],
    };

    const mockApps = [
      { id: "app-1", appName: "App 1", ownerTeam: "team", risk: "Low", icon: "", techStack: "", labels: [], servers: [{ id: "srv-1", portMappingId: "mapping-1", hostname: "server-01", ipAddress: "10.0.0.1", portNumber: 80, protocol: "HTTP" }] },
      { id: "app-2", appName: "App 2", ownerTeam: "team", risk: "Low", icon: "", techStack: "", labels: [], servers: [{ id: "srv-2", portMappingId: "mapping-2", hostname: "server-02", ipAddress: "10.0.0.2", portNumber: 81, protocol: "HTTP" }] },
    ];

    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") {
        return Promise.resolve({ data: mockDependencyMap });
      }
      if (url === "/api/v1/applications") {
        return Promise.resolve({ data: mockApps });
      }
      return Promise.reject(new Error("Unknown URL"));
    });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });

    await waitFor(() => {
      expect(result.current.nodes.length).toBe(2); // 1 server + 1 app
    });

    const serverNode = result.current.nodes.find(n => n.type === "serverNode");
    expect(serverNode).toBeDefined();
    // Grid layout: START_X=100, START_Y=100 for index 0
    expect(serverNode?.position).toEqual({ x: 100, y: 100 });
    
    expect(result.current.nodes.find(n => n.type === "appNode")).toBeDefined();
    expect(result.current.edges.length).toBe(0);
    expect(result.current.availableApps.length).toBe(2);
  });

  it("updates rightPanelData on selection change for app node", async () => {
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") {
        return Promise.resolve({ data: { 
          servers: [
            { id: "srv-1", serverId: "srv-1", hostname: "test-server", ipAddress: "10.0.0.1", labels: [], applications: [{ id: "mapping-1", appId: "app-1", serverId: "srv-1", portMappingId: "mapping-1", name: "Test App", port: 443, protocol: "HTTPS", riskLevel: "High" }] }
          ], 
          connections: [] 
        }});
      }
      if (url === "/api/v1/applications") {
        return Promise.resolve({ data: [] });
      }
      return Promise.reject(new Error("Unknown URL"));
    });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });

    await waitFor(() => {
        expect(result.current.nodes.length).toBeGreaterThan(0);
    });

    act(() => {
      result.current.onSelectionChange({ 
        nodes: [result.current.nodes.find(n => n.type === "appNode")!], 
        edges: [] 
      });
    });

    expect(result.current.selectedItem.type).toBe("node");
    expect(result.current.rightPanelData.app.appName).toBe("Test App");
    expect(result.current.rightPanelData.server.hostname).toBe("test-server");
  });

  it("handles auto map with environment normalization and specific query key invalidation", async () => {
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });

    await act(async () => {
      await result.current.handleAutoMap("production");
    });

    expect(result.current.selectedEnv).toBe("Production");
    expect(invalidateSpy).toHaveBeenCalledWith({ 
      queryKey: ["catalog-graph", "dependency-map", "mine:all", "Production", "All", []]
    });
  });

  it("syncs typed deployment identities without parsing node IDs", async () => {
    vi.mocked(apiClient.put).mockResolvedValue({ data: { success: true } });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });

    await act(async () => {
      await result.current.handleSync();
    });

    expect(apiClient.put).toHaveBeenCalledWith(
      "/api/v1/topology/state",
      expect.objectContaining({
        dependencies: [
          { sourceAppId: "app-123", destAppId: "app-789", destinationPortMappingId: "mapping-789", externalServiceId: null }
        ]
      }),
      expect.objectContaining({ catalogView: "mine" }),
    );
    expect(apiClient.put).not.toHaveBeenCalledWith("/api/v1/dependencies/sync", expect.anything());
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["catalog-graph", "dependency-map"],
    });
  });

  it.each([
    ["Production environment", (value: ReturnType<typeof useDependencyLogic>) => value.setSelectedEnv("Production")],
    ["Development environment", (value: ReturnType<typeof useDependencyLogic>) => value.setSelectedEnv("Development")],
    ["datacenter", (value: ReturnType<typeof useDependencyLogic>) => value.setSelectedDatacenter("dc-1")],
    ["labels", (value: ReturnType<typeof useDependencyLogic>) => value.setSelectedLabels(["tier=api"])],
  ])("blocks topology save and standalone dependency sync for a narrowed %s", async (_name, narrow) => {
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") return Promise.resolve({ data: { servers: [], connections: [] } });
      if (url === "/api/v1/topology/state") return Promise.resolve({ data: { nodes: [], edges: [] } });
      return Promise.resolve({ data: [] });
    });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    act(() => narrow(result.current));
    vi.mocked(apiClient.put).mockClear();

    await act(async () => {
      await result.current.handleSaveNetworkState();
      await result.current.handleSync();
    });

    expect(apiClient.put).not.toHaveBeenCalledWith("/api/v1/topology/state", expect.anything());
    expect(apiClient.put).not.toHaveBeenCalledWith("/api/v1/dependencies/sync", expect.anything());
  });

  it("saves the complete graph through the versioned canonical state endpoint", async () => {
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") return Promise.resolve({ data: { servers: [], connections: [] } });
      if (url === "/api/v1/topology/state") return Promise.resolve({ data: { nodes: [], edges: [] } });
      if (url === "/api/v1/applications" || url === "/api/v1/servers") return Promise.resolve({ data: [] });
      return Promise.reject(new Error(`Unknown URL: ${url}`));
    });
    vi.mocked(apiClient.put).mockResolvedValue({ data: {} });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith("/api/v1/topology/state", expect.anything()));
    await act(async () => Promise.resolve());

    await act(async () => {
      await result.current.handleSaveNetworkState();
      await result.current.handleSaveNetworkState();
    });

    const stateCalls = vi.mocked(apiClient.put).mock.calls.filter(([url]) => url === "/api/v1/topology/state");
    expect(stateCalls).toHaveLength(2);
    expect(stateCalls[0][1]).toEqual(expect.objectContaining({ version: 0, dependencies: [] }));
    expect(stateCalls[1][1]).toEqual(expect.objectContaining({ version: 1, dependencies: [] }));
    expect(apiClient.put).not.toHaveBeenCalledWith("/api/v1/dependencies/sync", expect.anything());
  });

  it("clears stale dependency identity when reconnecting an edge", async () => {
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });

    const appNode = (id: string, appId: string) => ({
      id,
      type: "appNode",
      position: { x: 0, y: 0 },
      data: { app: { id, appId, serverId: `server-${id}`, portMappingId: id } },
    });
    const oldEdge = {
      id: "e-1",
      source: "mapping-1",
      target: "mapping-2",
      data: {
        dependencyId: "dependency-old",
        referenceId: "dependency-old",
        destinationPortMappingId: "mapping-2",
        destinationServerId: "server-mapping-2",
      },
    };
    const newConnection = { source: "mapping-1", target: "mapping-3", sourceHandle: null, targetHandle: null };

    act(() => {
      result.current.setNodes([
        appNode("mapping-1", "app-1"),
        appNode("mapping-2", "app-2"),
        appNode("mapping-3", "app-3"),
      ]);
      result.current.setEdges([oldEdge]);
    });

    act(() => {
      result.current.onReconnect(oldEdge, newConnection);
    });

    await waitFor(() => {
      expect(result.current.edges[0]?.target).toBe("mapping-3");
      expect(result.current.edges[0]?.data).toBeUndefined();
      expect(toTopologyState(result.current.nodes, result.current.edges).edges[0]?.referenceId ?? null).toBeNull();
    });
  });

  it("does not render a late owner A graph response after switching to owner B", async () => {
    let resolveA!: (value: { data: unknown }) => void;
    let resolveB!: (value: { data: unknown }) => void;
    const requestA = new Promise<{ data: unknown }>((resolve) => { resolveA = resolve; });
    const requestB = new Promise<{ data: unknown }>((resolve) => { resolveB = resolve; });
    let mapCalls = 0;
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") return ++mapCalls === 1 ? requestA : requestB;
      if (url === "/api/v1/topology/state") return Promise.resolve({ data: { nodes: [], edges: [] } });
      return Promise.resolve({ data: [] });
    });
    const graph = (serverId: string, hostname: string) => ({
      servers: [{ serverId, hostname, ipAddress: "10.0.0.1", applications: [] }],
      connections: [],
    });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(mapCalls).toBe(1));
    act(() => { setCatalogOwner(ownerB); });
    await waitFor(() => expect(mapCalls).toBe(2));

    await act(async () => { resolveB({ data: graph("server-b", "Catalog B") }); });
    await waitFor(() => expect(result.current.nodes.some((node) => node.id === "server-b")).toBe(true));
    await act(async () => { resolveA({ data: graph("server-a", "Catalog A") }); });

    expect(result.current.nodes.some((node) => node.id === "server-a")).toBe(false);
    expect(result.current.nodes.some((node) => node.id === "server-b")).toBe(true);
    const mapConfigs = vi.mocked(apiClient.get).mock.calls
      .filter(([url]) => url === "/api/v1/topology/map")
      .map(([, config]) => config);
    expect(mapConfigs).toHaveLength(2);
    expect(mapConfigs.every((config) => config?.signal instanceof AbortSignal)).toBe(true);
  });

  it("clusters servers into boundaryFrames when selectedLabels is provided and preserves 3-tier nesting", async () => {
    const mockDependencyMapWithLabels = {
      servers: [
        {
          id: "srv-1",
          serverId: "srv-1",
          hostname: "server-01",
          ipAddress: "10.0.0.1",
          labels: [{ key: "tier", value: "database" }],
          applications: [
            {
              id: "app-1",
              appId: "app-1",
              serverId: "srv-1",
              portMappingId: "mapping-1",
              name: "App 1",
              port: 5432,
              protocol: "TCP",
              riskLevel: "Low",
            },
          ],
        },
        {
          id: "srv-2",
          serverId: "srv-2",
          hostname: "server-02",
          ipAddress: "10.0.0.2",
          labels: [{ key: "tier", value: "database" }],
          applications: [],
        },
      ],
      connections: [],
    };

    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") {
        return Promise.resolve({ data: mockDependencyMapWithLabels });
      }
      if (url === "/api/v1/applications") {
        return Promise.resolve({ data: [] });
      }
      if (url === "/api/v1/topology/state") {
        return Promise.resolve({ data: { nodes: [], edges: [] } });
      }
      if (url === "/api/v1/labels") {
        return Promise.resolve({ data: { items: [{ id: "lbl-tier-database", key: "tier", value: "database" }], nextCursor: null, hasNextPage: false } });
      }
      return Promise.reject(new Error("Unknown URL: " + url));
    });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });

    await waitFor(() => {
      expect(result.current.nodes.length).toBeGreaterThan(0);
    });

    act(() => {
      result.current.setSelectedLabels(["lbl-tier-database"]);
    });

    await waitFor(() => {
      const boundaryFrames = result.current.nodes.filter(n => n.type === "boundaryFrame");
      expect(boundaryFrames.length).toBe(1);
    });

    const boundaryFrame = result.current.nodes.find(n => n.type === "boundaryFrame");
    expect(boundaryFrame).toBeDefined();
    expect(boundaryFrame?.zIndex).toBe(-2);
    expect(boundaryFrame?.data.name).toBe("Label: tier=database");

    const serverNodes = result.current.nodes.filter(n => n.type === "serverNode");
    expect(serverNodes.length).toBe(2);
    serverNodes.forEach(srv => {
      expect(srv.parentId).toBe(boundaryFrame?.id);
      expect(srv.extent).toBe("parent");
      expect(srv.zIndex).toBe(-1);
    });

    const appNode = result.current.nodes.find(n => n.type === "appNode");
    expect(appNode).toBeDefined();
    expect(appNode?.parentId).toBe("srv-1");
    expect(appNode?.extent).toBe("parent");
    expect(appNode?.zIndex).toBe(0);
  });

  it("protects 3-tier nesting invariant by ignoring appNode in onNodeDragStop", async () => {
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => {
      expect(result.current.nodes.length).toBeGreaterThan(0);
    });

    const appNodeBefore = result.current.nodes.find(n => n.type === "appNode");
    if (appNodeBefore) {
      const initialParentId = appNodeBefore.parentId;
      act(() => {
        result.current.onNodeDragStop({} as any, appNodeBefore);
      });
      const appNodeAfter = result.current.nodes.find(n => n.id === appNodeBefore.id);
      expect(appNodeAfter?.parentId).toBe(initialParentId);
    }
  });

  /// The graph is assembled in fetchAndMapGraph, not mapDependencyGraph, so an external
  /// service projected by the API only reaches the canvas if this function creates a node.
  /// Missing that was the reload bug: the API returned externalServices and nothing rendered.
  it("creates a node for a projected external service", async () => {
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") {
        return Promise.resolve({ data: {
          servers: [],
          externalServices: [{
            id: "stripe-1", name: "Stripe", kind: "payment", provider: "Stripe",
            endpoint: "https://api.stripe.com", protocol: "HTTPS", port: 443,
            environment: "Production", dependentApplicationCount: 1,
          }],
          connections: [],
        } });
      }
      if (url === "/api/v1/applications" || url === "/api/v1/servers") return Promise.resolve({ data: [] });
      return Promise.reject(new Error(`Unknown URL: ${url}`));
    });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.length).toBeGreaterThan(0));

    const externalNode = result.current.nodes.find((node) => node.type === "externalServiceNode");
    expect(externalNode?.id).toBe("external-stripe-1");
    expect((externalNode?.data as { service: { name: string } }).service.name).toBe("Stripe");
  });

  it("lays out 1, 3, 4 and 10-application servers without overlap after auto-map in the grid layout", async () => {
    const servers = [
      layoutServer("srv-1", 10),
      layoutServer("srv-2", 4),
      layoutServer("srv-3", 3),
      layoutServer("srv-4", 1),
    ];
    let mapCalls = 0;
    mockLayoutApi(servers, () => { mapCalls += 1; });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "serverNode")).toHaveLength(4));
    expect(mapCalls).toBe(1);

    await act(async () => { await result.current.handleAutoMap("production"); });
    await waitFor(() => expect(mapCalls).toBe(2));
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(18));

    expect(layoutProblems(result.current.nodes)).toEqual([]);
  });

  it("lays out servers and label frames without overlap after auto-map in the label layout", async () => {
    const web = [{ key: "tier", value: "web" }];
    const data = [{ key: "tier", value: "data" }];
    const labels = [
      { id: "lbl-tier-web", key: "tier", value: "web" },
      { id: "lbl-tier-data", key: "tier", value: "data" },
    ];
    const servers = [
      layoutServer("srv-1", 10, web),
      layoutServer("srv-2", 4, web),
      layoutServer("srv-3", 3, data),
      layoutServer("srv-4", 1, data),
    ];
    mockLayoutApi(servers, undefined, labels);

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "serverNode")).toHaveLength(4));

    act(() => { result.current.setSelectedLabels(["lbl-tier-web", "lbl-tier-data"]); });

    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "boundaryFrame")).toHaveLength(2));
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(18));

    expect(layoutProblems(result.current.nodes)).toEqual([]);
  });
});

/**
 * The graph of the current scope has to be loaded, version included, before Save may send it, a
 * 409 must keep what the user added on the canvas, and a later visit must show the graph again.
 */
describe("useDependencyLogic graph visits and saves", () => {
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

  const unsavedBox: Node = {
    id: "box-new",
    type: "groupNode",
    position: { x: 620, y: 420 },
    style: { width: 320, height: 240 },
    data: { label: "New Infrastructure Cluster" },
  };

  const unsavedApp: Node = {
    id: "mapping-9",
    type: "appNode",
    position: { x: 20, y: 20 },
    parentId: "box-new",
    extent: "parent",
    data: { app: { id: "mapping-9", appId: "app-9", serverId: "srv-1", portMappingId: "mapping-9", appName: "Dropped app", portNumber: 9000, protocol: "TCP" } },
  };

  let queryClient: QueryClient;

  const emptyCatalog = { data: { items: [], nextCursor: null, hasNextPage: false } };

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

  /** A loaded graph whose saved state reports `versions[read]`, the last entry repeating. */
  function mockLoadedGraph(versions: number[]) {
    let stateReads = 0;
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") return Promise.resolve({ data: { servers: loadedServers, connections: [] } });
      if (url === "/api/v1/topology/state") {
        const version = versions[Math.min(stateReads, versions.length - 1)];
        stateReads += 1;
        return Promise.resolve({ data: { version, nodes: savedTopologyNodes, edges: [] } });
      }
      if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") return Promise.resolve(emptyCatalog);
      if (url === "/api/v1/external-services") return Promise.resolve({ data: [] });
      return Promise.reject(new Error(`Unknown URL: ${url}`));
    });
  }

  it("keeps saving disabled until the graph of the current scope has loaded", async () => {
    let resolveMap!: (value: { data: unknown }) => void;
    const mapRequest = new Promise<{ data: unknown }>((resolve) => { resolveMap = resolve; });
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") return mapRequest;
      if (url === "/api/v1/topology/state") return Promise.resolve({ data: { version: 5, nodes: savedTopologyNodes, edges: [] } });
      if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") return Promise.resolve(emptyCatalog);
      if (url === "/api/v1/external-services") return Promise.resolve({ data: [] });
      return Promise.reject(new Error(`Unknown URL: ${url}`));
    });
    vi.mocked(apiClient.put).mockResolvedValue({ data: {} });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });

    expect(result.current.canSaveGraph, "Save is disabled while the graph is still loading").toBe(false);
    await act(async () => { await result.current.handleSaveNetworkState(); });
    expect(apiClient.put, "a save before the graph loaded must not be sent").not.toHaveBeenCalled();

    await act(async () => { resolveMap({ data: { servers: loadedServers, connections: [] } }); });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2));
    await waitFor(() => expect(result.current.canSaveGraph, "Save is enabled once the graph and its version are loaded").toBe(true));
  });

  it("blocks saving and reports a graph error when the topology state cannot be read", async () => {
    let stateReads = 0;
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") return Promise.resolve({ data: { servers: loadedServers, connections: [] } });
      if (url === "/api/v1/topology/state") {
        stateReads += 1;
        if (stateReads === 1) {
          return Promise.reject(Object.assign(new Error("Request failed with status code 500"), { response: { status: 500 } }));
        }
        return Promise.resolve({ data: { version: 6, nodes: savedTopologyNodes, edges: [] } });
      }
      if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") return Promise.resolve(emptyCatalog);
      if (url === "/api/v1/external-services") return Promise.resolve({ data: [] });
      return Promise.reject(new Error(`Unknown URL: ${url}`));
    });
    vi.mocked(apiClient.put).mockResolvedValue({ data: {} });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });

    await waitFor(() => expect(result.current.graphLoadError, "a failed state read is reported on the canvas").toBeTruthy());
    expect(result.current.canSaveGraph, "Save stays disabled after a failed state read").toBe(false);

    await act(async () => { await result.current.handleSaveNetworkState(); });
    expect(apiClient.put, "a failed state read is never saved as an empty graph of version 0").not.toHaveBeenCalled();

    await act(async () => { await result.current.retryGraphLoad(); });
    await waitFor(() => expect(result.current.graphLoadError).toBeNull());
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));
  });

  it("keeps the unsaved additions and shows a persistent conflict message when a save answers 409", async () => {
    mockLoadedGraph([3, 4]);
    vi.mocked(apiClient.put).mockRejectedValue({ response: { status: 409 } });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2));

    act(() => { result.current.setNodes((current) => [...current, unsavedBox, unsavedApp]); });
    await act(async () => { await result.current.handleSaveNetworkState(); });

    await waitFor(
      () => expect(result.current.nodes.some((node) => node.id === "box-new"), "the drawn box stays on the canvas after the 409 reload").toBe(true),
    );
    expect(result.current.nodes.find((node) => node.id === "mapping-9")?.parentId, "the dropped app keeps its box as parent").toBe("box-new");
    expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(3);

    const conflict = vi.mocked(toast.error).mock.calls.find(([message]) => typeof message === "string" && /changed/i.test(message));
    expect(conflict, "the conflict is reported with a message about the change elsewhere").toBeDefined();
    const [message, options] = conflict as [string, { duration?: number } | undefined];
    expect(message).toMatch(/kept/i);
    expect(message).toMatch(/save again/i);
    expect(message).toMatch(/moves?|deletions?|deleted/i);
    expect(options?.duration, "the conflict message stays until it is closed").toBe(Infinity);
  });

  it("saves the kept additions with the version the server holds after the conflict", async () => {
    mockLoadedGraph([3, 4]);
    vi.mocked(apiClient.put)
      .mockRejectedValueOnce({ response: { status: 409 } })
      .mockResolvedValue({ data: {} });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2));

    act(() => { result.current.setNodes((current) => [...current, unsavedBox, unsavedApp]); });
    await act(async () => { await result.current.handleSaveNetworkState(); });
    await waitFor(() => expect(result.current.nodes.some((node) => node.id === "box-new")).toBe(true));

    await act(async () => { await result.current.handleSaveNetworkState(); });

    const statePuts = vi.mocked(apiClient.put).mock.calls.filter(([url]) => url === "/api/v1/topology/state");
    expect(statePuts).toHaveLength(2);
    const second = statePuts[1][1] as { version: number; nodes: Array<{ id: string; parentNodeId: string | null }> };
    expect(second.version, "the next save uses the version the reloaded graph holds").toBe(4);
    expect(second.nodes.map((node) => node.id)).toContain("box-new");
    expect(second.nodes.find((node) => node.id === "mapping-9")?.parentNodeId, "the dropped app is saved inside its box").toBe("box-new");
  });

  it("shows the nodes and loads the graph again on a second visit while the cache is still fresh", async () => {
    // The app's QueryClient keeps every query fresh for 5 minutes (src/app/App.tsx).
    const appQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } } });
    let mapCalls = 0;
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") {
        mapCalls += 1;
        return Promise.resolve({ data: { servers: loadedServers, connections: [] } });
      }
      if (url === "/api/v1/topology/state") return Promise.resolve({ data: { version: 2, nodes: [], edges: [] } });
      if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") return Promise.resolve(emptyCatalog);
      if (url === "/api/v1/external-services") return Promise.resolve({ data: [] });
      return Promise.reject(new Error(`Unknown URL: ${url}`));
    });

    const appWrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={appQueryClient}>
        <CatalogAccessProvider>
          <ReactFlowProvider>{children}</ReactFlowProvider>
        </CatalogAccessProvider>
      </QueryClientProvider>
    );

    const firstVisit = renderHook(() => useDependencyLogic(), { wrapper: appWrapper });
    await waitFor(() => expect(firstVisit.result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2));
    expect(mapCalls).toBe(1);
    firstVisit.unmount();

    const secondVisit = renderHook(() => useDependencyLogic(), { wrapper: appWrapper });
    await waitFor(
      () => expect(secondVisit.result.current.nodes.filter((node) => node.type === "appNode"), "the second visit draws the cached graph").toHaveLength(2),
    );
    await waitFor(() => expect(mapCalls, "the second visit loads the graph again").toBe(2));
  });
});

