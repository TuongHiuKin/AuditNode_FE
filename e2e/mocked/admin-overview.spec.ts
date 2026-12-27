import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * The Overview page at 1440x900 and 390x844 with the API mocked: opened from the sidebar (the
 * drawer on a phone), its breadcrumb and its three groups of figures, the link of the user
 * figure to the Users page, the recent changes with the link to the Audit log, no sideways
 * scroll of the page itself and a clean axe scan.
 *
 * jsdom has no layout, so the boxes and the scroll widths can only be measured in a browser.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const BLOCKING = new Set(["serious", "critical"]);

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

function overview(): Overview {
  return {
    users: { total: 12, administrators: 3, locked: 2 },
    catalog: { datacenters: 4, servers: 9, applications: 15, externalServices: 6, dependencies: 7 },
    ports: { total: 20, monitored: 18, up: 14, down: 3, unknown: 1 },
    generatedAt: "2026-12-26T10:00:00Z",
  };
}

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "e-1",
    at: "2026-12-20T20:15:30Z",
    actorUserId: "mock-systemAdmin",
    actorUsername: "ada",
    action: "user_created",
    targetUserId: "u-bob",
    targetUsername: "bob",
    details: { role: "admin" },
    ...overrides,
  };
}

/** Five administrative changes: a creation, a rename, a lock, a grant and an unknown action. */
function recentEntries(): Entry[] {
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

async function mockApi(page: Page, figures: Overview, entries: Entry[]) {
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
  await page.route(/\/api\/v1\/admin\/overview(?:\?|$)/, (route) => route.fulfill({ json: figures }));
  await page.route(/\/api\/v1\/admin\/users(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/admin\/audit-log(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    const first = Number(url.searchParams.get("first") ?? 0);
    const max = Number(url.searchParams.get("max") ?? 50);
    return route.fulfill({ json: entries.slice(first, first + max) });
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

async function sidewaysWidths(page: Page) {
  return page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    viewport: window.innerWidth,
  }));
}

/** Signs in, opens Overview from the sidebar and waits for the figures to be on screen. */
async function openOverview(page: Page, figures: Overview, entries: Entry[]) {
  await page.setViewportSize(DESKTOP);
  await mockApi(page, figures, entries);
  await signInAsAdmin(page);
  const link = sidebarLink(page, "Overview");
  await expect(link, "the sidebar has no Overview entry").toHaveCount(1);
  await link.click();
  await expect(page).toHaveURL(/\/admin\/overview$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible({ timeout: 15_000 });
}

/** The figure sits next to its label in the text of the page, whatever the markup. */
function expectFigure(text: string, what: string, label: RegExp, value: number) {
  const matches = Array.from(text.matchAll(new RegExp(label.source, `${label.flags.replace("g", "")}g`)));
  expect(matches.length, `${what}: the page does not name ${label}`).toBeGreaterThan(0);
  const valuePattern = new RegExp(`(^|[^0-9])${value}([^0-9]|$)`);
  const found = matches.some((match) => {
    const start = Math.max(0, (match.index ?? 0) - 30);
    const nearby = text.slice(start, (match.index ?? 0) + match[0].length + 40);
    return valuePattern.test(nearby);
  });
  expect(found, `${what}: ${label} and ${value} are not shown together in: ${text.slice(0, 300)}`).toBe(true);
}

test("an administrator opens Overview from the sidebar and reads the figures and the recent changes", async ({
  page,
}) => {
  const figures = overview();
  const entries = recentEntries();
  await page.setViewportSize(DESKTOP);
  await mockApi(page, figures, entries);
  await signInAsAdmin(page);

  const overviewLink = sidebarLink(page, "Overview");
  const usersLink = sidebarLink(page, "Users");
  const auditLink = sidebarLink(page, "Audit log");
  await expect(overviewLink, "the sidebar has no Overview entry").toHaveCount(1);
  await expect(overviewLink).toHaveAttribute("href", "/admin/overview");
  const overviewBox = await overviewLink.boundingBox();
  const usersBox = await usersLink.boundingBox();
  const auditBox = await auditLink.boundingBox();
  expect(overviewBox, "the Overview link has no layout box").not.toBeNull();
  expect(usersBox, "the Users link has no layout box").not.toBeNull();
  expect(auditBox, "the Audit log link has no layout box").not.toBeNull();
  expect(
    overviewBox!.y,
    `Overview sits at y=${overviewBox!.y.toFixed(1)}, Users at y=${usersBox!.y.toFixed(1)}`,
  ).toBeLessThan(usersBox!.y);
  expect(usersBox!.y, `Users sits at y=${usersBox!.y.toFixed(1)}, Audit log at y=${auditBox!.y.toFixed(1)}`).toBeLessThan(
    auditBox!.y,
  );

  await overviewLink.click();
  await expect(page).toHaveURL(/\/admin\/overview$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible({ timeout: 15_000 });

  const header = page.locator("header").first();
  await expect(header).toContainText("ADMINISTRATION");
  await expect(header).toContainText("OVERVIEW");
  await expect(header.getByRole("button", { name: "Share label" })).toHaveCount(0);
  await expect(header.getByRole("button", { name: "My catalog" })).toHaveCount(0);
  await expect(header.getByRole("button", { name: "Shared with me" })).toHaveCount(0);

  const main = page.locator("main");
  await expect(main.getByRole("heading", { name: "Users" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "Catalog" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "Ports" })).toBeVisible();

  const text = (await main.innerText()).replace(/\s+/g, " ");
  expectFigure(text, "users total", /total/i, 12);
  expectFigure(text, "users administrators", /admin/i, 3);
  expectFigure(text, "users locked", /locked/i, 2);
  expectFigure(text, "catalog datacenters", /datacenter/i, 4);
  expectFigure(text, "catalog servers", /\bservers?\b/i, 9);
  expectFigure(text, "catalog applications", /\bapplications?\b/i, 15);
  expectFigure(text, "catalog external services", /external services?/i, 6);
  expectFigure(text, "catalog dependencies", /dependenc/i, 7);
  expectFigure(text, "ports up", /\bup\b/i, 14);
  expectFigure(text, "ports down", /\bdown\b/i, 3);
  expectFigure(text, "ports unknown", /unknown/i, 1);
  expect(text, "the monitored figure does not show 18 of 20").toMatch(/monitored.{0,20}18\s*(?:of|\/|out of)\s*20/i);

  const userLinks = main.getByRole("link");
  const userLinkCount = await userLinks.evaluateAll((links) =>
    links.filter((link) => link.getAttribute("href") === "/admin/users").length,
  );
  expect(userLinkCount, "the page has no link to /admin/users").toBeGreaterThan(0);

  await expect(main.getByRole("heading", { name: "Recent changes" })).toBeVisible();
  await expect(main.getByText("Created as admin")).toBeVisible({ timeout: 15_000 });
  await expect(main.getByText("Renamed from alice to alice2")).toBeVisible();
  await expect(main.getByText("Viewer on env:prod for bob")).toBeVisible();
  await expect(main.getByText("role_renamed")).toBeVisible();

  const viewAuditLog = main.getByRole("link", { name: "View audit log" });
  await expect(viewAuditLog, "the page has no View audit log link").toHaveAttribute("href", "/admin/audit-log");
  await viewAuditLog.click();
  await expect(page).toHaveURL(/\/admin\/audit-log$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible({ timeout: 15_000 });

  await page.goBack();
  await expect(page).toHaveURL(/\/admin\/overview$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible({ timeout: 15_000 });

  const widths = await sidewaysWidths(page);
  expect(
    widths.document,
    `the document is ${widths.document} px wide in a ${widths.viewport} px viewport`,
  ).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body, `the body is ${widths.body} px wide in a ${widths.viewport} px viewport`).toBeLessThanOrEqual(
    widths.viewport,
  );
});

test("at 390x844 the page opens from the navigation drawer with its figures and nothing scrolls sideways", async ({
  page,
}) => {
  const figures = overview();
  const entries = recentEntries();
  await page.setViewportSize(DESKTOP);
  await mockApi(page, figures, entries);
  await signInAsAdmin(page);

  await page.setViewportSize(PHONE);
  await expect
    .poll(() => page.locator("#app-sidebar").evaluate((element) => element.getBoundingClientRect().right), {
      timeout: 5000,
    })
    .toBeLessThanOrEqual(0);

  await page.locator("header").getByRole("button", { name: "Open navigation" }).click();
  const overviewLink = sidebarLink(page, "Overview");
  await expect(overviewLink, "the drawer has no Overview entry").toBeVisible();
  await overviewLink.click();

  await expect(page).toHaveURL(/\/admin\/overview$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible({ timeout: 15_000 });

  const main = page.locator("main");
  await expect(main.getByRole("heading", { name: "Users" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "Ports" })).toBeVisible();
  await expect(main.getByRole("heading", { name: "Recent changes" })).toBeVisible();
  await expect(main.getByText("Created as admin")).toBeVisible({ timeout: 15_000 });

  const text = (await main.innerText()).replace(/\s+/g, " ");
  expectFigure(text, "users total at 390 px", /total/i, 12);
  expectFigure(text, "ports up at 390 px", /\bup\b/i, 14);

  const refresh = main.getByRole("button", { name: "Refresh" });
  await expect(refresh, "the page has no Refresh button").toBeVisible();
  const refreshBox = await refresh.boundingBox();
  expect(refreshBox, "the Refresh button has no layout box").not.toBeNull();
  expect(
    refreshBox!.x + refreshBox!.width,
    `the Refresh button ends at x=${(refreshBox!.x + refreshBox!.width).toFixed(1)} in a ${PHONE.width} px viewport`,
  ).toBeLessThanOrEqual(PHONE.width);

  const viewAuditLog = main.getByRole("link", { name: "View audit log" });
  await expect(viewAuditLog).toBeVisible();

  const widths = await sidewaysWidths(page);
  expect(
    widths.document,
    `the document is ${widths.document} px wide in a ${widths.viewport} px viewport`,
  ).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body, `the body is ${widths.body} px wide in a ${widths.viewport} px viewport`).toBeLessThanOrEqual(
    widths.viewport,
  );
});

test("the Overview page has no serious or critical axe violation at 1440x900 and at 390x844", async ({ page }) => {
  const figures = overview();
  const entries = recentEntries();
  await openOverview(page, figures, entries);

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
      description: `overview ${viewport.width}x${viewport.height}: ${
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
