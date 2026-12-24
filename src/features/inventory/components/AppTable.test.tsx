import { render, screen, waitFor, fireEvent, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppTable } from "@/features/inventory/components/AppTable";
import apiClient from "@/shared/api/client";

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

describe("AppTable Reproduction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("routes to dependency manager using application identity from the response contract", async () => {
    const mockData = [
      {
        id: "app-1",
        appCode: "APP-001",
        appName: "Test App",
        ownerId: "OWNER-1",
        risk: "Low",
        environment: "Staging",
        servers: []
      }
    ];

    vi.mocked(apiClient.get).mockResolvedValueOnce({ data: mockData });

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter>
            <AppTable 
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
      expect(screen.getByText("Test App")).toBeDefined();
    });

    const depButton = screen.getByTitle("View Dependency");
    fireEvent.click(depButton);

    expect(mockNavigate).toHaveBeenCalledWith("/dependency-manager?entityId=app-1&type=app");
  });

  it("renders 'N/A' when app.risk is undefined instead of crashing", async () => {
    const mockData = [
      {
        id: "1",
        appCode: "APP-001",
        appName: "Test App",
        ownerId: "OWNER-1",
        // risk: "High", // Intentionally omitted
        desc: "Test Description",
        servers: []
      }
    ];

    vi.mocked(apiClient.get).mockResolvedValueOnce({ data: mockData });

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter>
            <AppTable 
              onEditClick={vi.fn()}
              onMigrateClick={vi.fn()}
              onDeleteClick={vi.fn()}
              onSelectResult={vi.fn()} 
              onClearFilter={vi.fn()} 
            />
          </MemoryRouter>
        
      </QueryClientProvider>
    );

    // Wait for the skeleton to disappear and the data to render
    await waitFor(() => {
      expect(screen.getByText("Test App")).toBeDefined();
    });

    // Assert that "N/A" is rendered for the risk level
    expect(screen.getByText("N/A")).toBeDefined();
  });

  it("applies sub-acute rose theme for HIGH risk level", async () => {
    const mockData = [
      {
        id: "2",
        appCode: "APP-H",
        appName: "High Risk App",
        ownerId: "OWNER-2",
        risk: "High",
        servers: []
      }
    ];

    vi.mocked(apiClient.get).mockResolvedValueOnce({ data: mockData });

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter>
            <AppTable 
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
      // Find specifically the span that contains High/Medium to avoid matching app names
      const badges = screen.getAllByText(/High|Medium/i);
      const riskBadge = badges.find(el => el.tagName === "SPAN" && el.className.includes("border"));
      expect(riskBadge).toBeDefined();
      if (riskBadge) {
        expect(riskBadge.className).toContain("text-danger");
        expect(riskBadge.className).toContain("bg-danger/10");
      }
    });
  });

  it("applies amber theme for MEDIUM risk level", async () => {
    const mockData = [
      {
        id: "3",
        appCode: "APP-M",
        appName: "Medium Risk App",
        ownerId: "OWNER-3",
        risk: "Medium",
        servers: []
      }
    ];

    vi.mocked(apiClient.get).mockResolvedValueOnce({ data: mockData });

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter>
            <AppTable 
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
      const badges = screen.getAllByText(/High|Medium/i);
      const riskBadge = badges.find(el => el.tagName === "SPAN" && el.className.includes("border"));
      expect(riskBadge).toBeDefined();
      if (riskBadge) {
        expect(riskBadge.className).toContain("text-warning");
        expect(riskBadge.className).toContain("bg-warning/10");
      }
    });
  });

  it("renders 'UNKNOWN' when srv.protocol is undefined", async () => {
    const mockData = [
      {
        id: "1",
        appCode: "APP-001",
        appName: "Test App",
        ownerId: "OWNER-1",
        risk: "High",
        desc: "Test Description",
        servers: [
          {
            id: "s1",
            ipAddress: "1.1.1.1",
            hostname: "test-host",
            portNumber: 8080,
            // protocol: "http", // Intentionally omitted
          }
        ]
      }
    ];

    vi.mocked(apiClient.get).mockResolvedValueOnce({ data: mockData });

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter>
            <AppTable 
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
      expect(screen.getByText("Test App")).toBeDefined();
    });

    // Expand the row to show servers
    const row = screen.getByText("APP-001");
    row.click();

    await waitFor(() => {
      expect(screen.getByText("UNKNOWN")).toBeDefined();
    });
  });

  it("renders nested server details correctly", async () => {
    const mockData = [
      {
        id: "1",
        appCode: "APP-001",
        appName: "Test App",
        ownerId: "OWNER-1",
        risk: "Low",
        ownerUserId: "owner-1",
        effectivePermission: "owner",
        sharedLabelIds: [],
        capabilities: {
          canRead: true,
          canEditProperties: true,
          canCreate: true,
          canDelete: true,
          canChangeLabels: true,
          canChangeOwner: false,
          canManageGrants: true,
        },
        servers: [
          {
            id: "s1",
            ipAddress: "10.0.0.1",
            hostname: "prod-server-01",
            portNumber: 443,
            protocol: "https"
          }
        ]
      }
    ];

    vi.mocked(apiClient.get).mockResolvedValueOnce({ data: mockData });

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter>
            <AppTable 
              onEditClick={vi.fn()}
              onMigrateClick={vi.fn()}
              onDeleteClick={vi.fn()}
              onSelectResult={vi.fn()} 
              onClearFilter={vi.fn()} 
            />
          </MemoryRouter>
        
      </QueryClientProvider>
    );

    await waitFor(() => expect(screen.getByText("Test App")).toBeDefined());

    // Expand
    screen.getByText("APP-001").click();

    await waitFor(() => {
      expect(screen.getByText("prod-server-01")).toBeDefined();
      expect(screen.getByText("10.0.0.1")).toBeDefined();
      expect(screen.getByText("443")).toBeDefined();
      expect(screen.getByText("HTTPS")).toBeDefined();
    });
  });

  it("does not render action buttons for nested server rows", async () => {
    const mockData = [
      {
        id: "1",
        appCode: "APP-001",
        appName: "Test App",
        ownerId: "OWNER-1",
        risk: "Low",
        ownerUserId: "owner-1",
        effectivePermission: "owner",
        sharedLabelIds: [],
        capabilities: {
          canRead: true,
          canEditProperties: true,
          canCreate: true,
          canDelete: true,
          canChangeLabels: true,
          canChangeOwner: false,
          canManageGrants: true,
        },
        servers: [
          {
            id: "s1",
            ipAddress: "10.0.0.1",
            hostname: "prod-server-01",
            portNumber: 443,
            protocol: "https"
          }
        ]
      }
    ];

    vi.mocked(apiClient.get).mockResolvedValueOnce({ data: mockData });

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        
          <MemoryRouter>
            <AppTable 
              onEditClick={vi.fn()}
              onMigrateClick={vi.fn()}
              onDeleteClick={vi.fn()}
              onSelectResult={vi.fn()} 
              onClearFilter={vi.fn()} 
            />
          </MemoryRouter>
        
      </QueryClientProvider>
    );

    await waitFor(() => expect(screen.getByText("Test App")).toBeDefined());

    // Expand
    screen.getByText("APP-001").click();

    await waitFor(() => {
      expect(screen.getByText("prod-server-01")).toBeDefined();
    });

    // The main row should have actions, but the nested table should not have "Actions" column or action buttons
    const actionsHeaders = screen.queryAllByText("Actions");
    expect(actionsHeaders.length).toBe(1); // Only the main table header
    
    // Find all trash icons (Delete buttons)
    // They are rendered using Lucide Trash2
    const deleteButtons = screen.queryAllByTitle("Delete");
    expect(deleteButtons.length).toBe(1); // Only for the main application row
  });

  it("renders labels correctly", async () => {
    const mockData = [
      {
        id: "1",
        appCode: "APP-001",
        appName: "Test App",
        ownerId: "OWNER-1",
        risk: "Low",
        labels: [{ key: "ENV", value: "PROD" }, { key: "TIER", value: "1" }],
        servers: []
      }
    ];

    vi.mocked(apiClient.get).mockResolvedValueOnce({ data: mockData });

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AppTable 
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
      expect(screen.getByText("Test App")).toBeDefined();
      expect(screen.getByText("ENV:")).toBeDefined();
      expect(screen.getByText("PROD")).toBeDefined();
      expect(screen.getByText("TIER:")).toBeDefined();
      expect(screen.getByText("1")).toBeDefined();
    });
  });
});



describe("AppTable row editing", () => {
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
    capabilities: capabilities(),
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
    capabilities: capabilities({ canEditProperties: false, canCreate: false, canDelete: false, canChangeLabels: false }),
  };

  let apps: (typeof checkout | typeof reporting)[] = [];
  let onEditClick = vi.fn();

  const mockCatalog = () => {
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === "/api/v1/applications") return { data: apps };
      return { data: [] };
    });
  };

  const renderTable = () => {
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

  /** An application row in table order; row 0 is the header. */
  const rowAt = (index: number) => screen.getAllByRole("row")[index + 1] as HTMLElement;

  const openEdit = async (user: ReturnType<typeof userEvent.setup>, index: number) => {
    await user.click(within(rowAt(index)).getByRole("button", { name: "Edit" }));
  };

  const storedPayload = {
    ownerTeam: "Payments",
    risk: "High",
    icon: "shopping-cart",
    techStack: "React 18",
    labels: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    apps = [{ ...checkout }, { ...reporting }];
    onEditClick = vi.fn();
    vi.mocked(apiClient.put).mockReset().mockResolvedValue(undefined as never);
    mockCatalog();
  });

  it("turns the row into its fields when Edit is clicked and puts the focus on the first one", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

    await openEdit(user, 0);

    const row = rowAt(0);
    expect(within(row).getByLabelText(/name/i)).toHaveValue("Checkout web");
    expect(within(row).getByLabelText(/owner/i)).toHaveValue("Payments");
    expect(within(row).getByLabelText(/risk/i)).toHaveValue("High");
    expect(within(row).getByRole("button", { name: "Save" })).toBeVisible();
    expect(within(row).getByRole("button", { name: "Cancel" })).toBeVisible();
    await waitFor(() => expect(within(row).getByLabelText(/name/i)).toHaveFocus());
  });

  it("saves the edited name and sends every field it did not edit unchanged", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

    await openEdit(user, 0);
    const name = within(rowAt(0)).getByLabelText(/name/i);
    await user.clear(name);
    await user.type(name, "Checkout web EU");
    await user.click(within(rowAt(0)).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
    expect(apiClient.put).toHaveBeenCalledWith(
      "/api/v1/applications/app-1",
      expect.objectContaining({ appName: "Checkout web EU", ...storedPayload }),
    );
    await waitFor(() => expect(within(rowAt(0)).queryByRole("button", { name: "Save" })).toBeNull());
    expect(within(rowAt(0)).getByRole("button", { name: "Edit" })).toBeVisible();
  });

  it("cancels the row without sending anything and shows the stored values again", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

    await openEdit(user, 0);
    const name = within(rowAt(0)).getByLabelText(/name/i);
    await user.clear(name);
    await user.type(name, "Checkout web typo");
    await user.click(within(rowAt(0)).getByRole("button", { name: "Cancel" }));

    expect(apiClient.put).not.toHaveBeenCalled();
    expect(within(rowAt(0)).queryByRole("button", { name: "Save" })).toBeNull();
    expect(within(rowAt(0)).queryByDisplayValue("Checkout web typo")).toBeNull();
    expect(within(rowAt(0)).getByText("Checkout web")).toBeVisible();
  });

  it("saves on Enter without clicking Save", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

    await openEdit(user, 0);
    const name = within(rowAt(0)).getByLabelText(/name/i);
    await waitFor(() => expect(name).toHaveFocus());
    await user.clear(name);
    await user.type(name, "Checkout web EU");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
    expect(apiClient.put).toHaveBeenCalledWith(
      "/api/v1/applications/app-1",
      expect.objectContaining({ appName: "Checkout web EU", ...storedPayload }),
    );
  });

  it("cancels on Escape and hands the focus back to the Edit button", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

    await openEdit(user, 0);
    const name = within(rowAt(0)).getByLabelText(/name/i);
    await waitFor(() => expect(name).toHaveFocus());
    await user.clear(name);
    await user.type(name, "Checkout web typo");
    await user.keyboard("{Escape}");

    await waitFor(() => expect(within(rowAt(0)).queryByRole("button", { name: "Save" })).toBeNull());
    expect(apiClient.put).not.toHaveBeenCalled();
    await waitFor(() => expect(within(rowAt(0)).getByRole("button", { name: "Edit" })).toHaveFocus());
  });

  it("keeps the row open with what was typed and shows the reason when the save is refused", async () => {
    vi.mocked(apiClient.put).mockRejectedValueOnce(new Error("Owner team is not allowed to change."));
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

    await openEdit(user, 0);
    const name = within(rowAt(0)).getByLabelText(/name/i);
    await user.clear(name);
    await user.type(name, "Checkout web EU");
    await user.click(within(rowAt(0)).getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Owner team is not allowed to change.")).toBeVisible();
    expect(within(rowAt(0)).getByLabelText(/name/i)).toHaveValue("Checkout web EU");
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
    await waitFor(() => expect(within(rowAt(0)).getByLabelText(/name/i)).toHaveFocus());
  });

  it("keeps the row open with what was typed when the list reloads underneath it", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderTable();
    await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

    await openEdit(user, 0);
    const name = within(rowAt(0)).getByLabelText(/name/i);
    await user.clear(name);
    await user.type(name, "Checkout web EU");

    apps = [
      { ...checkout, appName: "Checkout web reloaded", ownerTeam: "Platform", risk: "Critical", techStack: "React 19" },
      { ...reporting },
    ];
    await act(async () => {
      await queryClient.invalidateQueries();
    });

    expect(within(rowAt(0)).getByLabelText(/name/i)).toHaveValue("Checkout web EU");
    await waitFor(() => {
      expect(within(rowAt(0)).getByLabelText(/owner/i)).toHaveValue("Platform");
      expect(within(rowAt(0)).getByLabelText(/risk/i)).toHaveValue("Critical");
    });
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
    await user.click(within(rowAt(0)).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(apiClient.put).toHaveBeenCalledTimes(1));
    expect(apiClient.put).toHaveBeenCalledWith(
      "/api/v1/applications/app-1",
      expect.objectContaining({
        appName: "Checkout web EU",
        ownerTeam: "Platform",
        risk: "Critical",
        icon: "shopping-cart",
        techStack: "React 19",
        labels: null,
      }),
    );
  });

  it("does not fold or react to a click on the row while it is being edited", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

    await openEdit(user, 0);
    fireEvent.click(rowAt(0));
    fireEvent.click(within(rowAt(0)).getByLabelText(/name/i));

    expect(screen.queryByText("DEPLOYED SERVERS")).toBeNull();
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
  });

  it("leaves a row without edit rights as text and offers no fields", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("Reporting")).toBeDefined());

    const row = rowAt(1);
    const edit = within(row).getByRole("button", { name: "Edit" });
    expect(edit).toBeDisabled();
    expect(edit).toHaveAccessibleDescription("You do not have permission to do this.");
    await user.click(edit);

    expect(within(row).queryByRole("button", { name: "Save" })).toBeNull();
    expect(within(row).queryByLabelText(/name/i)).toBeNull();
    expect(within(row).getByText("Reporting")).toBeVisible();
  });

  it("opens the drawer for the row being edited from More details and keeps what was typed", async () => {
    const user = userEvent.setup();
    renderTable();
    await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());

    await openEdit(user, 0);
    const name = within(rowAt(0)).getByLabelText(/name/i);
    await user.clear(name);
    await user.type(name, "Checkout web EU");
    expect(onEditClick).not.toHaveBeenCalled();

    await user.click(within(rowAt(0)).getByRole("button", { name: "More details" }));

    expect(onEditClick).toHaveBeenCalledWith("app-1", "APP");
    expect(within(rowAt(0)).getByLabelText(/name/i)).toHaveValue("Checkout web EU");
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
  });
});
