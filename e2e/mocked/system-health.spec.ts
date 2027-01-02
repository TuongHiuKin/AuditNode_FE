import { test, expect, type Page } from "@playwright/test";

/**
 * The Systems page with the API mocked: the sidebar opens /systems, and a project whose ports
 * are one UP and one DOWN reads "Partly down", at 1440x900 and at 390x844. The page never
 * scrolls sideways at phone width, closed or opened.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const capabilities = {
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: false,
  canManageGrants: true,
};

const projectLabel = {
  id: "label-project-shopdemo",
  key: "project",
  value: "shopdemo",
  kind: "business",
  isProtected: false,
  ownerUserId: "mock-owner",
  effectivePermission: "owner",
  sharedLabelIds: [],
  capabilities,
};

type MockedApp = {
  id: string;
  appCode: string;
  appName: string;
  ownerTeam: string;
  risk: string;
  icon: string;
  techStack: string;
  labels: { key: string; value: string }[];
  servers: {
    portMappingId: string;
    id: string;
    hostname: string;
    ipAddress: string;
    portNumber: number;
    protocol: string;
  }[];
  ownerUserId: string;
  effectivePermission: string;
  sharedLabelIds: string[];
  capabilities: typeof capabilities;
};

function application(
  id: string,
  appName: string,
  portMappingId: string,
  hostname: string,
  ipAddress: string,
  portNumber: number,
): MockedApp {
  return {
    id,
    appCode: `SHOP-${id.toUpperCase()}`,
    appName,
    ownerTeam: "core",
    risk: "Low",
    icon: "box",
    techStack: "Node 22",
    labels: [{ key: "project", value: "shopdemo" }],
    servers: [{ portMappingId, id: `srv-${id}`, hostname, ipAddress, portNumber, protocol: "TCP" }],
    ownerUserId: "mock-owner",
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities,
  };
}

const shopApi = application("app-shop-api", "Shop API", "mapping-shop-api", "shop-api-host", "10.20.0.11", 8080);
const shopWeb = application("app-shop-web", "Shop Web", "mapping-shop-web", "shop-web-host", "10.20.0.12", 8081);

function probeRow(app: MockedApp, status: "UP" | "DOWN") {
  const now = Date.now();
  const server = app.servers[0];
  return {
    portMappingId: server.portMappingId,
    serverId: server.id,
    serverHostname: server.hostname,
    serverIpAddress: server.ipAddress,
    applicationId: app.id,
    appCode: app.appCode,
    appName: app.appName,
    portNumber: server.portNumber,
    protocol: "TCP",
    probeEnabled: true,
    probeKind: "TCP",
    probeHttpPath: null,
    status,
    latencyMs: status === "UP" ? 12 : null,
    checkedAt: new Date(now - 20_000).toISOString(),
    changedAt: status === "DOWN" ? new Date(now - 10 * 60_000).toISOString() : null,
    canEdit: false,
  };
}

async function mockApi(page: Page) {
  await page.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({
      json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] },
    }),
  );
  await page.route(/\/api\/v1\/labels(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [projectLabel], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/applications(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    const cursor = url.searchParams.get("cursor");
    const items = cursor ? [] : [shopApi, shopWeb];
    return route.fulfill({ json: { items, nextCursor: null, hasNextPage: false } });
  });
  await page.route(/\/api\/v1\/probe-status$/, (route) =>
    route.fulfill({ json: [probeRow(shopApi, "UP"), probeRow(shopWeb, "DOWN")] }),
  );
  await page.route(/\/api\/v1\/probe-status\/[^/]+\/history$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/topology\/map(?:\?|$)/, (route) =>
    route.fulfill({ json: { servers: [], connections: [] } }),
  );
  await page.route(/\/api\/v1\/(?:servers|datacenters|external-services|search)(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/topology\/state(?:\?|$)/, (route) =>
    route.fulfill({ json: { version: 0, nodes: [], edges: [] } }),
  );
  await page.route(/\/api\/v1\/frames/, (route) => route.fulfill({ json: [] }));
}

async function signIn(page: Page) {
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page).toHaveURL(/\/inventory\/servers$/, { timeout: 15_000 });
  await expect(page.locator("#app-sidebar")).toBeVisible({ timeout: 15_000 });
}

test("the sidebar opens Systems and a down port makes the project Partly down at 1440x900", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  await signIn(page);

  const link = page.locator("#app-sidebar").getByRole("link", { name: "Systems", exact: true });
  await expect(link, "the sidebar has no Systems entry").toHaveCount(1);
  await expect(link).toHaveAttribute("href", "/systems");
  await link.click();

  await expect(page).toHaveURL(/\/systems$/, { timeout: 15_000 });

  const main = page.locator("main");
  const system = main.getByRole("button", { name: /shopdemo/ });
  await expect(system, "the Systems page shows no shopdemo row").toBeVisible({ timeout: 15_000 });
  await expect(system).toContainText("Partly down");
  await expect(system).toHaveAttribute("aria-expanded", "false");

  await system.click();
  await expect(system).toHaveAttribute("aria-expanded", "true");
  await expect(main).toContainText("Shop Web");
  await expect(main).toContainText(/down since/i);
});

test("the phone drawer opens Systems and the page stays inside 390 px", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  await signIn(page);

  await page.setViewportSize(PHONE);
  await expect
    .poll(() => page.locator("#app-sidebar").evaluate((element) => element.getBoundingClientRect().right), {
      timeout: 5000,
    })
    .toBeLessThanOrEqual(0);

  await page.locator("header").getByRole("button", { name: "Open navigation" }).click();
  const link = page.locator("#app-sidebar").getByRole("link", { name: "Systems", exact: true });
  await expect(link, "the drawer has no Systems entry").toBeVisible();
  await link.click();

  await expect(page).toHaveURL(/\/systems$/, { timeout: 15_000 });

  const main = page.locator("main");
  const system = main.getByRole("button", { name: /shopdemo/ });
  await expect(system, "the Systems page shows no shopdemo row").toBeVisible({ timeout: 15_000 });
  await expect(system).toContainText("Partly down");

  const closedScrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(closedScrollWidth, "the document scrolls sideways").toBeLessThanOrEqual(PHONE.width);

  await system.click();
  await expect(system).toHaveAttribute("aria-expanded", "true");
  await expect(main).toContainText(/down since/i);

  const openScrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(openScrollWidth, "the opened document scrolls sideways").toBeLessThanOrEqual(PHONE.width);
});
