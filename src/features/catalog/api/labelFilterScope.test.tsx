import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import apiClient from "@/shared/api/client";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";
import { useServers } from "@/hooks/queries/useServers";
import { useDatacenters } from "@/hooks/queries/useDatacenters";
import { useAppPalette } from "@/features/dependency-graph/hooks/useAppPalette";
import { AppTable } from "@/features/inventory/components/AppTable";
import { RegisterModal } from "@/features/inventory/components/RegisterModal";

/**
 * Review point 1 and 2: the chosen label narrows the Servers and Applications tables, while
 * datacenter lists, the register dialog's server picker and the dependency app palette keep
 * listing everything. Both tables read the one choice held in the catalog filters.
 */

vi.mock("@/shared/api/client", () => ({
  default: { get: vi.fn(), post: vi.fn() },
}));

const LABEL_ENV_PROD = "11111111-1111-4111-8111-111111111111";
const emptyPage = { data: { items: [], nextCursor: null, hasNextPage: false } };

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function wrapperWith(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <CatalogAccessProvider principalId="user-1" initialFilters={{ ownerUserId: null, labelIds: [LABEL_ENV_PROD] }}>
        {children}
      </CatalogAccessProvider>
    </QueryClientProvider>
  );
}

const callsTo = (url: string) =>
  vi.mocked(apiClient.get).mock.calls.filter(([calledUrl]) => calledUrl === url);

describe("label filter scope", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === "/api/v1/external-services") return { data: [] };
      return emptyPage;
    });
  });

  it("sends the chosen label ids with the servers list", async () => {
    renderHook(() => useServers(), { wrapper: wrapperWith(client()) });

    await waitFor(() => expect(callsTo("/api/v1/servers")).toHaveLength(1));
    expect(callsTo("/api/v1/servers")[0][1]).toEqual(expect.objectContaining({
      params: expect.objectContaining({ labelIds: [LABEL_ENV_PROD] }),
    }));
  });

  it("keeps the datacenter list and the dependency app palette unfiltered", async () => {
    renderHook(() => {
      useDatacenters();
      useAppPalette();
    }, { wrapper: wrapperWith(client()) });

    await waitFor(() => expect(callsTo("/api/v1/datacenters")).toHaveLength(1));
    await waitFor(() => expect(callsTo("/api/v1/applications")).toHaveLength(1));

    for (const [url, config] of [
      ...callsTo("/api/v1/datacenters"),
      ...callsTo("/api/v1/applications"),
    ] as Array<[string, { params?: Record<string, unknown> } | undefined]>) {
      expect(config?.params?.labelIds, `${url} must not carry the table's label filter`).toBeUndefined();
    }
  });

  it("makes the Applications table follow the same choice as Servers", async () => {
    render(
      <QueryClientProvider client={client()}>
        <MemoryRouter>
          <CatalogAccessProvider principalId="user-1" initialFilters={{ ownerUserId: null, labelIds: [LABEL_ENV_PROD] }}>
            <AppTable
              onEditClick={vi.fn()}
              onMigrateClick={vi.fn()}
              onDeleteClick={vi.fn()}
              onSelectResult={vi.fn()}
              onClearFilter={vi.fn()}
            />
          </CatalogAccessProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(callsTo("/api/v1/applications").length).toBeGreaterThan(0));
    expect(callsTo("/api/v1/applications")[0][1]).toEqual(expect.objectContaining({
      params: expect.objectContaining({ labelIds: [LABEL_ENV_PROD] }),
    }));
  });

  it("keeps offering a server without the chosen label in the register dialog", async () => {
    const plainServer = { id: "srv-plain", hostname: "plain-node-01", ipAddress: "10.0.0.9" };
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === "/api/v1/datacenters") return emptyPage;
      if (url === "/api/v1/servers") return { data: [plainServer] };
      return emptyPage;
    });

    render(
      <QueryClientProvider client={client()}>
        <MemoryRouter>
          <CatalogAccessProvider principalId="user-1" initialFilters={{ ownerUserId: null, labelIds: [LABEL_ENV_PROD] }}>
            <RegisterModal onClose={vi.fn()} defaultMode="app" />
          </CatalogAccessProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const field = screen.getByRole("combobox", { name: /Select Server/i });
    fireEvent.change(field, { target: { value: "plain" } });

    expect(await screen.findByRole("option", { name: /plain-node-01/ })).toBeDefined();
    for (const [, config] of callsTo("/api/v1/servers") as Array<[string, { params?: Record<string, unknown> } | undefined]>) {
      expect(config?.params?.labelIds, "the register dialog must list every server").toBeUndefined();
    }
  });
});
