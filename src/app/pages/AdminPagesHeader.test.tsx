import type { ReactElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { HeaderProvider, useHeader } from "@/app/hooks/useHeader";
import { AdminUsers } from "@/app/pages/AdminUsers";
import { AdminUserDetail } from "@/app/pages/AdminUserDetail";

vi.mock("@/features/admin-users/api/useAdminUsers", () => ({
  useAdminUsers: () => ({
    users: { data: [{ id: "u1", username: "alice", email: "alice@example.test", enabled: true, isSystemAdmin: false }], isPending: false, isError: false },
    status: { isPending: false, mutate: vi.fn() },
    create: { isPending: false, mutateAsync: vi.fn() },
    role: { isPending: false, mutateAsync: vi.fn() },
    remove: { isPending: false, mutateAsync: vi.fn() },
    size: 25,
  }),
}));

vi.mock("@/features/admin-users/api/adminOwnerCatalog", () => ({
  useOwnerCatalog: () => ({
    status: "success",
    data: {
      ownerUserId: "u1",
      username: "alice",
      email: "alice@example.test",
      servers: [],
      applications: [],
      externalServices: [],
      dependencies: [],
      labels: [],
    },
  }),
  useLabelGrants: () => ({
    grants: [],
    status: "success",
    create: { isPending: false, mutateAsync: vi.fn() },
    update: { isPending: false, mutateAsync: vi.fn() },
    revoke: { isPending: false, mutateAsync: vi.fn() },
  }),
}));

/** Reads the breadcrumbs the page set through useHeader, the way the Topbar shows them. */
function BreadcrumbProbe() {
  const { breadcrumbs } = useHeader();
  return <p data-testid="page-header">{breadcrumbs.join(" / ")}</p>;
}

function renderAdminPage(path: string, routePath: string, element: ReactElement) {
  return render(
    <HeaderProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={routePath} element={element} />
        </Routes>
      </MemoryRouter>
      <BreadcrumbProbe />
    </HeaderProvider>,
  );
}

describe("page header of the administration pages", () => {
  it("AdminUsers sets ADMINISTRATION / USERS", async () => {
    renderAdminPage("/admin/users", "/admin/users", <AdminUsers />);

    await waitFor(() => expect(screen.getByTestId("page-header")).toHaveTextContent("ADMINISTRATION / USERS"));
  });

  it("AdminUserDetail sets ADMINISTRATION / USERS", async () => {
    renderAdminPage("/admin/users/u1", "/admin/users/:id", <AdminUserDetail />);

    await waitFor(() => expect(screen.getByTestId("page-header")).toHaveTextContent("ADMINISTRATION / USERS"));
  });
});
