import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MemoryRouter, Route, Routes, Link } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { InventoryLayout } from "@/app/pages/InventoryLayout";
import { Inventory } from "@/app/pages/Inventory";
import { CatalogAccessProvider, useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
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
 * What stops a running "Export all matching rows" walk: a changed view, shared owner or label
 * filter, leaving the inventory page, and a list that repeats a cursor or claims another page
 * without one. The control case proves the same harness finishes a run that nothing stops.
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

const PROD: Label = { id: "lbl-prod", key: "env", value: "prod" };

function server(
  id: string,
  hostname: string,
  ipAddress: string,
  environment: string,
  datacenterId: string,
  labels: Label[],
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
    ownerUserId: "owner-1",
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities: OWNER,
  };
}

// Pages of two rows: [web-01, db-01], [cache-01, edge-01], [queue-01].
const SERVERS = [
  server("srv-web-01", "web-01", "10.10.0.1", "Production", "dc-1", [PROD]),
  server("srv-db-01", "db-01", "10.10.0.2", "Staging", "dc-2", []),
  server("srv-cache-01", "cache-01", "10.10.0.3", "Production", "dc-1", [PROD]),
  server("srv-edge-01", "edge-01", "10.10.0.4", "Development", "dc-2", []),
  server("srv-queue-01", "queue-01", "10.10.0.5", "Production", "dc-1", [PROD]),
];

const DATACENTERS = [
  { id: "dc-1", name: "Mock Region 1", location: "Hanoi" },
  { id: "dc-2", name: "Mock Region 2", location: "Saigon" },
];

const PAGE_SIZE = 2;
const SETTLE = { timeout: 4000 };

type Params = Record<string, unknown>;
type Gate = { promise: Promise<void>; resolve: () => void };

function deferred(): Gate {
  let resolve!: () => void;
  const promise = new Promise<void>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

type FakeApi = {
  listCursors: string[];
  /** A list request with this cursor waits for the gate before it answers. */
  hold: { cursor: string; gate: Gate } | null;
  /** A broken second page: it repeats its own cursor, or claims a next page without one. */
  badPage: "repeat" | "missing" | null;
};

let api: FakeApi;

function readParams(config: { params?: unknown }): Params {
  return (config.params ?? {}) as Params;
}

function labelIdsOf(params: Params): string[] {
  const value = params.labelIds;
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

function visibleRows(params: Params): ServerRow[] {
  const view = String(params.view ?? "mine");
  const labelIds = labelIdsOf(params);
  let rows = SERVERS.filter((row) => view === "mine"
    ? row.ownerUserId === "owner-1"
    : row.ownerUserId === String(params.ownerUserId ?? ""));
  if (labelIds.length > 0) {
    rows = rows.filter((row) => row.labels.some((label) => labelIds.includes(label.id)));
  }
  return rows;
}

async function listAnswer(params: Params) {
  const cursor = params.cursor !== undefined && params.cursor !== null ? String(params.cursor) : "";
  api.listCursors.push(cursor);
  if (api.hold?.cursor === cursor) await api.hold.gate.promise;

  const rows = visibleRows(params);
  const start = cursor ? Number(cursor) : 0;
  const slice = rows.slice(start, start + PAGE_SIZE);
  let nextCursor: string | null = start + PAGE_SIZE < rows.length ? String(start + PAGE_SIZE) : null;
  let hasNextPage = nextCursor !== null;
  if (api.badPage === "repeat" && cursor === "2") {
    nextCursor = "2";
    hasNextPage = true;
  }
  if (api.badPage === "missing" && cursor === "2") {
    nextCursor = null;
    hasNextPage = true;
  }
  return { items: slice, nextCursor, hasNextPage };
}

function installApi() {
  vi.mocked(apiClient.get).mockImplementation(async (url: string, rawConfig?: unknown) => {
    const params = readParams((rawConfig ?? {}) as { params?: unknown });
    if (url === "/api/v1/labels") return { data: { items: [PROD], nextCursor: null, hasNextPage: false } };
    if (url === "/api/v1/datacenters") return { data: { items: DATACENTERS, nextCursor: null, hasNextPage: false } };
    if (url === "/api/v1/search") return { data: { items: [] } };
    if (url === "/api/v1/servers") return { data: await listAnswer(params) };
    return { data: [] };
  });
}

/** Page controls that change the catalog filters through the context the app uses. */
function CatalogControls() {
  const { selectView, setFilters } = useCatalogAccess();
  return (
    <div>
      <button type="button" onClick={() => selectView("shared")}>Switch to shared view</button>
      <button type="button" onClick={() => setFilters({ ownerUserId: "owner-2" })}>Pick shared owner</button>
      <button type="button" onClick={() => setFilters({ labelIds: ["lbl-prod"] })}>Pick the prod label</button>
      <Link to="/elsewhere">Leave inventory</Link>
    </div>
  );
}

function renderInventory() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const initialFilters: CatalogFilters = { ownerUserId: null, labelIds: [] };
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/inventory/servers"]}>
        <CatalogAccessProvider
          principalId="principal-1"
          initialView="mine"
          initialFilters={initialFilters}
        >
          <CatalogControls />
          <Routes>
            <Route element={<InventoryLayout />}>
              <Route path="/inventory/servers" element={<Inventory type="servers" />} />
            </Route>
            <Route path="/elsewhere" element={<p>Somewhere else</p>} />
          </Routes>
        </CatalogAccessProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openTab(): Promise<void> {
  renderInventory();
  await screen.findByPlaceholderText("Filter results...", {}, SETTLE);
  await screen.findByText("web-01", {}, SETTLE);
}

async function enterExportMode(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: /^export$/i }));
  const item = await screen.findByRole("button", { name: /Selective Raw Data/ }, SETTLE);
  fireEvent.click(item);
  expect(screen.getByText("Export Selection Mode")).toBeTruthy();
}

async function startHeldWalk(): Promise<Gate> {
  const gate = deferred();
  api.hold = { cursor: "2", gate };
  await openTab();
  await enterExportMode();
  fireEvent.click(screen.getByRole("button", { name: "Export all matching rows" }));
  await waitFor(() => expect(api.listCursors.includes("2")).toBe(true), SETTLE);
  return gate;
}

async function release(gate: Gate): Promise<void> {
  await act(async () => {
    gate.resolve();
    await gate.promise;
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}

function toastMessages(): string {
  return vi.mocked(toast.error).mock.calls.map((entry) => String(entry[0])).join(" | ");
}

describe("a running export all matching rows stops on a changed filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api = { listCursors: [], hold: null, badPage: null };
    installApi();
    vi.mocked(exportToExcel).mockResolvedValue(undefined);
    vi.mocked(exportToCSV).mockResolvedValue(undefined);
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("stops when the view changes through the catalog context", async () => {
    const gate = await startHeldWalk();

    fireEvent.click(screen.getByRole("button", { name: "Switch to shared view" }));
    await settle();
    await release(gate);

    expect(api.listCursors.includes("4"), "no later page of the stopped walk is requested").toBe(false);
    expect(exportToCSV).not.toHaveBeenCalled();
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("stops when the shared owner changes through the catalog context", async () => {
    const gate = await startHeldWalk();

    fireEvent.click(screen.getByRole("button", { name: "Pick shared owner" }));
    await settle();
    await release(gate);

    expect(api.listCursors.includes("4"), "no later page of the stopped walk is requested").toBe(false);
    expect(exportToCSV).not.toHaveBeenCalled();
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("stops when the label filter changes through the catalog context", async () => {
    const gate = await startHeldWalk();

    fireEvent.click(screen.getByRole("button", { name: "Pick the prod label" }));
    await settle();
    await release(gate);

    expect(api.listCursors.includes("4"), "no later page of the stopped walk is requested").toBe(false);
    expect(exportToCSV).not.toHaveBeenCalled();
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("stops when the user leaves the inventory page", async () => {
    const gate = await startHeldWalk();

    fireEvent.click(screen.getByRole("link", { name: "Leave inventory" }));
    await screen.findByText("Somewhere else", {}, SETTLE);
    await release(gate);

    expect(api.listCursors.includes("4"), "no later page of the stopped walk is requested").toBe(false);
    expect(exportToCSV).not.toHaveBeenCalled();
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("writes every page when nothing stops the run and ends export mode afterwards", async () => {
    await openTab();
    await enterExportMode();
    fireEvent.click(screen.getByRole("button", { name: "Export all matching rows" }));

    await waitFor(() => expect(exportToCSV).toHaveBeenCalledTimes(1), SETTLE);

    const rows = vi.mocked(exportToCSV).mock.calls[0][0];
    expect(rows.map((row) => String(row["Hostname"]))).toEqual(["web-01", "db-01", "cache-01", "edge-01", "queue-01"]);
    await waitFor(() => expect(screen.queryByText("Export Selection Mode")).toBeNull(), SETTLE);
  });
});

describe("export all matching rows guards the page cursor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api = { listCursors: [], hold: null, badPage: null };
    installApi();
    vi.mocked(exportToExcel).mockResolvedValue(undefined);
    vi.mocked(exportToCSV).mockResolvedValue(undefined);
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("ends with an error message when the list repeats a cursor instead of looping", async () => {
    api.badPage = "repeat";
    await openTab();
    await enterExportMode();
    const mark = api.listCursors.length;
    fireEvent.click(screen.getByRole("button", { name: "Export all matching rows" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalled(), SETTLE);
    await settle();

    expect(toastMessages()).toMatch(/cursor/i);
    expect(api.listCursors.length - mark, "the walk stops on the repeated cursor").toBe(2);
    expect(exportToCSV).not.toHaveBeenCalled();
    expect(exportToExcel).not.toHaveBeenCalled();
    await waitFor(
      () => expect(screen.getByRole("button", { name: "Export all matching rows" })).toBeEnabled(),
      SETTLE,
    );
  });

  it("ends with an error message when a page claims a next page without a cursor", async () => {
    api.badPage = "missing";
    await openTab();
    await enterExportMode();
    const mark = api.listCursors.length;
    fireEvent.click(screen.getByRole("button", { name: "Export all matching rows" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalled(), SETTLE);
    await settle();

    expect(toastMessages()).toMatch(/cursor/i);
    expect(api.listCursors.length - mark, "the walk stops on the page without a cursor").toBe(2);
    expect(exportToCSV).not.toHaveBeenCalled();
    expect(exportToExcel).not.toHaveBeenCalled();
  });
});
