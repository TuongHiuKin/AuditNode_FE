import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { router as appRouter } from "@/app/routes";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

/**
 * The Overview page of the administration, opened through the application router at
 * /admin/overview with the API faked: the breadcrumb and the title, the three groups of figures
 * (Users, Catalog, Ports) with their numbers and with zeros, the link of the user figure to the
 * Users page, the five recent changes with the link to the Audit log and the empty message, each
 * of the two requests loading and failing on its own, and the Refresh button with no polling.
 *
 * The page is reached through its address, so this file also proves the route exists for a
 * system administrator; who may open it is pinned in routes.adminOverview.test.tsx.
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

type LogRequest = { first: number; max: number };

function overview(overrides: Partial<Overview> = {}): Overview {
  return {
    users: { total: 12, administrators: 3, locked: 2 },
    catalog: { datacenters: 4, servers: 9, applications: 15, externalServices: 6, dependencies: 7 },
    ports: { total: 20, monitored: 18, up: 14, down: 3, unknown: 1 },
    generatedAt: "2026-12-26T10:00:00Z",
    ...overrides,
  };
}

function zeroOverview(): Overview {
  return overview({
    users: { total: 0, administrators: 0, locked: 0 },
    catalog: { datacenters: 0, servers: 0, applications: 0, externalServices: 0, dependencies: 0 },
    ports: { total: 0, monitored: 0, up: 0, down: 0, unknown: 0 },
  });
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

/** Five recent changes: an admin created, a rename, a lock, a grant and an action this version does not know. */
function recentEntries(): Entry[] {
  return [
    entry({ id: "e-1", action: "user_created", targetUsername: "bob", details: { role: "admin" } }),
    entry({
      id: "e-2",
      action: "user_updated",
      targetUsername: "alice",
      details: { usernameFrom: "alice", usernameTo: "alice2" },
    }),
    entry({ id: "e-3", action: "user_locked", targetUsername: "cleo", details: null }),
    entry({
      id: "e-4",
      action: "grant_created",
      targetUsername: "dora",
      details: { label: "env:prod", grantee: "bob", permission: "viewer" },
    }),
    entry({ id: "e-5", action: "role_renamed", targetUsername: "erin", details: null }),
  ];
}

/** The two endpoints of the page, faked: the overview figures and the newest administrative changes. */
const fake = vi.hoisted(() => {
  const state = {
    overview: null as Overview | null,
    overviewRequests: 0,
    overviewFail: false,
    overviewHold: false,
    entries: [] as Entry[],
    auditRequests: [] as LogRequest[],
    auditFail: false,
    auditHold: false,
  };

  function overviewResponse() {
    state.overviewRequests += 1;
    if (state.overviewFail) return Promise.reject(new Error("Request failed"));
    if (state.overviewHold) return new Promise(() => undefined);
    return Promise.resolve({ data: state.overview ?? zeroOverview() });
  }

  function auditLogResponse(params: Record<string, unknown>) {
    const first = params.first === undefined || params.first === null ? 0 : Number(params.first);
    const max = params.max === undefined || params.max === null ? 50 : Number(params.max);
    state.auditRequests.push({ first, max });
    if (state.auditFail) return Promise.reject(new Error("Request failed"));
    if (state.auditHold) return new Promise(() => undefined);
    return Promise.resolve({ data: state.entries.slice(first, first + max) });
  }

  return { state, overviewResponse, auditLogResponse };
});

vi.mock("@/shared/api/client", () => ({
  default: {
    get: vi.fn((url: string, config?: { params?: Record<string, unknown> }) => {
      const path = new URL(url, "http://fake.test").pathname;
      if (path === "/api/v1/admin/overview") return fake.overviewResponse();
      if (path === "/api/v1/admin/audit-log") return fake.auditLogResponse(config?.params ?? {});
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

/** Opens /admin/overview and waits for the page itself to be on screen. */
async function openOverview() {
  const memoryRouter = renderOverview();
  await screen.findByRole("heading", { name: "Overview" });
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

/**
 * A figure shows its label and its number together, whatever the markup: one element holds both
 * and the number sits next to the label inside it.
 */
function expectFigure(what: string, label: RegExp, value: number | string) {
  const element = smallestHolding(main(), label, tokenPattern(value));
  expect(
    element,
    `${what}: no element of the page shows the label ${label} together with ${value}\n` +
      `page text: ${textOf(main()).slice(0, 400)}`,
  ).not.toBeNull();
  const text = textOf(element!);
  const matches = Array.from(text.matchAll(new RegExp(label.source, `${label.flags.replace("g", "")}g`)));
  expect(matches.length, `${what}: the element holding ${value} does not read ${label}`).toBeGreaterThan(0);
  const valuePattern = tokenPattern(value);
  const found = matches.some((match) => {
    const start = Math.max(0, (match.index ?? 0) - 30);
    const nearby = text.slice(start, (match.index ?? 0) + match[0].length + 40);
    return valuePattern.test(nearby);
  });
  expect(found, `${what}: ${value} is not shown next to ${label} (the figure reads "${text}")`).toBe(true);
}

function figureText(label: RegExp, value: number | string): Element | null {
  return smallestHolding(main(), label, tokenPattern(value));
}

beforeEach(() => {
  signInAsSystemAdmin();
  fake.state.overview = overview();
  fake.state.overviewRequests = 0;
  fake.state.overviewFail = false;
  fake.state.overviewHold = false;
  fake.state.entries = recentEntries();
  fake.state.auditRequests = [];
  fake.state.auditFail = false;
  fake.state.auditHold = false;
});

describe("the Overview page", () => {
  it("opens at /admin/overview with the breadcrumb ADMINISTRATION / OVERVIEW and the title Overview", async () => {
    const memoryRouter = await openOverview();

    expect(memoryRouter.state.location.pathname).toBe("/admin/overview");
    expect(screen.getByRole("heading", { name: "Overview" })).toBeVisible();
    const topbar = document.querySelector("header");
    expect(topbar, "the page has no top bar").not.toBeNull();
    expect(topbar!.textContent, "the breadcrumb does not name the administration group").toMatch(
      /ADMINISTRATION/i,
    );
    expect(topbar!.textContent, "the breadcrumb does not name the overview").toMatch(/OVERVIEW/i);
  });

  it("shows no catalog control in the header, like the other administration pages", async () => {
    await openOverview();

    expect(screen.queryByLabelText("Catalog label filter")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share label" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "My catalog" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Shared with me" })).not.toBeInTheDocument();
  });

  it("shows the three groups Users, Catalog and Ports with every figure of the overview", async () => {
    await openOverview();

    for (const group of ["Users", "Catalog", "Ports"]) {
      expect(
        within(main()).getByRole("heading", { name: group }),
        `the page has no ${group} group`,
      ).toBeVisible();
    }

    await waitFor(() => expectFigure("users total", /total/i, 12));
    expectFigure("users administrators", /admin/i, 3);
    expectFigure("users locked", /locked/i, 2);

    expectFigure("catalog datacenters", /datacenter/i, 4);
    expectFigure("catalog servers", /\bservers?\b/i, 9);
    expectFigure("catalog applications", /\bapplications?\b/i, 15);
    expectFigure("catalog external services", /external services?/i, 6);
    expectFigure("catalog dependencies", /dependenc/i, 7);

    expectFigure("ports up", /\bup\b/i, 14);
    expectFigure("ports down", /\bdown\b/i, 3);
    expectFigure("ports unknown", /unknown/i, 1);

    // The monitored figure shows the monitored ports of the total: 18 of 20.
    const monitored = smallestHolding(
      main(),
      /monitored/i,
      new RegExp(`18\\s*(?:of|/|out of)\\s*20`, "i"),
    );
    expect(
      monitored,
      `no element shows the monitored ports 18 of the total 20\npage text: ${textOf(main()).slice(0, 400)}`,
    ).not.toBeNull();
  });

  it("shows every figure as 0 when the installation is empty", async () => {
    fake.state.overview = zeroOverview();
    await openOverview();

    await waitFor(() => expect(fake.state.overviewRequests).toBe(1));

    await waitFor(() => expectFigure("users total zero", /total/i, 0));
    expectFigure("users administrators zero", /admin/i, 0);
    expectFigure("users locked zero", /locked/i, 0);
    expectFigure("catalog datacenters zero", /datacenter/i, 0);
    expectFigure("catalog servers zero", /\bservers?\b/i, 0);
    expectFigure("catalog applications zero", /\bapplications?\b/i, 0);
    expectFigure("catalog external services zero", /external services?/i, 0);
    expectFigure("catalog dependencies zero", /dependenc/i, 0);
    expectFigure("ports up zero", /\bup\b/i, 0);
    expectFigure("ports down zero", /\bdown\b/i, 0);
    expectFigure("ports unknown zero", /unknown/i, 0);

    expect(
      smallestHolding(main(), /monitored/i, new RegExp(`0\\s*(?:of|/|out of)\\s*0`, "i")),
      "no element shows the monitored ports 0 of the total 0",
    ).not.toBeNull();
    expect(textOf(main()), "the page shows undefined or NaN for an empty installation").not.toMatch(
      /\bundefined\b|\bNaN\b/,
    );
  });

  it("links the user figure to the Users page", async () => {
    await openOverview();

    await waitFor(() => expectFigure("users total", /total/i, 12));
    const total = figureText(/total/i, 12);
    expect(total, "the user figure is missing, so its link cannot be checked").not.toBeNull();
    const links = within(main())
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href") === "/admin/users");
    expect(links.length, "the page has no link to /admin/users").toBeGreaterThan(0);
    expect(
      links.some((link) => link === total!.closest("a") || link.contains(total!)),
      `the user figure is not inside a link to /admin/users (the figure is "${textOf(total!)}")`,
    ).toBe(true);
  });

  it("shows the last five changes with their words and sentences and a link to the audit log", async () => {
    await openOverview();
    await waitFor(() => expect(fake.state.auditRequests).toHaveLength(1));

    expect(
      fake.state.auditRequests[0],
      "the page did not ask for the newest five changes",
    ).toMatchObject({ first: 0, max: 5 });

    await waitFor(() => expect(within(main()).getByText("Created as admin")).toBeVisible());
    for (const text of [
      "Created user",
      "Created as admin",
      "Updated user",
      "Renamed from alice to alice2",
      "Locked user",
      "Granted access",
      "Viewer on env:prod for bob",
      "role_renamed",
    ]) {
      expect(within(main()).getByText(text), `the recent changes do not show "${text}"`).toBeVisible();
    }

    const link = within(main()).getByRole("link", { name: "View audit log" });
    expect(link).toHaveAttribute("href", "/admin/audit-log");
  });

  it("says No changes recorded yet. when the log holds no entry, and still shows the figures", async () => {
    fake.state.entries = [];
    await openOverview();

    expect(await screen.findByText("No changes recorded yet.")).toBeVisible();
    await waitFor(() => expectFigure("users total beside the empty message", /total/i, 12));
    expect(within(main()).getByRole("link", { name: "View audit log" })).toHaveAttribute(
      "href",
      "/admin/audit-log",
    );
  });
});

describe("the two parts of the Overview page load and fail on their own", () => {
  it("announces the figures as loading while the recent changes are already readable", async () => {
    fake.state.overviewHold = true;
    await openOverview();

    await waitFor(() =>
      expect(
        within(main())
          .getAllByRole("status")
          .some((element) => /loading/i.test(textOf(element))),
        "no status inside the page says that the figures are loading",
      ).toBe(true),
    );
    expect(
      await within(main()).findByText("Created as admin"),
      "the recent changes are blocked by the loading figures",
    ).toBeVisible();
    expect(figureText(/total/i, 12), "a figure is shown while the overview is still loading").toBeNull();
  });

  it("announces the recent changes as loading while the figures are already readable", async () => {
    fake.state.auditHold = true;
    await openOverview();

    await waitFor(() => expectFigure("users total while the changes load", /total/i, 12));
    await waitFor(() =>
      expect(
        within(main())
          .getAllByRole("status")
          .some((element) => /loading/i.test(textOf(element))),
        "no status inside the page says that the recent changes are loading",
      ).toBe(true),
    );
  });

  it("shows an error for the figures and keeps the recent changes readable when the overview fails", async () => {
    fake.state.overviewFail = true;
    await openOverview();

    await waitFor(() =>
      expect(
        textOf(main()),
        "the page shows no error text when the overview request fails",
      ).toMatch(/unable to load/i),
    );
    expect(
      await within(main()).findByText("Created as admin"),
      "a failing figures request also hides the recent changes",
    ).toBeVisible();
    expect(
      figureText(/total/i, 12),
      "a figure is still shown after the overview request failed",
    ).toBeNull();
  });

  it("shows an error for the recent changes and keeps the figures readable when the audit log fails", async () => {
    fake.state.auditFail = true;
    await openOverview();

    await waitFor(() =>
      expect(
        textOf(main()),
        "the page shows no error text when the audit log request fails",
      ).toMatch(/unable to load/i),
    );
    await waitFor(() => expectFigure("users total after the audit log failed", /total/i, 12));
    expectFigure("catalog servers after the audit log failed", /\bservers?\b/i, 9);
    expect(
      within(main()).queryByText("Created as admin"),
      "a change is still shown after the audit log request failed",
    ).not.toBeInTheDocument();
  });
});

describe("the refreshing of the Overview page", () => {
  it("loads the figures when the page opens and does not ask again on its own", async () => {
    await openOverview();
    await waitFor(() => expect(fake.state.overviewRequests).toBe(1));
    await waitFor(() => expect(fake.state.auditRequests).toHaveLength(1));

    await new Promise((resolve) => setTimeout(resolve, 1200));

    expect(fake.state.overviewRequests, "the page asked for the overview again without a click").toBe(1);
    expect(fake.state.auditRequests, "the page asked for the audit log again without a click").toHaveLength(1);
  });

  it("asks again and shows the new figures when Refresh is pressed", async () => {
    await openOverview();
    await waitFor(() => expect(fake.state.overviewRequests).toBe(1));
    await waitFor(() => expectFigure("users total before Refresh", /total/i, 12));

    fake.state.overview = overview({
      users: { total: 31, administrators: 5, locked: 4 },
      catalog: { datacenters: 8, servers: 17, applications: 23, externalServices: 11, dependencies: 13 },
      ports: { total: 40, monitored: 37, up: 30, down: 5, unknown: 2 },
      generatedAt: "2026-12-26T11:00:00Z",
    });

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => expect(fake.state.overviewRequests).toBe(2));
    await waitFor(() => expectFigure("users total after Refresh", /total/i, 31));
    expectFigure("users administrators after Refresh", /admin/i, 5);
    expectFigure("users locked after Refresh", /locked/i, 4);
    expectFigure("ports up after Refresh", /\bup\b/i, 30);
    expectFigure("ports down after Refresh", /\bdown\b/i, 5);
    expectFigure("ports unknown after Refresh", /unknown/i, 2);
  });
});
