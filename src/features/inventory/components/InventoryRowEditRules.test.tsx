import { render, screen, waitFor, fireEvent, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ServerTable } from "@/features/inventory/components/ServerTable";
import { AppTable } from "@/features/inventory/components/AppTable";
import { ROW_SWITCH_NOTICE } from "@/shared/hooks/useRowEdit";
import apiClient from "@/shared/api/client";

vi.mock("react-router", async () => {
  const actual = await vi.importActual("react-router");
  return { ...actual, useNavigate: () => vi.fn() };
});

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
 * The row editing rules the review asked for next to the frozen tests: a row sends the record
 * the drawer last saved beside the fields typed in it, never the deployment fields, shows the
 * server's own sentence when it refuses a save, keeps a stored value no option offers, does not
 * fold, and holds the list actions back with the row notice while it has unsaved changes.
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

const createTestQueryClient = () => new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function refusal(detail: string) {
  return {
    isAxiosError: true,
    message: "Request failed with status code 400",
    response: { status: 400, data: { title: "Bad Request", detail, status: 400 } },
  };
}

describe("inventory row editing rules", () => {
  let servers: AnyRow[] = [];
  let apps: (typeof checkout | typeof reporting)[] = [];
  let onEditClick = vi.fn();

  const mockCatalog = () => {
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === "/api/v1/datacenters") {
        return { data: [{ id: "dc-hanoi", name: "Hanoi DC" }, { id: "dc-saigon", name: "Saigon DC" }] };
      }
      if (url === "/api/v1/labels") return { data: [] };
      if (url === "/api/v1/servers") return { data: servers };
      if (url === "/api/v1/applications") return { data: apps };
      return { data: [] };
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    servers = [{ ...hanoi }, { ...saigon }];
    apps = [{ ...checkout }, { ...reporting }];
    onEditClick = vi.fn();
    vi.mocked(apiClient.put).mockReset().mockResolvedValue(undefined as never);
    mockCatalog();
  });

  afterEach(() => {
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

  const renderApps = () => {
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
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return { queryClient };
  };

  const rowAt = (index: number) => screen.getAllByRole("row")[index + 1] as HTMLElement;

  const openServerEdit = async (user: ReturnType<typeof userEvent.setup>, index = 0) => {
    await user.click(within(rowAt(index)).getByRole("button", { name: "Edit" }));
  };

  const mountToolbar = () => {
    const toolbarEl = document.createElement("div");
    document.body.appendChild(toolbarEl);
    return toolbarEl;
  };

  it("sends the IP address the drawer just saved next to the field typed in the row", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderServers();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openServerEdit(user);
    const hostname = within(rowAt(0)).getByLabelText(/hostname/i);
    await user.clear(hostname);
    await user.type(hostname, "hanoi-web-02");

    await user.click(within(rowAt(0)).getByRole("button", { name: "More details" }));
    expect(onEditClick).toHaveBeenCalledWith("srv-hanoi", "SERVER");

    // The drawer saves a new IP address and a new OS; the list reloads underneath the open row.
    servers = [{ ...hanoi, ipAddress: "10.0.4.99", hostname: "hanoi-web-09", osType: "Debian 13", datacenterId: "dc-saigon" }, { ...saigon }];
    await act(async () => {
      await queryClient.invalidateQueries();
    });

    await waitFor(() => expect(within(rowAt(0)).getByLabelText(/\bos\b/i)).toHaveValue("Debian 13"));
    expect(within(rowAt(0)).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-02");
    await user.click(within(rowAt(0)).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
    expect(apiClient.put).toHaveBeenCalledWith(
      "/api/v1/servers/srv-hanoi",
      expect.objectContaining({
        hostname: "hanoi-web-02",
        ipAddress: "10.0.4.99",
        osType: "Debian 13",
        environment: "Production",
        status: "Active",
        datacenterId: "dc-saigon",
        labels: null,
      }),
    );
  });

  it("sends only the update fields of a server row", async () => {
    const user = userEvent.setup();
    renderServers();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openServerEdit(user);
    await user.click(within(rowAt(0)).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
    const body = vi.mocked(apiClient.put).mock.calls[0][1] as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      "datacenterId",
      "environment",
      "hostname",
      "ipAddress",
      "labels",
      "osType",
      "status",
    ]);
  });

  it("never sends the deployment fields from an application row", async () => {
    const user = userEvent.setup();
    renderApps();
    await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

    await user.click(within(rowAt(0)).getByRole("button", { name: "Edit" }));
    const name = within(rowAt(0)).getByLabelText(/name/i);
    await user.clear(name);
    await user.type(name, "Checkout web EU");
    await user.click(within(rowAt(0)).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
    expect(apiClient.put).toHaveBeenCalledWith("/api/v1/applications/app-1", expect.anything());
    const body = vi.mocked(apiClient.put).mock.calls[0][1] as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["appName", "icon", "labels", "ownerTeam", "risk", "techStack"]);
    expect(body).not.toHaveProperty("portMappingId");
    expect(body).not.toHaveProperty("serverId");
    expect(body).not.toHaveProperty("portNumber");
  });

  it("shows the sentence the server sent when it refuses an empty hostname", async () => {
    vi.mocked(apiClient.put).mockRejectedValueOnce(refusal("Hostname is required."));
    const user = userEvent.setup();
    renderServers();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openServerEdit(user);
    const hostname = within(rowAt(0)).getByLabelText(/hostname/i);
    await user.clear(hostname);
    await user.click(within(rowAt(0)).getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Hostname is required.")).toBeVisible();
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
  });

  it("shows the sentence the server sent when it refuses an empty owner team", async () => {
    vi.mocked(apiClient.put).mockRejectedValueOnce(refusal("Owner team is required."));
    const user = userEvent.setup();
    renderApps();
    await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

    await user.click(within(rowAt(0)).getByRole("button", { name: "Edit" }));
    const owner = within(rowAt(0)).getByLabelText(/owner/i);
    await user.clear(owner);
    await user.click(within(rowAt(0)).getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Owner team is required.")).toBeVisible();
  });

  it("keeps an environment and a status no option offers in their selects", async () => {
    servers = [{ ...hanoi, environment: "Canary", status: "Zombie" }, { ...saigon }];
    const user = userEvent.setup();
    renderServers();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openServerEdit(user);

    const environment = within(rowAt(0)).getByLabelText(/environment/i);
    expect(environment).toHaveValue("Canary");
    expect(within(environment).getByRole("option", { name: "Canary" })).toBeDefined();
    const status = within(rowAt(0)).getByLabelText(/status/i);
    expect(status).toHaveValue("Zombie");
    expect(within(status).getByRole("option", { name: "Zombie" })).toBeDefined();
  });

  it("keeps a risk no option offers in its select", async () => {
    apps = [{ ...checkout, risk: "Extreme" }, { ...reporting }];
    const user = userEvent.setup();
    renderApps();
    await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

    await user.click(within(rowAt(0)).getByRole("button", { name: "Edit" }));

    const risk = within(rowAt(0)).getByLabelText(/risk/i);
    expect(risk).toHaveValue("Extreme");
    expect(within(risk).getByRole("option", { name: "Extreme" })).toBeDefined();
  });

  it("does not fold for a click on the row or a space in a field, and Enter on Edit opens it again", async () => {
    const user = userEvent.setup();
    renderServers();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openServerEdit(user);
    const os = within(rowAt(0)).getByLabelText(/\bos\b/i);
    await user.type(os, " ");

    fireEvent.click(rowAt(0));
    fireEvent.click(within(rowAt(0)).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("DEPLOYED APPLICATIONS")).toBeNull();

    await waitFor(() => expect(within(rowAt(0)).getByRole("button", { name: "Edit" })).toHaveFocus());
    await user.keyboard("{Enter}");
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
    expect(screen.queryByText("DEPLOYED APPLICATIONS")).toBeNull();
  });

  it("holds the search back with the row notice while the open row has changes", async () => {
    const user = userEvent.setup();
    renderServers(mountToolbar());
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openServerEdit(user);
    const hostname = within(rowAt(0)).getByLabelText(/hostname/i);
    await user.clear(hostname);
    await user.type(hostname, "hanoi-web-02");

    const search = screen.getByPlaceholderText("Filter results...");
    await user.type(search, "saigon");

    expect(await within(rowAt(0)).findByText(ROW_SWITCH_NOTICE)).toBeVisible();
    expect(search).toHaveValue("");
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
    expect(within(rowAt(0)).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-02");
    expect(screen.getByText("saigon-web-01")).toBeDefined();
  });

  it("keeps an open row that a filter hides on screen", async () => {
    const user = userEvent.setup();
    renderServers(mountToolbar());
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openServerEdit(user);
    fireEvent.click(screen.getByRole("button", { name: /Environment/ }));
    fireEvent.click(screen.getByRole("button", { name: "Staging" }));

    await waitFor(() => expect(screen.queryByText("saigon-web-01")).toBeDefined());
    expect(screen.queryByText("Ubuntu 22.04")).toBeNull();
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
    expect(within(rowAt(0)).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-01");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
  });
});
