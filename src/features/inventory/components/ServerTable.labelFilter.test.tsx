import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { ServerTable } from "@/features/inventory/components/ServerTable";
import apiClient from "@/shared/api/client";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";

/**
 * Review points 6, 7 and 8: the empty text names the label filter and clears it, a refused
 * request shows a message, no empty sentence flashes while the filtered list loads, and select
 * all follows the filtered rows.
 */

vi.mock("@/shared/api/client", () => ({ default: { get: vi.fn() } }));

const LABEL_EDGE = "lbl-edge";
const labelFixtures = [{ id: LABEL_EDGE, key: "tier", value: "edge", kind: "business", isProtected: false }];
const emptyPage = { items: [], nextCursor: null, hasNextPage: false };

const serverA = { id: "srv-a", ipAddress: "10.0.0.1", hostname: "unfiltered-01", osType: "Ubuntu", environment: "Production", status: "Active" };
const serverB = { id: "srv-b", ipAddress: "10.0.0.2", hostname: "edge-01", osType: "Ubuntu", environment: "Production", status: "Active" };

type ServersResponder = (config: { params?: Record<string, unknown> } | undefined) => Promise<unknown>;

function mockApi(servers: ServersResponder, labels = labelFixtures) {
  vi.mocked(apiClient.get).mockImplementation((url: string, config?: unknown) => {
    const callConfig = config as { params?: Record<string, unknown> } | undefined;
    if (url === "/api/v1/datacenters") return Promise.resolve({ data: [] });
    if (url === "/api/v1/labels") return Promise.resolve({ data: { items: labels, nextCursor: null, hasNextPage: false } });
    if (url === "/api/v1/servers") return servers(callConfig) as Promise<never>;
    return Promise.resolve({ data: [] });
  });
}

const serverCalls = () =>
  vi.mocked(apiClient.get).mock.calls.filter(([url]) => url === "/api/v1/servers") as unknown as Array<[string, { params?: Record<string, unknown> } | undefined]>;

function renderTable(options: {
  labelIds?: string[];
  isSelectionMode?: boolean;
  onSelectAll?: (ids: string[]) => void;
}) {
  const toolbarEl = document.createElement("div");
  document.body.appendChild(toolbarEl);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CatalogAccessProvider principalId="user-1" initialFilters={{ ownerUserId: null, labelIds: options.labelIds ?? [] }}>
          <ServerTable
            onEditClick={vi.fn()}
            onMigrateClick={vi.fn()}
            onDeleteClick={vi.fn()}
            onSelectResult={vi.fn()}
            onClearFilter={vi.fn()}
            isSelectionMode={options.isSelectionMode}
            onSelectAll={options.onSelectAll}
            toolbarEl={toolbarEl}
          />
        </CatalogAccessProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("ServerTable under the label filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("names the label filter in the empty text and clears it", async () => {
    mockApi(async (config) => ({ data: config?.params?.labelIds ? emptyPage : { ...emptyPage, items: [serverA] } }));
    renderTable({ labelIds: [LABEL_EDGE] });

    expect(await screen.findByText(/No servers match these labels\./)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Clear labels" }));

    await waitFor(() => expect(serverCalls().length).toBeGreaterThan(1));
    const last = serverCalls()[serverCalls().length - 1][1];
    expect(last?.params?.labelIds, "clearing the labels must drop the filter from the request").toBeUndefined();
    expect(await screen.findByText("unfiltered-01")).toBeDefined();
  });

  it("shows a loading state and never flashes the empty text while the filtered list loads", async () => {
    mockApi(() => new Promise(() => {}));
    const view = renderTable({ labelIds: [LABEL_EDGE] });

    await waitFor(() => expect(serverCalls().length).toBeGreaterThan(0));
    expect(screen.queryByText(/No servers match these labels\./)).toBeNull();
    expect(screen.queryByText("No servers recorded yet.")).toBeNull();
    expect(view.container.querySelector(".animate-pulse"), "a loading skeleton stands in for the table").not.toBeNull();
  });

  it("shows a message when the filtered request is refused", async () => {
    mockApi(async () => Promise.reject(Object.assign(new Error("Request failed with status code 400"), {
      response: { status: 400, data: { message: "labelIds is invalid" } },
    })));
    renderTable({ labelIds: [LABEL_EDGE] });

    expect(await screen.findByText(/Could not load servers/)).toBeDefined();
    expect(screen.queryByText(/No servers match these labels\./)).toBeNull();
  });

  it("selects all rows of the filtered result", async () => {
    mockApi(async (config) => ({
      data: {
        items: config?.params?.labelIds ? [serverB] : [serverA, serverB],
        nextCursor: null,
        hasNextPage: false,
      },
    }));
    const onSelectAll = vi.fn();
    const view = renderTable({ labelIds: [LABEL_EDGE], isSelectionMode: true, onSelectAll });

    expect(await screen.findByText("edge-01")).toBeDefined();
    expect(screen.queryByText("unfiltered-01")).toBeNull();

    const selectAll = view.container.querySelector("thead th div");
    expect(selectAll).not.toBeNull();
    fireEvent.click(selectAll!);

    await waitFor(() => expect(onSelectAll).toHaveBeenCalledWith(["srv-b"]));
  });
});
