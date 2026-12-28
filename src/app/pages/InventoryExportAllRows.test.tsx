import { render, screen, waitFor, fireEvent, within, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { InventoryLayout } from "@/app/pages/InventoryLayout";
import { Inventory } from "@/app/pages/Inventory";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";
import type { CatalogFilters } from "@/shared/catalog/types";
import apiClient from "@/shared/api/client";
import { exportToCSV, exportToExcel } from "@/shared/utils/exportUtils";

vi.mock("@/app/hooks/useHeader", () => ({
  useHeader: () => ({ setHeader: vi.fn() }),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/shared/utils/exportUtils", () => ({
  exportToCSV: vi.fn(),
  exportToExcel: vi.fn(),
}));

vi.mock("@/shared/api/client", () => ({
  default: {
    get: vi.fn(),
    put: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    interceptors: {
      request: { use: vi.fn(), eject: vi.fn() },
      response: { use: vi.fn(), eject: vi.fn() },
    },
  },
}));

/**
 * "Export all matching rows" on the Servers and Applications tabs: the button of the export
 * selection mode walks every page of the list route with the filters the table request uses,
 * keeps the rows the table's browser filters keep, and writes the file through the same export
 * mappers as the selection export.
 *
 * The API is mocked with a small catalog whose list routes answer two rows per page and filter
 * by view, shared owner and labels, so the pages and the filter arithmetic are the test's own.
 */

type Capabilities = {
  canRead: boolean;
  canEditProperties: boolean;
  canCreate: boolean;
  canDelete: boolean;
  canChangeLabels: boolean;
  canChangeOwner: boolean;
  canManageGrants: boolean;
};

const OWNER: Capabilities = {
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: false,
  canManageGrants: true,
};

const VIEWER: Capabilities = {
  ...OWNER,
  canEditProperties: false,
  canCreate: false,
  canDelete: false,
  canChangeLabels: false,
  canManageGrants: false,
};

type Label = { id: string; key: string; value: string };

type ServerRow = {
  id: string;
  datacenterId: string;
  datacenterName: string;
  ipAddress: string;
  hostname: string;
  osType: string;
  environment: string;
  status: string;
  applications: unknown[];
  labels: Label[];
  ownerUserId: string;
  effectivePermission: string;
  sharedLabelIds: string[];
  capabilities: Capabilities;
};

type Deployment = {
  portMappingId: string;
  id: string;
  hostname: string;
  ipAddress: string;
  portNumber: number;
  protocol: string;
};

type AppRow = {
  id: string;
  appCode: string;
  appName: string;
  ownerTeam: string;
  risk: string;
  icon: string;
  techStack: string;
  servers: Deployment[];
  labels: Label[];
  ownerUserId: string;
  effectivePermission: string;
  sharedLabelIds: string[];
  capabilities: Capabilities;
};

type Datacenter = { id: string; name: string; location: string };

const PROD: Label = { id: "lbl-prod", key: "env", value: "prod" };
const CORE: Label = { id: "lbl-core", key: "tier", value: "core" };

function server(
  id: string,
  hostname: string,
  ipAddress: string,
  environment: string,
  datacenterId: string,
  labels: Label[],
  ownerUserId = "owner-1",
): ServerRow {
  return {
    id,
    datacenterId,
    datacenterName: datacenterId === "dc-1" ? "Mock Region 1" : "Mock Region 2",
    ipAddress,
    hostname,
    osType: "Ubuntu 24.04",
    environment,
    status: "Active",
    applications: [],
    labels,
    ownerUserId,
    effectivePermission: ownerUserId === "owner-1" ? "owner" : "viewer",
    sharedLabelIds: [],
    capabilities: ownerUserId === "owner-1" ? OWNER : VIEWER,
  };
}

function deployment(portMappingId: string, on: ServerRow, portNumber: number, protocol: string): Deployment {
  return {
    portMappingId,
    id: on.id,
    hostname: on.hostname,
    ipAddress: on.ipAddress,
    portNumber,
    protocol,
  };
}

function app(
  id: string,
  appCode: string,
  appName: string,
  ownerTeam: string,
  risk: string,
  servers: Deployment[],
  labels: Label[],
): AppRow {
  return {
    id,
    appCode,
    appName,
    ownerTeam,
    risk,
    icon: "box",
    techStack: "Node 22",
    servers,
    labels,
    ownerUserId: "owner-1",
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities: OWNER,
  };
}

// The own servers, in list order: pages of two rows are [web-01, db-01], [cache-01, edge-01], [queue-01].
const WEB_01 = server("srv-web-01", "web-01", "10.10.0.1", "Production", "dc-1", [PROD]);
const DB_01 = server("srv-db-01", "db-01", "10.10.0.2", "Staging", "dc-2", []);
const CACHE_01 = server("srv-cache-01", "cache-01", "10.10.0.3", "Production", "dc-1", [PROD]);
const EDGE_01 = server("srv-edge-01", "edge-01", "10.10.0.4", "Development", "dc-2", []);
const QUEUE_01 = server("srv-queue-01", "queue-01", "10.10.0.5", "Production", "dc-1", [PROD]);

// What another user shares with this user; pages of two rows are [shared-01, shared-02], [shared-03].
const SHARED_01 = server("srv-shared-01", "shared-01", "10.20.0.1", "Production", "dc-1", [PROD], "owner-2");
const SHARED_02 = server("srv-shared-02", "shared-02", "10.20.0.2", "Staging", "dc-2", [], "owner-2");
const SHARED_03 = server("srv-shared-03", "shared-03", "10.20.0.3", "Production", "dc-1", [PROD], "owner-2");

// The own applications, in list order: pages of two are [APP-001, APP-002], [APP-003, APP-004], [APP-005].
const CHECKOUT = app("app-checkout", "APP-001", "Checkout web", "Payments", "High", [
  deployment("dm-1", WEB_01, 8080, "HTTP"),
  deployment("dm-2", DB_01, 5432, "TCP"),
], [CORE]);
const REPORTING = app("app-reporting", "APP-002", "Reporting", "Insights", "Medium", [
  deployment("dm-3", WEB_01, 8081, "HTTP"),
], []);
const LEDGER = app("app-ledger", "APP-003", "Ledger batch", "Finance", "Low", [], [CORE]);
const PAYMENTS = app("app-payments", "APP-004", "Payments gateway", "Payments", "High", [
  deployment("dm-4", WEB_01, 9000, "HTTPS"),
], []);
const AUDIT = app("app-audit", "APP-005", "Shared audit", "Compliance", "Medium", [
  deployment("dm-5", DB_01, 8080, "HTTP"),
], []);

const DATACENTERS: Datacenter[] = [
  { id: "dc-1", name: "Mock Region 1", location: "Hanoi" },
  { id: "dc-2", name: "Mock Region 2", location: "Saigon" },
];

const PAGE_SIZE = 2;
const SETTLE = { timeout: 4000 };

type Params = Record<string, unknown>;
type ListRequest = { resource: "servers" | "applications"; params: Params };
type ExportRequest = { url: string; params: unknown };

type Gate = { promise: Promise<void>; resolve: () => void };

function deferred(): Gate {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

type FakeApi = {
  servers: ServerRow[];
  apps: AppRow[];
  labels: Label[];
  listRequests: ListRequest[];
  exportRequests: ExportRequest[];
  /** A list request of this `<resource>:<cursor>` waits for the gate before it answers. */
  hold: { key: string; gate: Gate } | null;
  /** A list request of this `<resource>:<cursor>` fails with this error. */
  fail: { key: string; error: unknown } | null;
};

let api: FakeApi;

function baseApi(): FakeApi {
  return {
    servers: [WEB_01, DB_01, CACHE_01, EDGE_01, QUEUE_01],
    apps: [CHECKOUT, REPORTING, LEDGER, PAYMENTS, AUDIT],
    labels: [PROD, CORE],
    listRequests: [],
    exportRequests: [],
    hold: null,
    fail: null,
  };
}

function readParams(config: { params?: unknown }): Params {
  const value = config.params;
  if (value instanceof URLSearchParams) {
    const out: Params = {};
    for (const key of Array.from(new Set(value.keys()))) {
      const all = value.getAll(key);
      out[key] = all.length > 1 ? all : all[0];
    }
    return out;
  }
  return (value ?? {}) as Params;
}

function param(params: unknown, name: string): unknown {
  if (params instanceof URLSearchParams) return params.get(name) ?? undefined;
  return (params as Params | undefined)?.[name];
}

function idsOf(params: unknown): string[] {
  if (params instanceof URLSearchParams) return params.getAll("ids");
  const value = param(params, "ids");
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

function labelIdsOf(params: Params): string[] {
  const value = params.labelIds;
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

function catalogPage<T>(items: T[], nextCursor: string | null): { items: T[]; nextCursor: string | null; hasNextPage: boolean } {
  return { items, nextCursor, hasNextPage: nextCursor !== null };
}

function visibleRows(resource: "servers" | "applications", params: Params): (ServerRow | AppRow)[] {
  const source: (ServerRow | AppRow)[] = resource === "servers" ? api.servers : api.apps;
  const view = String(params.view ?? "mine");
  const owner = params.ownerUserId ? String(params.ownerUserId) : null;
  const labelIds = labelIdsOf(params);

  let rows = source.filter((row) => (view === "mine"
    ? row.ownerUserId === "owner-1"
    : owner !== null && row.ownerUserId === owner));
  if (labelIds.length > 0) {
    rows = rows.filter((row) => row.labels.some((label) => labelIds.includes(label.id)));
  }
  return rows;
}

async function listAnswer(resource: "servers" | "applications", params: Params) {
  const cursor = params.cursor !== undefined && params.cursor !== null ? String(params.cursor) : "";
  api.listRequests.push({ resource, params });
  const key = `${resource}:${cursor}`;
  if (api.hold?.key === key) await api.hold.gate.promise;
  if (api.fail?.key === key) throw api.fail.error;

  const rows = visibleRows(resource, params);
  const start = cursor ? Number(cursor) : 0;
  const slice = rows.slice(start, start + PAGE_SIZE);
  const next = start + PAGE_SIZE < rows.length ? String(start + PAGE_SIZE) : null;
  return catalogPage(slice, next);
}

function installApi() {
  vi.mocked(apiClient.get).mockImplementation(async (url: string, rawConfig?: unknown) => {
    const config = (rawConfig ?? {}) as { params?: unknown };
    const params = readParams(config);

    if (url === "/api/v1/labels") return { data: catalogPage(api.labels, null) };
    if (url === "/api/v1/datacenters") return { data: catalogPage(DATACENTERS, null) };
    if (url === "/api/v1/search") return { data: { items: [] } };

    if (url === "/api/v1/servers/export" || url === "/api/v1/applications/export") {
      api.exportRequests.push({ url, params: config.params });
      const ids = idsOf(config.params);
      const rows: (ServerRow | AppRow)[] = url === "/api/v1/servers/export"
        ? api.servers.filter((row) => ids.includes(row.id))
        : api.apps.filter((row) => ids.includes(row.id));
      return { data: rows };
    }

    if (url === "/api/v1/servers") return { data: await listAnswer("servers", params) };
    if (url === "/api/v1/applications") return { data: await listAnswer("applications", params) };

    return { data: [] };
  });
}

function renderInventory(
  tab: "servers" | "applications",
  options: { view?: "mine" | "shared"; filters?: Partial<CatalogFilters> } = {},
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const initialFilters: CatalogFilters = { ownerUserId: null, labelIds: [], ...options.filters };
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/inventory/${tab}`]}>
        <CatalogAccessProvider
          principalId="principal-1"
          initialView={options.view ?? "mine"}
          initialFilters={initialFilters}
        >
          <Routes>
            <Route element={<InventoryLayout />}>
              <Route path="/inventory/servers" element={<Inventory type="servers" />} />
              <Route path="/inventory/applications" element={<Inventory type="applications" />} />
            </Route>
          </Routes>
        </CatalogAccessProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openTab(
  tab: "servers" | "applications",
  options: { view?: "mine" | "shared"; filters?: Partial<CatalogFilters> } = {},
): Promise<void> {
  renderInventory(tab, options);
  await screen.findByPlaceholderText("Filter results...", {}, SETTLE);
  const firstRow = tab === "servers" ? (options.view === "shared" ? "shared-01" : "web-01") : "APP-001";
  await screen.findByText(firstRow, {}, SETTLE);
}

async function enterExportMode(format: "csv" | "excel" = "csv"): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: /^export$/i }));
  const item = await screen.findByRole(
    "button",
    { name: format === "csv" ? /Selective Raw Data/ : /Selective Excel Export/ },
    SETTLE,
  );
  fireEvent.click(item);
  expect(screen.getByText("Export Selection Mode")).toBeTruthy();
}

function exportAllButton(): HTMLElement {
  return screen.getByRole("button", { name: "Export all matching rows" });
}

/** The export selection bar: the nearest ancestor of its title that holds a Cancel button. */
function exportBar(): HTMLElement {
  const title = screen.getByText("Export Selection Mode");
  let element: HTMLElement | null = title.parentElement;
  while (element && !within(element).queryByRole("button", { name: /^cancel$/i })) {
    element = element.parentElement;
  }
  if (!element) throw new Error("the export selection bar has no Cancel button");
  return element;
}

async function chooseLabel(label: Label): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Labels" }));
  const option = await waitFor(() => {
    const found = screen.getAllByRole("button").find((button) =>
      (button.textContent ?? "").replace(/\s+/g, "").toLowerCase().includes(`${label.key}:${label.value}`.toLowerCase()));
    if (!found) throw new Error(`no label option ${label.key}:${label.value}`);
    return found;
  }, SETTLE);
  fireEvent.click(option);
}

async function chooseDropdown(buttonName: string, optionLabel: string): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: buttonName }));
  const option = await screen.findByRole("button", { name: optionLabel }, SETTLE);
  fireEvent.click(option);
}

type ExportedRow = Record<string, unknown>;

function exportedRows(fn: typeof exportToCSV | typeof exportToExcel): ExportedRow[][] {
  return vi.mocked(fn).mock.calls.map((call) => [...(call[0] as readonly ExportedRow[])]);
}

function hostnames(rows: readonly ExportedRow[]): string[] {
  return rows.map((row) => String(row["Hostname"]));
}

function appCodes(rows: readonly ExportedRow[]): string[] {
  return rows.map((row) => String(row["App Code"]));
}

function portMappingIds(rows: readonly ExportedRow[]): string[] {
  return rows.map((row) => String(row["Port Mapping ID"]));
}

function cursorsOf(requests: readonly ListRequest[]): string[] {
  return requests.map((request) => (request.params.cursor === undefined || request.params.cursor === null
    ? ""
    : String(request.params.cursor)));
}

function toastMessages(call: typeof toast.error | typeof toast.success): string {
  return vi.mocked(call).mock.calls.map((entry) => String(entry[0])).join(" | ");
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}

describe("export all matching rows", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api = baseApi();
    installApi();
    vi.mocked(exportToExcel).mockResolvedValue(undefined);
    vi.mocked(exportToCSV).mockResolvedValue(undefined);
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  // ── every page, once, in list order, with the same filters ──────────────────

  it("walks every page of the server list once and in order and writes them in list order through the Excel writer", async () => {
    await openTab("servers");
    expect(cursorsOf(api.listRequests), "the table loaded the first page only").toEqual([""]);

    await enterExportMode("excel");
    const mark = api.listRequests.length;
    fireEvent.click(exportAllButton());

    await waitFor(() => expect(exportToExcel).toHaveBeenCalledTimes(1), SETTLE);

    const walk = api.listRequests.slice(mark);
    expect(cursorsOf(walk), "one request per page, in order, none repeated").toEqual(["", "2", "4"]);
    for (const request of walk) {
      expect(request.params.view, "every page is requested in the same view").toBe("mine");
      expect(labelIdsOf(request.params), "every page carries the same labels").toEqual([]);
      expect(request.params.ownerUserId ?? null, "every page carries the same shared owner").toBeNull();
    }

    expect(hostnames(exportedRows(exportToExcel)[0])).toEqual(["web-01", "db-01", "cache-01", "edge-01", "queue-01"]);
    expect(exportToCSV, "the format chosen in export mode is the one written").not.toHaveBeenCalled();
    expect(api.exportRequests, "the export routes are not called").toHaveLength(0);
  });

  it("walks every page of the application list once and in order and writes them in list order through the CSV writer", async () => {
    await openTab("applications");
    expect(cursorsOf(api.listRequests), "the table loaded the first page only").toEqual([""]);

    await enterExportMode("csv");
    const mark = api.listRequests.length;
    fireEvent.click(exportAllButton());

    await waitFor(() => expect(exportToCSV).toHaveBeenCalledTimes(1), SETTLE);

    const walk = api.listRequests.slice(mark);
    expect(cursorsOf(walk), "one request per page, in order, none repeated").toEqual(["", "2", "4"]);
    for (const request of walk) {
      expect(request.params.view).toBe("mine");
      expect(labelIdsOf(request.params)).toEqual([]);
      expect(request.params.ownerUserId ?? null).toBeNull();
    }

    const rows = exportedRows(exportToCSV)[0];
    expect(appCodes(rows)).toEqual(["APP-001", "APP-001", "APP-002", "APP-003", "APP-004", "APP-005"]);
    expect(portMappingIds(rows)).toEqual(["dm-1", "dm-2", "dm-3", "N/A", "dm-4", "dm-5"]);
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(api.exportRequests).toHaveLength(0);
  });

  // ── the filters ──────────────────────────────────────────────────────────────

  it("keeps the label filter on every page and exports a matching row from a page the table never loaded", async () => {
    await openTab("servers");
    await chooseLabel(PROD);
    await waitFor(() => expect(api.listRequests.some((request) => labelIdsOf(request.params).includes(PROD.id))).toBe(true), SETTLE);
    await waitFor(() => expect(screen.queryByText("db-01")).toBeNull(), SETTLE);
    expect(screen.getByText("web-01")).toBeTruthy();
    expect(screen.queryByText("queue-01"), "the last matching row sits on a page the table never loaded").toBeNull();

    await enterExportMode("csv");
    const mark = api.listRequests.length;
    fireEvent.click(exportAllButton());
    await waitFor(() => expect(exportToCSV).toHaveBeenCalledTimes(1), SETTLE);

    const walk = api.listRequests.slice(mark);
    expect(cursorsOf(walk)).toEqual(["", "2"]);
    for (const request of walk) {
      expect(labelIdsOf(request.params), "every page carries the chosen labels").toEqual([PROD.id]);
      expect(request.params.view).toBe("mine");
    }
    expect(hostnames(exportedRows(exportToCSV)[0])).toEqual(["web-01", "cache-01", "queue-01"]);
  });

  it("keeps the shared catalog owner on every page of the walk", async () => {
    api.servers = [...api.servers, SHARED_01, SHARED_02, SHARED_03];
    await openTab("servers", { view: "shared", filters: { ownerUserId: "owner-2" } });
    expect(screen.getByText("shared-01")).toBeTruthy();
    expect(screen.queryByText("shared-03"), "the last shared row sits on a page the table never loaded").toBeNull();

    await enterExportMode("csv");
    const mark = api.listRequests.length;
    fireEvent.click(exportAllButton());
    await waitFor(() => expect(exportToCSV).toHaveBeenCalledTimes(1), SETTLE);

    const walk = api.listRequests.slice(mark);
    expect(cursorsOf(walk)).toEqual(["", "2"]);
    for (const request of walk) {
      expect(request.params.view, "every page is requested in the shared catalog").toBe("shared");
      expect(request.params.ownerUserId, "every page carries the same shared owner").toBe("owner-2");
    }
    expect(hostnames(exportedRows(exportToCSV)[0])).toEqual(["shared-01", "shared-02", "shared-03"]);
  });

  it("keeps the server environment filter and reaches a matching row on a page the table never loaded", async () => {
    await openTab("servers");
    await chooseDropdown("Environment", "Production");
    await waitFor(() => expect(screen.queryByText("db-01")).toBeNull(), SETTLE);
    expect(screen.getByText("web-01")).toBeTruthy();
    expect(screen.queryByText("cache-01"), "a matching row on page two is not loaded in the table").toBeNull();

    await enterExportMode("csv");
    fireEvent.click(exportAllButton());
    await waitFor(() => expect(exportToCSV).toHaveBeenCalledTimes(1), SETTLE);

    expect(hostnames(exportedRows(exportToCSV)[0])).toEqual(["web-01", "cache-01", "queue-01"]);
  });

  it("keeps the server datacenter filter and reaches a matching row on a page the table never loaded", async () => {
    await openTab("servers");
    await chooseDropdown("All Datacenters", "Mock Region 2");
    await waitFor(() => expect(screen.queryByText("web-01")).toBeNull(), SETTLE);
    expect(screen.getByText("db-01")).toBeTruthy();
    expect(screen.queryByText("edge-01"), "a matching row on page two is not loaded in the table").toBeNull();

    await enterExportMode("csv");
    fireEvent.click(exportAllButton());
    await waitFor(() => expect(exportToCSV).toHaveBeenCalledTimes(1), SETTLE);

    expect(hostnames(exportedRows(exportToCSV)[0])).toEqual(["db-01", "edge-01"]);
  });

  it("keeps the server search text and exports a matching row the table does not show", async () => {
    await openTab("servers");
    fireEvent.change(screen.getByPlaceholderText("Filter results..."), { target: { value: "queue" } });
    await waitFor(() => expect(screen.queryByText("web-01")).toBeNull(), SETTLE);
    expect(screen.queryByText("queue-01"), "the only matching row sits on a page the table never loaded").toBeNull();

    await enterExportMode("csv");
    fireEvent.click(exportAllButton());
    await waitFor(() => expect(exportToCSV).toHaveBeenCalledTimes(1), SETTLE);

    expect(hostnames(exportedRows(exportToCSV)[0])).toEqual(["queue-01"]);
  });

  it("keeps the application risk filter and reaches a matching row on a page the table never loaded", async () => {
    await openTab("applications");
    await chooseDropdown("Risk Level", "High");
    await waitFor(() => expect(screen.queryByText("APP-002")).toBeNull(), SETTLE);
    expect(screen.getByText("APP-001")).toBeTruthy();
    expect(screen.queryByText("APP-004"), "a matching row on page two is not loaded in the table").toBeNull();

    await enterExportMode("csv");
    fireEvent.click(exportAllButton());
    await waitFor(() => expect(exportToCSV).toHaveBeenCalledTimes(1), SETTLE);

    expect(appCodes(exportedRows(exportToCSV)[0])).toEqual(["APP-001", "APP-001", "APP-004"]);
  });

  it("keeps the application search text", async () => {
    await openTab("applications");
    fireEvent.change(screen.getByPlaceholderText("Filter results..."), { target: { value: "Ledger" } });
    await waitFor(() => expect(screen.queryByText("APP-001")).toBeNull(), SETTLE);
    expect(screen.queryByText("APP-003"), "the only matching row sits on a page the table never loaded").toBeNull();

    await enterExportMode("csv");
    fireEvent.click(exportAllButton());
    await waitFor(() => expect(exportToCSV).toHaveBeenCalledTimes(1), SETTLE);

    const rows = exportedRows(exportToCSV)[0];
    expect(appCodes(rows)).toEqual(["APP-003"]);
    expect(portMappingIds(rows)).toEqual(["N/A"]);
  });

  // ── what stops the run or writes no file ─────────────────────────────────────

  it("says so and writes no file when nothing matches", async () => {
    await openTab("servers");
    fireEvent.change(screen.getByPlaceholderText("Filter results..."), { target: { value: "nothing-matches-this" } });
    await waitFor(() => expect(screen.queryByText("web-01")).toBeNull(), SETTLE);

    await enterExportMode("csv");
    fireEvent.click(exportAllButton());
    await waitFor(() => expect(toast.error).toHaveBeenCalled(), SETTLE);
    await settle();

    expect(exportToCSV).not.toHaveBeenCalled();
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(toastMessages(toast.error)).toMatch(/no\s+(matching\s+)?(rows?|servers?|applications?|records?)/i);
  });

  it("stops at a failing page, shows the server's message, requests no later page and writes no partial file", async () => {
    api.fail = {
      key: "servers:2",
      error: Object.assign(new Error("Request failed with status code 503"), {
        isAxiosError: true,
        response: {
          status: 503,
          data: { title: "Service unavailable", detail: "The inventory list is temporarily unavailable." },
        },
      }),
    };
    await openTab("servers");

    await enterExportMode("csv");
    fireEvent.click(exportAllButton());
    await waitFor(() => expect(toast.error).toHaveBeenCalled(), SETTLE);
    await settle();

    expect(toastMessages(toast.error)).toContain("The inventory list is temporarily unavailable.");
    expect(exportToCSV).not.toHaveBeenCalled();
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(cursorsOf(api.listRequests).includes("4"), "the page after the failing one is not requested").toBe(false);
    expect(api.exportRequests).toHaveLength(0);
    await waitFor(() => expect(exportAllButton()).toBeEnabled(), SETTLE);
  });

  it("Cancel stops the run: no later page, no file and no message", async () => {
    const gate = deferred();
    api.hold = { key: "servers:2", gate };
    await openTab("servers");

    await enterExportMode("csv");
    fireEvent.click(exportAllButton());
    await waitFor(() => expect(cursorsOf(api.listRequests).includes("2")).toBe(true), SETTLE);

    // While it runs, the export buttons show it: the export-all button is disabled or renamed.
    const running = screen.getAllByRole("button")
      .filter((button) => /export all matching|exporting|preparing/i.test(button.textContent ?? ""));
    expect(running.length, "the export-all button is on the bar while the run is pending").toBeGreaterThan(0);
    expect(
      running.some((button) => button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true"),
      "the running export-all button is disabled",
    ).toBe(true);
    expect(screen.getByRole("button", { name: /export now/i })).toBeDisabled();

    fireEvent.click(within(exportBar()).getByRole("button", { name: /^cancel$/i }));
    await act(async () => {
      gate.resolve();
      await gate.promise;
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(cursorsOf(api.listRequests).includes("4"), "no page is requested after Cancel").toBe(false);
    expect(exportToCSV).not.toHaveBeenCalled();
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("a tab change stops the run: no later page and no file", async () => {
    const gate = deferred();
    api.hold = { key: "servers:2", gate };
    await openTab("servers");

    await enterExportMode("csv");
    fireEvent.click(exportAllButton());
    await waitFor(() => expect(cursorsOf(api.listRequests).includes("2")).toBe(true), SETTLE);

    fireEvent.click(screen.getByRole("link", { name: "Applications" }));
    await screen.findByText("APP-001", {}, SETTLE);

    await act(async () => {
      gate.resolve();
      await gate.promise;
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    const serverRequests = api.listRequests.filter((request) => request.resource === "servers");
    expect(cursorsOf(serverRequests).includes("4"), "no page of the server list is requested after the tab change").toBe(false);
    expect(exportToCSV).not.toHaveBeenCalled();
    expect(exportToExcel).not.toHaveBeenCalled();
  });

  // ── the file and the selection export ────────────────────────────────────────

  it("writes the same rows for an application with two deployments as the selection export does", async () => {
    await openTab("applications");

    // The selection export of APP-001: two deployments, two rows.
    await enterExportMode("csv");
    fireEvent.click(screen.getByText("Checkout web"));
    await waitFor(() => expect(screen.getByText(/1 entities selected/)).toBeTruthy(), SETTLE);
    fireEvent.click(screen.getByRole("button", { name: /export now/i }));
    await waitFor(() => expect(exportToCSV).toHaveBeenCalledTimes(1), SETTLE);

    const selectedRows = exportedRows(exportToCSV)[0];
    expect(portMappingIds(selectedRows)).toEqual(["dm-1", "dm-2"]);
    expect(api.exportRequests.map((request) => request.url)).toEqual(["/api/v1/applications/export"]);
    await waitFor(() => expect(screen.queryByText("Export Selection Mode")).toBeNull(), SETTLE);

    // Export all matching rows on the same tab: the same application gives the same two rows.
    await enterExportMode("csv");
    fireEvent.click(exportAllButton());
    await waitFor(() => expect(exportToCSV).toHaveBeenCalledTimes(2), SETTLE);

    const allRows = exportedRows(exportToCSV)[1];
    expect(allRows.filter((row) => row["App Code"] === "APP-001")).toEqual(selectedRows);
    expect(api.exportRequests, "the walk does not call the export route").toHaveLength(1);
  });

  it("keeps the selection export as it is: only the selected ids, through the export route, with no page walk", async () => {
    await openTab("servers");

    await enterExportMode("csv");
    fireEvent.click(screen.getByText("web-01"));
    fireEvent.click(screen.getByText("db-01"));
    await waitFor(() => expect(screen.getByText(/2 entities selected/)).toBeTruthy(), SETTLE);

    const listRequestsBefore = api.listRequests.length;
    fireEvent.click(screen.getByRole("button", { name: /export now/i }));
    await waitFor(() => expect(exportToCSV).toHaveBeenCalledTimes(1), SETTLE);

    expect(api.exportRequests).toHaveLength(1);
    expect(api.exportRequests[0].url).toBe("/api/v1/servers/export");
    expect(idsOf(api.exportRequests[0].params), "exactly the selected ids").toEqual(["srv-web-01", "srv-db-01"]);
    expect(param(api.exportRequests[0].params, "view")).toBe("mine");
    expect(api.listRequests.length, "the selection export walks no page").toBe(listRequestsBefore);
    expect(hostnames(exportedRows(exportToCSV)[0])).toEqual(["web-01", "db-01"]);
  });
});
