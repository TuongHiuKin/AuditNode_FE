import { render, screen, waitFor, fireEvent, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ServerTable } from "@/features/inventory/components/ServerTable";
import apiClient from "@/shared/api/client";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";

// Mock the useNavigate hook
const mockNavigate = vi.fn();
vi.mock("react-router", async () => {
  const actual = await vi.importActual("react-router");
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

// Mock the apiClient
vi.mock("@/shared/api/client", () => ({
  default: {
    get: vi.fn(),
    put: vi.fn(),
    interceptors: {
      request: { use: vi.fn(), eject: vi.fn() },
      response: { use: vi.fn(), eject: vi.fn() },
    },
  },
}));

const createTestQueryClient = () => new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
    },
  },
});

describe("ServerTable", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const mockServers = [
    {
      id: "srv-1",
      ipAddress: "10.0.4.15",
      hostname: "prod-web-01",
      osType: "Ubuntu 22.04",
      environment: "Development",
      status: "Active",
      apps: []
    }
  ];

  it("routes to dependency manager with lowercase environment parameter", async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === "/api/v1/datacenters") return { data: [] };
      return { data: mockServers };
    });

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter>
            <ServerTable 
              onEditClick={vi.fn()}
              onMigrateClick={vi.fn()}
              onDeleteClick={vi.fn()}
              onSelectResult={vi.fn()} 
              onClearFilter={vi.fn()} 
            />
          </MemoryRouter>
        
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText("prod-web-01")).toBeDefined();
    });

    const depButton = screen.getByTitle("View Dependency");
    fireEvent.click(depButton);

    expect(mockNavigate).toHaveBeenCalledWith("/dependency-manager?entityId=srv-1&type=server&environment=development");
  });

  it("renders server rows and applies SaaS monochromatic container styles", async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === "/api/v1/datacenters") return { data: [] };
      return { data: mockServers };
    });

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter>
            <ServerTable 
              onEditClick={vi.fn()}
              onMigrateClick={vi.fn()}
              onDeleteClick={vi.fn()}
              onSelectResult={vi.fn()} 
              onClearFilter={vi.fn()} 
            />
          </MemoryRouter>
        
      </QueryClientProvider>
    );

    // Wait for loading to finish
    await waitFor(() => {
      expect(screen.getByText("prod-web-01")).toBeDefined();
    });

    // Check row styles
    const container = screen.getByText("prod-web-01").closest("tr");
    expect(container).toBeDefined();
    expect(container?.className).toContain("group");
    
    // Check border
    expect(container?.className).toContain("border-border");
  });

  it("enforces monospaced font for IP addresses", async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === "/api/v1/datacenters") return { data: [] };
      return { data: mockServers };
    });

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter>
            <ServerTable 
              onEditClick={vi.fn()}
              onMigrateClick={vi.fn()}
              onDeleteClick={vi.fn()}
              onSelectResult={vi.fn()} 
              onClearFilter={vi.fn()} 
            />
          </MemoryRouter>
        
      </QueryClientProvider>
    );

    await waitFor(() => {
      const ipCell = screen.getByText("10.0.4.15");
      expect(ipCell.className).toContain("font-mono");
    });
  });

  it("applies technical mono headers tracking-widest", async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === "/api/v1/datacenters") return { data: [] };
      return { data: mockServers };
    });

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter>
            <ServerTable 
              onEditClick={vi.fn()}
              onMigrateClick={vi.fn()}
              onDeleteClick={vi.fn()}
              onSelectResult={vi.fn()} 
              onClearFilter={vi.fn()} 
            />
          </MemoryRouter>
        
      </QueryClientProvider>
    );

    await waitFor(() => {
      const headerText = screen.getByText("IP Address");
      const headerCell = headerText.closest("th");
      expect(headerCell).toBeDefined();
      expect(headerCell?.className).toContain("font-label");
      expect(headerCell?.className).toContain("tracking-widest");
    });
  });
});

describe("ServerTable datacenter filter, label filter and row text", () => {
  const UNASSIGNED_DATACENTER_ID = "00000000-0000-0000-0000-000000000000";

  const datacenterFixtures = [
    { id: "dc-hanoi", name: "Hanoi DC" },
    { id: "dc-saigon", name: "Saigon DC" },
  ];

  const labelFixtures = [
    { id: "lbl-edge", key: "tier", value: "edge", kind: "business", isProtected: false },
    { id: "lbl-core", key: "tier", value: "core", kind: "business", isProtected: false },
  ];

  const serverFixtures = [
    { id: "srv-hanoi", ipAddress: "10.0.4.11", hostname: "hanoi-web-01", osType: "Ubuntu 22.04", environment: "Production", status: "Active", datacenterId: "dc-hanoi", labels: [{ key: "tier", value: "edge" }] },
    { id: "srv-saigon", ipAddress: "10.0.4.12", hostname: "saigon-web-01", osType: "Debian 12", environment: "Staging", status: "Active", datacenterId: "dc-saigon", labels: [{ key: "tier", value: "core" }] },
    { id: "srv-floating", ipAddress: "10.0.4.13", hostname: "floating-db-01", osType: "Rocky 9", environment: "Development", status: "Active" },
    { id: "srv-zero-datacenter", ipAddress: "10.0.4.14", hostname: "floating-db-02", osType: "Rocky 9", environment: "Development", status: "Active", datacenterId: UNASSIGNED_DATACENTER_ID },
    { id: "srv-bare", ipAddress: "10.0.4.15", hostname: "bare-node-01", osType: "Alpine", status: "Active" },
  ];

  const mockCatalogApi = () => {
    vi.mocked(apiClient.get).mockImplementation(async (url) => {
      if (url === "/api/v1/datacenters") return { data: datacenterFixtures };
      if (url === "/api/v1/labels") return { data: labelFixtures };
      if (url === "/api/v1/servers") return { data: serverFixtures };
      return { data: [] };
    });
  };

  const mountToolbar = () => {
    const toolbarEl = document.createElement("div");
    document.body.appendChild(toolbarEl);
    return toolbarEl;
  };

  const renderTable = (toolbarEl: HTMLDivElement | null = null) => {
    const queryClient = createTestQueryClient();
    return render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ServerTable
            onEditClick={vi.fn()}
            onMigrateClick={vi.fn()}
            onDeleteClick={vi.fn()}
            onSelectResult={vi.fn()}
            onClearFilter={vi.fn()}
            toolbarEl={toolbarEl}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("keeps only the rows whose datacenterId matches the chosen datacenter", async () => {
    mockCatalogApi();
    renderTable(mountToolbar());

    await waitFor(() => {
      expect(screen.getByText("hanoi-web-01")).toBeDefined();
    });

    fireEvent.click(screen.getByRole("button", { name: /All Datacenters/ }));
    fireEvent.click(screen.getByRole("button", { name: "Hanoi DC" }));

    await waitFor(() => {
      expect(screen.queryByText("saigon-web-01")).toBeNull();
    });
    expect(screen.getByText("hanoi-web-01")).toBeDefined();
    expect(screen.queryByText("floating-db-01")).toBeNull();
  });

  it("shows the rows without a datacenter under Unassigned", async () => {
    mockCatalogApi();
    renderTable(mountToolbar());

    await waitFor(() => {
      expect(screen.getByText("hanoi-web-01")).toBeDefined();
    });

    fireEvent.click(screen.getByRole("button", { name: /All Datacenters/ }));
    fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));

    await waitFor(() => {
      expect(screen.queryByText("hanoi-web-01")).toBeNull();
    });
    expect(screen.getByText("floating-db-01")).toBeDefined();
    expect(screen.getByText("floating-db-02")).toBeDefined();
    expect(screen.queryByText("saigon-web-01")).toBeNull();
  });

  it("asks the API for the rows carrying the label picked in the label filter", async () => {
    mockCatalogApi();
    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <CatalogAccessProvider principalId="user-1">
            <ServerTable
              onEditClick={vi.fn()}
              onMigrateClick={vi.fn()}
              onDeleteClick={vi.fn()}
              onSelectResult={vi.fn()}
              onClearFilter={vi.fn()}
              toolbarEl={mountToolbar()}
            />
          </CatalogAccessProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByText("hanoi-web-01")).toBeDefined();
    });

    fireEvent.click(screen.getByRole("button", { name: "Labels" }));

    let edgeOption: HTMLElement | undefined;
    await waitFor(() => {
      edgeOption = screen
        .getAllByRole("button")
        .find((button) => /tier/.test(button.textContent ?? "") && /edge/.test(button.textContent ?? ""));
      expect(edgeOption).toBeDefined();
    });
    fireEvent.click(edgeOption!);

    const serverCalls = () => vi.mocked(apiClient.get).mock.calls.filter(([url]) => url === "/api/v1/servers");
    await waitFor(() => expect(serverCalls().length).toBeGreaterThan(1));
    const calls = serverCalls();
    expect(calls[calls.length - 1][1]).toEqual(expect.objectContaining({
      params: expect.objectContaining({ labelIds: ["lbl-edge"] }),
    }));
  });

  it("shows the environment under the hostname when the server has no provider", async () => {
    mockCatalogApi();
    renderTable();

    await waitFor(() => {
      expect(screen.getByText("hanoi-web-01")).toBeDefined();
    });

    const row = screen.getByText("hanoi-web-01").closest("tr");
    expect(row).not.toBeNull();
    expect(within(row!).getByText("Production")).toBeDefined();
  });

  it("shows Unknown under the hostname when the server has neither provider nor environment", async () => {
    mockCatalogApi();
    renderTable();

    await waitFor(() => {
      expect(screen.getByText("bare-node-01")).toBeDefined();
    });

    const row = screen.getByText("bare-node-01").closest("tr");
    expect(row).not.toBeNull();
    expect(within(row!).getByText("Unknown")).toBeDefined();
  });
});

describe("ServerTable row editing", () => {
  const capabilities = (overrides: Record<string, boolean> = {}) => ({
    canRead: true,
    canEditProperties: true,
    canCreate: true,
    canDelete: true,
    canChangeLabels: true,
    canChangeOwner: false,
    canManageGrants: true,
    ...overrides,
  });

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
    capabilities: capabilities(),
  };

  const saigon = {
    id: "srv-saigon",
    ipAddress: "10.0.4.12",
    hostname: "saigon-web-01",
    osType: "Debian 12",
    environment: "Staging",
    status: "Active",
    datacenterId: "dc-saigon",
    labels: [],
    ownerUserId: "owner-2",
    effectivePermission: "viewer",
    sharedLabelIds: [],
    capabilities: capabilities({ canEditProperties: false, canCreate: false, canDelete: false, canChangeLabels: false }),
  };

  let servers: (typeof hanoi | typeof saigon)[] = [];
  let onEditClick = vi.fn();

  const mockCatalog = () => {
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === "/api/v1/datacenters") {
        return { data: [{ id: "dc-hanoi", name: "Hanoi DC" }, { id: "dc-saigon", name: "Saigon DC" }] };
      }
      if (url === "/api/v1/labels") return { data: [] };
      if (url === "/api/v1/servers") return { data: servers };
      return { data: [] };
    });
  };

  const renderTable = () => {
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
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return { queryClient };
  };

  /** A server row in table order; row 0 is the header. */
  const rowAt = (index: number) => screen.getAllByRole("row")[index + 1] as HTMLElement;

  const openEdit = async (user: ReturnType<typeof userEvent.setup>, index: number) => {
    await user.click(within(rowAt(index)).getByRole("button", { name: "Edit" }));
  };

  const storedPayload = {
    ipAddress: "10.0.4.11",
    osType: "Ubuntu 22.04",
    environment: "Production",
    status: "Active",
    datacenterId: "dc-hanoi",
    labels: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    servers = [{ ...hanoi }, { ...saigon }];
    onEditClick = vi.fn();
    vi.mocked(apiClient.put).mockReset().mockResolvedValue(undefined as never);
    mockCatalog();
  });

  it("turns the row into its fields when Edit is clicked and puts the focus on the first one", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openEdit(user, 0);

    const row = rowAt(0);
    expect(within(row).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-01");
    expect(within(row).getByLabelText(/\bos\b/i)).toHaveValue("Ubuntu 22.04");
    expect(within(row).getByLabelText(/environment/i)).toHaveValue("Production");
    expect(within(row).getByLabelText(/status/i)).toHaveValue("Active");
    expect(within(row).getByRole("button", { name: "Save" })).toBeVisible();
    expect(within(row).getByRole("button", { name: "Cancel" })).toBeVisible();
    await waitFor(() => expect(within(row).getByLabelText(/hostname/i)).toHaveFocus());
  });

  it("saves the edited hostname and sends every field it did not edit unchanged", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openEdit(user, 0);
    const hostname = within(rowAt(0)).getByLabelText(/hostname/i);
    await user.clear(hostname);
    await user.type(hostname, "hanoi-web-02");
    await user.click(within(rowAt(0)).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
    expect(apiClient.put).toHaveBeenCalledWith(
      "/api/v1/servers/srv-hanoi",
      expect.objectContaining({ hostname: "hanoi-web-02", ...storedPayload }),
    );
    await waitFor(() => expect(within(rowAt(0)).queryByRole("button", { name: "Save" })).toBeNull());
    expect(within(rowAt(0)).getByRole("button", { name: "Edit" })).toBeVisible();
  });

  it("cancels the row without sending anything and shows the stored values again", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openEdit(user, 0);
    const hostname = within(rowAt(0)).getByLabelText(/hostname/i);
    await user.clear(hostname);
    await user.type(hostname, "hanoi-web-typo");
    await user.click(within(rowAt(0)).getByRole("button", { name: "Cancel" }));

    expect(apiClient.put).not.toHaveBeenCalled();
    expect(within(rowAt(0)).queryByRole("button", { name: "Save" })).toBeNull();
    expect(within(rowAt(0)).queryByDisplayValue("hanoi-web-typo")).toBeNull();
    expect(within(rowAt(0)).getByText("hanoi-web-01")).toBeVisible();
  });

  it("saves on Enter without clicking Save", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openEdit(user, 0);
    const hostname = within(rowAt(0)).getByLabelText(/hostname/i);
    await waitFor(() => expect(hostname).toHaveFocus());
    await user.clear(hostname);
    await user.type(hostname, "hanoi-web-02");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
    expect(apiClient.put).toHaveBeenCalledWith(
      "/api/v1/servers/srv-hanoi",
      expect.objectContaining({ hostname: "hanoi-web-02", ...storedPayload }),
    );
  });

  it("cancels on Escape and hands the focus back to the Edit button", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openEdit(user, 0);
    const hostname = within(rowAt(0)).getByLabelText(/hostname/i);
    await waitFor(() => expect(hostname).toHaveFocus());
    await user.clear(hostname);
    await user.type(hostname, "hanoi-web-typo");
    await user.keyboard("{Escape}");

    await waitFor(() => expect(within(rowAt(0)).queryByRole("button", { name: "Save" })).toBeNull());
    expect(apiClient.put).not.toHaveBeenCalled();
    await waitFor(() => expect(within(rowAt(0)).getByRole("button", { name: "Edit" })).toHaveFocus());
  });

  it("keeps the row open with what was typed and shows the reason when the save is refused", async () => {
    vi.mocked(apiClient.put).mockRejectedValueOnce(new Error("Hostname is already in use."));
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openEdit(user, 0);
    const hostname = within(rowAt(0)).getByLabelText(/hostname/i);
    await user.clear(hostname);
    await user.type(hostname, "hanoi-web-02");
    await user.click(within(rowAt(0)).getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Hostname is already in use.")).toBeVisible();
    expect(within(rowAt(0)).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-02");
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
    await waitFor(() => expect(within(rowAt(0)).getByLabelText(/hostname/i)).toHaveFocus());
  });

  it("keeps the row open with what was typed when the list reloads underneath it", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderTable();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openEdit(user, 0);
    const hostname = within(rowAt(0)).getByLabelText(/hostname/i);
    await user.clear(hostname);
    await user.type(hostname, "hanoi-web-02");

    servers = [
      { ...hanoi, hostname: "hanoi-web-01-reloaded", osType: "Debian 13", datacenterId: "dc-saigon" },
      { ...saigon },
    ];
    await act(async () => {
      await queryClient.invalidateQueries();
    });

    expect(within(rowAt(0)).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-02");
    await waitFor(() => expect(within(rowAt(0)).getByLabelText(/\bos\b/i)).toHaveValue("Debian 13"));
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
    await user.click(within(rowAt(0)).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
    expect(apiClient.put).toHaveBeenCalledWith(
      "/api/v1/servers/srv-hanoi",
      expect.objectContaining({
        hostname: "hanoi-web-02",
        ipAddress: "10.0.4.11",
        osType: "Debian 13",
        environment: "Production",
        status: "Active",
        datacenterId: "dc-saigon",
        labels: null,
      }),
    );
  });

  it("does not fold or react to a click on the row while it is being edited", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openEdit(user, 0);
    fireEvent.click(rowAt(0));
    fireEvent.click(within(rowAt(0)).getByLabelText(/hostname/i));

    expect(screen.queryByText("DEPLOYED APPLICATIONS")).toBeNull();
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
  });

  it("leaves a row without edit rights as text and offers no fields", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("saigon-web-01")).toBeDefined());

    const row = rowAt(1);
    const edit = within(row).getByRole("button", { name: "Edit" });
    expect(edit).toBeDisabled();
    expect(edit).toHaveAccessibleDescription("You do not have permission to do this.");
    await user.click(edit);

    expect(within(row).queryByRole("button", { name: "Save" })).toBeNull();
    expect(within(row).queryByLabelText(/hostname/i)).toBeNull();
    expect(within(row).getByText("saigon-web-01")).toBeVisible();
  });

  it("opens the drawer for the row being edited from More details and keeps what was typed", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    await openEdit(user, 0);
    const hostname = within(rowAt(0)).getByLabelText(/hostname/i);
    await user.clear(hostname);
    await user.type(hostname, "hanoi-web-02");
    expect(onEditClick).not.toHaveBeenCalled();

    await user.click(within(rowAt(0)).getByRole("button", { name: "More details" }));

    expect(onEditClick).toHaveBeenCalledWith("srv-hanoi", "SERVER");
    expect(within(rowAt(0)).getByLabelText(/hostname/i)).toHaveValue("hanoi-web-02");
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
  });
});
