import { render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { router as appRouter } from "@/app/routes";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

/**
 * Who may open /admin/audit-log: a system administrator stays on the address and gets the page,
 * any other signed-in user gets the access-denied answer of the other administration routes and
 * never sees the audit log. The API is faked so the page can render its empty list.
 */

vi.mock("@/shared/api/client", () => ({
  default: {
    get: vi.fn(() => Promise.resolve({ data: [] })),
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

describe("the /admin/audit-log route by role", () => {
  it("keeps a system administrator on /admin/audit-log and opens the page", async () => {
    signInAs(["SystemAdmin"]);
    const memoryRouter = renderAppAt("/admin/audit-log");

    expect(await screen.findByRole("heading", { name: "Audit log" })).toBeVisible();
    expect(memoryRouter.state.location.pathname).toBe("/admin/audit-log");
    expect(await screen.findByText("No changes recorded yet.")).toBeVisible();
  });

  it("answers a user without SystemAdmin with 403 Access Denied and shows no audit log", async () => {
    signInAs(["Admin"]);
    const memoryRouter = renderAppAt("/admin/audit-log");

    expect(await screen.findByText("403 - Access Denied")).toBeVisible();
    expect(memoryRouter.state.location.pathname, "the user was sent somewhere else instead of the refusal").toBe(
      "/admin/audit-log",
    );
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Audit log" })).not.toBeInTheDocument());
    expect(screen.queryByLabelText("Search by username")).not.toBeInTheDocument();
    expect(within(screen.getByRole("main")).queryByRole("table")).not.toBeInTheDocument();
  });
});
