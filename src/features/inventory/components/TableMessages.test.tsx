import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AxiosError } from "axios";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { ServerTable } from "@/features/inventory/components/ServerTable";
import { AppTable } from "@/features/inventory/components/AppTable";
import apiClient from "@/shared/api/client";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";

/**
 * Review points 5 and 6: a refused request names the error message and offers "Clear labels";
 * the empty text tells a hidden loaded row from an empty answer and mentions rows still to load.
 */

vi.mock("@/shared/api/client", () => ({ default: { get: vi.fn() } }));

const LABEL_EDGE = "lbl-edge";
const labelFixtures = [{ id: LABEL_EDGE, key: "tier", value: "edge", kind: "business", isProtected: false }];
const capabilities = {
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: true,
  canManageGrants: true,
};
const serverA = {
  id: "srv-a",
  ipAddress: "10.0.0.1",
  hostname: "alpha-01",
  osType: "Ubuntu",
  environment: "Production",
  status: "Active",
  labels: [],
  ownerUserId: "user-1",
  effectivePermission: "owner",
  sharedLabelIds: [],
  capabilities,
};
const appA = {
  id: "app-a",
  appCode: "APP-A",
  appName: "alpha-app",
  ownerTeam: "Core",
  risk: "Low",
  techStack: "TypeScript",
  labels: [],
  servers: [],
  ownerUserId: "user-1",
  effectivePermission: "owner",
  sharedLabelIds: [],
  capabilities,
};

function refusedError(message: string) {
  return new AxiosError(
    "Request failed with status code 400",
    "ERR_BAD_REQUEST",
    undefined,
    undefined,
    { status: 400, statusText: "Bad Request", data: { message }, headers: {}, config: {} } as never,
  );
}

type CallConfig = { params?: Record<string, unknown> } | undefined;

function mockApi(servers: (config: CallConfig) => Promise<unknown>, applications: (config: CallConfig) => Promise<unknown>) {
  vi.mocked(apiClient.get).mockImplementation((url: string, config?: unknown) => {
    const callConfig = config as CallConfig;
    if (url === "/api/v1/datacenters") return Promise.resolve({ data: [] });
    if (url === "/api/v1/labels") return Promise.resolve({ data: { items: labelFixtures, nextCursor: null, hasNextPage: false } });
    if (url === "/api/v1/servers") return servers(callConfig) as Promise<never>;
    if (url === "/api/v1/applications") return applications(callConfig) as Promise<never>;
    return Promise.resolve({ data: [] });
  });
}

const callsTo = (url: string) =>
  vi.mocked(apiClient.get).mock.calls.filter(([calledUrl]) => calledUrl === url) as unknown as Array<[string, CallConfig]>;
const emptyPage = { items: [], nextCursor: null, hasNextPage: false };

function renderTable(kind: "servers" | "applications", labelIds: string[] = []) {
  const toolbarEl = document.createElement("div");
  document.body.appendChild(toolbarEl);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const shared = {
    onEditClick: vi.fn(),
    onMigrateClick: vi.fn(),
    onDeleteClick: vi.fn(),
    onSelectResult: vi.fn(),
    onClearFilter: vi.fn(),
    toolbarEl,
  };
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CatalogAccessProvider principalId="user-1" initialFilters={{ ownerUserId: null, labelIds }}>
          {kind === "servers" ? <ServerTable {...shared} /> : <AppTable {...shared} />}
        </CatalogAccessProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("table messages under the label filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("shows the refused request's own message on Servers with a way to clear the labels", async () => {
    mockApi(
      async (config) => (config?.params?.labelIds ? Promise.reject(refusedError("labelIds is invalid")) : { data: { items: [serverA], nextCursor: null, hasNextPage: false } }),
      async () => ({ data: emptyPage }),
    );
    renderTable("servers", [LABEL_EDGE]);

    expect(await screen.findByText(/Could not load servers: labelIds is invalid/)).toBeDefined();
    expect(screen.queryByText(/may be unreachable/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Clear labels" }));
    await waitFor(() => expect(callsTo("/api/v1/servers").length).toBeGreaterThan(1));
    const serverRequests = callsTo("/api/v1/servers");
    expect(serverRequests[serverRequests.length - 1]?.[1]?.params?.labelIds).toBeUndefined();
    expect(await screen.findByText("alpha-01")).toBeDefined();
  });

  it("shows the refused request's own message on Applications with a way to clear the labels", async () => {
    mockApi(
      async () => ({ data: emptyPage }),
      async (config) => (config?.params?.labelIds ? Promise.reject(refusedError("Invalid label filter")) : { data: { items: [appA], nextCursor: null, hasNextPage: false } }),
    );
    renderTable("applications", [LABEL_EDGE]);

    expect(await screen.findByText(/Could not load applications: Invalid label filter/)).toBeDefined();
    expect(screen.queryByText(/may be unreachable/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Clear labels" }));
    await waitFor(() => expect(callsTo("/api/v1/applications").length).toBeGreaterThan(1));
    const appRequests = callsTo("/api/v1/applications");
    expect(appRequests[appRequests.length - 1]?.[1]?.params?.labelIds).toBeUndefined();
    expect(await screen.findByText("alpha-app")).toBeDefined();
  });

  it("keeps the label text for an empty answer on Applications", async () => {
    mockApi(async () => ({ data: emptyPage }), async () => ({ data: emptyPage }));
    renderTable("applications", [LABEL_EDGE]);

    expect(await screen.findByText(/No applications match these labels\./)).toBeDefined();
    expect(screen.getByRole("button", { name: "Clear labels" })).toBeDefined();
  });

  it("says the current filters hide loaded rows on Servers, with no more-page note when the page is last", async () => {
    mockApi(
      async () => ({ data: { items: [serverA], nextCursor: null, hasNextPage: false } }),
      async () => ({ data: emptyPage }),
    );
    renderTable("servers", [LABEL_EDGE]);
    expect(await screen.findByText("alpha-01")).toBeDefined();

    fireEvent.change(screen.getByPlaceholderText("Filter results..."), { target: { value: "zzz" } });

    expect(await screen.findByText("No servers match the current filters.")).toBeDefined();
    expect(screen.queryByText(/No servers match these labels\./)).toBeNull();
    expect(screen.queryByText(/More rows can be loaded/)).toBeNull();
  });

  it("mentions rows still to load when a later page exists on Servers", async () => {
    mockApi(
      async () => ({ data: { items: [serverA], nextCursor: "cursor-2", hasNextPage: true } }),
      async () => ({ data: emptyPage }),
    );
    renderTable("servers", [LABEL_EDGE]);
    expect(await screen.findByText("alpha-01")).toBeDefined();

    fireEvent.change(screen.getByPlaceholderText("Filter results..."), { target: { value: "zzz" } });

    expect(await screen.findByText(/No servers match the current filters\. More rows can be loaded\./)).toBeDefined();
    expect(screen.queryByText(/No servers match these labels\./)).toBeNull();
  });

  it("says the current filters hide loaded rows on Applications and mentions a later page", async () => {
    mockApi(
      async () => ({ data: emptyPage }),
      async () => ({ data: { items: [appA], nextCursor: "cursor-2", hasNextPage: true } }),
    );
    renderTable("applications", [LABEL_EDGE]);
    expect(await screen.findByText("alpha-app")).toBeDefined();

    fireEvent.change(screen.getByPlaceholderText("Filter results..."), { target: { value: "zzz" } });

    expect(await screen.findByText(/No applications match the current filters\. More rows can be loaded\./)).toBeDefined();
    expect(screen.queryByText(/No applications match these labels\./)).toBeNull();
  });
});
