import { test, expect, type Locator, type Page } from "@playwright/test";

/**
 * Navigation for a system administrator and for every other user, at 1440x900 with the API
 * mocked: the start page and the two sidebar groups, the logo link, the vertical position of
 * every icon between the expanded and the collapsed sidebar, the Sign Out menu's distance to
 * the line above the profile row, and which catalog controls the page header shows.
 *
 * jsdom has no layout, so icon positions and box distances can only be measured in a browser.
 */

const DESKTOP = { width: 1440, height: 900 };
const EPSILON = 0.5;

type Role = "systemAdmin" | "owner";

type Box = { x: number; y: number; width: number; height: number };

const sharedLabel = {
  id: "label-scope-shared",
  key: "scope",
  value: "shared",
  ownerUserId: "mock-owner",
  kind: "business",
  isProtected: false,
  effectivePermission: "owner",
  sharedLabelIds: [],
  capabilities: {
    canRead: true,
    canEditProperties: true,
    canCreate: true,
    canDelete: true,
    canChangeLabels: true,
    canChangeOwner: false,
    canManageGrants: true,
  },
};

function usernameOf(role: Role): string {
  return role === "systemAdmin" ? "mock-admin" : "mock-owner";
}

async function mockApi(page: Page, role: Role) {
  const username = usernameOf(role);
  await page.route(/\/api\/v1\/auth\/(?:login|refresh)$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({
      json: {
        id: `mock-${role}`,
        username,
        email: `${username}@example.test`,
        roles: role === "systemAdmin" ? ["SystemAdmin"] : [],
      },
    }),
  );
  // canManageGrants puts "Share label" in the header, so the work-page control check shows more
  // than an empty header; hasNextPage keeps a second page of labels available.
  await page.route(/\/api\/v1\/labels(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [sharedLabel], nextCursor: "next", hasNextPage: true } }),
  );
  await page.route(/\/api\/v1\/admin\/users(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/admin\/users\/[^/]+\/catalog(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        ownerUserId: "mock-user-7",
        username: "alice",
        email: "alice@example.test",
        servers: [],
        applications: [],
        externalServices: [],
        dependencies: [],
        labels: [],
      },
    }),
  );
  await page.route(/\/api\/v1\/admin\/users\/[^/]+\/grants(?:\?|$)/, (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route(/\/api\/v1\/(?:servers|applications|datacenters)(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/topology\/state(?:\?|$)/, (route) =>
    route.fulfill({ json: { version: 0, nodes: [], edges: [] } }),
  );
  await page.route(/\/api\/v1\/topology\/map/, (route) =>
    route.fulfill({ json: { servers: [], connections: [] } }),
  );
  await page.route(/\/api\/v1\/frames/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
}

async function signIn(page: Page, role: Role) {
  await page.goto("/login");
  await page.locator("#login-username").fill(usernameOf(role));
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  // The signed-in shell is all the navigation measurements need; the start page each role lands
  // on is asserted by its own tests.
  await expect(page.getByTestId("sidebar-profile-btn")).toBeVisible({ timeout: 15_000 });
}

function sidebar(page: Page): Locator {
  return page.locator("#app-sidebar");
}

async function waitForCollapsedWidth(page: Page) {
  await expect(page.getByTestId("sidebar-collapse-btn")).toHaveAttribute("aria-label", "Expand sidebar");
  await expect
    .poll(async () => (await page.locator("#app-sidebar").boundingBox())?.width ?? Number.POSITIVE_INFINITY)
    .toBeLessThanOrEqual(65);
}

/**
 * The box of a locator once its own entry animation has finished, so a scale or fade in flight
 * cannot be read as the resting position.
 */
async function settledBox(locator: Locator, name: string): Promise<Box> {
  await locator.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => undefined))),
  );
  const box = await locator.boundingBox();
  expect(box, `${name} has no layout box`).not.toBeNull();
  return box as Box;
}

function format(box: Box): string {
  return `x=${box.x.toFixed(1)} y=${box.y.toFixed(1)} w=${box.width.toFixed(1)} h=${box.height.toFixed(1)}`;
}

/** Shortest distance between two rectangles; 0 when they touch or overlap. */
function clearance(a: Box, b: Box): number {
  const dx = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width), 0);
  const dy = Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height), 0);
  return Math.hypot(dx, dy);
}

type IconTop = { name: string; y: number };

async function navIconTops(page: Page): Promise<IconTop[]> {
  const links = page.locator("#app-sidebar nav a");
  const count = await links.count();
  const tops: IconTop[] = [];
  for (let index = 0; index < count; index += 1) {
    const link = links.nth(index);
    const name = (await link.getAttribute("title")) ?? (await link.innerText()).trim();
    const box = await link.locator("svg").first().boundingBox();
    expect(box, `the ${name} icon has no layout box`).not.toBeNull();
    const icon = box as Box;
    tops.push({ name, y: icon.y + icon.height / 2 });
  }
  return tops;
}

/** The top border the profile row is drawn with, as a one-pixel band. */
async function profileRowLine(page: Page): Promise<Box> {
  const line = await page.evaluate(() => {
    const button = document.querySelector('[data-testid="sidebar-profile-btn"]');
    if (!button) return null;
    for (let element = button.parentElement; element; element = element.parentElement) {
      const style = getComputedStyle(element);
      const thickness = Number.parseFloat(style.borderTopWidth);
      if (thickness > 0 && style.borderTopStyle !== "none") {
        const rect = element.getBoundingClientRect();
        return { x: rect.left, y: rect.top, width: rect.width, height: thickness };
      }
    }
    return null;
  });
  expect(line, "no line above the profile row").not.toBeNull();
  return line as Box;
}

async function signOutMenuClearance(page: Page): Promise<{ gap: number; menu: Box; line: Box }> {
  const menu = page.getByTestId("sidebar-profile-menu");
  await page.getByTestId("sidebar-profile-btn").click();
  await expect(menu).toBeVisible();
  const menuBox = await settledBox(menu, "the Sign Out menu");
  const line = await profileRowLine(page);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  return { gap: clearance(menuBox, line), menu: menuBox, line };
}

test.describe("Navigation per role", () => {
  test("a system administrator signs in on /admin/users", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await mockApi(page, "systemAdmin");
    await signIn(page, "systemAdmin");

    await expect(page).toHaveURL(/\/admin\/users$/, { timeout: 15_000 });
  });

  test("a system administrator sees Administration above Infrastructure", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await mockApi(page, "systemAdmin");
    await signIn(page, "systemAdmin");

    const nav = sidebar(page);
    await expect(nav.getByText(/^(Administration|Infrastructure)$/)).toHaveText([
      "Administration",
      "Infrastructure",
    ]);
    await expect(nav.getByRole("link", { name: "Users", exact: true })).toHaveAttribute("href", "/admin/users");
    for (const [name, href] of [
      ["Inventory", "/inventory"],
      ["Topology Map", "/topology"],
      ["Dependencies", "/dependency-manager"],
    ] as const) {
      await expect(nav.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
    }
    // External services is a tab inside the Inventory page now, so the sidebar has no entry.
    await expect(nav.getByRole("link", { name: "External services", exact: true })).toHaveCount(0);
  });

  test("every other user signs in on /inventory/servers and sees Infrastructure only", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await mockApi(page, "owner");
    await signIn(page, "owner");

    await expect(page).toHaveURL(/\/inventory\/servers$/, { timeout: 15_000 });

    const nav = sidebar(page);
    await expect(nav.getByText("Infrastructure", { exact: true })).toBeVisible();
    await expect(nav.getByText("Administration", { exact: true })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Users", exact: true })).toHaveCount(0);
    await expect(nav.getByRole("link", { name: "Inventory", exact: true })).toHaveAttribute("href", "/inventory");
  });

  test("an administrator opening /, reloading it, or opening an unknown address starts on /admin/users", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await mockApi(page, "systemAdmin");

    await page.goto("/");
    await expect(page).toHaveURL(/\/admin\/users$/, { timeout: 15_000 });

    // A full reload of "/" with the session restored from the refresh route.
    await page.evaluate(() => window.history.replaceState(null, "", "/"));
    await page.reload();
    await expect(page).toHaveURL(/\/admin\/users$/, { timeout: 15_000 });

    await page.goto("/no-such-page");
    await expect(page).toHaveURL(/\/admin\/users$/, { timeout: 15_000 });
  });

  test("the logo sends an administrator to /admin/users", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await mockApi(page, "systemAdmin");
    await signIn(page, "systemAdmin");

    await sidebar(page).getByRole("link", { name: "Topology Map", exact: true }).click();
    await expect(page).toHaveURL(/\/topology$/, { timeout: 15_000 });

    const logo = page.getByRole("link", { name: /auditnode/i });
    await expect(logo).toHaveAttribute("href", "/admin/users");
    await logo.click();
    await expect(page).toHaveURL(/\/admin\/users$/, { timeout: 15_000 });
  });

  test("the logo sends every other user to /inventory/servers", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await mockApi(page, "owner");
    await signIn(page, "owner");
    await expect(page).toHaveURL(/\/inventory\/servers$/, { timeout: 15_000 });

    await sidebar(page).getByRole("link", { name: "Topology Map", exact: true }).click();
    await expect(page).toHaveURL(/\/topology$/, { timeout: 15_000 });

    const logo = page.getByRole("link", { name: /auditnode/i });
    await expect(logo).toHaveAttribute("href", "/inventory/servers");
    await logo.click();
    await expect(page).toHaveURL(/\/inventory\/servers$/, { timeout: 15_000 });
  });
});

test.describe("Sidebar geometry", () => {
  test("every sidebar icon keeps its vertical position when the sidebar collapses", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await mockApi(page, "systemAdmin");
    await signIn(page, "systemAdmin");

    const expanded = await navIconTops(page);
    expect(expanded.length).toBeGreaterThan(0);

    await page.getByTestId("sidebar-collapse-btn").click();
    await waitForCollapsedWidth(page);

    const collapsed = await navIconTops(page);
    expect(collapsed).toHaveLength(expanded.length);
    const moved = expanded
      .map((item, index) => ({ name: item.name, before: item.y, after: collapsed[index].y }))
      .filter((item) => Math.abs(item.after - item.before) > EPSILON)
      .map((item) => `${item.name} icon moved from y=${item.before.toFixed(1)} to y=${item.after.toFixed(1)}`);
    expect(moved, "sidebar icons that moved when the sidebar collapsed").toEqual([]);
  });

  test("the Sign Out menu keeps 4 px clear of the line above the profile row, expanded and collapsed", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await mockApi(page, "systemAdmin");
    await signIn(page, "systemAdmin");

    const expanded = await signOutMenuClearance(page);
    expect(
      expanded.gap,
      `expanded: menu [${format(expanded.menu)}] is ${expanded.gap.toFixed(1)} px from the line [${format(expanded.line)}]`,
    ).toBeGreaterThanOrEqual(4);

    await page.getByTestId("sidebar-collapse-btn").click();
    await waitForCollapsedWidth(page);

    const collapsed = await signOutMenuClearance(page);
    expect(
      collapsed.gap,
      `collapsed: menu [${format(collapsed.menu)}] is ${collapsed.gap.toFixed(1)} px from the line [${format(collapsed.line)}]`,
    ).toBeGreaterThanOrEqual(4);
  });
});

test.describe("Page header controls", () => {
  test("the header drops the catalog controls on administration pages and keeps them on work pages", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await mockApi(page, "systemAdmin");
    await signIn(page, "systemAdmin");
    await page.goto("/admin/users");
    await expect(page.getByRole("heading", { name: "User management" })).toBeVisible({ timeout: 15_000 });

    await expect(page.getByLabel("Catalog label filter")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Load more filters" })).toHaveCount(0);
    await expect(page.getByLabel("Shared catalog owner")).toHaveCount(0);
    await expect(page.getByText("Shared by", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Share label" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "My catalog" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Shared with me" })).toHaveCount(0);

    const topbar = page.locator("header").first();
    await expect(topbar).toContainText(/administration/i);
    await expect(topbar).toContainText(/users/i);

    await page.goto("/admin/users/mock-user-7");
    await expect(page).toHaveURL(/\/admin\/users\/mock-user-7$/, { timeout: 15_000 });
    await expect(page.getByRole("link", { name: /back to users/i })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByLabel("Catalog label filter")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Load more filters" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Share label" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "My catalog" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Shared with me" })).toHaveCount(0);

    await page.goto("/inventory/servers");
    await expect(page).toHaveURL(/\/inventory\/servers$/, { timeout: 15_000 });
    await expect(page.getByLabel("Catalog label filter")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Share label" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "My catalog" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Shared with me" })).toBeVisible();

    await page.getByRole("button", { name: "Shared with me" }).click();
    await expect(page.getByLabel("Shared catalog owner")).toBeVisible();
  });
});
