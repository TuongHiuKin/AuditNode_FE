import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { router as appRouter } from "@/app/routes";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

/**
 * The Audit log page, opened through the application router at /admin/audit-log with the API
 * mocked: the breadcrumb and the title, the five columns, the words and the sentence of every
 * action (an unknown action keeps its code), the four states, both filters with the reset to the
 * first page and the 25 rows of a page.
 *
 * The page is reached through its address, so this file also proves the route exists for a
 * system administrator; who may open it is pinned in routes.adminAuditLog.test.tsx.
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

type LogRequest = { first: number; max: number; action: string | null; user: string | null };

/** The API of the page, faked: newest first, `first`/`max` paging and both filters as the brief fixes them. */
const fake = vi.hoisted(() => {
  const state = {
    entries: [] as Entry[],
    requests: [] as LogRequest[],
    fail: false,
    hold: false,
  };

  function auditLog(params: Record<string, unknown>) {
    const first = params.first === undefined || params.first === null ? 0 : Number(params.first);
    const max = params.max === undefined || params.max === null ? 50 : Number(params.max);
    const action = params.action === undefined || params.action === null || params.action === ""
      ? null
      : String(params.action);
    const user = params.user === undefined || params.user === null || params.user === ""
      ? null
      : String(params.user);
    state.requests.push({ first, max, action, user });
    if (state.fail) return Promise.reject(new Error("Request failed"));
    if (state.hold) return new Promise(() => undefined);
    const needle = (user ?? "").toLowerCase();
    const matched = state.entries.filter(
      (entry) =>
        (action === null || entry.action === action) &&
        (needle === "" ||
          [entry.actorUsername, entry.targetUsername].some((name) => (name ?? "").toLowerCase().includes(needle))),
    );
    return Promise.resolve({ data: matched.slice(first, first + max) });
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

/** Every action the backend records, with the words the Action column and the select show. */
const ACTIONS = [
  { action: "user_created", words: "Created user" },
  { action: "user_updated", words: "Updated user" },
  { action: "user_locked", words: "Locked user" },
  { action: "user_unlocked", words: "Unlocked user" },
  { action: "admin_granted", words: "Granted admin" },
  { action: "admin_revoked", words: "Removed admin" },
  { action: "user_deleted", words: "Deleted user" },
  { action: "grant_created", words: "Granted access" },
  { action: "grant_updated", words: "Changed access" },
  { action: "grant_revoked", words: "Revoked access" },
] as const;

/** One row of the sentence table: the entry's action and details, and the two cells a reader sees. */
const SENTENCES: {
  action: string;
  details: Record<string, string> | null;
  words: string;
  sentence: string;
}[] = [
  { action: "user_created", details: { role: "admin" }, words: "Created user", sentence: "Created as admin" },
  { action: "user_created", details: { role: "user" }, words: "Created user", sentence: "Created as user" },
  {
    action: "user_updated",
    details: { usernameFrom: "alice", usernameTo: "alice2" },
    words: "Updated user",
    sentence: "Renamed from alice to alice2",
  },
  {
    action: "user_updated",
    details: { emailChanged: "true" },
    words: "Updated user",
    sentence: "Email changed",
  },
  {
    action: "user_updated",
    details: { usernameFrom: "alice", usernameTo: "alice2", emailChanged: "true" },
    words: "Updated user",
    sentence: "Renamed from alice to alice2 and email changed",
  },
  { action: "user_locked", details: null, words: "Locked user", sentence: "—" },
  { action: "user_unlocked", details: null, words: "Unlocked user", sentence: "—" },
  { action: "admin_granted", details: null, words: "Granted admin", sentence: "—" },
  { action: "admin_revoked", details: null, words: "Removed admin", sentence: "—" },
  { action: "user_deleted", details: null, words: "Deleted user", sentence: "—" },
  {
    action: "grant_created",
    details: { label: "env:prod", grantee: "bob", permission: "viewer" },
    words: "Granted access",
    sentence: "Viewer on env:prod for bob",
  },
  {
    action: "grant_updated",
    details: { label: "env:prod", grantee: "bob", permission: "editor" },
    words: "Changed access",
    sentence: "Editor on env:prod for bob",
  },
  {
    action: "grant_revoked",
    details: { label: "env:prod", grantee: "bob", permission: "viewer" },
    words: "Revoked access",
    sentence: "Viewer on env:prod for bob",
  },
];

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "e-1",
    at: "2026-12-20T20:15:30Z",
    actorUserId: "u-ada",
    actorUsername: "ada",
    action: "user_locked",
    targetUserId: "u-bob",
    targetUsername: "bob",
    details: null,
    ...overrides,
  };
}

/** 30 entries: 25 creations (`member-1` .. `member-25`) and 5 locks (`locked-1` .. `locked-5`). */
function thirtyEntries(): Entry[] {
  const created = Array.from({ length: 25 }, (_, index) =>
    entry({
      id: `member-${index + 1}`,
      at: new Date(Date.UTC(2026, 11, 20, 12, 0, index)).toISOString(),
      action: "user_created",
      targetUserId: `u-member-${index + 1}`,
      targetUsername: `member-${index + 1}`,
      details: { role: "user" },
    }),
  );
  const locked = Array.from({ length: 5 }, (_, index) =>
    entry({
      id: `locked-${index + 1}`,
      at: new Date(Date.UTC(2026, 11, 19, 12, 0, index)).toISOString(),
      action: "user_locked",
      targetUserId: `u-locked-${index + 1}`,
      targetUsername: `locked-${index + 1}`,
      details: null,
    }),
  );
  return [...created, ...locked];
}

function signInAsSystemAdmin() {
  setAuthenticatedSession("memory-token", {
    id: "u-ada",
    username: "ada",
    email: "ada@example.test",
    roles: ["SystemAdmin"],
  });
}

function renderAuditLog() {
  const memoryRouter = createMemoryRouter(appRouter.routes, { initialEntries: ["/admin/audit-log"] });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={memoryRouter} />
    </QueryClientProvider>,
  );
  return memoryRouter;
}

/** Opens /admin/audit-log and waits for the page itself to be on screen. */
async function openAuditLog() {
  const memoryRouter = renderAuditLog();
  await screen.findByRole("heading", { name: "Audit log" });
  return memoryRouter;
}

function pageTable(): HTMLElement {
  return within(screen.getByRole("main")).getByRole("table");
}

/** The body rows of the audit table, in the order they are drawn (the header row is left out). */
function rows(): HTMLElement[] {
  return within(pageTable()).getAllByRole("row").slice(1);
}

/** The five cells of a row: Time, Administrator, Action, User, Details. */
function cells(row: HTMLElement): string[] {
  return within(row)
    .getAllByRole("cell")
    .map((cell) => (cell.textContent ?? "").trim());
}

function lastRequest(): LogRequest {
  const request = fake.state.requests[fake.state.requests.length - 1];
  expect(request, "the page asked nothing of the audit log endpoint").toBeDefined();
  return request as LogRequest;
}

beforeEach(() => {
  signInAsSystemAdmin();
  fake.state.entries = [];
  fake.state.requests = [];
  fake.state.fail = false;
  fake.state.hold = false;
});

describe("the Audit log page", () => {
  it("opens at /admin/audit-log with the breadcrumb ADMINISTRATION / AUDIT LOG and the title Audit log", async () => {
    fake.state.entries = [entry()];
    const memoryRouter = await openAuditLog();

    expect(memoryRouter.state.location.pathname).toBe("/admin/audit-log");
    expect(screen.getByRole("heading", { name: "Audit log" })).toBeVisible();
    const topbar = document.querySelector("header");
    expect(topbar, "the page has no top bar").not.toBeNull();
    expect(topbar!.textContent, "the breadcrumb does not name the administration group").toContain("ADMINISTRATION");
    expect(topbar!.textContent, "the breadcrumb does not name the audit log").toContain("AUDIT LOG");
  });

  it("shows no catalog control in the header, like the Users page", async () => {
    fake.state.entries = [entry()];
    await openAuditLog();

    expect(screen.queryByLabelText("Catalog label filter")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share label" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "My catalog" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Shared with me" })).not.toBeInTheDocument();
  });

  it("names the five columns Time, Administrator, Action, User and Details", async () => {
    fake.state.entries = [entry()];
    await openAuditLog();
    await waitFor(() => expect(rows()).toHaveLength(1));

    const headers = within(pageTable())
      .getAllByRole("columnheader")
      .map((header) => (header.textContent ?? "").trim());
    expect(headers).toEqual(["Time", "Administrator", "Action", "User", "Details"]);
  });

  it("fills a row with the local time to the second, the administrator, the words, the user and the sentence", async () => {
    const at = "2026-12-20T20:15:30Z";
    fake.state.entries = [entry({ at, action: "user_locked", actorUsername: "ada", targetUsername: "bob" })];
    await openAuditLog();
    await waitFor(() => expect(rows()).toHaveLength(1));

    const row = cells(rows()[0]);
    expect(row[1], "the administrator column").toBe("ada");
    expect(row[2], "the action column").toBe("Locked user");
    expect(row[3], "the user column").toBe("bob");
    expect(row[4], "the details column").toBe("—");

    // Local time of the browser, with the date and the seconds - never the raw ISO value.
    const when = new Date(at);
    expect(row[0], `the time cell reads "${row[0]}"`).toMatch(/\d{1,2}:\d{2}:\d{2}/);
    expect(row[0], `the time cell reads "${row[0]}", not the local day ${when.getDate()}`).toContain(
      String(when.getDate()),
    );
    expect(row[0], `the time cell reads "${row[0]}", not the local year ${when.getFullYear()}`).toContain(
      String(when.getFullYear()),
    );
    expect(row[0], `the time cell reads "${row[0]}", the raw timestamp`).not.toContain(at);
  });

  it.each(SENTENCES)("reads $action as \"$words\" in Action and \"$sentence\" in Details", async ({ action, details, words, sentence }) => {
    fake.state.entries = [entry({ action, details })];
    await openAuditLog();
    await waitFor(() => expect(rows()).toHaveLength(1));

    const row = cells(rows()[0]);
    expect(row[2], `the Action cell of ${action}`).toBe(words);
    expect(row[4], `the Details cell of ${action}`).toBe(sentence);
  });

  it("shows an action this version does not know as its code and still draws the other rows", async () => {
    fake.state.entries = [
      entry({ id: "e-unknown", action: "role_renamed", details: null }),
      entry({ id: "e-known", action: "user_locked", targetUsername: "cleo", details: null }),
    ];
    await openAuditLog();
    await waitFor(() => expect(rows()).toHaveLength(2));

    expect(cells(rows()[0])[2]).toBe("role_renamed");
    expect(cells(rows()[0])[4]).toBe("—");
    expect(cells(rows()[1])[2]).toBe("Locked user");
    expect(cells(rows()[1])[3]).toBe("cleo");
  });

  it("shows the administrator and the user as plain text, not as links", async () => {
    fake.state.entries = [entry({ actorUsername: "ada", targetUsername: "bob" })];
    await openAuditLog();
    await waitFor(() => expect(rows()).toHaveLength(1));

    const row = rows()[0];
    expect(within(row).getByText("ada")).toBeVisible();
    expect(within(row).getByText("bob")).toBeVisible();
    expect(within(pageTable()).queryAllByRole("link")).toHaveLength(0);
  });
});

describe("the states of the Audit log page", () => {
  it("announces loading as a status while the entries are on their way", async () => {
    fake.state.hold = true;
    fake.state.entries = [entry()];
    await openAuditLog();

    const main = screen.getByRole("main");
    await waitFor(() =>
      expect(
        within(main)
          .getAllByRole("status")
          .some((element) => /loading/i.test(element.textContent ?? "")),
        "no status element inside the page says that the audit log is loading",
      ).toBe(true),
    );
  });

  it("says Unable to load the audit log. when the request fails", async () => {
    fake.state.fail = true;
    fake.state.entries = [entry()];
    await openAuditLog();

    expect(await screen.findByText("Unable to load the audit log.")).toBeVisible();
  });

  it("says No changes recorded yet. when the log holds no entry at all", async () => {
    fake.state.entries = [];
    await openAuditLog();

    expect(await screen.findByText("No changes recorded yet.")).toBeVisible();
    expect(screen.queryByText("No entries match.")).not.toBeInTheDocument();
  });

  it("says No entries match. when a filter leaves nothing", async () => {
    fake.state.entries = [entry({ targetUsername: "bob" })];
    await openAuditLog();
    await waitFor(() => expect(rows()).toHaveLength(1));

    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Search by username"), "nobody");
    await user.keyboard("{Enter}");

    expect(await screen.findByText("No entries match.")).toBeVisible();
    expect(screen.queryByText("No changes recorded yet.")).not.toBeInTheDocument();
  });
});

describe("the filters of the Audit log page", () => {
  it("offers the Search by username field and the Action select of All actions and every action in words", async () => {
    fake.state.entries = [entry()];
    await openAuditLog();

    const search = screen.getByLabelText("Search by username");
    expect(search.tagName, "the Search by username field is not an input").toBe("INPUT");

    const select = screen.getByLabelText("Action") as HTMLSelectElement;
    expect(select.tagName, "the Action filter is not a select").toBe("SELECT");
    const options = within(select).getAllByRole("option");
    expect(options.map((option) => (option.textContent ?? "").trim())).toEqual([
      "All actions",
      ...ACTIONS.map((item) => item.words),
    ]);
    expect(
      options
        .filter((option) => (option as HTMLOptionElement).selected)
        .map((option) => (option.textContent ?? "").trim()),
    ).toEqual(["All actions"]);
  });

  it("asks the server for the username typed and shows only the rows it sends back", async () => {
    fake.state.entries = [
      entry({ id: "e-1", action: "user_locked", targetUsername: "alice" }),
      entry({ id: "e-2", action: "user_locked", targetUsername: "bob" }),
      entry({ id: "e-3", action: "user_deleted", actorUsername: "alice", targetUsername: "cleo" }),
    ];
    await openAuditLog();
    await waitFor(() => expect(rows()).toHaveLength(3));

    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Search by username"), "alice");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(lastRequest().user).toBe("alice"));
    expect(lastRequest().first, "the search did not start again on the first page").toBe(0);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows().map((row) => cells(row)[3])).toEqual(["alice", "cleo"]);
  });

  it("filters by the action code behind the words chosen in the Action select", async () => {
    fake.state.entries = [
      entry({ id: "e-1", action: "user_locked", targetUsername: "bob" }),
      entry({ id: "e-2", action: "user_deleted", targetUsername: "cleo" }),
      entry({ id: "e-3", action: "user_locked", targetUsername: "dora" }),
    ];
    await openAuditLog();
    await waitFor(() => expect(rows()).toHaveLength(3));

    const user = userEvent.setup();
    const select = screen.getByLabelText("Action");
    await user.selectOptions(select, within(select).getByRole("option", { name: "Locked user" }));

    await waitFor(() => expect(lastRequest().action).toBe("user_locked"));
    expect(lastRequest().first, "the new filter did not start again on the first page").toBe(0);
    await waitFor(() => expect(rows().map((row) => cells(row)[3])).toEqual(["bob", "dora"]));
  });

  it("goes back to the first page when the Action filter changes on a later page", async () => {
    fake.state.entries = thirtyEntries();
    await openAuditLog();
    await waitFor(() => expect(rows()).toHaveLength(25));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(screen.getByText("Page 2")).toBeVisible());

    const select = screen.getByLabelText("Action");
    await user.selectOptions(select, within(select).getByRole("option", { name: "Locked user" }));

    await waitFor(() => expect(screen.getByText("Page 1")).toBeVisible());
    expect(lastRequest()).toMatchObject({ first: 0, action: "user_locked" });
  });

  it("goes back to the first page when a username search is entered on a later page", async () => {
    fake.state.entries = thirtyEntries();
    await openAuditLog();
    await waitFor(() => expect(rows()).toHaveLength(25));

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(screen.getByText("Page 2")).toBeVisible());

    await user.type(screen.getByLabelText("Search by username"), "member-7");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(lastRequest().user).toBe("member-7"));
    expect(lastRequest().first, "the new search did not start again on the first page").toBe(0);
    await waitFor(() => expect(screen.getByText("Page 1")).toBeVisible());
  });
});

describe("the paging of the Audit log page", () => {
  it("shows 25 rows a page, moves to the second page and back, and stops Next on the last page", async () => {
    fake.state.entries = thirtyEntries();
    await openAuditLog();
    await waitFor(() => expect(rows()).toHaveLength(25));

    expect(fake.state.requests[0]).toMatchObject({ first: 0, max: 25 });
    expect(screen.getByText("Page 1")).toBeVisible();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(lastRequest()).toMatchObject({ first: 25, max: 25 });
    expect(screen.getByText("Page 2")).toBeVisible();
    expect(screen.getByRole("button", { name: "Next" }), "Next stays enabled on the last page").toBeDisabled();
    expect(screen.getByRole("button", { name: "Previous" })).toBeEnabled();
    expect(rows().map((row) => cells(row)[3])).toEqual([
      "locked-1",
      "locked-2",
      "locked-3",
      "locked-4",
      "locked-5",
    ]);

    await user.click(screen.getByRole("button", { name: "Previous" }));

    await waitFor(() => expect(rows()).toHaveLength(25));
    expect(lastRequest()).toMatchObject({ first: 0, max: 25 });
    expect(screen.getByText("Page 1")).toBeVisible();
  });
});
