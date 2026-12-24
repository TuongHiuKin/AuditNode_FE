import { test, expect, type Page } from "@playwright/test";

/**
 * The User management table measured in a real browser: while a row is being edited the other
 * rows keep their columns, the edited row keeps its height and the status text stays where it
 * was; at 390 px the table box shows all its rows instead of scrolling inside itself.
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
      json: { id: "mock-systemAdmin", username: "ada", email: "ada@example.test", roles: ["SystemAdmin"] },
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
  await page.route(/\/api\/v1\/topology\/map/, (route) => route.fulfill({ json: { servers: [], connections: [] } }));
  await page.route(/\/api\/v1\/frames/, (route) => route.fulfill({ json: [] }));
}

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

type RowLayout = {
  row: number;
  height: number;
  statusTop: number;
  buttons: { index: number; name: string; x: number; width: number }[];
};

/** Row height, the top of the status text and every button's box, per table row. */
async function tableLayout(page: Page): Promise<RowLayout[]> {
  return page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll("main table tbody tr"));
    return rows.map((row, rowIndex) => {
      const box = row.getBoundingClientRect();
      const statusCell = row.children[2] as HTMLElement | undefined;
      let statusTop = 0;
      if (statusCell) {
        const range = document.createRange();
        range.selectNodeContents(statusCell);
        statusTop = Math.round(range.getBoundingClientRect().top * 10) / 10;
      }
      const buttons = Array.from(row.querySelectorAll("button")).map((button, index) => {
        const rect = button.getBoundingClientRect();
        return {
          index,
          name: (button.textContent ?? "").trim(),
          x: Math.round(rect.x * 10) / 10,
          width: Math.round(rect.width * 10) / 10,
        };
      });
      return { row: rowIndex, height: Math.round(box.height * 10) / 10, statusTop, buttons };
    });
  });
}

test("the other rows keep their columns, the edited row its height and the text its place", async ({ page }) => {
  await openAdminUsers(page);
  const edited = page.locator("main table tbody tr").nth(0);

  const before = await tableLayout(page);
  for (const row of before) {
    expect(row.buttons, `row ${row.row} does not show ${ACTION_COUNT} action buttons`).toHaveLength(ACTION_COUNT);
  }

  await edited.getByRole("button", { name: "Edit", exact: true }).click();
  await edited.getByRole("button", { name: "Save", exact: true }).waitFor();
  const during = await tableLayout(page);

  expect(during[0].height, `row 0 is ${during[0].height} px high in edit mode, ${before[0].height} px before`).toBeCloseTo(
    before[0].height,
    0,
  );
  expect(
    during[0].statusTop,
    `the status text of the edited row starts at y=${during[0].statusTop}, y=${before[0].statusTop} before`,
  ).toBeCloseTo(before[0].statusTop, 0);

  for (const index of [1, 2, 3]) {
    const rowBefore = before[index];
    const rowDuring = during[index];
    expect(rowDuring.buttons).toHaveLength(ACTION_COUNT);
    rowDuring.buttons.forEach((button, column) => {
      const original = rowBefore.buttons[column];
      expect(
        button.x,
        `button ${column + 1} of row ${index} moved from x=${original.x} (${original.name}) to x=${button.x} (${button.name})`,
      ).toBeCloseTo(original.x, 0);
      expect(button.width, `button ${column + 1} of row ${index} changed width`).toBeCloseTo(original.width, 0);
    });
  }

  // Save and Cancel stand where the first two action buttons stood.
  const save = await edited.getByRole("button", { name: "Save", exact: true }).boundingBox();
  const firstEdit = await page.locator("main table tbody tr").nth(1).getByRole("button").nth(0).boundingBox();
  expect(save, "the Save button has no layout box").not.toBeNull();
  expect(firstEdit, "row 1 has no first action button").not.toBeNull();
  expect(save!.x, `Save starts at x=${save!.x.toFixed(1)}, the Edit column at x=${firstEdit!.x.toFixed(1)}`).toBeCloseTo(
    firstEdit!.x,
    0,
  );
});

test("at 390 px the table box shows all its rows and does not scroll inside itself", async ({ page }) => {
  await openAdminUsers(page, PHONE);

  const box = await page.locator("main table").first().evaluate((table) => {
    const container = table.parentElement as HTMLElement;
    const lastRow = table.querySelector("tbody tr:last-child") as HTMLElement;
    const containerBox = container.getBoundingClientRect();
    const lastRowBox = lastRow.getBoundingClientRect();
    return {
      clientHeight: container.clientHeight,
      scrollHeight: container.scrollHeight,
      lastRowBottom: Math.round(lastRowBox.bottom * 10) / 10,
      containerBottom: Math.round(containerBox.bottom * 10) / 10,
    };
  });

  expect(
    box.scrollHeight - box.clientHeight,
    `the table box is ${box.scrollHeight} px of content in ${box.clientHeight} px (it scrolls inside itself)`,
  ).toBeLessThanOrEqual(1);
  expect(
    box.lastRowBottom,
    `the last row ends at y=${box.lastRowBottom}, the box at y=${box.containerBottom}`,
  ).toBeLessThanOrEqual(box.containerBottom + 1);
});
