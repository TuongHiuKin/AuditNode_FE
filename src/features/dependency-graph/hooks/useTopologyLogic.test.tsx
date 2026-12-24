import { renderHook, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useTopologyLogic } from "@/features/dependency-graph/hooks/useTopologyLogic";
import apiClient from "@/shared/api/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NodeChangeset, ReactFlowProvider, type Node as FlowNode } from "@xyflow/react";
import React from "react";
import { CatalogAccessProvider, useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";

vi.mock("@/shared/api/client", () => ({
  default: { get: vi.fn() },
}));

vi.mock("@xyflow/react", async () => {
  const actual = await vi.importActual("@xyflow/react");
  return {
    ...actual,
    useReactFlow: () => ({
      fitView: vi.fn(),
      screenToFlowPosition: vi.fn(({ x, y }) => ({ x, y })),
      setCenter: vi.fn(),
      getNodes: vi.fn(() => []),
    }),
  };
});

const createTestQueryClient = () => new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

describe("useTopologyLogic (Isolated)", () => {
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
        <ReactFlowProvider>{children}</ReactFlowProvider>
      </CatalogAccessProvider>
    </QueryClientProvider>
  );

  it("calculates symmetric grid positions for servers", async () => {
    const mockData = {
      servers: [
        { id: "s1", serverId: "s1", hostname: "h1", ipAddress: "i1", labels: [], applications: [] },
        { id: "s2", serverId: "s2", hostname: "h2", ipAddress: "i2", labels: [], applications: [] },
      ],
      connections: [],
    };

    vi.mocked(apiClient.get).mockResolvedValue({ data: mockData });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });

    await waitFor(() => {
      expect(result.current.nodes.length).toBe(2);
    });

    const srv1 = result.current.nodes.find(n => n.id === "s1");
    const srv2 = result.current.nodes.find(n => n.id === "s2");

    expect(srv1?.position.x).toBe(0);
    expect(srv2?.position.x).toBe(280 + 60); // width + gap
  });

  it("opens panel strictly on double click (mocked via logic test)", async () => {
    const mockData = {
      servers: [{ id: "s1", serverId: "s1", hostname: "h1", ipAddress: "i1", labels: [], applications: [] }],
      connections: [],
    };
    vi.mocked(apiClient.get).mockResolvedValue({ data: mockData });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });

    await waitFor(() => expect(result.current.nodes.length).toBeGreaterThan(0));

    // Single click (selection change) should not set rightPanelData
    act(() => {
        result.current.onSelectionChange({ nodes: [result.current.nodes[0]] } as any);
    });
    expect(result.current.rightPanelData).toBeNull();

    // Double click should set rightPanelData
    act(() => {
        result.current.onNodeDoubleClick({} as any, result.current.nodes[0]);
    });
    expect(result.current.rightPanelData).not.toBeNull();
  });

  it("highlights nodes based on appSearchQuery", async () => {
    const mockData = {
      servers: [
        { id: "s1", serverId: "s1", hostname: "h1", ipAddress: "i1", labels: [], applications: [{ id: "m1", appId: "a1", serverId: "s1", portMappingId: "m1", name: "Auth Service", port: 8080, protocol: "HTTP" }] },
        { id: "s2", serverId: "s2", hostname: "h2", ipAddress: "i2", labels: [], applications: [{ id: "m2", appId: "a2", serverId: "s2", portMappingId: "m2", name: "Payment Service", port: 9090, protocol: "HTTP" }] },
      ],
      connections: [],
    };
    vi.mocked(apiClient.get).mockResolvedValue({ data: mockData });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });

    await waitFor(() => expect(result.current.nodes.length).toBe(2));

    // Search for "Auth" (App match)
    act(() => {
      result.current.setAppSearchQuery("Auth");
    });

    // Wait for useEffect to trigger
    await waitFor(() => {
      const s1 = result.current.nodes.find(n => n.id === "s1");
      const s2 = result.current.nodes.find(n => n.id === "s2");
      expect(s1?.style?.opacity).toBe(1);
      expect(s2?.style?.opacity).toBe(0.3);
    });

    // Search for "h2" (Server hostname match)
    act(() => {
      result.current.setAppSearchQuery("h2");
    });

    await waitFor(() => {
      const s1 = result.current.nodes.find(n => n.id === "s1");
      const s2 = result.current.nodes.find(n => n.id === "s2");
      expect(s1?.style?.opacity).toBe(0.3);
      expect(s2?.style?.opacity).toBe(1);
    });

    // Clear search
    act(() => {
      result.current.setAppSearchQuery("");
    });

    await waitFor(() => {
      expect(result.current.nodes.every(n => n.style?.opacity === 1)).toBe(true);
    });
  });

  it("renders an external service as its own node type, placed right of the server grid", async () => {
    const mockData = {
      servers: [
        { id: "s1", serverId: "s1", hostname: "h1", ipAddress: "i1", labels: [], applications: [] },
      ],
      externalServices: [
        {
          id: "stripe-1",
          name: "Stripe",
          kind: "payment",
          provider: "Stripe",
          endpoint: "https://api.stripe.com",
          protocol: "https",
          port: 443,
          environment: "Production",
          dependentApplicationCount: 2,
        },
      ],
      connections: [],
    };

    vi.mocked(apiClient.get).mockResolvedValue({ data: mockData });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });

    await waitFor(() => expect(result.current.nodes.length).toBe(2));

    const server = result.current.nodes.find(n => n.id === "s1");
    const external = result.current.nodes.find(n => n.id === "topology-external-stripe-1");

    expect(external?.type).toBe("topologyExternalServiceNode");
    expect((external?.data as any).service.name).toBe("Stripe");
    // The server keeps the grid origin and the external column clears the server's right edge.
    expect(server?.position.x).toBe(0);
    expect(external!.position.x).toBeGreaterThan(280);
  });

  it("an external service does not add edges — topology is an inventory, not a dependency graph", async () => {
    const mockData = {
      servers: [
        { id: "s1", serverId: "s1", hostname: "h1", ipAddress: "i1", labels: [], applications: [] },
      ],
      externalServices: [
        {
          id: "stripe-1",
          name: "Stripe",
          kind: "payment",
          provider: null,
          endpoint: null,
          protocol: null,
          port: null,
          environment: "Production",
          dependentApplicationCount: 1,
        },
      ],
      connections: [
        { id: "c1", sourceAppId: "app-1", externalServiceId: "stripe-1", externalServiceName: "Stripe" },
      ],
    };

    vi.mocked(apiClient.get).mockResolvedValue({ data: mockData });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });

    await waitFor(() => expect(result.current.nodes.length).toBe(2));
    expect(result.current.edges).toEqual([]);
  });

  it("keeps external services through the re-layout that runs when a server expands", async () => {
    const mockData = {
      servers: [
        { id: "s1", serverId: "s1", hostname: "h1", ipAddress: "i1", labels: [], applications: [] },
      ],
      externalServices: [
        {
          id: "stripe-1",
          name: "Stripe",
          kind: "payment",
          provider: null,
          endpoint: null,
          protocol: null,
          port: null,
          environment: "Production",
          dependentApplicationCount: 3,
        },
      ],
      connections: [],
    };

    vi.mocked(apiClient.get).mockResolvedValue({ data: mockData });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.length).toBe(2));

    // Expanding a server changes its width, which triggers performLayout again. A layout that
    // only returned servers would silently drop the external node here.
    act(() => {
      result.current.onNodesChange(new NodeChangeset([{ id: "s1", type: "dimensions", dimensions: { width: 400, height: 260 } }]));
    });

    await waitFor(() => {
      expect(result.current.nodes.some(n => n.id === "s1")).toBe(true);
    });
    expect(result.current.nodes.some(n => n.id === "topology-external-stripe-1")).toBe(true);
  });

  it("clears immediately and ignores a late topology response from the previous owner", async () => {
    let resolveA!: (value: { data: any }) => void;
    let resolveB!: (value: { data: any }) => void;
    const requestA = new Promise<{ data: any }>((resolve) => { resolveA = resolve; });
    const requestB = new Promise<{ data: any }>((resolve) => { resolveB = resolve; });
    let calls = 0;
    vi.mocked(apiClient.get).mockImplementation(() => ++calls === 1 ? requestA : requestB);
    const graph = (serverId: string) => ({
      servers: [{ serverId, hostname: serverId, ipAddress: "10.0.0.1", applications: [] }],
      connections: [],
    });
    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(calls).toBe(1));

    act(() => { setCatalogOwner(ownerB); });
    expect(result.current.nodes).toEqual([]);
    await waitFor(() => expect(calls).toBe(2));
    await act(async () => { resolveB({ data: graph("server-b") }); });
    await waitFor(() => expect(result.current.nodes.some((node) => node.id === "server-b")).toBe(true));
    await act(async () => { resolveA({ data: graph("server-a") }); });

    expect(result.current.nodes.some((node) => node.id === "server-a")).toBe(false);
    expect(result.current.nodes.some((node) => node.id === "server-b")).toBe(true);
    expect(vi.mocked(apiClient.get).mock.calls.every(([, config]) => config?.signal instanceof AbortSignal)).toBe(true);
  });

  // ── FE-216: every server on the map, expanded when it has applications ──

  const serverWithApps = (id: string, appCount: number, environment = "Production") => ({
    id,
    serverId: id,
    hostname: `${id}-host`,
    ipAddress: "10.0.0.1",
    environment,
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

  const mapCalls = () =>
    vi.mocked(apiClient.get).mock.calls.filter(([url]) => url === "/api/v1/topology/map");

  const nodeById = (nodes: FlowNode[], id: string) => nodes.find((node) => node.id === id)!;

  /**
   * The expanded box `TopologyServerNode` draws: 400 wide, `max(200, 100 + rows * 72 + 16)` tall
   * for `rows = ceil(appCount / 2)` (TopologyServerNode.tsx toggleExpand).
   */
  const expandedHeightFor = (appCount: number) => Math.max(200, 100 + Math.ceil(appCount / 2) * 72 + 16);

  type Box = { x: number; y: number; width: number; height: number };

  // Collapsed boxes are drawn 280x80; expanded boxes take `data.width` / `data.height`.
  const serverBox = (node: FlowNode): Box => {
    const data = node.data as any;
    return {
      x: node.position.x,
      y: node.position.y,
      width: data.isExpanded ? data.width : 280,
      height: data.isExpanded ? data.height : 80,
    };
  };

  const externalBox = (node: FlowNode): Box => ({ x: node.position.x, y: node.position.y, width: 280, height: 80 });

  const boxOverlaps = (left: Box, right: Box) =>
    left.x < right.x + right.width
    && left.x + left.width > right.x
    && left.y < right.y + right.height
    && left.y + left.height > right.y;

  const formatBox = (box: Box) => `x=${box.x} y=${box.y} w=${box.width} h=${box.height}`;

  it("opens on All and asks the map without an environment", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { servers: [serverWithApps("s-one", 1)], connections: [] },
    });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.length).toBe(1));

    expect(result.current.selectedEnv).toBe("All");
    const calls = mapCalls();
    expect(calls.length).toBe(1);
    const config = calls[0][1] as any;
    expect(config?.params?.environment).toBeUndefined();
    expect(config?.params?.datacenterId).toBeUndefined();
  });

  it("asks the API for Staging when Staging is selected", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { servers: [serverWithApps("s-one", 1)], connections: [] },
    });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.length).toBe(1));

    act(() => {
      result.current.setSelectedEnv("Staging");
    });

    await waitFor(() => {
      const environments = mapCalls().map(([, config]) => (config as any)?.params?.environment);
      expect(environments).toContain("Staging");
    });
  });

  it("starts a server that has applications expanded and a server without applications collapsed", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { servers: [serverWithApps("s-three", 3), serverWithApps("s-none", 0)], connections: [] },
    });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.length).toBe(2));

    const withApps = nodeById(result.current.nodes, "s-three").data as any;
    expect(withApps.isExpanded).toBe(true);
    expect(withApps.width).toBe(400);
    expect(withApps.height).toBe(expandedHeightFor(3));

    const withoutApps = nodeById(result.current.nodes, "s-none").data as any;
    expect(withoutApps.isExpanded).toBe(false);
    expect(withoutApps.height).toBe(80);
  });

  it("keeps the user's fold and unfold choices when the data loads again", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { servers: [serverWithApps("s-three", 3), serverWithApps("s-none", 0)], connections: [] },
    });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.length).toBe(2));
    expect((nodeById(result.current.nodes, "s-three").data as any).isExpanded).toBe(true);

    // What a click on a box does: `useReactFlow().setNodes` arrives here as a replace change.
    const fold = nodeById(result.current.nodes, "s-three");
    const unfold = nodeById(result.current.nodes, "s-none");
    act(() => {
      result.current.onNodesChange(new NodeChangeset([
        { id: "s-three", type: "replace", item: { ...fold, data: { ...(fold.data as any), isExpanded: false, width: 280, height: 80 } } },
      ]));
    });
    act(() => {
      result.current.onNodesChange(new NodeChangeset([
        { id: "s-none", type: "replace", item: { ...unfold, data: { ...(unfold.data as any), isExpanded: true, width: 400, height: 200 } } },
      ]));
    });

    await waitFor(() => {
      expect((nodeById(result.current.nodes, "s-three").data as any).isExpanded).toBe(false);
      expect((nodeById(result.current.nodes, "s-none").data as any).isExpanded).toBe(true);
    });

    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() => expect(mapCalls().length).toBe(2));
    await waitFor(() => {
      expect((nodeById(result.current.nodes, "s-three").data as any).isExpanded).toBe(false);
      expect((nodeById(result.current.nodes, "s-none").data as any).isExpanded).toBe(true);
    });
  });

  it("lays out seven servers with 0 to 9 applications without overlap and keeps external services clear", async () => {
    const counts = [0, 1, 2, 3, 5, 7, 9];
    const servers = counts.map((count, index) => serverWithApps(`s-${index}-apps-${count}`, count));
    vi.mocked(apiClient.get).mockResolvedValue({
      data: {
        servers,
        externalServices: [
          {
            id: "payments-gateway",
            name: "Payments Gateway",
            kind: "payment",
            provider: "AcmePay",
            endpoint: "https://pay.acme.test",
            protocol: "https",
            port: 443,
            environment: "Production",
            dependentApplicationCount: 2,
          },
        ],
        connections: [],
      },
    });

    const { result } = renderHook(() => useTopologyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.length).toBe(8));

    const grid = result.current.nodes.filter((node) => node.type === "topologyServerNode");
    const externals = result.current.nodes.filter((node) => node.type === "topologyExternalServiceNode");
    const problems: string[] = [];

    for (const server of grid) {
      const data = server.data as any;
      const count = (data.apps ?? []).length;
      if (count > 0) {
        if (!data.isExpanded) {
          problems.push(`server ${server.id} has ${count} applications but starts collapsed`);
          continue;
        }
        const needed = expandedHeightFor(count);
        if (data.height < needed) {
          problems.push(`server ${server.id} is ${data.height} tall but its ${count} applications need ${needed}`);
        }
      } else if (data.isExpanded) {
        problems.push(`server ${server.id} has no applications but starts expanded`);
      }
    }

    for (let i = 0; i < grid.length; i += 1) {
      for (let j = i + 1; j < grid.length; j += 1) {
        const left = serverBox(grid[i]);
        const right = serverBox(grid[j]);
        if (boxOverlaps(left, right)) {
          problems.push(`server ${grid[i].id} [${formatBox(left)}] overlaps server ${grid[j].id} [${formatBox(right)}]`);
        }
      }
    }

    for (const external of externals) {
      const externalRect = externalBox(external);
      for (const server of grid) {
        const rect = serverBox(server);
        if (boxOverlaps(rect, externalRect)) {
          problems.push(`external service ${external.id} [${formatBox(externalRect)}] overlaps server ${server.id} [${formatBox(rect)}]`);
        }
      }
    }

    expect(problems).toEqual([]);
  });
});
