import { test, expect, type Page } from "@playwright/test";

/**
 * The inventory tables: the Actions header centred over the icon group of each row, and a server
 * or an application edited in its own row with every field the user did not touch sent back
 * unchanged. jsdom has no layout, so the two centres can only be measured in a real browser; the
 * API is mocked, so the numbers say nothing about a particular database.
 */

const DESKTOP = { width: 1440, height: 900 };

const CENTRED_WITHIN = 1;

type Capabilities = {
  canRead: boolean;
  canEditProperties: boolean;
  canCreate: boolean;
  canDelete: boolean;
  canChangeLabels: boolean;
  canChangeOwner: boolean;
  canManageGrants: boolean;
};

const OWNER: Capabilities = {
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: false,
  canManageGrants: true,
};

type ServerRow = {
  id: string;
  datacenterId: string;
  ipAddress: string;
  hostname: string;
  osType: string;
  environment: string;
  status: string;
  applications: unknown[];
  labels: { key: string; value: string }[];
  ownerUserId: string;
  effectivePermission: string;
  sharedLabelIds: string[];
  capabilities: Capabilities;
};

type AppRow = {
  id: string;
  appCode: string;
  appName: string;
  ownerTeam: string;
  risk: string;
  icon: string;
  techStack: string;
  servers: unknown[];
  labels: { key: string; value: string }[];
  ownerUserId: string;
  effectivePermission: string;
  sharedLabelIds: string[];
  capabilities: Capabilities;
};

function serverRows(): ServerRow[] {
  return [
    {
      id: "srv-hanoi",
      datacenterId: "dc-hanoi",
      ipAddress: "10.0.4.11",
      hostname: "hanoi-web-01",
      osType: "Ubuntu 22.04",
      environment: "Production",
      status: "Active",
      applications: [],
      labels: [{ key: "tier", value: "edge" }],
      ownerUserId: "mock-owner",
      effectivePermission: "owner",
      sharedLabelIds: [],
      capabilities: OWNER,
    },
    {
      id: "srv-saigon",
      datacenterId: "dc-saigon",
      ipAddress: "10.0.4.12",
      hostname: "saigon-db-01",
      osType: "Debian 12",
      environment: "Staging",
      status: "Active",
      applications: [],
      labels: [],
      ownerUserId: "mock-owner",
      effectivePermission: "owner",
      sharedLabelIds: [],
      capabilities: OWNER,
    },
  ];
}

function appRows(): AppRow[] {
  return [
    {
      id: "app-1",
      appCode: "APP-001",
      appName: "Checkout web",
      ownerTeam: "Payments",
      risk: "High",
      icon: "shopping-cart",
      techStack: "React 18",
      servers: [],
      labels: [{ key: "tier", value: "core" }],
      ownerUserId: "mock-owner",
      effectivePermission: "owner",
      sharedLabelIds: [],
      capabilities: OWNER,
    },
    {
      id: "app-2",
      appCode: "APP-002",
      appName: "Reporting",
      ownerTeam: "Insights",
      risk: "Low",
      icon: "bar-chart",
      techStack: "Vue 3",
      servers: [],
      labels: [],
      ownerUserId: "mock-owner",
      effectivePermission: "owner",
      sharedLabelIds: [],
      capabilities: OWNER,
    },
  ];
}

type Update = { url: string; body: Record<string, unknown> };

type Catalog = { servers: ServerRow[]; apps: AppRow[]; serverUpdates: Update[]; appUpdates: Update[] };

async function mockApi(page: Page): Promise<Catalog> {
  const catalog: Catalog = { servers: serverRows(), apps: appRows(), serverUpdates: [], appUpdates: [] };
  const page$ = { items: (items: unknown[]) => ({ items, nextCursor: null, hasNextPage: false }) };

  await page.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({
      json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] },
    }),
  );
  await page.route(/\/api\/v1\/labels(?:\?|$)/, (route) => route.fulfill({ json: page$.items([]) }));
  await page.route(/\/api\/v1\/datacenters(?:\?|$)/, (route) =>
    route.fulfill({
      json: page$.items([
        { id: "dc-hanoi", name: "Hanoi DC" },
        { id: "dc-saigon", name: "Saigon DC" },
      ]),
    }),
  );
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));

  await page.route(/\/api\/v1\/servers(?:\?|$)/, (route) => route.fulfill({ json: page$.items(catalog.servers) }));
  await page.route(/\/api\/v1\/applications(?:\?|$)/, (route) => route.fulfill({ json: page$.items(catalog.apps) }));

  const recordUpdate = async (route: import("@playwright/test").Route, rows: { id: string }[], updates: Update[]) => {
    const id = route.request().url().split("/").pop();
    const row = rows.find((candidate) => candidate.id === id) as Record<string, unknown> | undefined;
    if (!row) return route.fulfill({ status: 404, json: {} });
    if (route.request().method() === "GET") return route.fulfill({ json: row });
    if (route.request().method() !== "PUT") return route.fulfill({ status: 404, json: {} });
    const body = route.request().postDataJSON() as Record<string, unknown>;
    updates.push({ url: route.request().url(), body });
    for (const [key, value] of Object.entries(body)) {
      if (value !== null && value !== undefined) row[key] = value;
    }
    return route.fulfill({ status: 204 });
  };

  await page.route(/\/api\/v1\/servers\/[^/?]+$/, (route) => recordUpdate(route, catalog.servers, catalog.serverUpdates));
  await page.route(/\/api\/v1\/applications\/[^/?]+$/, (route) => recordUpdate(route, catalog.apps, catalog.appUpdates));

  return catalog;
}

type Target = { name: string; url: RegExp; tab: string | null; firstRow: string };

const SERVERS: Target = { name: "servers", url: /\/inventory\/servers$/, tab: null, firstRow: "10.0.4.11" };
const APPLICATIONS: Target = {
  name: "applications",
  url: /\/inventory\/applications$/,
  tab: "Applications",
  firstRow: "APP-001",
};

/** Signs in at 1440 px and opens one of the two inventory tables, waiting for its first row. */
async function openTable(page: Page, target: Target): Promise<Catalog> {
  await page.setViewportSize(DESKTOP);
  const catalog = await mockApi(page);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });
  if (target.tab) {
    await page.locator("main").getByRole("link", { name: target.tab, exact: true }).click();
    await expect(page).toHaveURL(target.url);
  }
  await expect(page.locator("main tbody tr", { hasText: target.firstRow }).first()).toBeVisible({
    timeout: 15000,
  });
  return catalog;
}

type Centring = {
  headerCentre: number;
  iconsCentre: number;
  cellCentre: number;
  buttons: number;
};

/**
 * The horizontal middle of the visible "Actions" text, of the icon group in the first row's
 * action cell, and of that cell itself, in viewport pixels.
 */
async function actionsCentring(page: Page): Promise<Centring | null> {
  return page.evaluate(() => {
    const table = document.querySelector("main table");
    if (!table) return null;
    const header = Array.from(table.querySelectorAll("thead th")).find(
      (cell) => (cell.textContent ?? "").trim() === "Actions",
    );
    const row = table.querySelector("tbody tr");
    if (!header || !row) return null;

    const range = document.createRange();
    range.selectNodeContents(header);
    const text = range.getBoundingClientRect();

    const cell = row.querySelector("td:last-child");
    const buttons = cell ? Array.from(cell.querySelectorAll("button")) : [];
    if (!cell || buttons.length === 0) return null;

    const rects = buttons.map((button) => button.getBoundingClientRect());
    const left = Math.min(...rects.map((rect) => rect.left));
    const right = Math.max(...rects.map((rect) => rect.right));
    const cellRect = cell.getBoundingClientRect();

    return {
      headerCentre: text.left + text.width / 2,
      iconsCentre: (left + right) / 2,
      cellCentre: cellRect.left + cellRect.width / 2,
      buttons: buttons.length,
    };
  });
}

async function expectActionsCentred(page: Page, label: string) {
  const centring = await actionsCentring(page);
  expect(centring, `${label}: no Actions header or action buttons to measure`).not.toBeNull();
  const { headerCentre, iconsCentre, cellCentre, buttons } = centring!;
  expect(buttons, `${label}: expected the row's action buttons in the last cell, found ${buttons}`)
    .toBeGreaterThanOrEqual(3);
  expect(
    Math.abs(headerCentre - iconsCentre),
    `${label}: the Actions header centre is ${headerCentre.toFixed(2)} px and the icon group centre ${iconsCentre.toFixed(2)} px`,
  ).toBeLessThanOrEqual(CENTRED_WITHIN);
  expect(
    Math.abs(iconsCentre - cellCentre),
    `${label}: the icon group centre is ${iconsCentre.toFixed(2)} px and the cell centre ${cellCentre.toFixed(2)} px`,
  ).toBeLessThanOrEqual(CENTRED_WITHIN);
}

test.describe("the Actions column", () => {
  for (const target of [SERVERS, APPLICATIONS]) {
    test(`in the ${target.name} table the Actions header sits over the icon group`, async ({ page }) => {
      await openTable(page, target);
      await expectActionsCentred(page, target.name);
    });
  }

  test("in selection mode the Actions header stays over the icon group", async ({ page }) => {
    await openTable(page, SERVERS);
    const main = page.locator("main");
    await main.getByRole("button", { name: "Export", exact: true }).click();
    await main.getByRole("button", { name: /^Selective Excel Export/ }).click();
    await expect(main.getByText("Export Selection Mode")).toBeVisible();

    await expectActionsCentred(page, "servers in selection mode");
  });
});

test("a server is edited in its row and the fields it did not edit travel back unchanged", async ({
  page,
}) => {
  const catalog = await openTable(page, SERVERS);
  const row = page.locator("main tbody tr", { hasText: "10.0.4.11" }).first();

  await row.getByRole("button", { name: "Edit" }).click();
  const hostname = row.getByLabel(/hostname/i);
  await expect(hostname, "the row does not turn into fields in place").toHaveValue("hanoi-web-01");
  await hostname.fill("hanoi-web-02");
  await row.getByRole("button", { name: "Save" }).click();

  await expect
    .poll(() => catalog.serverUpdates.length, { message: "the row edit sent no update request" })
    .toBe(1);
  expect(catalog.serverUpdates[0].url).toMatch(/\/api\/v1\/servers\/srv-hanoi$/);
  expect(catalog.serverUpdates[0].body).toEqual(
    expect.objectContaining({
      ipAddress: "10.0.4.11",
      hostname: "hanoi-web-02",
      osType: "Ubuntu 22.04",
      environment: "Production",
      status: "Active",
      datacenterId: "dc-hanoi",
      labels: null,
    }),
  );

  await expect(row.getByRole("button", { name: "Save" })).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Edit" })).toBeVisible();
});

test("an application is edited in its row and the fields it did not edit travel back unchanged", async ({
  page,
}) => {
  const catalog = await openTable(page, APPLICATIONS);
  const row = page.locator("main tbody tr", { hasText: "APP-001" }).first();

  await row.getByRole("button", { name: "Edit" }).click();
  const name = row.getByLabel(/name/i);
  await expect(name, "the row does not turn into fields in place").toHaveValue("Checkout web");
  await name.fill("Checkout web EU");
  await row.getByRole("button", { name: "Save" }).click();

  await expect
    .poll(() => catalog.appUpdates.length, { message: "the row edit sent no update request" })
    .toBe(1);
  expect(catalog.appUpdates[0].url).toMatch(/\/api\/v1\/applications\/app-1$/);
  expect(catalog.appUpdates[0].body).toEqual(
    expect.objectContaining({
      appName: "Checkout web EU",
      ownerTeam: "Payments",
      risk: "High",
      icon: "shopping-cart",
      techStack: "React 18",
      labels: null,
    }),
  );

  await expect(row.getByRole("button", { name: "Save" })).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Edit" })).toBeVisible();
});
