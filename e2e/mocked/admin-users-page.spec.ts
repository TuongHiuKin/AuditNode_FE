import { test, expect, type Page } from "@playwright/test";

/**
 * The User management page at 1440x900 and 390x844 with the API mocked: the search box and the
 * Create user button share one bar above the table, every row's action buttons line up in straight
 * columns under a centred header, and on a phone the bar fits without the page scrolling sideways.
 * jsdom has no layout, so these boxes can only be measured in a real browser.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const ACTION_COUNT = 4;

type Row = {
  id: string;
  username: string;
  email: string;
  enabled: boolean;
  isSystemAdmin: boolean;
};

/** A plain user, a locked admin, an enabled admin and the signed-in administrator's own row. */
function fixtureUsers(): Row[] {
  return [
    { id: "u-enabled", username: "bob", email: "bob@example.test", enabled: true, isSystemAdmin: false },
    { id: "u-locked", username: "cleo", email: "cleo@example.test", enabled: false, isSystemAdmin: true },
    { id: "u-admin", username: "dora", email: "dora@example.test", enabled: true, isSystemAdmin: true },
    { id: "mock-systemAdmin", username: "ada", email: "ada@example.test", enabled: true, isSystemAdmin: true },
  ];
}

async function mockApi(page: Page, users: Row[]) {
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
  await page.route(/\/api\/v1\/admin\/users(?:\?|$)/, (route) => route.fulfill({ json: users }));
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

/** Signs in as an administrator at desktop width, then waits for the four fixture rows. */
async function openAdminUsers(page: Page, viewport = DESKTOP) {
  const users = fixtureUsers();
  await page.setViewportSize(DESKTOP);
  await mockApi(page, users);
  await page.goto("/login");
  await page.locator("#login-username").fill("ada");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page).toHaveURL(/\/admin\/users$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "User management" })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("main table tbody tr")).toHaveCount(users.length, { timeout: 15_000 });
  if (viewport.width < DESKTOP.width) {
    await page.setViewportSize(viewport);
    await expect
      .poll(() => page.locator("#app-sidebar").evaluate((element) => element.getBoundingClientRect().right), {
        timeout: 5000,
      })
      .toBeLessThanOrEqual(0);
  }
  return { users };
}

/** The layout box of the search box, or a clear failure when the page renders none. */
async function searchBox(page: Page) {
  const search = page.getByLabel("Search users");
  await expect(search, "the page renders no search box labelled Search users").toHaveCount(1);
  const box = await search.boundingBox();
  expect(box, "the search box has no layout box").not.toBeNull();
  return box!;
}

/** The layout box of the Create user button in the bar above the table. */
async function createButtonBox(page: Page) {
  const button = page.locator("main").getByRole("button", { name: "Create user", exact: true });
  await expect(button, "the bar above the table has no Create user button").toHaveCount(1);
  const box = await button.boundingBox();
  expect(box, "the Create user button has no layout box").not.toBeNull();
  return box!;
}

test("the search box and the Create user button share one bar at 1440 px", async ({ page }) => {
  await openAdminUsers(page);

  const search = await searchBox(page);
  const button = await createButtonBox(page);

  expect(search.height, `the search box is ${search.height.toFixed(1)} px high`).toBeCloseTo(36, 0);
  expect(button.height, `the Create user button is ${button.height.toFixed(1)} px high`).toBeCloseTo(36, 0);
  expect(
    Math.abs(search.y + search.height / 2 - (button.y + button.height / 2)),
    `the search box centre is at y=${(search.y + search.height / 2).toFixed(1)}, the Create user button centre at y=${(button.y + button.height / 2).toFixed(1)}`,
  ).toBeLessThanOrEqual(0.5);

  expect(
    button.x,
    `the Create user button starts at x=${button.x.toFixed(1)}, the search box ends at x=${(search.x + search.width).toFixed(1)}`,
  ).toBeGreaterThanOrEqual(search.x + search.width);
  const tableBox = await page.locator("main table").first().boundingBox();
  expect(tableBox, "the table has no layout box").not.toBeNull();
  expect(
    Math.abs(button.x + button.width - (tableBox!.x + tableBox!.width)),
    `the Create user button ends at x=${(button.x + button.width).toFixed(1)}, the table ends at x=${(tableBox!.x + tableBox!.width).toFixed(1)}`,
  ).toBeLessThanOrEqual(1);
});

test("every row's action buttons line up in straight columns under a centred header", async ({ page }) => {
  await openAdminUsers(page);
  const table = page.locator("main table").first();
  const rows = table.locator("tbody tr");
  const rowCount = await rows.count();
  expect(rowCount, "the table does not show the four fixture users").toBe(4);

  type ButtonBox = { row: number; index: number; name: string; x: number; width: number };
  const boxes: ButtonBox[] = [];
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const buttons = rows.nth(rowIndex).getByRole("button");
    const count = await buttons.count();
    expect(count, `row ${rowIndex} has ${count} action buttons`).toBe(ACTION_COUNT);
    for (let index = 0; index < count; index += 1) {
      const button = buttons.nth(index);
      const box = await button.boundingBox();
      expect(box, `row ${rowIndex} button ${index} has no layout box`).not.toBeNull();
      boxes.push({
        row: rowIndex,
        index,
        name: ((await button.textContent()) ?? "").trim(),
        x: box!.x,
        width: box!.width,
      });
    }
  }

  const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
  for (let index = 0; index < ACTION_COUNT; index += 1) {
    const column = boxes.filter((box) => box.index === index);
    const described = column
      .map((box) => `${box.name}@row${box.row} x=${box.x.toFixed(1)} w=${box.width.toFixed(1)}`)
      .join(", ");
    expect(spread(column.map((box) => box.x)), `action ${index + 1} left edges: ${described}`).toBeLessThanOrEqual(0.5);
    expect(
      spread(column.map((box) => box.width)),
      `action ${index + 1} widths: ${described}`,
    ).toBeLessThanOrEqual(0.5);
  }

  const header = table.getByRole("columnheader", { name: "Actions" });
  await expect(header).toBeVisible();
  const headerCentre = await header.evaluate((cell) => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    const text = range.getBoundingClientRect();
    return text.left + text.width / 2;
  });
  const blockLeft = Math.min(...boxes.map((box) => box.x));
  const blockRight = Math.max(...boxes.map((box) => box.x + box.width));
  const blockCentre = (blockLeft + blockRight) / 2;
  expect(
    Math.abs(headerCentre - blockCentre),
    `the Actions header is centred at x=${headerCentre.toFixed(1)}, the buttons span ${blockLeft.toFixed(1)}..${blockRight.toFixed(1)} (centre ${blockCentre.toFixed(1)})`,
  ).toBeLessThanOrEqual(2);
});

test("at 390 px the bar fits the page and the page does not scroll sideways", async ({ page }) => {
  await openAdminUsers(page, PHONE);

  const search = await searchBox(page);
  const button = await createButtonBox(page);
  expect(
    search.x + search.width,
    `the search box ends at x=${(search.x + search.width).toFixed(1)} in a ${PHONE.width} px viewport`,
  ).toBeLessThanOrEqual(PHONE.width);
  expect(
    button.x + button.width,
    `the Create user button ends at x=${(button.x + button.width).toFixed(1)} in a ${PHONE.width} px viewport`,
  ).toBeLessThanOrEqual(PHONE.width);

  const widths = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    viewport: window.innerWidth,
  }));
  expect(
    widths.document,
    `the document is ${widths.document} px wide in a ${widths.viewport} px viewport`,
  ).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body, `the body is ${widths.body} px wide in a ${widths.viewport} px viewport`).toBeLessThanOrEqual(
    widths.viewport,
  );
});
