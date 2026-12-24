import { renderHook, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReactFlowProvider, type Node } from "@xyflow/react";
import type { ReactNode } from "react";
import { useDependencyLogic } from "@/features/dependency-graph/hooks/useDependencyLogic";
import apiClient from "@/shared/api/client";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";

/**
 * Review points 2 and 3: the graph resolves every chosen label id by paging the label list until
 * the id is found, reports a failed read instead of drawing an empty graph, and matches servers
 * only through the resolved key and value.
 */

vi.mock("@/shared/api/client", () => ({ default: { get: vi.fn(), put: vi.fn() } }));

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

const CHOSEN_LABEL_ID = "22222222-2222-4222-8222-222222222222";
const emptyCatalog = { data: { items: [], nextCursor: null, hasNextPage: false } };

const servers = [
  { id: "srv-1", serverId: "srv-1", hostname: "env-prod-01", ipAddress: "10.0.0.1", labels: [{ key: "env", value: "prod" }], applications: [] },
  { id: "srv-2", serverId: "srv-2", hostname: "tier-data-01", ipAddress: "10.0.0.2", labels: [{ key: "tier", value: "data" }], applications: [] },
];

type RouteConfig = { params?: Record<string, unknown>; signal?: AbortSignal } | undefined;

function mockGet(route: (url: string, config: RouteConfig) => Promise<unknown> | undefined) {
  vi.mocked(apiClient.get).mockImplementation((url: string, config?: unknown) => {
    const handled = route(url, config as RouteConfig);
    if (handled) return handled as never;
    if (url === "/api/v1/topology/state") return Promise.resolve({ data: { version: 1, nodes: [], edges: [] } }) as never;
    if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") return Promise.resolve(emptyCatalog) as never;
    if (url === "/api/v1/external-services") return Promise.resolve({ data: [] }) as never;
    return Promise.reject(new Error(`Unknown URL: ${url}`)) as never;
  });
}

function wrapperFor(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <CatalogAccessProvider principalId="user-1">
        <ReactFlowProvider>{children}</ReactFlowProvider>
      </CatalogAccessProvider>
    </QueryClientProvider>
  );
}

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const labelCalls = () =>
  vi.mocked(apiClient.get).mock.calls.filter(([url]) => url === "/api/v1/labels") as Array<[string, RouteConfig]>;
const mapCalls = () => vi.mocked(apiClient.get).mock.calls.filter(([url]) => url === "/api/v1/topology/map");
const serverNodes = (nodes: Node[]) => nodes.filter((node) => node.type === "serverNode");
const frames = (nodes: Node[]) => nodes.filter((node) => node.type === "boundaryFrame");

describe("useDependencyLogic label id resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.put).mockResolvedValue({ data: {} } as never);
  });

  it("reads further label pages until the chosen id is found", async () => {
    mockGet((url, config) => {
      if (url === "/api/v1/topology/map") return Promise.resolve({ data: { servers, connections: [] } });
      if (url === "/api/v1/labels") {
        if (config?.params?.cursor === "labels-page-2") {
          return Promise.resolve({ data: { items: [{ id: CHOSEN_LABEL_ID, key: "tier", value: "data" }], nextCursor: null, hasNextPage: false } });
        }
        return Promise.resolve({ data: { items: [{ id: "lbl-other", key: "env", value: "prod" }], nextCursor: "labels-page-2", hasNextPage: true } });
      }
      return undefined;
    });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper: wrapperFor(newClient()) });
    await waitFor(() => expect(serverNodes(result.current.nodes)).toHaveLength(2));

    act(() => { result.current.setSelectedLabels([CHOSEN_LABEL_ID]); });

    await waitFor(() => expect(frames(result.current.nodes)).toHaveLength(1));
    expect(frames(result.current.nodes)[0].data.name).toBe("Label: tier=data");
    expect(serverNodes(result.current.nodes).map((node) => node.id)).toEqual(["srv-2"]);
    expect(labelCalls().map(([, config]) => config?.params?.cursor)).toEqual([undefined, "labels-page-2"]);
    const filteredMap = mapCalls().find(([, config]) => (config as RouteConfig)?.params?.labelIds !== undefined);
    expect((filteredMap?.[1] as RouteConfig)?.params?.labelIds).toEqual([CHOSEN_LABEL_ID]);
  });

  it("matches a server only through the resolved key and value, not through label text", async () => {
    mockGet((url) => {
      if (url === "/api/v1/topology/map") return Promise.resolve({ data: { servers, connections: [] } });
      if (url === "/api/v1/labels") {
        return Promise.resolve({ data: { items: [{ id: "env=prod", key: "tier", value: "data" }], nextCursor: null, hasNextPage: false } });
      }
      return undefined;
    });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper: wrapperFor(newClient()) });
    await waitFor(() => expect(serverNodes(result.current.nodes)).toHaveLength(2));

    // The id spells another label's pair; only the resolved pair of the chosen label may match.
    act(() => { result.current.setSelectedLabels(["env=prod"]); });

    await waitFor(() => expect(frames(result.current.nodes)).toHaveLength(1));
    expect(frames(result.current.nodes)[0].data.name).toBe("Label: tier=data");
    expect(serverNodes(result.current.nodes).map((node) => node.id)).toEqual(["srv-2"]);
  });

  it("reports a failed label read instead of drawing an empty graph", async () => {
    mockGet((url) => {
      if (url === "/api/v1/topology/map") return Promise.resolve({ data: { servers, connections: [] } });
      if (url === "/api/v1/labels") return Promise.reject(new Error("label lookup failed"));
      return undefined;
    });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper: wrapperFor(newClient()) });
    await waitFor(() => expect(serverNodes(result.current.nodes)).toHaveLength(2));

    act(() => { result.current.setSelectedLabels([CHOSEN_LABEL_ID]); });

    await waitFor(() => expect(result.current.graphLoadError).toContain("label lookup failed"));
    expect(result.current.canSaveGraph).toBe(false);
  });

  it("stays silent when the label read is aborted by a newer choice", async () => {
    mockGet((url, config) => {
      if (url === "/api/v1/topology/map") return Promise.resolve({ data: { servers, connections: [] } });
      if (url === "/api/v1/labels") {
        return new Promise((_resolve, reject) => {
          const signal = config?.signal;
          if (!signal) { reject(new Error("no signal")); return; }
          if (signal.aborted) { reject(new Error("aborted")); return; }
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      return undefined;
    });

    const { result } = renderHook(() => useDependencyLogic(), { wrapper: wrapperFor(newClient()) });
    await waitFor(() => expect(serverNodes(result.current.nodes)).toHaveLength(2));

    act(() => { result.current.setSelectedLabels([CHOSEN_LABEL_ID]); });
    await waitFor(() => expect(labelCalls()).toHaveLength(1));

    act(() => { result.current.setSelectedLabels([]); });

    await waitFor(() => expect(mapCalls().length).toBeGreaterThanOrEqual(3));
    await waitFor(() => expect(serverNodes(result.current.nodes)).toHaveLength(2));
    expect(result.current.graphLoadError).toBeNull();
    expect(frames(result.current.nodes)).toHaveLength(0);
  });
});
