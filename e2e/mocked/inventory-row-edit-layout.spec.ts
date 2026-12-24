import { test, expect, type Page } from "@playwright/test";

/**
 * The two inventory tables measured in a real browser while a row is edited in place: no column
 * moves sideways, the Actions column has room for Save, Cancel and More details without cutting
 * their text, at 1440 px with and without selection mode. At 390 px the table scrolls inside its
 * own box instead of squeezing its columns. The API is mocked, so the numbers say nothing about a
 * particular database.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const STEP = 0.5;

const OWNER = {
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: false,
  canManageGrants: true,
};

const servers = [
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
  {
    id: "srv-danang",
    datacenterId: "dc-hanoi",
    ipAddress: "10.0.4.13",
    hostname: "danang-api-01",
    osType: "Rocky 9",
    environment: "Development",
    status: "Active",
    applications: [],
    labels: [],
    ownerUserId: "mock-owner",
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities: OWNER,
  },
];

const apps = [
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

async function mockApi(page: Page) {
  const page$ = { items: (items: unknown[]) => ({ items, nextCursor: null, hasNextPage: false }) };
  await page.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({ json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] } }),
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
  await page.route(/\/api\/v1\/servers(?:\?|$)/, (route) => route.fulfill({ json: page$.items(servers) }));
  await page.route(/\/api\/v1\/applications(?:\?|$)/, (route) => route.fulfill({ json: page$.items(apps) }));
}

type Target = { name: string; tab: string | null; firstRow: string };

const SERVERS: Target = { name: "servers", tab: null, firstRow: "10.0.4.11" };
const APPLICATIONS: Target = { name: "applications", tab: "Applications", firstRow: "APP-001" };

async function openTable(page: Page, target: Target, viewport = DESKTOP) {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });
  if (target.tab) {
    await page.locator("main").getByRole("link", { name: target.tab, exact: true }).click();
  }
  await expect(page.locator("main tbody tr", { hasText: target.firstRow }).first()).toBeVisible({
    timeout: 15000,
  });
  if (viewport !== DESKTOP) await page.setViewportSize(viewport);
}

type Box = { x: number; width: number };

type TableLayout = {
  headers: (Box & { name: string })[];
  rows: Box[][];
};

const round = (value: number) => Math.round(value * 10) / 10;

async function tableLayout(page: Page): Promise<TableLayout> {
  return page.evaluate(() => {
    const round = (value: number) => Math.round(value * 10) / 10;
    const table = document.querySelector("main table") as HTMLTableElement;
    const headers = Array.from(table.querySelectorAll("thead th")).map((cell) => {
      const box = cell.getBoundingClientRect();
      return { name: (cell.textContent ?? "").trim(), x: round(box.x), width: round(box.width) };
    });
    const rows = Array.from(table.querySelectorAll("tbody tr")).map((row) =>
      Array.from(row.querySelectorAll("td")).map((cell) => {
        const box = cell.getBoundingClientRect();
        return { x: round(box.x), width: round(box.width) };
      }),
    );
    return { headers, rows };
  });
}

type ButtonBox = {
  name: string;
  clipped: number;
  insideCell: boolean;
};

async function rowEditorButtons(page: Page): Promise<ButtonBox[]> {
  return page.evaluate(() => {
    const row = document.querySelector("main table tbody tr") as HTMLElement;
    const cell = row.querySelector("td:last-child") as HTMLElement;
    const cellBox = cell.getBoundingClientRect();
    return Array.from(cell.querySelectorAll("button")).map((button) => {
      const box = button.getBoundingClientRect();
      return {
        name: (button.textContent ?? "").trim(),
        clipped: Math.round((button.scrollWidth - button.clientWidth) * 10) / 10,
        insideCell: box.left >= cellBox.left - 0.5 && box.right <= cellBox.right + 0.5,
      };
    });
  });
}

async function expectColumnsSteady(page: Page, target: Target, label: string) {
  const before = await tableLayout(page);
  const edited = page.locator("main tbody tr").first();
  await edited.getByRole("button", { name: "Edit", exact: true }).click();
  await edited.getByRole("button", { name: "Save", exact: true }).waitFor();
  const during = await tableLayout(page);

  expect(during.headers, `${label}: the header row changed while a row was edited`).toEqual(before.headers);

  for (let index = 1; index < before.rows.length; index += 1) {
    expect(
      during.rows[index],
      `${label}: row ${index + 1} moved while row 1 was edited`,
    ).toEqual(before.rows[index]);
  }

  const buttons = await rowEditorButtons(page);
  expect(buttons.map((button) => button.name), `${label}: the row editor buttons`).toEqual([
    "Save",
    "Cancel",
    "More details",
  ]);
  for (const button of buttons) {
    expect(button.clipped, `${label}: "${button.name}" is cut off by ${button.clipped} px`).toBeLessThanOrEqual(STEP);
    expect(button.insideCell, `${label}: "${button.name}" spills out of its cell`).toBe(true);
  }
}

for (const target of [SERVERS, APPLICATIONS]) {
  test(`the ${target.name} table keeps its columns and shows three whole buttons while a row is edited`, async ({ page }) => {
    await openTable(page, target);
    await expectColumnsSteady(page, target, target.name);
  });
}

test("in selection mode the servers table keeps its columns while a row is edited", async ({ page }) => {
  await openTable(page, SERVERS);
  const main = page.locator("main");
  await main.getByRole("button", { name: "Export", exact: true }).click();
  await main.getByRole("button", { name: /^Selective Excel Export/ }).click();
  await expect(main.getByText("Export Selection Mode")).toBeVisible();

  await expectColumnsSteady(page, SERVERS, "servers in selection mode");
});

test("at 390 px the servers table scrolls inside its own box", async ({ page }) => {
  await openTable(page, SERVERS);
  await page.setViewportSize(PHONE);

  const box = await page.evaluate(() => {
    const table = document.querySelector("main table") as HTMLTableElement;
    const container = table.parentElement as HTMLElement;
    const containerBox = container.getBoundingClientRect();
    return {
      scrollWidth: container.scrollWidth,
      clientWidth: container.clientWidth,
      containerRight: Math.round(containerBox.right * 10) / 10,
      documentWidth: document.documentElement.scrollWidth,
      tableWidth: Math.round(table.getBoundingClientRect().width * 10) / 10,
    };
  });

  expect(
    box.scrollWidth,
    `the table box is ${box.scrollWidth} px of content in ${box.clientWidth} px (it does not scroll)`,
  ).toBeGreaterThan(box.clientWidth + 1);
  expect(box.tableWidth, "the table squeezed itself into the phone width").toBeGreaterThan(PHONE.width);
  expect(box.containerRight, "the table box is cut off by the right edge of the screen").toBeLessThanOrEqual(
    PHONE.width + 1,
  );
  expect(box.documentWidth, "the document scrolls sideways").toBeLessThanOrEqual(PHONE.width);
});
