import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { router as appRouter } from "@/app/routes";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

/**
 * The page after the last one: with exactly a full page of entries (25) Next stays enabled, and
 * the page it opens is empty. It says "No more entries." and keeps Previous enabled; "No changes
 * recorded yet." belongs to page 1 without a filter only.
 */

type Entry = {
  id: string;
  at: string;
  actorUserId: string | null;
  actorUsername: string | null;
  action: string;
  targetUserId: string | null;
  targetUsername: string | null;
  details: Record<string, string> | null;
};

type LogRequest = { first: number; max: number };

const fake = vi.hoisted(() => {
  const state = { entries: [] as Entry[], requests: [] as LogRequest[] };

  function auditLog(params: Record<string, unknown>) {
    const first = params.first === undefined || params.first === null ? 0 : Number(params.first);
    const max = params.max === undefined || params.max === null ? 50 : Number(params.max);
    state.requests.push({ first, max });
    return Promise.resolve({ data: state.entries.slice(first, first + max) });
  }

  return { state, auditLog };
});

vi.mock("@/shared/api/client", () => ({
  default: {
    get: vi.fn((url: string, config?: { params?: Record<string, unknown> }) => {
      if (url === "/api/v1/admin/audit-log") return fake.auditLog(config?.params ?? {});
      return Promise.resolve({ data: [] });
    }),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

function entry(index: number): Entry {
  return {
    id: `member-${index}`,
    at: new Date(Date.UTC(2026, 11, 20, 12, 0, index)).toISOString(),
    actorUserId: "u-ada",
    actorUsername: "ada",
    action: "user_created",
    targetUserId: `u-member-${index}`,
    targetUsername: `member-${index}`,
    details: { role: "user" },
  };
}

function rows(): HTMLElement[] {
  const table = within(screen.getByRole("main")).getByRole("table");
  return within(table).getAllByRole("row").slice(1);
}

beforeEach(() => {
  setAuthenticatedSession("memory-token", {
    id: "u-ada",
    username: "ada",
    email: "ada@example.test",
    roles: ["SystemAdmin"],
  });
  fake.state.entries = Array.from({ length: 25 }, (_, index) => entry(index + 1));
  fake.state.requests = [];
});

describe("the Audit log page after the last page", () => {
  it("says No more entries. on the empty page after a full page and keeps Previous enabled", async () => {
    const memoryRouter = createMemoryRouter(appRouter.routes, { initialEntries: ["/admin/audit-log"] });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={memoryRouter} />
      </QueryClientProvider>,
    );
    await screen.findByRole("heading", { name: "Audit log" });
    await waitFor(() => expect(rows()).toHaveLength(25));

    const user = userEvent.setup();
    expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Next" }));

    expect(await screen.findByText("No more entries.")).toBeVisible();
    expect(fake.state.requests[fake.state.requests.length - 1]).toEqual({ first: 25, max: 25 });
    expect(screen.getByText("Page 2")).toBeVisible();
    expect(screen.getByRole("button", { name: "Previous" })).toBeEnabled();
    expect(screen.queryByText("No changes recorded yet.")).not.toBeInTheDocument();
    expect(screen.queryByText("No entries match.")).not.toBeInTheDocument();
  });
});
