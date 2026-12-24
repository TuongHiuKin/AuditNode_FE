import { act, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { router as appRouter } from "@/app/routes";
import { beginAuthInitialization, setAuthenticatedSession } from "@/shared/auth/authStore";

// The pages are replaced by stubs that name them, so the test reads the URL the router chooses
// and the page that URL opens; the real pages belong to their own tests.
vi.mock("@/app/pages/AdminUsers", () => ({ AdminUsers: () => <div>Administration users page</div> }));
vi.mock("@/app/pages/AdminUserDetail", () => ({ AdminUserDetail: () => <div>Administration user detail page</div> }));
vi.mock("@/app/pages/InventoryLayout", () => ({
  InventoryLayout: () => (
    <div>
      Inventory workspace shell
      <Outlet />
    </div>
  ),
}));
vi.mock("@/app/pages/Inventory", () => ({ Inventory: ({ type }: { type: string }) => <div>Inventory {type} list</div> }));
vi.mock("@/app/pages/Topology", () => ({ Topology: () => <div>Topology workspace page</div> }));

// The Topbar inside the real Layout lists labels; this keeps the route test off the network.
vi.mock("@/features/catalog/api/useCatalogPages", () => ({
  useCatalogPages: () => ({
    items: [],
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
}));

function signInAs(roles: string[]) {
  setAuthenticatedSession("memory-token", { id: "user-1", username: "worker", roles });
}

function renderAppAt(path: string) {
  const memoryRouter = createMemoryRouter(appRouter.routes, { initialEntries: [path] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={memoryRouter} />
    </QueryClientProvider>,
  );
  return memoryRouter;
}

const pathname = (memoryRouter: ReturnType<typeof renderAppAt>) => memoryRouter.state.location.pathname;

describe("start page per role", () => {
  beforeEach(() => {
    beginAuthInitialization();
  });

  it("waits while the session is being restored and then starts an administrator on /admin/users", async () => {
    const memoryRouter = renderAppAt("/");

    expect(pathname(memoryRouter)).toBe("/");
    expect(screen.getByRole("status")).toHaveTextContent(/restoring session/i);
    expect(screen.queryByText("Administration users page")).not.toBeInTheDocument();
    expect(screen.queryByText("Inventory servers list")).not.toBeInTheDocument();

    act(() => {
      signInAs(["SystemAdmin"]);
    });

    await waitFor(() => expect(pathname(memoryRouter)).toBe("/admin/users"));
    expect(await screen.findByText("Administration users page")).toBeInTheDocument();
  });

  it("starts every other user on /inventory/servers", async () => {
    signInAs(["Admin"]);
    const memoryRouter = renderAppAt("/");

    await waitFor(() => expect(pathname(memoryRouter)).toBe("/inventory/servers"));
    expect(await screen.findByText("Inventory servers list")).toBeInTheDocument();
  });

  it("sends an administrator who opens an unknown address to /admin/users", async () => {
    signInAs(["SystemAdmin"]);
    const memoryRouter = renderAppAt("/no-such-page");

    await waitFor(() => expect(pathname(memoryRouter)).toBe("/admin/users"));
    expect(await screen.findByText("Administration users page")).toBeInTheDocument();
  });

  it("sends every other user who opens an unknown address to /inventory/servers", async () => {
    signInAs(["Viewer"]);
    const memoryRouter = renderAppAt("/no-such-page");

    await waitFor(() => expect(pathname(memoryRouter)).toBe("/inventory/servers"));
  });

  it("starts an administrator on /admin/users on every fresh load of /", async () => {
    signInAs(["SystemAdmin"]);
    const memoryRouter = renderAppAt("/");

    await waitFor(() => expect(pathname(memoryRouter)).toBe("/admin/users"));
  });

  it("still opens a directly linked page", async () => {
    signInAs(["SystemAdmin"]);
    const memoryRouter = renderAppAt("/topology");

    expect(pathname(memoryRouter)).toBe("/topology");
    expect(await screen.findByText("Topology workspace page")).toBeInTheDocument();
  });
});
