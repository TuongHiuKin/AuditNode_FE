import { renderHook, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReactFlowProvider, type Edge, type Node } from "@xyflow/react";
import type { ReactNode } from "react";
import { useDependencyLogic } from "@/features/dependency-graph/hooks/useDependencyLogic";
import apiClient from "@/shared/api/client";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";

/**
 * Review point 4: the graph filter works with label ids, the map request carries `labelIds`, and
 * a catalog choice never narrows the graph. Unsaved work on the canvas survives setting and
 * clearing the filter, and Save stays blocked while the graph is filtered.
 */

vi.mock("@/shared/api/client", () => ({
  default: { get: vi.fn(), put: vi.fn() },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@xyflow/react", async () => {
  const actual = await vi.importActual("@xyflow/react");
  return {
    ...actual,
    useReactFlow: () => ({
      fitView: vi.fn(),
      screenToFlowPosition: vi.fn(({ x, y }: { x: number; y: number }) => ({ x, y })),
      getEdges: vi.fn(() => []),
      getNode: vi.fn(),
      getNodes: vi.fn(() => []),
    }),
  };
});

const LABEL_ENV_PROD = "11111111-1111-4111-8111-111111111111";
const emptyCatalog = { data: { items: [], nextCursor: null, hasNextPage: false } };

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
    labels: [{ key: "env", value: "prod" }],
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

const unsavedEdge: Edge = { id: "edge-new", source: "mapping-9", target: "mapping-1" };

function mockApi() {
  vi.mocked(apiClient.get).mockImplementation((url: string) => {
    if (url === "/api/v1/topology/map") return Promise.resolve({ data: { servers: loadedServers, connections: [] } });
    if (url === "/api/v1/topology/state") return Promise.resolve({ data: { version: 2, nodes: savedTopologyNodes, edges: [] } });
    if (url === "/api/v1/labels") {
      return Promise.resolve({ data: { items: [{ id: LABEL_ENV_PROD, key: "env", value: "prod" }], nextCursor: null, hasNextPage: false } });
    }
    if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") return Promise.resolve(emptyCatalog);
    if (url === "/api/v1/external-services") return Promise.resolve({ data: [] });
    return Promise.reject(new Error(`Unknown URL: ${url}`));
  });
}

const mapCalls = () => vi.mocked(apiClient.get).mock.calls.filter(([url]) => url === "/api/v1/topology/map");

function wrapperFor(queryClient: QueryClient, labelIds: string[] = []) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <CatalogAccessProvider principalId="user-1" initialFilters={{ ownerUserId: null, labelIds }}>
        <ReactFlowProvider>{children}</ReactFlowProvider>
      </CatalogAccessProvider>
    </QueryClientProvider>
  );
}

describe("useDependencyLogic label filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.put).mockResolvedValue({ data: {} });
    mockApi();
  });

  it("sends labelIds on the map request and groups by the label the id names", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper: wrapperFor(queryClient) });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2));

    act(() => { result.current.setSelectedLabels([LABEL_ENV_PROD]); });

    await waitFor(() => {
      expect(result.current.nodes.some((node) => node.type === "boundaryFrame" && node.data.name === "Label: env=prod")).toBe(true);
    });
    const filteredCall = mapCalls().map(([, config]) => config as { params?: Record<string, unknown> })
      .find((config) => config.params?.labelIds !== undefined);
    expect(filteredCall?.params?.labelIds).toEqual([LABEL_ENV_PROD]);
    expect(filteredCall?.params && "labels" in filteredCall.params, "the map request must not use the old labels parameter").toBe(false);
  });

  it("keeps the graph unfiltered when the catalog tables narrow by a label", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper: wrapperFor(queryClient, [LABEL_ENV_PROD]) });

    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "appNode")).toHaveLength(2));
    expect(result.current.selectedLabels).toEqual([]);
    for (const [, config] of mapCalls() as Array<[string, { params?: Record<string, unknown> }]>) {
      expect(config.params?.labelIds, "a label chosen in Inventory must not hide graph nodes").toBeUndefined();
    }
  });

  it("keeps unsaved boxes, dropped apps and connections across setting and clearing the filter", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useDependencyLogic(), { wrapper: wrapperFor(queryClient) });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "serverNode")).toHaveLength(1));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));

    act(() => {
      result.current.setNodes((current) => [...current, unsavedBox, unsavedApp]);
      result.current.setEdges((current) => [...current, unsavedEdge]);
    });

    act(() => { result.current.setSelectedLabels([LABEL_ENV_PROD]); });
    await waitFor(() => expect(result.current.nodes.some((node) => node.type === "boundaryFrame")).toBe(true));
    expect(result.current.nodes.some((node) => node.id === "box-new")).toBe(true);
    expect(result.current.nodes.some((node) => node.id === "mapping-9")).toBe(true);
    expect(result.current.edges.some((edge) => edge.id === "edge-new")).toBe(true);

    await act(async () => { await result.current.handleSaveNetworkState(); });
    expect(vi.mocked(apiClient.put), "Save stays blocked while the graph is filtered").not.toHaveBeenCalled();

    act(() => { result.current.setSelectedLabels([]); });
    await waitFor(() => expect(result.current.nodes.some((node) => node.type === "boundaryFrame")).toBe(false));
    await waitFor(() => expect(result.current.canSaveGraph).toBe(true));
    expect(result.current.nodes.some((node) => node.id === "box-new")).toBe(true);
    expect(result.current.nodes.some((node) => node.id === "mapping-9")).toBe(true);
    expect(result.current.edges.some((edge) => edge.id === "edge-new")).toBe(true);

    await act(async () => { await result.current.handleSaveNetworkState(); });
    const put = vi.mocked(apiClient.put).mock.calls.find(([url]) => url === "/api/v1/topology/state");
    expect(put).toBeDefined();
    const body = put![1] as { nodes: Array<{ id: string }> };
    expect(body.nodes.map((node) => node.id)).toEqual(expect.arrayContaining(["box-new", "mapping-9"]));
  });
});
