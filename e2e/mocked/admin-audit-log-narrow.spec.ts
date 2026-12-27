import { test, expect, type Page } from "@playwright/test";

/**
 * The Audit log table on a phone (390x844): the Details column has room for its sentence. With
 * the four fixed columns taking 39rem, a table narrower than 55rem leaves Details under 16rem
 * and the sentence breaks over many lines. The table keeps scrolling inside its own box, the
 * page itself never scrolls sideways, and the Details cell of a rename-and-email entry is at
 * least 16rem wide.
 *
 * jsdom has no layout, so only a real browser with the API mocked can measure the cell.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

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

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "e-1",
    at: "2026-12-20T20:15:30Z",
    actorUserId: "mock-systemAdmin",
    actorUsername: "ada",
    action: "user_updated",
    targetUserId: "u-alice",
    targetUsername: "alice",
    details: { usernameFrom: "alice", usernameTo: "alice2", emailChanged: "true" },
    ...overrides,
  };
}

/** A rename-and-email entry among others, so the measured row is one the table draws with the rest. */
function entries(): Entry[] {
  return [
    entry({ id: "e-1" }),
    entry({
      id: "e-2",
      at: "2026-12-20T19:10:00Z",
      action: "user_created",
      targetUserId: "u-bob",
      targetUsername: "bob",
      details: { role: "admin" },
    }),
    entry({
      id: "e-3",
      at: "2026-12-20T18:05:00Z",
      action: "grant_created",
      targetUserId: "u-dora",
      targetUsername: "dora",
      details: { label: "env:prod", grantee: "bob", permission: "viewer" },
    }),
  ];
}

async function mockApi(page: Page, rows: Entry[]) {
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
    return route.fulfill({ json: rows.slice(first, first + max) });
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

async function signInAsAdmin(page: Page) {
  await page.goto("/login");
  await page.locator("#login-username").fill("ada");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page).toHaveURL(/\/admin\/users$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "User management" })).toBeVisible({ timeout: 15_000 });
}

test("at 390x844 the Details cell of a rename-and-email entry is at least 16rem wide and the page never scrolls sideways", async ({
  page,
}) => {
  const rows = entries();
  await page.setViewportSize(DESKTOP);
  await mockApi(page, rows);
  await signInAsAdmin(page);

  await page.setViewportSize(PHONE);
  await expect
    .poll(() => page.locator("#app-sidebar").evaluate((element) => element.getBoundingClientRect().right), {
      timeout: 5000,
    })
    .toBeLessThanOrEqual(0);

  await page.locator("header").getByRole("button", { name: "Open navigation" }).click();
  const auditLink = page.locator("#app-sidebar").getByRole("link", { name: "Audit log", exact: true });
  await expect(auditLink, "the drawer has no Audit log entry").toBeVisible();
  await auditLink.click();

  await expect(page).toHaveURL(/\/admin\/audit-log$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("main table tbody tr")).toHaveCount(rows.length, { timeout: 15_000 });

  const sentence = "Renamed from alice to alice2 and email changed";
  const row = page.locator("main table tbody tr").filter({ hasText: sentence });
  await expect(row, "the audit table has no rename-and-email row").toHaveCount(1);
  const detailsCell = row.locator("td").nth(4);
  await expect(detailsCell).toHaveText(sentence);

  const rootFontSize = await page.evaluate(() =>
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  const sixteenRem = 16 * rootFontSize;

  const cellBox = await detailsCell.boundingBox();
  expect(cellBox, "the Details cell has no layout box").not.toBeNull();
  expect(
    cellBox!.width,
    `the Details cell is ${cellBox!.width.toFixed(1)} px wide, less than 16rem (${sixteenRem.toFixed(1)} px)`,
  ).toBeGreaterThanOrEqual(sixteenRem - 0.5);

  const scrolls = await page.locator("main table").evaluate((table) => {
    let element: Element | null = table.parentElement;
    while (element) {
      const overflowX = getComputedStyle(element).overflowX;
      if (overflowX === "auto" || overflowX === "scroll") {
        return {
          found: true,
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          tableWidth: table.getBoundingClientRect().width,
        };
      }
      element = element.parentElement;
    }
    return { found: false, clientWidth: 0, scrollWidth: 0, tableWidth: table.getBoundingClientRect().width };
  });
  expect(scrolls.found, "the audit table has no box of its own that scrolls sideways").toBe(true);
  expect(
    scrolls.scrollWidth,
    `the table box is ${scrolls.clientWidth} px wide and scrolls to ${scrolls.scrollWidth} px; it should scroll inside its own box`,
  ).toBeGreaterThan(scrolls.clientWidth);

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
