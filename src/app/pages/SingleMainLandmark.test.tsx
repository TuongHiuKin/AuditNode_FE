import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Layout } from "@/app/components/Layout";
import { InventoryLayout } from "@/app/pages/InventoryLayout";
import { AdminUsers } from "@/app/pages/AdminUsers";
import { AdminUserDetail } from "@/app/pages/AdminUserDetail";
import { ExternalServices } from "@/app/pages/ExternalServices";

// The pages are rendered inside the real Layout; only the data hooks they call are mocked.
vi.mock("@/features/catalog/api/useCatalogPages", () => ({
  useCatalogPages: () => ({
    items: [],
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));

vi.mock("@/features/admin-users/api/useAdminUsers", () => ({
  useAdminUsers: () => ({
    users: { data: [], isPending: false, isError: false },
    status: { isPending: false, mutate: vi.fn() },
    create: { isPending: false, mutateAsync: vi.fn() },
    role: { isPending: false, mutateAsync: vi.fn() },
    remove: { isPending: false, mutateAsync: vi.fn() },
    size: 25,
  }),
}));

const ownerCatalog = {
  username: "alice",
  email: "alice@example.test",
  ownerUserId: "u1",
  servers: [],
  applications: [],
  externalServices: [],
  dependencies: [],
  labels: [],
};

vi.mock("@/features/admin-users/api/adminOwnerCatalog", () => ({
  useOwnerCatalog: () => ({ status: "success", data: ownerCatalog }),
  useLabelGrants: () => ({
    grants: [],
    status: "success",
    create: { isPending: false, mutateAsync: vi.fn() },
    update: { isPending: false, mutateAsync: vi.fn() },
    revoke: { isPending: false, mutateAsync: vi.fn() },
  }),
}));

vi.mock("@/features/external-services/api/useExternalServices", () => ({
  useExternalServices: () => ({
    services: [],
    status: "success",
    create: { isPending: false, mutateAsync: vi.fn() },
    update: { isPending: false, mutateAsync: vi.fn() },
    remove: { isPending: false, mutateAsync: vi.fn() },
  }),
}));

function renderInLayout(path: string, routePath: string, element: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Layout />}>
            <Route path={routePath} element={element} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderInventoryRoute(path: string, element: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/inventory" element={<InventoryLayout />}>
              <Route path="external-services" element={element} />
            </Route>
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("single main landmark inside the Layout", () => {
  it("exposes one main landmark when the Layout renders a plain child", () => {
    renderInLayout("/plain", "/plain", <p>Routed content</p>);
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });

  it("ExternalServices at its inventory address renders exactly one main landmark inside the Layout", () => {
    renderInLayout("/inventory/external-services", "/inventory/external-services", <ExternalServices />);
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });

  it("ExternalServices on its third Inventory tab renders exactly one main landmark", () => {
    renderInventoryRoute("/inventory/external-services", <ExternalServices />);
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });

  it("AdminUsers renders exactly one main landmark inside the Layout", () => {
    renderInLayout("/admin/users", "/admin/users", <AdminUsers />);
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });

  it("AdminUserDetail renders exactly one main landmark inside the Layout", () => {
    renderInLayout("/admin/users/u1", "/admin/users/:id", <AdminUserDetail />);
    expect(screen.getAllByRole("main")).toHaveLength(1);
  });
});
