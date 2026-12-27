import { render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { router as appRouter } from "@/app/routes";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

/**
 * Who may open /admin/overview and where an administrator starts: a system administrator stays
 * on the address and gets the page, any other signed-in user gets the access-denied answer of
 * the other administration routes and never sees the page, and the start page of an
 * administrator stays /admin/users.
 */

const OVERVIEW = {
  users: { total: 12, administrators: 3, locked: 2 },
  catalog: { datacenters: 4, servers: 9, applications: 15, externalServices: 6, dependencies: 7 },
  ports: { total: 20, monitored: 18, up: 14, down: 3, unknown: 1 },
  generatedAt: "2026-12-26T10:00:00Z",
};

vi.mock("@/shared/api/client", () => ({
  default: {
    get: vi.fn((url: string) => {
      const path = new URL(url, "http://fake.test").pathname;
      if (path === "/api/v1/admin/overview") return Promise.resolve({ data: OVERVIEW });
      return Promise.resolve({ data: [] });
    }),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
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

beforeEach(() => {
  signInAs(["SystemAdmin"]);
});

describe("the /admin/overview route by role", () => {
  it("keeps a system administrator on /admin/overview and opens the page", async () => {
    signInAs(["SystemAdmin"]);
    const memoryRouter = renderAppAt("/admin/overview");

    expect(await screen.findByRole("heading", { name: "Overview" })).toBeVisible();
    expect(memoryRouter.state.location.pathname).toBe("/admin/overview");
    expect(await screen.findByRole("heading", { name: "Recent changes" })).toBeVisible();
  });

  it("answers a user without SystemAdmin with 403 Access Denied and shows no overview", async () => {
    signInAs(["Admin"]);
    const memoryRouter = renderAppAt("/admin/overview");

    expect(await screen.findByText("403 - Access Denied")).toBeVisible();
    expect(memoryRouter.state.location.pathname, "the user was sent somewhere else instead of the refusal").toBe(
      "/admin/overview",
    );
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Overview" })).not.toBeInTheDocument(),
    );
    expect(within(screen.getByRole("main")).queryByText("Recent changes")).not.toBeInTheDocument();
  });

  it("keeps /admin/users as the start page of a system administrator", async () => {
    signInAs(["SystemAdmin"]);
    const memoryRouter = renderAppAt("/");

    await waitFor(() => expect(memoryRouter.state.location.pathname).toBe("/admin/users"));
    expect(await screen.findByRole("heading", { name: "User management" })).toBeVisible();
  });
});
