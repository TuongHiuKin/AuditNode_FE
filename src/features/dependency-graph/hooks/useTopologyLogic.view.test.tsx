import { renderHook, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NodeChangeset, ReactFlowProvider, type Node as FlowNode } from "@xyflow/react";
import React from "react";
import { useTopologyLogic } from "@/features/dependency-graph/hooks/useTopologyLogic";
import apiClient from "@/shared/api/client";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";

vi.mock("@/shared/api/client", () => ({
  default: { get: vi.fn() },
}));

// The view helpers of one stable object, so a test can count how often the view is fitted.
const flow = vi.hoisted(() => ({
  fitView: vi.fn(),
  screenToFlowPosition: vi.fn(({ x, y }: { x: number; y: number }) => ({ x, y })),
  setCenter: vi.fn(),
  getNodes: vi.fn(() => []),
}));

vi.mock("@xyflow/react", async () => {
  const actual = await vi.importActual<typeof import("@xyflow/react")>("@xyflow/react");
  return { ...actual, useReactFlow: () => flow };
});

const serverWithApps = (id: string, appCount: number) => ({
  id,
  serverId: id,
  hostname: `${id}-host`,
  ipAddress: "10.0.0.1",
  environment: "Production",
  labels: [],
  applications: Array.from({ length: appCount }, (_, index) => ({
    id: `mapping-${id}-${index + 1}`,
    appId: `app-${id}-${index + 1}`,
    serverId: id,
    portMappingId: `mapping-${id}-${index + 1}`,
    name: `${id} app ${index + 1}`,
    port: 8000 + index,
    protocol: "TCP",
  })),
});

const mapOf = (counts: Record<string, number>) => ({
  servers: Object.entries(counts).map(([id, count]) => serverWithApps(id, count)),
  connections: [],
});

const nodeById = (nodes: FlowNode[], id: string) => nodes.find((node) => node.id === id)!;

type HookResult = { current: ReturnType<typeof useTopologyLogic> };

/** What a click on a server box does on the canvas: a replace change carrying the new data. */
function foldNode(result: HookResult, id: string, expanded: boolean) {
  act(() => {
    const node = nodeById(result.current.nodes, id);
    result.current.onNodesChange(new NodeChangeset([
      {
        id,
        type: "replace",
        item: {
          ...node,
          data: {
            ...(node.data as any),
            isExpanded: expanded,
            width: expanded ? 400 : 280,
            height: expanded ? 260 : 80,
          },
        },
      },
    ]));
  });
}

const settle = async (ms = 30) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

describe("useTopologyLogic - empty map, fold memory and view fit", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <CatalogAccessProvider>
        <ReactFlowProvider>{children}</ReactFlowProvider>
      </CatalogAccessProvider>
    </QueryClientProvider>
  );

  it("explains an empty map: no servers recorded yet, or no server matches the filter", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { servers: [], connections: [] } });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(result.current.emptyState).toBe("no-servers"));

    act(() => {
      result.current.setSelectedEnv("Production");
    });
    await waitFor(() => expect(result.current.emptyState).toBe("no-matches"));
  });

  it("shows neither sentence while the map is still loading", async () => {
    vi.mocked(apiClient.get).mockImplementation(() => new Promise(() => {}));

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(true));
    await settle();
    expect(result.current.emptyState).toBeNull();
  });

  it("shows neither sentence after a failed load", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(apiClient.get).mockRejectedValue(new Error("topology map unavailable"));

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(vi.mocked(apiClient.get)).toHaveBeenCalled());
    await settle(50);
    expect(result.current.emptyState).toBeNull();
    errorSpy.mockRestore();
  });

  it("remembers only the server the user folded, so a server that gains its first application opens by itself", async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({
      data: mapOf({ "s-fold": 3, "s-grow": 0, "s-plain": 0 }),
    });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.length).toBe(3));

    expect((nodeById(result.current.nodes, "s-fold").data as any).isExpanded).toBe(true);
    expect((nodeById(result.current.nodes, "s-grow").data as any).isExpanded).toBe(false);

    foldNode(result, "s-fold", false);
    await waitFor(() => expect((nodeById(result.current.nodes, "s-fold").data as any).isExpanded).toBe(false));

    vi.mocked(apiClient.get).mockResolvedValueOnce({
      data: mapOf({ "s-fold": 3, "s-grow": 2, "s-plain": 0 }),
    });
    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() => expect((nodeById(result.current.nodes, "s-grow").data as any).isExpanded).toBe(true));
    expect((nodeById(result.current.nodes, "s-fold").data as any).isExpanded).toBe(false);
    expect((nodeById(result.current.nodes, "s-plain").data as any).isExpanded).toBe(false);
  });

  it("keeps the user's fold when the environment changes and comes back", async () => {
    vi.mocked(apiClient.get).mockImplementation((_url: string, config?: any) => {
      if (config?.params?.environment === "Staging") {
        return Promise.resolve({ data: mapOf({ "staging-1": 2 }) });
      }
      return Promise.resolve({ data: mapOf({ "s-fold": 3 }) });
    });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.length).toBe(1));
    expect((nodeById(result.current.nodes, "s-fold").data as any).isExpanded).toBe(true);

    foldNode(result, "s-fold", false);
    await waitFor(() => expect((nodeById(result.current.nodes, "s-fold").data as any).isExpanded).toBe(false));

    act(() => {
      result.current.setSelectedEnv("Staging");
    });
    await waitFor(() => expect(result.current.nodes.some((node) => node.id === "staging-1")).toBe(true));

    act(() => {
      result.current.setSelectedEnv("All");
    });
    await waitFor(() => expect(result.current.nodes.some((node) => node.id === "s-fold")).toBe(true));
    expect((nodeById(result.current.nodes, "s-fold").data as any).isExpanded).toBe(false);
  });

  it("fits the view once after the first load and leaves it alone on refetch, fold and search", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: mapOf({ "s-one": 3, "s-two": 1 }) });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.length).toBe(2));
    await waitFor(() => expect(flow.fitView).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => expect(vi.mocked(apiClient.get).mock.calls.length).toBe(2));
    await settle();
    expect(flow.fitView).toHaveBeenCalledTimes(1);

    foldNode(result, "s-one", false);
    await waitFor(() => expect((nodeById(result.current.nodes, "s-one").data as any).isExpanded).toBe(false));
    await settle();
    expect(flow.fitView).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.setAppSearchQuery("s-two");
    });
    await waitFor(() => expect(nodeById(result.current.nodes, "s-one").style?.opacity).toBe(0.3));
    await settle();
    expect(flow.fitView).toHaveBeenCalledTimes(1);
  });

  it("fits the view again when the environment, the datacenter or the labels change", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: mapOf({ "s-one": 1 }) });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(flow.fitView).toHaveBeenCalledTimes(1));

    act(() => {
      result.current.setSelectedEnv("Production");
    });
    await waitFor(() => expect(flow.fitView).toHaveBeenCalledTimes(2));

    act(() => {
      result.current.setSelectedDatacenter("dc-1");
    });
    await waitFor(() => expect(flow.fitView).toHaveBeenCalledTimes(3));

    act(() => {
      result.current.setSelectedLabels(["tier:web"]);
    });
    await waitFor(() => expect(flow.fitView).toHaveBeenCalledTimes(4));
  });

  it("lays out sixty servers with five applications each quickly and without overlap", async () => {
    const servers = Array.from({ length: 60 }, (_, index) =>
      serverWithApps(`s-${String(index).padStart(2, "0")}`, 5),
    );
    vi.mocked(apiClient.get).mockResolvedValue({ data: { servers, connections: [] } });

    const started = performance.now();
    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.length).toBe(60), { interval: 5, timeout: 5000 });
    const elapsed = performance.now() - started;

    const boxes = result.current.nodes.map((node) => {
      const data = node.data as any;
      return {
        id: node.id,
        x: node.position.x,
        y: node.position.y,
        width: data.width as number,
        height: data.height as number,
      };
    });

    const problems: string[] = [];
    for (const box of boxes) {
      if (box.height !== 332) {
        problems.push(`server ${box.id} is ${box.height} tall for five applications, expected 332`);
      }
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const left = boxes[i];
        const right = boxes[j];
        if (
          left.x < right.x + right.width
          && left.x + left.width > right.x
          && left.y < right.y + right.height
          && left.y + left.height > right.y
        ) {
          problems.push(`server ${left.id} overlaps server ${right.id}`);
        }
      }
    }

    expect(problems).toEqual([]);
    expect(elapsed).toBeLessThan(2000);

    const columnXs = [...new Set(boxes.map((box) => box.x))];
    expect(columnXs.length).toBeGreaterThan(3);
  });

  it("keeps the three-column grid for five servers", async () => {
    const servers = Array.from({ length: 5 }, (_, index) => serverWithApps(`s-five-${index}`, 1));
    vi.mocked(apiClient.get).mockResolvedValue({ data: { servers, connections: [] } });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.length).toBe(5));

    const columnXs = [...new Set(result.current.nodes.map((node) => node.position.x))].sort(
      (left, right) => left - right,
    );
    expect(columnXs).toEqual([0, 460, 920]);
  });

  it("says nothing and reports loading when a revisit reloads the cached map", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { servers: [], connections: [] } });
    const firstVisit = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(firstVisit.result.current.emptyState).toBe("no-servers"));
    firstVisit.unmount();

    vi.mocked(apiClient.get).mockImplementation(() => new Promise(() => {}));
    const secondVisit = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(secondVisit.result.current.isLoading).toBe(true));
    await settle();
    expect(secondVisit.result.current.emptyState).toBeNull();
    expect(secondVisit.result.current.nodes).toEqual([]);
  });

  it("says nothing when the reload of the cached map fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(apiClient.get).mockResolvedValue({ data: { servers: [], connections: [] } });
    const firstVisit = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(firstVisit.result.current.emptyState).toBe("no-servers"));
    firstVisit.unmount();

    vi.mocked(apiClient.get).mockRejectedValue(new Error("topology map unavailable"));
    const secondVisit = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(vi.mocked(apiClient.get).mock.calls.length).toBe(2));
    await settle(50);
    expect(secondVisit.result.current.emptyState).toBeNull();
    errorSpy.mockRestore();
  });

  it("names no servers recorded when the revisit's empty answer arrives", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { servers: [], connections: [] } });
    const firstVisit = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(firstVisit.result.current.emptyState).toBe("no-servers"));
    firstVisit.unmount();

    let resolveSecond!: (value: { data: any }) => void;
    vi.mocked(apiClient.get).mockImplementation(
      () => new Promise<{ data: any }>((resolve) => { resolveSecond = resolve; }),
    );
    const secondVisit = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(secondVisit.result.current.isLoading).toBe(true));
    expect(secondVisit.result.current.emptyState).toBeNull();

    await act(async () => {
      resolveSecond({ data: { servers: [], connections: [] } });
    });
    await waitFor(() => expect(secondVisit.result.current.emptyState).toBe("no-servers"));
  });
});
