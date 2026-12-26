import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * The Audit log page at 1440x900 and 390x844 with the API mocked: the page opened from the
 * sidebar (the drawer on a phone), its breadcrumb and the five columns, the words and the
 * sentence of the entries, both filters, the second page, no sideways scroll of the page itself
 * and a clean axe scan.
 *
 * jsdom has no layout, so the boxes and the scroll widths can only be measured in a browser.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const BLOCKING = new Set(["serious", "critical"]);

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

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "e-1",
    at: "2026-12-20T20:15:30Z",
    actorUserId: "mock-systemAdmin",
    actorUsername: "ada",
    action: "user_locked",
    targetUserId: "u-bob",
    targetUsername: "bob",
    details: null,
    ...overrides,
  };
}

/** Five entries: an admin created, a rename, a lock, a grant, and an action this version does not know. */
function auditEntries(): Entry[] {
  return [
    entry({
      id: "e-1",
      at: "2026-12-20T20:15:30Z",
      action: "user_created",
      targetUserId: "u-bob",
      targetUsername: "bob",
      details: { role: "admin" },
    }),
    entry({
      id: "e-2",
      at: "2026-12-20T19:10:00Z",
      action: "user_updated",
      targetUserId: "u-alice",
      targetUsername: "alice",
      details: { usernameFrom: "alice", usernameTo: "alice2" },
    }),
    entry({
      id: "e-3",
      at: "2026-12-20T18:05:00Z",
      action: "user_locked",
      targetUserId: "u-cleo",
      targetUsername: "cleo",
      details: null,
    }),
    entry({
      id: "e-4",
      at: "2026-12-20T17:00:00Z",
      action: "grant_created",
      targetUserId: "u-dora",
      targetUsername: "dora",
      details: { label: "env:prod", grantee: "bob", permission: "viewer" },
    }),
    entry({
      id: "e-5",
      at: "2026-12-20T16:00:00Z",
      action: "role_renamed",
      targetUserId: "u-erin",
      targetUsername: "erin",
      details: null,
    }),
  ];
}

/** 30 entries: 25 creations (`member-1` .. `member-25`) and 5 locks (`locked-1` .. `locked-5`). */
function manyEntries(): Entry[] {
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

async function mockApi(page: Page, entries: Entry[], requests: LogRequest[]) {
  await page.route(/\/api\/v1\/auth\/(?:login|refresh)$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({
      json: {
        id: "mock-systemAdmin",
        username: "ada",
        email: "ada@example.test",
        roles: ["SystemAdmin"],
      },
    }),
  );
  await page.route(/\/api\/v1\/labels(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/admin\/users(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/admin\/audit-log(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    const first = Number(url.searchParams.get("first") ?? 0);
    const max = Number(url.searchParams.get("max") ?? 50);
    const action = url.searchParams.get("action");
    const user = url.searchParams.get("user");
    requests.push({ first, max, action: action || null, user: user || null });
    const needle = (user ?? "").toLowerCase();
    const matched = entries.filter(
      (item) =>
        (!action || item.action === action) &&
        (!needle ||
          [item.actorUsername, item.targetUsername].some((name) => (name ?? "").toLowerCase().includes(needle))),
    );
    return route.fulfill({ json: matched.slice(first, first + max) });
  });
  await page.route(/\/api\/v1\/(?:servers|applications|datacenters)(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/topology\/state(?:\?|$)/, (route) =>
    route.fulfill({ json: { version: 0, nodes: [], edges: [] } }),
  );
  await page.route(/\/api\/v1\/topology\/map/, (route) =>
    route.fulfill({ json: { servers: [], connections: [] } }),
  );
  await page.route(/\/api\/v1\/frames/, (route) => route.fulfill({ json: [] }));
}

/** Signs in as an administrator at desktop width; the start page of the role is /admin/users. */
async function signInAsAdmin(page: Page) {
  await page.goto("/login");
  await page.locator("#login-username").fill("ada");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page).toHaveURL(/\/admin\/users$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "User management" })).toBeVisible({ timeout: 15_000 });
}

function sidebarLink(page: Page, name: string) {
  return page.locator("#app-sidebar").getByRole("link", { name, exact: true });
}

/** Signs in, opens Audit log from the sidebar and waits for the table to show its rows. */
async function openAuditLog(page: Page, entries: Entry[], requests: LogRequest[]) {
  await page.setViewportSize(DESKTOP);
  await mockApi(page, entries, requests);
  await signInAsAdmin(page);
  const link = sidebarLink(page, "Audit log");
  await expect(link, "the sidebar has no Audit log entry").toHaveCount(1);
  await link.click();
  await expect(page).toHaveURL(/\/admin\/audit-log$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("main table tbody tr")).toHaveCount(Math.min(entries.length, 25), { timeout: 15_000 });
}

async function sidewaysWidths(page: Page) {
  return page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    viewport: window.innerWidth,
  }));
}

test("an administrator opens Audit log from the sidebar and reads the entries in words", async ({ page }) => {
  const entries = auditEntries();
  const requests: LogRequest[] = [];
  await page.setViewportSize(DESKTOP);
  await mockApi(page, entries, requests);
  await signInAsAdmin(page);

  const usersLink = sidebarLink(page, "Users");
  const auditLink = sidebarLink(page, "Audit log");
  await expect(auditLink, "the sidebar has no Audit log entry").toHaveCount(1);
  await expect(auditLink).toHaveAttribute("href", "/admin/audit-log");
  const usersBox = await usersLink.boundingBox();
  const auditBox = await auditLink.boundingBox();
  expect(usersBox, "the Users link has no layout box").not.toBeNull();
  expect(auditBox, "the Audit log link has no layout box").not.toBeNull();
  expect(
    auditBox!.y,
    `Audit log sits at y=${auditBox!.y.toFixed(1)}, Users at y=${usersBox!.y.toFixed(1)}`,
  ).toBeGreaterThan(usersBox!.y);

  await auditLink.click();
  await expect(page).toHaveURL(/\/admin\/audit-log$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("main table tbody tr")).toHaveCount(entries.length, { timeout: 15_000 });

  const header = page.locator("header").first();
  await expect(header).toContainText("ADMINISTRATION");
  await expect(header).toContainText("AUDIT LOG");
  await expect(header.getByRole("button", { name: "Share label" })).toHaveCount(0);
  await expect(header.getByRole("button", { name: "My catalog" })).toHaveCount(0);

  const table = page.locator("main table").first();
  await expect(table.getByRole("columnheader")).toHaveText(["Time", "Administrator", "Action", "User", "Details"]);
  await expect(page.locator("main table tbody tr td:nth-child(2)")).toHaveText(Array(entries.length).fill("ada"));
  await expect(page.locator("main table tbody tr td:nth-child(3)")).toHaveText([
    "Created user",
    "Updated user",
    "Locked user",
    "Granted access",
    "role_renamed",
  ]);
  await expect(page.locator("main table tbody tr td:nth-child(4)")).toHaveText([
    "bob",
    "alice",
    "cleo",
    "dora",
    "erin",
  ]);
  await expect(page.locator("main table tbody tr td:nth-child(5)")).toHaveText([
    "Created as admin",
    "Renamed from alice to alice2",
    "—",
    "Viewer on env:prod for bob",
    "—",
  ]);
  await expect(page.locator("main table tbody tr td:nth-child(1)").first()).toHaveText(/\d{1,2}:\d{2}:\d{2}/);
  await expect(page.locator("main table tbody a"), "the names are links").toHaveCount(0);

  const widths = await sidewaysWidths(page);
  expect(
    widths.document,
    `the document is ${widths.document} px wide in a ${widths.viewport} px viewport`,
  ).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body, `the body is ${widths.body} px wide in a ${widths.viewport} px viewport`).toBeLessThanOrEqual(
    widths.viewport,
  );
});

test("the second page shows the rest of the log and Previous returns to the first", async ({ page }) => {
  const entries = manyEntries();
  const requests: LogRequest[] = [];
  await openAuditLog(page, entries, requests);

  await expect(page.getByText("Page 1", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Previous" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Next" })).toBeEnabled();
  expect(requests[0]).toMatchObject({ first: 0, max: 25 });

  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Page 2", { exact: true })).toBeVisible();
  await expect(page.locator("main table tbody tr")).toHaveCount(5);
  await expect(page.locator("main table tbody tr td:nth-child(4)")).toHaveText([
    "locked-1",
    "locked-2",
    "locked-3",
    "locked-4",
    "locked-5",
  ]);
  await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Previous" })).toBeEnabled();
  expect(requests[requests.length - 1]).toMatchObject({ first: 25, max: 25 });

  await page.getByRole("button", { name: "Previous" }).click();
  await expect(page.getByText("Page 1", { exact: true })).toBeVisible();
  await expect(page.locator("main table tbody tr")).toHaveCount(25);
  expect(requests[requests.length - 1]).toMatchObject({ first: 0, max: 25 });
});

test("the Action select and the username search narrow the rows and start again on the first page", async ({
  page,
}) => {
  const entries = manyEntries();
  const requests: LogRequest[] = [];
  await openAuditLog(page, entries, requests);

  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Page 2", { exact: true })).toBeVisible();

  const select = page.getByLabel("Action");
  await expect(select, "the page has no Action select").toBeVisible();
  await select.selectOption({ label: "Locked user" });

  await expect(page.getByText("Page 1", { exact: true })).toBeVisible();
  await expect(page.locator("main table tbody tr")).toHaveCount(5);
  await expect(page.locator("main table tbody tr td:nth-child(3)")).toHaveText(Array(5).fill("Locked user"));
  expect(requests[requests.length - 1]).toMatchObject({ first: 0, action: "user_locked" });

  await select.selectOption({ label: "All actions" });
  await expect(page.locator("main table tbody tr")).toHaveCount(25);

  const search = page.getByLabel("Search by username");
  await expect(search, "the page has no Search by username field").toBeVisible();
  await search.fill("member-7");
  await search.press("Enter");

  await expect(page.locator("main table tbody tr")).toHaveCount(1);
  await expect(page.locator("main table tbody tr td:nth-child(4)")).toHaveText(["member-7"]);
  expect(requests[requests.length - 1]).toMatchObject({ first: 0, user: "member-7" });
});

test("at 390x844 the page opens from the navigation drawer and nothing scrolls sideways", async ({ page }) => {
  const entries = auditEntries();
  const requests: LogRequest[] = [];
  await page.setViewportSize(DESKTOP);
  await mockApi(page, entries, requests);
  await signInAsAdmin(page);

  await page.setViewportSize(PHONE);
  await expect
    .poll(() => page.locator("#app-sidebar").evaluate((element) => element.getBoundingClientRect().right), {
      timeout: 5000,
    })
    .toBeLessThanOrEqual(0);

  await page.locator("header").getByRole("button", { name: "Open navigation" }).click();
  const auditLink = sidebarLink(page, "Audit log");
  await expect(auditLink, "the drawer has no Audit log entry").toBeVisible();
  await auditLink.click();

  await expect(page).toHaveURL(/\/admin\/audit-log$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("main table tbody tr")).toHaveCount(entries.length, { timeout: 15_000 });

  const search = page.getByLabel("Search by username");
  await expect(search).toBeVisible();
  const searchBox = await search.boundingBox();
  expect(searchBox, "the Search by username field has no layout box").not.toBeNull();
  expect(
    searchBox!.x + searchBox!.width,
    `the Search by username field ends at x=${(searchBox!.x + searchBox!.width).toFixed(1)} in a ${PHONE.width} px viewport`,
  ).toBeLessThanOrEqual(PHONE.width);

  const select = page.getByLabel("Action");
  await expect(select).toBeVisible();
  const selectBox = await select.boundingBox();
  expect(selectBox, "the Action select has no layout box").not.toBeNull();
  expect(
    selectBox!.x + selectBox!.width,
    `the Action select ends at x=${(selectBox!.x + selectBox!.width).toFixed(1)} in a ${PHONE.width} px viewport`,
  ).toBeLessThanOrEqual(PHONE.width);

  const widths = await sidewaysWidths(page);
  expect(
    widths.document,
    `the document is ${widths.document} px wide in a ${widths.viewport} px viewport`,
  ).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body, `the body is ${widths.body} px wide in a ${widths.viewport} px viewport`).toBeLessThanOrEqual(
    widths.viewport,
  );
});

test("the Audit log page has no serious or critical axe violation at 1440x900 and at 390x844", async ({ page }) => {
  const entries = auditEntries();
  const requests: LogRequest[] = [];
  await openAuditLog(page, entries, requests);

  for (const viewport of [DESKTOP, PHONE]) {
    await page.setViewportSize(viewport);
    if (viewport.width < DESKTOP.width) {
      await expect
        .poll(() => page.locator("#app-sidebar").evaluate((element) => element.getBoundingClientRect().right), {
          timeout: 5000,
        })
        .toBeLessThanOrEqual(0);
    }
    const results = await new AxeBuilder({ page }).analyze();
    const blocking = results.violations.filter((violation) => BLOCKING.has(violation.impact ?? ""));
    const rest = results.violations.filter((violation) => !BLOCKING.has(violation.impact ?? ""));
    test.info().annotations.push({
      type: "a11y",
      description: `audit log ${viewport.width}x${viewport.height}: ${
        rest.map((violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length}`).join("; ") ||
        "no non-blocking violations"
      }`,
    });
    expect(
      blocking.map((violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s)`),
      `blocking axe rules at ${viewport.width}x${viewport.height}`,
    ).toEqual([]);
  }
});
