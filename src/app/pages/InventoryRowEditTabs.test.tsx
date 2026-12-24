import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { InventoryLayout } from "@/app/pages/InventoryLayout";
import { Inventory } from "@/app/pages/Inventory";
import { ROW_SWITCH_NOTICE } from "@/shared/hooks/useRowEdit";
import apiClient from "@/shared/api/client";

vi.mock("@/app/hooks/useHeader", () => ({
  useHeader: () => ({ setHeader: vi.fn() }),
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
 * The inventory tabs while a row is being edited: a changed row is not dropped by a tab click,
 * and the tab bar says so in the row; an unchanged open row gives way to the other tab.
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

const hanoi = {
  id: "srv-hanoi",
  ipAddress: "10.0.4.11",
  hostname: "hanoi-web-01",
  osType: "Ubuntu 22.04",
  environment: "Production",
  status: "Active",
  datacenterId: "dc-hanoi",
  labels: [],
  ownerUserId: "owner-1",
  effectivePermission: "owner",
  sharedLabelIds: [],
  capabilities: OWNER,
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
  labels: [],
  ownerUserId: "owner-1",
  effectivePermission: "owner",
  sharedLabelIds: [],
  capabilities: OWNER,
};

function Where() {
  const location = useLocation();
  return <p data-testid="where">{location.pathname}</p>;
}

describe("inventory tabs over an open row", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === "/api/v1/servers") return { data: [hanoi] };
      if (url === "/api/v1/applications") return { data: [checkout] };
      if (url === "/api/v1/datacenters") return { data: [{ id: "dc-hanoi", name: "Hanoi DC" }] };
      return { data: [] };
    });
    vi.mocked(apiClient.put).mockResolvedValue(undefined as never);
  });

  const renderInventory = () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/inventory/servers"]}>
          <Routes>
            <Route path="/inventory" element={<InventoryLayout />}>
              <Route path="servers" element={<Inventory type="servers" />} />
              <Route path="applications" element={<Inventory type="applications" />} />
            </Route>
          </Routes>
          <Where />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  };

  it("holds the tab click back with the row notice while the open row has changes", async () => {
    const user = userEvent.setup();
    renderInventory();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    const row = () => screen.getAllByRole("row")[1] as HTMLElement;
    await user.click(within(row()).getByRole("button", { name: "Edit" }));
    const hostname = within(row()).getByLabelText(/hostname/i);
    await user.clear(hostname);
    await user.type(hostname, "hanoi-web-02");

    await user.click(screen.getByRole("link", { name: "Applications" }));

    expect(await within(row()).findByText(ROW_SWITCH_NOTICE)).toBeVisible();
    expect(screen.getByTestId("where").textContent).toBe("/inventory/servers");
    expect(within(row()).getByRole("button", { name: "Save" })).toBeVisible();
  });

  it("lets the tab click through when the open row has no changes", async () => {
    const user = userEvent.setup();
    renderInventory();
    await waitFor(() => expect(screen.getByText("hanoi-web-01")).toBeDefined());

    const row = () => screen.getAllByRole("row")[1] as HTMLElement;
    await user.click(within(row()).getByRole("button", { name: "Edit" }));
    await user.click(screen.getByRole("link", { name: "Applications" }));

    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/inventory/applications"));
    await waitFor(() => expect(screen.getByText("Checkout web")).toBeDefined());
  });
});
