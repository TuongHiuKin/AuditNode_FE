import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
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
