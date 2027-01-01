import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { router as appRouter } from "@/app/routes";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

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
vi.mock("@/app/pages/ExternalServices", () => ({
  ExternalServices: () => <div>External services tab page</div>,
}));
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

describe("the old External services address", () => {
  beforeEach(() => {
    signInAs(["Admin"]);
  });

  it("sends /external-services to /inventory/external-services and opens the page there", async () => {
    const memoryRouter = renderAppAt("/external-services");

    await waitFor(() => expect(pathname(memoryRouter)).toBe("/inventory/external-services"));
    expect(await screen.findByText("External services tab page")).toBeInTheDocument();
    expect(screen.getByText("Inventory workspace shell")).toBeInTheDocument();
  });

  it("replaces the old address so it does not stay in the history", async () => {
    const memoryRouter = renderAppAt("/external-services");

    await waitFor(() => expect(pathname(memoryRouter)).toBe("/inventory/external-services"));
    expect(memoryRouter.state.historyAction).toBe("REPLACE");
  });

  it("lands on the new address on a fresh load of /external-services", async () => {
    const first = renderAppAt("/external-services");
    await waitFor(() => expect(pathname(first)).toBe("/inventory/external-services"));
    cleanup();

    // A reload opens a fresh router at the address the browser was asked for.
    const second = renderAppAt("/external-services");
    await waitFor(() => expect(pathname(second)).toBe("/inventory/external-services"));
    expect(await screen.findByText("External services tab page")).toBeInTheDocument();
  });

  it("opens /inventory/external-services directly without a redirect", async () => {
    const memoryRouter = renderAppAt("/inventory/external-services");

    expect(await screen.findByText("External services tab page")).toBeInTheDocument();
    expect(pathname(memoryRouter)).toBe("/inventory/external-services");
  });
});
