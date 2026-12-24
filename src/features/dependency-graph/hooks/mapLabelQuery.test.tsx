import { renderHook, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReactFlowProvider } from "@xyflow/react";
import type { ReactNode } from "react";
import apiClient from "@/shared/api/client";
import { useDependencyLogic } from "@/features/dependency-graph/hooks/useDependencyLogic";
import { useTopologyLogic } from "@/features/dependency-graph/hooks/useTopologyLogic";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";

/**
 * Review round 2, point 1: both map requests put the chosen label ids on the wire as repeated
 * `labelIds=a&labelIds=b` keys, the shape the API's query binding reads, with no brackets.
 */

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
      setCenter: vi.fn(),
      getEdges: vi.fn(() => []),
      getNode: vi.fn(),
      getNodes: vi.fn(() => []),
    }),
  };
});

const LABEL_ENV_PROD = "11111111-1111-4111-8111-111111111111";
const LABEL_TIER_PROD = "22222222-2222-4222-8222-222222222222";
const emptyPage = { data: { items: [], nextCursor: null, hasNextPage: false } };

const server = {
  id: "srv-1",
  serverId: "srv-1",
  hostname: "server-01",
  ipAddress: "10.0.0.1",
  environment: "Production",
  labels: [{ key: "env", value: "prod" }],
  applications: [],
};

type GetConfig = { params?: Record<string, unknown>; paramsSerializer?: unknown };

function mockApi() {
  return vi.spyOn(apiClient, "get").mockImplementation((url: string) => {
    if (url === "/api/v1/topology/map") return Promise.resolve({ data: { servers: [server], connections: [] } }) as never;
    if (url === "/api/v1/labels") {
      return Promise.resolve({
        data: {
          items: [
            { id: LABEL_ENV_PROD, key: "env", value: "prod" },
            { id: LABEL_TIER_PROD, key: "tier", value: "prod" },
          ],
          nextCursor: null,
          hasNextPage: false,
        },
      }) as never;
    }
    if (url === "/api/v1/topology/state") return Promise.resolve({ data: { version: 0, nodes: [], edges: [] } }) as never;
    if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") return Promise.resolve(emptyPage) as never;
    if (url === "/api/v1/external-services" || url === "/api/v1/probe-status") return Promise.resolve({ data: [] }) as never;
    return Promise.resolve({ data: [] }) as never;
  });
}

/** The query string the recorded call would put on the wire, through its own serializer. */
function sentQuery(url: string, rawConfig: unknown): URLSearchParams {
  const config = rawConfig as GetConfig;
  const uri = apiClient.getUri({
    url,
    params: config.params as never,
    paramsSerializer: config.paramsSerializer as never,
  });
  return new URL(uri, "http://api.test").searchParams;
}

function expectRepeatedLabelIds(query: URLSearchParams) {
  expect(query.getAll("labelIds").sort()).toEqual([LABEL_ENV_PROD, LABEL_TIER_PROD].sort());
  expect(
    [...query.keys()].filter((key) => key.startsWith("labelIds") && key !== "labelIds"),
    "labelIds must be repeated, not bracketed",
  ).toEqual([]);
  expect(query.has("labels[]")).toBe(false);
  expect(query.has("labels")).toBe(false);
}

const wrapperFor = (queryClient: QueryClient) => ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>
    <CatalogAccessProvider principalId="user-1">
      <ReactFlowProvider>{children}</ReactFlowProvider>
    </CatalogAccessProvider>
  </QueryClientProvider>
);

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe("map requests serialize the chosen label ids as repeated query keys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("Dependencies (useDependencyLogic)", async () => {
    const get = mockApi();
    const { result } = renderHook(() => useDependencyLogic(), { wrapper: wrapperFor(newClient()) });
    await waitFor(() => expect(result.current.nodes.some((node) => node.type === "serverNode")).toBe(true));

    act(() => { result.current.setSelectedLabels([LABEL_ENV_PROD, LABEL_TIER_PROD]); });

    await waitFor(() => {
      const filtered = get.mock.calls.find(([url, config]) =>
        url === "/api/v1/topology/map"
        && JSON.stringify((config as GetConfig | undefined)?.params?.labelIds) === JSON.stringify([LABEL_ENV_PROD, LABEL_TIER_PROD]));
      expect(filtered).toBeDefined();
    });
    const call = get.mock.calls.find(([url, config]) =>
      url === "/api/v1/topology/map"
      && JSON.stringify((config as GetConfig | undefined)?.params?.labelIds) === JSON.stringify([LABEL_ENV_PROD, LABEL_TIER_PROD]))!;
    expectRepeatedLabelIds(sentQuery(call[0] as string, call[1]));
  });

  it("Topology Map (useTopologyLogic)", async () => {
    const get = mockApi();
    const { result } = renderHook(() => useTopologyLogic(), { wrapper: wrapperFor(newClient()) });
    await waitFor(() => expect(result.current.nodes.length).toBe(1));

    act(() => { result.current.setSelectedLabels([LABEL_ENV_PROD, LABEL_TIER_PROD]); });

    await waitFor(() => {
      const filtered = get.mock.calls.find(([url, config]) =>
        url === "/api/v1/topology/map"
        && JSON.stringify((config as GetConfig | undefined)?.params?.labelIds) === JSON.stringify([LABEL_ENV_PROD, LABEL_TIER_PROD]));
      expect(filtered).toBeDefined();
    });
    const call = get.mock.calls.find(([url, config]) =>
      url === "/api/v1/topology/map"
      && JSON.stringify((config as GetConfig | undefined)?.params?.labelIds) === JSON.stringify([LABEL_ENV_PROD, LABEL_TIER_PROD]))!;
    expectRepeatedLabelIds(sentQuery(call[0] as string, call[1]));
  });
});
