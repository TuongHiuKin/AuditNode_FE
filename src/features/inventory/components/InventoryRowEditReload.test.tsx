import { render, screen, waitFor, fireEvent, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AxiosRequestConfig } from "axios";
import { toast } from "sonner";
import { ServerTable } from "@/features/inventory/components/ServerTable";
import { AppTable } from "@/features/inventory/components/AppTable";
import { CatalogAccessProvider, useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
import {
  APP_GONE_NOTICE,
  SERVER_GONE_NOTICE,
} from "@/features/inventory/components/rowEditShared";
import apiClient from "@/shared/api/client";

vi.mock("react-router", async () => {
  const actual = await vi.importActual("react-router");
  return { ...actual, useNavigate: () => vi.fn() };
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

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
 * The row editing of the two inventory tables while the list reloads: a save keeps the row in its
 * saving state until the new list is there, a reload that fails after a save that worked closes
 * the row, a finished reload that no longer returns the open record closes its row and says so
 * when the row had changes, a filter of the page and a reload still running or failed keep the
 * row open, a record that only moved to another page is not lost, and a label choice the row was
 * not opened under is a filter of the page rather than a loss.
 */

const OWNER = {
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: false,
  canManageGrants: true,
};

const VIEWER = { ...OWNER, canEditProperties: false, canCreate: false, canDelete: false, canChangeLabels: false };

const hanoi = {
  id: "srv-hanoi",
  ipAddress: "10.0.4.11",
  hostname: "hanoi-web-01",
  osType: "Ubuntu 22.04",
  environment: "Production",
  status: "Active",
  datacenterId: "dc-hanoi",
  labels: [{ key: "tier", value: "edge" }],
  ownerUserId: "owner-1",
  effectivePermission: "owner",
  sharedLabelIds: [],
  capabilities: OWNER,
};

const saigon = {
  id: "srv-saigon",
  ipAddress: "10.0.4.12",
  hostname: "saigon-web-01",
  osType: "Debian 12",
  environment: "Staging",
  status: "Inactive",
  datacenterId: "dc-saigon",
  labels: [],
  ownerUserId: "owner-2",
  effectivePermission: "viewer",
  sharedLabelIds: [],
  capabilities: VIEWER,
};

const checkout = {
  id: "app-1",
  appCode: "APP-001",
  appName: "Checkout web",
  ownerTeam: "Payments",
  risk: "High",
  icon: "shopping-cart",
  techStack: "React 18",
  servers: [],
  labels: [{ key: "tier", value: "core" }],
  ownerUserId: "owner-1",
  effectivePermission: "owner",
  sharedLabelIds: [],
  capabilities: OWNER,
};

const reporting = {
  id: "app-2",
  appCode: "APP-002",
  appName: "Reporting",
  ownerTeam: "Insights",
  risk: "Low",
  icon: "bar-chart",
  techStack: "Vue 3",
  servers: [],
  labels: [],
  ownerUserId: "owner-2",
  effectivePermission: "viewer",
  sharedLabelIds: [],
  capabilities: VIEWER,
};

type AnyRow = typeof hanoi | typeof saigon;
type AnyApp = typeof checkout | typeof reporting;
type Page<T> = { items: T[]; nextCursor: string | null; hasNextPage: boolean };

function page<T>(items: T[], nextCursor: string | null = null): Page<T> {
  return { items, nextCursor, hasNextPage: nextCursor !== null };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Changes the shared-owner filter the way the header's owner selector does. */
function OwnerFilterProbe() {
  const { setFilters } = useCatalogAccess();
  return (
    <>
      <button type="button" onClick={() => setFilters({ ownerUserId: "owner-b" })}>shared owner b</button>
      <button type="button" onClick={() => setFilters({ ownerUserId: null })}>shared owner cleared</button>
    </>
  );
}

const createTestQueryClient = () => new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

describe("inventory row editing while the list reloads", () => {
  let serverPages: Record<string, Page<AnyRow>> = {};
  let appPages: Record<string, Page<AnyApp>> = {};
  let serverLabelPages: Record<string, Page<AnyRow>> = {};
  let appLabelPages: Record<string, Page<AnyApp>> = {};
  let heldServers: ReturnType<typeof deferred> | null = null;
  let heldApps: ReturnType<typeof deferred> | null = null;
  let failServers = false;
  let failApps = false;
  let serverGets = 0;
  let appGets = 0;
  let onEditClick = vi.fn();

  const labelFixture = [{ id: "lbl-core", key: "tier", value: "core", kind: "business", isProtected: false }];

  const mockCatalog = () => {
    vi.mocked(apiClient.get).mockImplementation(
      async (url: string, config?: AxiosRequestConfig) => {
        const cursor = (config?.params as { cursor?: string } | undefined)?.cursor ?? "";
        const labelIds = (config?.params as { labelIds?: string[] } | undefined)?.labelIds ?? [];
        if (url === "/api/v1/datacenters") {
          return {
            data: page([{ id: "dc-hanoi", name: "Hanoi DC" }, { id: "dc-saigon", name: "Saigon DC" }]),
          };
        }
        if (url === "/api/v1/labels") return { data: page(labelFixture) };
        if (url === "/api/v1/servers") {
          serverGets += 1;
          if (heldServers) await heldServers.promise;
          if (failServers) throw new Error("list unavailable");
          if (labelIds.length > 0) return { data: serverLabelPages[labelIds.join(",")] ?? page([]) };
          return { data: serverPages[cursor] ?? page([]) };
        }
        if (url === "/api/v1/applications") {
          appGets += 1;
          if (heldApps) await heldApps.promise;
          if (failApps) throw new Error("list unavailable");
          if (labelIds.length > 0) return { data: appLabelPages[labelIds.join(",")] ?? page([]) };
          return { data: appPages[cursor] ?? page([]) };
        }
        return { data: page([]) };
      },
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    serverPages = { "": page([{ ...hanoi }, { ...saigon }]) };
    appPages = { "": page([{ ...checkout }, { ...reporting }]) };
    // Choosing the only label the row does not carry hides the record on the server as well.
    serverLabelPages = { "lbl-core": page([{ ...saigon }]) };
    appLabelPages = { "lbl-core": page([{ ...reporting }]) };
    heldServers = null;
    heldApps = null;
    failServers = false;
    failApps = false;
    serverGets = 0;
    appGets = 0;
    onEditClick = vi.fn();
    vi.mocked(apiClient.put).mockReset().mockResolvedValue(undefined as never);
    mockCatalog();
  });

  afterEach(() => {
    heldServers?.resolve();
    heldServers = null;
    heldApps?.resolve();
    heldApps = null;
    document.body.innerHTML = "";
  });

  const renderServers = (toolbarEl: HTMLDivElement | null = null) => {
    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ServerTable
            onEditClick={onEditClick}
            onMigrateClick={vi.fn()}
            onDeleteClick={vi.fn()}
            onSelectResult={vi.fn()}
            onClearFilter={vi.fn()}
            toolbarEl={toolbarEl}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return { queryClient };
  };

  const renderApps = (toolbarEl: HTMLDivElement | null = null) => {
    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AppTable
            onEditClick={onEditClick}
            onMigrateClick={vi.fn()}
            onDeleteClick={vi.fn()}
            onSelectResult={vi.fn()}
            onClearFilter={vi.fn()}
            toolbarEl={toolbarEl}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return { queryClient };
  };

  /** Puts the table under the real catalog access so a label choice changes the list request. */
  const renderServersWithFilters = () => {
    const toolbarEl = mountToolbar();
    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <CatalogAccessProvider principalId="user-1">
            <ServerTable
              onEditClick={onEditClick}
              onMigrateClick={vi.fn()}
              onDeleteClick={vi.fn()}
              onSelectResult={vi.fn()}
              onClearFilter={vi.fn()}
              toolbarEl={toolbarEl}
            />
          </CatalogAccessProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return { queryClient };
  };

  const renderAppsWithFilters = () => {
    const toolbarEl = mountToolbar();
    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <CatalogAccessProvider principalId="user-1">
            <AppTable
              onEditClick={onEditClick}
              onMigrateClick={vi.fn()}
              onDeleteClick={vi.fn()}
              onSelectResult={vi.fn()}
              onClearFilter={vi.fn()}
              toolbarEl={toolbarEl}
            />
          </CatalogAccessProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return { queryClient };
  };

  const renderServersUnderSharedOwner = () => {
    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <CatalogAccessProvider principalId="user-1" initialView="shared" initialFilters={{ ownerUserId: "owner-a", labelIds: [] }}>
            <OwnerFilterProbe />
            <ServerTable
              onEditClick={onEditClick}
              onMigrateClick={vi.fn()}
              onDeleteClick={vi.fn()}
              onSelectResult={vi.fn()}
              onClearFilter={vi.fn()}
            />
          </CatalogAccessProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return { queryClient };
  };

  const mountToolbar = () => {
    const toolbarEl = document.createElement("div");
    document.body.appendChild(toolbarEl);
    return toolbarEl;
  };

  /** The row currently turned into fields, found by its Save button wherever it sits. */
  const editingRow = () =>
    screen.getByRole("button", { name: "Save" }).closest("tr") as HTMLElement;

  const openServerEdit = async (user: ReturnType<typeof userEvent.setup>, index = 0) => {
    await user.click(within(screen.getAllByRole("row")[index + 1] as HTMLElement).getByRole("button", { name: "Edit" }));
  };

  const openAppEdit = async (user: ReturnType<typeof userEvent.setup>, index = 0) => {
    await user.click(within(screen.getAllByRole("row")[index + 1] as HTMLElement).getByRole("button", { name: "Edit" }));
  };

  const reload = async (queryClient: QueryClient) => {
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["catalog"] });
    });
  };

  describe("a server row", () => {
    it("stays in its saving state until the list has loaded again, then closes", async () => {
      const user = userEvent.setup();
      renderServers();
      await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

      await openServerEdit(user);
      const hostname = within(editingRow()).getByLabelText(/hostname/i);
      await user.clear(hostname);
      await user.type(hostname, "hanoi-web-02");

      heldServers = deferred();
      serverPages = { "": page([{ ...hanoi, hostname: "hanoi-web-02" }, { ...saigon }]) };
      await user.click(within(editingRow()).getByRole("button", { name: "Save" }));

      await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(serverGets).toBe(2));
      // The list answer is still on its way: the row stays in its saving state.
      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeDisabled();
      expect(within(editingRow()).getByLabelText(/hostname/i)).toBeDisabled();

      heldServers.resolve();
      heldServers = null;
      await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("closes the row when the list fails to reload after a save that worked", async () => {
      const user = userEvent.setup();
      renderServers();
      await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

      await openServerEdit(user);
      const hostname = within(editingRow()).getByLabelText(/hostname/i);
      await user.clear(hostname);
      await user.type(hostname, "hanoi-web-02");

      failServers = true;
      await user.click(within(editingRow()).getByRole("button", { name: "Save" }));

      await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
      expect(screen.queryByRole("alert")).toBeNull();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("closes an untouched row when a finished reload no longer returns the server", async () => {
      const user = userEvent.setup();
      const { queryClient } = renderServers();
      await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

      await openServerEdit(user);
      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();

      serverPages = { "": page([{ ...saigon }]) };
      await reload(queryClient);

      await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
      expect(screen.queryByLabelText(/hostname/i)).toBeNull();
      expect(screen.getByText("saigon-web-01")).toBeVisible();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("closes a changed row when a finished reload no longer returns the server and says it was not saved", async () => {
      const user = userEvent.setup();
      const { queryClient } = renderServers();
      await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

      await openServerEdit(user);
      await user.type(within(editingRow()).getByLabelText(/hostname/i), "-2");

      serverPages = { "": page([{ ...saigon }]) };
      await reload(queryClient);

      await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
      expect(screen.queryByLabelText(/hostname/i)).toBeNull();
      expect(toast.error).toHaveBeenCalledWith(SERVER_GONE_NOTICE);
    });

    it("keeps the row open while a reload is still running and closes it once the answer is there", async () => {
      const user = userEvent.setup();
      const { queryClient } = renderServers();
      await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

      await openServerEdit(user);
      await user.type(within(editingRow()).getByLabelText(/hostname/i), "-2");

      heldServers = deferred();
      serverPages = { "": page([{ ...saigon }]) };
      let pending!: Promise<unknown>;
      act(() => {
        pending = queryClient.invalidateQueries({ queryKey: ["catalog"] });
      });
      await waitFor(() => expect(serverGets).toBe(2));

      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();
      expect(within(editingRow()).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-01-2");
      expect(toast.error).not.toHaveBeenCalled();

      heldServers.resolve();
      heldServers = null;
      await act(async () => {
        await pending;
      });
      await waitFor(() => expect(screen.queryByLabelText(/hostname/i)).toBeNull());
      expect(toast.error).toHaveBeenCalledWith(SERVER_GONE_NOTICE);
    });

    it("keeps the row open when the reload fails, and closes it once a later reload no longer returns the server", async () => {
      const user = userEvent.setup();
      const { queryClient } = renderServers();
      await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

      await openServerEdit(user);
      await user.type(within(editingRow()).getByLabelText(/hostname/i), "-2");

      failServers = true;
      await reload(queryClient);

      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();
      expect(within(editingRow()).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-01-2");
      expect(toast.error).not.toHaveBeenCalled();

      failServers = false;
      serverPages = { "": page([{ ...saigon }]) };
      await reload(queryClient);

      await waitFor(() => expect(screen.queryByLabelText(/hostname/i)).toBeNull());
      expect(toast.error).toHaveBeenCalledWith(SERVER_GONE_NOTICE);
    });

    it("keeps an open row that a filter of the page hides across a reload that still returns it", async () => {
      const user = userEvent.setup();
      const { queryClient } = renderServers(mountToolbar());
      await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

      await openServerEdit(user);
      fireEvent.click(screen.getByRole("button", { name: /Environment/ }));
      fireEvent.click(screen.getByRole("button", { name: "Staging" }));

      await waitFor(() => expect(screen.queryByText("saigon-web-01")).toBeDefined());
      expect(screen.queryByText("Ubuntu 22.04")).toBeNull();
      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();

      await reload(queryClient);

      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();
      expect(within(editingRow()).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-01");
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("keeps a changed row when a finished reload only moved it to another loaded page", async () => {
      serverPages = { "": page([{ ...hanoi }], "c1"), c1: page([{ ...saigon }]) };
      const user = userEvent.setup();
      const { queryClient } = renderServers();
      await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());
      await user.click(screen.getByRole("button", { name: "Load more" }));
      await waitFor(() => expect(screen.getByText("saigon-web-01")).toBeDefined());

      await openServerEdit(user);
      await user.type(within(editingRow()).getByLabelText(/hostname/i), "-2");

      serverPages = { "": page([{ ...saigon }], "c2"), c2: page([{ ...hanoi }]) };
      await reload(queryClient);

      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();
      expect(within(editingRow()).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-01-2");
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("keeps a changed row while a label filter hides it and closes it when the record is gone from an answer to the same filter", async () => {
      const user = userEvent.setup();
      const { queryClient } = renderServersWithFilters();
      await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

      await openServerEdit(user);
      await user.type(within(editingRow()).getByLabelText(/hostname/i), "-2");

      fireEvent.click(screen.getByRole("button", { name: /Labels/ }));
      fireEvent.click(screen.getByRole("button", { name: /core/i }));

      // The answer for the chosen label no longer holds the row: it is a filter, not a loss.
      await waitFor(() => expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible());
      expect(screen.queryByText("saigon-web-01")).toBeDefined();
      expect(screen.queryByText("Ubuntu 22.04")).toBeNull();
      expect(within(editingRow()).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-01-2");
      expect(toast.error).not.toHaveBeenCalled();

      // Clearing the label brings back the answer the row was opened under; the row is still there.
      fireEvent.click(screen.getByRole("button", { name: /core/i }));
      await waitFor(() => expect(serverGets).toBeGreaterThanOrEqual(3));
      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();
      expect(within(editingRow()).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-01-2");
      expect(toast.error).not.toHaveBeenCalled();

      serverPages = { "": page([{ ...saigon }]) };
      await reload(queryClient);

      await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
      expect(toast.error).toHaveBeenCalledWith(SERVER_GONE_NOTICE);
    });

    it("keeps a changed row when another shared owner filter hides it and closes it once the owner filter is cleared and the record is gone", async () => {
      const user = userEvent.setup();
      const { queryClient } = renderServersUnderSharedOwner();
      await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

      await openServerEdit(user);
      await user.type(within(editingRow()).getByLabelText(/hostname/i), "-2");

      serverPages = { "": page([{ ...saigon }]) };
      fireEvent.click(screen.getByRole("button", { name: "shared owner b" }));
      await waitFor(() => expect(serverGets).toBeGreaterThanOrEqual(2));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));

      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();
      expect(within(editingRow()).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-01-2");
      expect(toast.error).not.toHaveBeenCalled();

      // The share is gone, so the owner selector falls back to no owner; the row closes now.
      fireEvent.click(screen.getByRole("button", { name: "shared owner cleared" }));
      await waitFor(() => expect(screen.getByText("saigon-web-01")).toBeVisible());
      await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
      expect(toast.error).toHaveBeenCalledWith(SERVER_GONE_NOTICE);
    });
  });

  describe("an application row", () => {
    it("stays in its saving state until the list has loaded again, then closes", async () => {
      const user = userEvent.setup();
      renderApps();
      await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

      await openAppEdit(user);
      const name = within(editingRow()).getByLabelText(/name/i);
      await user.clear(name);
      await user.type(name, "Checkout web EU");

      heldApps = deferred();
      appPages = { "": page([{ ...checkout, appName: "Checkout web EU" }, { ...reporting }]) };
      await user.click(within(editingRow()).getByRole("button", { name: "Save" }));

      await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(appGets).toBe(2));
      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeDisabled();
      expect(within(editingRow()).getByLabelText(/name/i)).toBeDisabled();

      heldApps.resolve();
      heldApps = null;
      await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("closes the row when the list fails to reload after a save that worked", async () => {
      const user = userEvent.setup();
      renderApps();
      await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

      await openAppEdit(user);
      const name = within(editingRow()).getByLabelText(/name/i);
      await user.clear(name);
      await user.type(name, "Checkout web EU");

      failApps = true;
      await user.click(within(editingRow()).getByRole("button", { name: "Save" }));

      await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
      expect(screen.queryByRole("alert")).toBeNull();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("closes an untouched row when a finished reload no longer returns the application", async () => {
      const user = userEvent.setup();
      const { queryClient } = renderApps();
      await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

      await openAppEdit(user);
      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();

      appPages = { "": page([{ ...reporting }]) };
      await reload(queryClient);

      await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
      expect(screen.queryByLabelText(/owner/i)).toBeNull();
      expect(screen.getByText("Reporting")).toBeVisible();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("closes a changed row when a finished reload no longer returns the application and says it was not saved", async () => {
      const user = userEvent.setup();
      const { queryClient } = renderApps();
      await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

      await openAppEdit(user);
      await user.type(within(editingRow()).getByLabelText(/name/i), " EU");

      appPages = { "": page([{ ...reporting }]) };
      await reload(queryClient);

      await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
      expect(screen.queryByLabelText(/owner/i)).toBeNull();
      expect(toast.error).toHaveBeenCalledWith(APP_GONE_NOTICE);
    });

    it("keeps the row open while a reload is still running and closes it once the answer is there", async () => {
      const user = userEvent.setup();
      const { queryClient } = renderApps();
      await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

      await openAppEdit(user);
      await user.type(within(editingRow()).getByLabelText(/name/i), " EU");

      heldApps = deferred();
      appPages = { "": page([{ ...reporting }]) };
      let pending!: Promise<unknown>;
      act(() => {
        pending = queryClient.invalidateQueries({ queryKey: ["catalog"] });
      });
      await waitFor(() => expect(appGets).toBe(2));

      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();
      expect(within(editingRow()).getByLabelText(/name/i)).toHaveValue("Checkout web EU");
      expect(toast.error).not.toHaveBeenCalled();

      heldApps.resolve();
      heldApps = null;
      await act(async () => {
        await pending;
      });
      await waitFor(() => expect(screen.queryByLabelText(/owner/i)).toBeNull());
      expect(toast.error).toHaveBeenCalledWith(APP_GONE_NOTICE);
    });

    it("keeps the row open when the reload fails, and closes it once a later reload no longer returns the application", async () => {
      const user = userEvent.setup();
      const { queryClient } = renderApps();
      await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

      await openAppEdit(user);
      await user.type(within(editingRow()).getByLabelText(/name/i), " EU");

      failApps = true;
      await reload(queryClient);

      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();
      expect(within(editingRow()).getByLabelText(/name/i)).toHaveValue("Checkout web EU");
      expect(toast.error).not.toHaveBeenCalled();

      failApps = false;
      appPages = { "": page([{ ...reporting }]) };
      await reload(queryClient);

      await waitFor(() => expect(screen.queryByLabelText(/owner/i)).toBeNull());
      expect(toast.error).toHaveBeenCalledWith(APP_GONE_NOTICE);
    });

    it("keeps an open row that a filter of the page hides across a reload that still returns it", async () => {
      const user = userEvent.setup();
      const { queryClient } = renderApps(mountToolbar());
      await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

      await openAppEdit(user);
      fireEvent.click(screen.getByRole("button", { name: /Risk Level/ }));
      fireEvent.click(screen.getByRole("button", { name: "Low" }));

      await waitFor(() => expect(screen.queryByText("Reporting")).toBeDefined());
      expect(screen.queryByText("Payments")).toBeNull();
      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();

      await reload(queryClient);

      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();
      expect(within(editingRow()).getByLabelText(/name/i)).toHaveValue("Checkout web");
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("keeps a changed row when a finished reload only moved it to another loaded page", async () => {
      appPages = { "": page([{ ...checkout }], "a1"), a1: page([{ ...reporting }]) };
      const user = userEvent.setup();
      const { queryClient } = renderApps();
      await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());
      await user.click(screen.getByRole("button", { name: "Load more" }));
      await waitFor(() => expect(screen.getByText("Reporting")).toBeDefined());

      await openAppEdit(user);
      await user.type(within(editingRow()).getByLabelText(/name/i), " EU");

      appPages = { "": page([{ ...reporting }], "a2"), a2: page([{ ...checkout }]) };
      await reload(queryClient);

      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();
      expect(within(editingRow()).getByLabelText(/name/i)).toHaveValue("Checkout web EU");
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("keeps a changed row while a label filter hides it and closes it when the record is gone from an answer to the same filter", async () => {
      const user = userEvent.setup();
      const { queryClient } = renderAppsWithFilters();
      await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

      await openAppEdit(user);
      await user.type(within(editingRow()).getByLabelText(/name/i), " EU");

      fireEvent.click(screen.getByRole("button", { name: /Labels/ }));
      fireEvent.click(screen.getByRole("button", { name: /core/i }));

      // The answer for the chosen label no longer holds the row: it is a filter, not a loss.
      await waitFor(() => expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible());
      expect(screen.queryByText("Reporting")).toBeDefined();
      expect(screen.queryByText("Payments")).toBeNull();
      expect(within(editingRow()).getByLabelText(/name/i)).toHaveValue("Checkout web EU");
      expect(toast.error).not.toHaveBeenCalled();

      // Clearing the label brings back the answer the row was opened under; the row is still there.
      fireEvent.click(screen.getByRole("button", { name: /core/i }));
      await waitFor(() => expect(appGets).toBeGreaterThanOrEqual(3));
      expect(within(editingRow()).getByRole("button", { name: "Save" })).toBeVisible();
      expect(within(editingRow()).getByLabelText(/name/i)).toHaveValue("Checkout web EU");
      expect(toast.error).not.toHaveBeenCalled();

      appPages = { "": page([{ ...reporting }]) };
      await reload(queryClient);

      await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
      expect(toast.error).toHaveBeenCalledWith(APP_GONE_NOTICE);
    });
  });
});
