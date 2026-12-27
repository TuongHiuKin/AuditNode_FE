import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { router as appRouter } from "@/app/routes";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

/**
 * A Refresh that fails after a good load: the part whose request failed shows its error alone,
 * with no stale figure, no stale time and no stale change, while the other part stays readable.
 * When both answer again, a further Refresh brings everything back.
 */

type Overview = {
  users: { total: number; administrators: number; locked: number };
  catalog: {
    datacenters: number;
    servers: number;
    applications: number;
    externalServices: number;
    dependencies: number;
  };
  ports: { total: number; monitored: number; up: number; down: number; unknown: number };
  generatedAt: string;
};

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

function overview(overrides: Partial<Overview> = {}): Overview {
  return {
    users: { total: 12, administrators: 3, locked: 2 },
    catalog: { datacenters: 4, servers: 9, applications: 15, externalServices: 6, dependencies: 7 },
    ports: { total: 20, monitored: 18, up: 14, down: 3, unknown: 1 },
    generatedAt: "2026-12-26T10:00:00Z",
    ...overrides,
  };
}

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "e-1",
    at: "2026-12-20T20:15:30Z",
    actorUserId: "u-ada",
    actorUsername: "ada",
    action: "user_created",
    targetUserId: "u-bob",
    targetUsername: "bob",
    details: { role: "admin" },
    ...overrides,
  };
}

/** A creation with details, a lock without details and an action this version does not know. */
function recentEntries(): Entry[] {
  return [
    entry({ id: "e-1", action: "user_created", targetUsername: "bob", details: { role: "admin" } }),
    entry({ id: "e-2", action: "user_locked", targetUsername: "cleo", details: null }),
    entry({ id: "e-3", action: "role_renamed", targetUsername: "erin", details: null }),
  ];
}

const fake = vi.hoisted(() => {
  const state = {
    overview: null as Overview | null,
    overviewFail: false,
    entries: [] as Entry[],
    auditFail: false,
  };

  function overviewResponse() {
    if (state.overviewFail) return Promise.reject(new Error("Request failed"));
    return Promise.resolve({ data: state.overview });
  }

  function auditLogResponse() {
    if (state.auditFail) return Promise.reject(new Error("Request failed"));
    return Promise.resolve({ data: state.entries });
  }

  return { state, overviewResponse, auditLogResponse };
});

vi.mock("@/shared/api/client", () => ({
  default: {
    get: vi.fn((url: string) => {
      const path = new URL(url, "http://fake.test").pathname;
      if (path === "/api/v1/admin/overview") return fake.overviewResponse();
      if (path === "/api/v1/admin/audit-log") return fake.auditLogResponse();
      return Promise.resolve({ data: [] });
    }),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

function signInAsSystemAdmin() {
  setAuthenticatedSession("memory-token", {
    id: "u-ada",
    username: "ada",
    email: "ada@example.test",
    roles: ["SystemAdmin"],
  });
}

function renderOverview() {
  const memoryRouter = createMemoryRouter(appRouter.routes, { initialEntries: ["/admin/overview"] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={memoryRouter} />
    </QueryClientProvider>,
  );
  return memoryRouter;
}

function main(): HTMLElement {
  return screen.getByRole("main");
}

function textOf(element: Element): string {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim();
}

function tokenPattern(value: number | string): RegExp {
  const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^0-9])${escaped}([^0-9]|$)`);
}

/** The smallest element that holds every pattern; null when no single element does. */
function smallestHolding(container: HTMLElement, ...patterns: RegExp[]): Element | null {
  const candidates = Array.from(container.querySelectorAll("*")).filter((element) => {
    const text = textOf(element);
    return patterns.every((pattern) => pattern.test(text));
  });
  const smallest = candidates.filter(
    (element) => !candidates.some((other) => other !== element && element.contains(other)),
  );
  return smallest.find((element) => element !== container) ?? null;
}

function figureText(label: RegExp, value: number | string): Element | null {
  return smallestHolding(main(), label, tokenPattern(value));
}

function refreshButton(): HTMLElement {
  return screen.getByRole("button", { name: "Refresh" });
}

beforeEach(() => {
  signInAsSystemAdmin();
  fake.state.overview = overview();
  fake.state.overviewFail = false;
  fake.state.entries = recentEntries();
  fake.state.auditFail = false;
});

describe("a Refresh that fails after a good load", () => {
  it("shows only the figures error, with no old figure and no old time, and the recent changes stay", async () => {
    renderOverview();
    await screen.findByRole("heading", { name: "Overview" });
    await waitFor(() => expect(figureText(/total/i, 12)).not.toBeNull());
    await waitFor(() => expect(within(main()).getByText("Created as admin")).toBeVisible());
    expect(textOf(main()), "the page does not say when the figures were made").toMatch(/Figures from/i);

    fake.state.overviewFail = true;
    const user = userEvent.setup();
    await user.click(refreshButton());

    await waitFor(() =>
      expect(
        textOf(main()),
        "the page shows no error text when the overview Refresh fails",
      ).toMatch(/unable to load/i),
    );
    await waitFor(() => expect(figureText(/total/i, 12), "an old figure is still shown after the failing Refresh").toBeNull());
    expect(textOf(main()), "the old time of the figures is still shown after the failing Refresh").not.toMatch(
      /Figures from/i,
    );
    expect(within(main()).getByText("Created as admin"), "the recent changes were hidden too").toBeVisible();
  });

  it("shows only the recent changes error, and the figures stay", async () => {
    renderOverview();
    await screen.findByRole("heading", { name: "Overview" });
    await waitFor(() => expect(figureText(/total/i, 12)).not.toBeNull());
    await waitFor(() => expect(within(main()).getByText("Created as admin")).toBeVisible());

    fake.state.auditFail = true;
    const user = userEvent.setup();
    await user.click(refreshButton());

    await waitFor(() =>
      expect(
        textOf(main()),
        "the page shows no error text when the audit log Refresh fails",
      ).toMatch(/unable to load/i),
    );
    await waitFor(() =>
      expect(
        within(main()).queryByText("Created as admin"),
        "an old change is still shown after the failing Refresh",
      ).not.toBeInTheDocument(),
    );
    expect(figureText(/total/i, 12), "the figures were hidden too").not.toBeNull();
  });

  it("brings the figures and the changes back when both answer again", async () => {
    renderOverview();
    await screen.findByRole("heading", { name: "Overview" });
    await waitFor(() => expect(figureText(/total/i, 12)).not.toBeNull());

    fake.state.overviewFail = true;
    fake.state.auditFail = true;
    const user = userEvent.setup();
    await user.click(refreshButton());
    await waitFor(() => expect(figureText(/total/i, 12)).toBeNull());
    await waitFor(() => expect(within(main()).queryByText("Created as admin")).not.toBeInTheDocument());

    fake.state.overviewFail = false;
    fake.state.auditFail = false;
    fake.state.overview = overview({
      users: { total: 31, administrators: 5, locked: 4 },
      generatedAt: "2026-12-26T11:00:00Z",
    });
    await user.click(refreshButton());

    await waitFor(() => expect(figureText(/total/i, 31), "the new figures did not come back").not.toBeNull());
    await waitFor(() =>
      expect(within(main()).getByText("Created as admin"), "the changes did not come back").toBeVisible(),
    );
    expect(textOf(main()), "the error text stayed after both parts answered again").not.toMatch(
      /unable to load/i,
    );
  });
});

describe("a recent change without details", () => {
  it("shows the time only, without a lone dash", async () => {
    renderOverview();
    await screen.findByRole("heading", { name: "Overview" });
    await waitFor(() => expect(within(main()).getByText("Locked user")).toBeVisible());

    const withoutDetails = within(main())
      .getByText("Locked user")
      .closest("li") as HTMLElement;
    expect(withoutDetails, "the change is not inside a list item").not.toBeNull();
    expect(textOf(withoutDetails), "a change without details still shows a lone dash").not.toContain("—");
    expect(withoutDetails.querySelector("time"), "a change without details shows no time").not.toBeNull();
  });
});
