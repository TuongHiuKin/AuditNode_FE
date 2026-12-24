import { renderHook, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReactFlowProvider } from "@xyflow/react";
import React from "react";
import apiClient from "@/shared/api/client";
import { useDependencyLogic } from "@/features/dependency-graph/hooks/useDependencyLogic";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";

/**
 * FE-224 review point 2: a service dropped into the external column takes the first free row of
 * that column; a drop elsewhere stays under the pointer (`graph-palette-focus.spec.ts` pins the
 * pointer place).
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

function dropEvent(serviceId: string, x: number, y: number) {
  return {
    preventDefault: vi.fn(),
    clientX: x,
    clientY: y,
    dataTransfer: { getData: (type: string) => (type === "external-service/reactflow" ? serviceId : "") },
  } as unknown as React.DragEvent;
}

describe("FE-224 an external service dropped from the palette", () => {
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
    flowMocks.screenToFlowPosition.mockImplementation(({ x, y }: { x: number; y: number }) => ({ x, y }));
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  function mockBackend() {
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/topology/map") {
        return Promise.resolve({
          data: {
            servers: [serverDto("srv-1", 1)],
            externalServices: [externalDto("svc-1", "Stripe"), externalDto("svc-2", "SendGrid")],
            connections: [],
          },
        });
      }
      if (url === "/api/v1/topology/state") return Promise.resolve({ data: { version: 1, nodes: [], edges: [] } });
      if (url === "/api/v1/external-services") {
        return Promise.resolve({
          data: [
            externalDto("svc-1", "Stripe"),
            externalDto("svc-2", "SendGrid"),
            externalDto("svc-3", "Twilio"),
            externalDto("svc-4", "Slack"),
          ],
        });
      }
      if (url === "/api/v1/applications" || url === "/api/v1/servers" || url === "/api/v1/datacenters") {
        return Promise.resolve(emptyCatalog);
      }
      return Promise.reject(new Error(`Unknown URL: ${url}`));
    });
  }

  const positionOf = (nodes: ReturnType<typeof useDependencyLogic>["nodes"], id: string) =>
    nodes.find((node) => node.id === id)?.position;

  it("keeps a drop in an empty spot under the pointer", async () => {
    mockBackend();
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "externalServiceNode")).toHaveLength(2));
    await waitFor(() => expect(result.current.availableExternalServices).toHaveLength(4));

    act(() => { result.current.onDrop(dropEvent("svc-4", 200, 500)); });
    await waitFor(() => expect(positionOf(result.current.nodes, "external-svc-4")).toBeTruthy());

    expect(positionOf(result.current.nodes, "external-svc-4"), "the pointer place minus the grab offset")
      .toEqual({ x: 200 - 110, y: 500 - 30 });
  });

  it("takes the first free row of the column when the drop lands in the column", async () => {
    mockBackend();
    const { result } = renderHook(() => useDependencyLogic(), { wrapper });
    await waitFor(() => expect(result.current.nodes.filter((node) => node.type === "externalServiceNode")).toHaveLength(2));
    await waitFor(() => expect(result.current.availableExternalServices).toHaveLength(4));
    expect(positionOf(result.current.nodes, "external-svc-1"), "precondition: the column starts beside srv-1")
      .toEqual({ x: 520, y: 120 });
    expect(positionOf(result.current.nodes, "external-svc-2")).toEqual({ x: 520, y: 230 });

    // The pointer lands on top of Stripe (520, 120).
    act(() => { result.current.onDrop(dropEvent("svc-3", 630, 150)); });
    await waitFor(() => expect(positionOf(result.current.nodes, "external-svc-3")).toBeTruthy());

    expect(positionOf(result.current.nodes, "external-svc-3"), "rows 0 and 1 are taken, so row 2")
      .toEqual({ x: 520, y: 340 });
  });
});
