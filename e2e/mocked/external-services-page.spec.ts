import { test, expect, type Page } from "@playwright/test";

/**
 * The External services page: full width with a usable search box, a service edited in its own
 * row, and no sideways page scroll on a phone. The API is mocked so the measurements are about
 * layout only; jsdom has no layout, so these boxes can only be measured in a real browser.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SEARCH_PLACEHOLDER = "Search name, kind or provider";

type Row = {
  id: string;
  name: string;
  kind: string;
  endpoint: string | null;
  provider: string | null;
  protocol: string | null;
  port: number | null;
  environment: string;
  notes: string | null;
  ownerUserId: string;
  dependentApplicationCount: number;
};

function fixtureRows(): Row[] {
  return [
    {
      id: "svc-stripe",
      name: "Stripe payments",
      kind: "SaaS",
      endpoint: "https://api.stripe.com",
      provider: "Stripe, Inc.",
      protocol: "HTTPS",
      port: 443,
      environment: "Production",
      notes: "Renewal handled by finance",
      ownerUserId: "mock-owner",
      dependentApplicationCount: 2,
    },
    {
      id: "svc-relay",
      name: "Legacy mail relay",
      kind: "SMTP",
      endpoint: "smtp.internal.example.test",
      provider: null,
      protocol: "SMTP",
      port: 587,
      environment: "UAT",
      notes: null,
      ownerUserId: "mock-owner",
      dependentApplicationCount: 0,
    },
    {
      id: "svc-warehouse",
      name: "Analytics warehouse",
      kind: "Database",
      endpoint: "warehouse.internal.example.test",
      provider: "Warehouse Co.",
      protocol: "TCP",
      port: 5432,
      environment: "Development",
      notes: null,
      ownerUserId: "mock-owner",
      dependentApplicationCount: 1,
    },
  ];
}

type Update = { url: string; body: Record<string, unknown> };

async function mockApi(page: Page, rows: Row[], updates: Update[]) {
  await page.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({
      json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] },
    }),
  );
  await page.route(/\/api\/v1\/labels(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/(?:servers|applications|datacenters)(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) => route.fulfill({ json: rows }));
  await page.route(/\/api\/v1\/external-services\/[^/?]+$/, async (route) => {
    if (route.request().method() !== "PUT") return route.fulfill({ status: 404, json: {} });
    const body = route.request().postDataJSON() as Record<string, unknown>;
    updates.push({ url: route.request().url(), body });
    const id = route.request().url().split("/").pop();
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) return route.fulfill({ status: 404, json: {} });
    for (const [key, value] of Object.entries(body)) {
      if (value !== null && value !== undefined) (row as Record<string, unknown>)[key] = value;
    }
    return route.fulfill({ status: 204 });
  });
}

/** Signs in at desktop width, then opens the page from the sidebar and waits for its rows. */
async function openExternalServices(page: Page, viewport = DESKTOP) {
  const rows = fixtureRows();
  const updates: Update[] = [];
  await page.setViewportSize(DESKTOP);
  await mockApi(page, rows, updates);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  const link = page.getByRole("link", { name: "External services" });
  await expect(link).toBeVisible({ timeout: 20000 });
  await link.click();
  await expect(page).toHaveURL(/\/external-services$/);
  await expect(page.locator("main").getByText("Stripe payments").first()).toBeVisible({ timeout: 15000 });
  if (viewport.width < DESKTOP.width) {
    await page.setViewportSize(viewport);
    await expect
      .poll(() => page.locator("#app-sidebar").evaluate((element) => element.getBoundingClientRect().right), {
        timeout: 5000,
      })
      .toBeLessThanOrEqual(0);
  }
  return { rows, updates };
}

test("the page header names the External services page", async ({ page }) => {
  await openExternalServices(page);
  // The page renders a <header> of its own, so take the application bar, which is the first one.
  await expect(page.locator("header").first()).toContainText(/external services/i);
});

test("the bar and the table fill the content area at 1440 px", async ({ page }) => {
  await openExternalServices(page);

  const layout = await page.evaluate(() => {
    const main = document.querySelector("main");
    const heading = main?.querySelector("h1") as HTMLElement | null;
    const search = main?.querySelector('input[aria-label="Search external services"]') as HTMLElement | null;
    const button = Array.from(main?.querySelectorAll("button") ?? []).find(
      (candidate) => (candidate.textContent ?? "").trim() === "Record service",
    ) as HTMLElement | null;
    const table = main?.querySelector("table");
    if (!main || !heading || !search || !button || !table) return null;

    // The bar is the row that holds both the search box and the Record service button.
    let bar: HTMLElement | null = search.parentElement;
    while (bar && !bar.contains(button)) bar = bar.parentElement;
    // The content area is the box that holds both the bar and the table, minus its own padding.
    const pageBox: HTMLElement | null = heading.parentElement;
    if (!bar || !pageBox) return null;
    const style = getComputedStyle(pageBox);
    const contentWidth = pageBox.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);

    // When the table has its own sideways scroll box, that box is what has to be full width.
    let tableBox: HTMLElement = table;
    for (let element = table.parentElement; element && element !== pageBox; element = element.parentElement) {
      const overflowX = getComputedStyle(element).overflowX;
      if (overflowX === "auto" || overflowX === "scroll") {
        tableBox = element;
        break;
      }
    }

    return {
      contentWidth,
      barWidth: bar.getBoundingClientRect().width,
      tableWidth: tableBox.getBoundingClientRect().width,
    };
  });

  expect(layout, "the page renders no bar and table to measure").not.toBeNull();
  const { contentWidth, barWidth, tableWidth } = layout!;
  expect(
    Math.abs(barWidth - contentWidth),
    `the bar is ${barWidth.toFixed(1)} px wide, the content area ${contentWidth.toFixed(1)} px`,
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(tableWidth - contentWidth),
    `the table is ${tableWidth.toFixed(1)} px wide, the content area ${contentWidth.toFixed(1)} px`,
  ).toBeLessThanOrEqual(1);
});

for (const viewport of [DESKTOP, PHONE]) {
  test(`the search box is at least 240 px wide with its placeholder visible at ${viewport.width} px`, async ({
    page,
  }) => {
    await openExternalServices(page, viewport);

    const search = page.locator(`main input[placeholder="${SEARCH_PLACEHOLDER}"]`);
    await expect(search, "the search box carries no placeholder").toHaveCount(1);
    const box = await search.boundingBox();
    expect(box, "the search box has no layout box").not.toBeNull();
    expect(box!.width, `the search box is ${box!.width.toFixed(1)} px wide`).toBeGreaterThanOrEqual(240);
    expect(box!.height, `the search box is ${box!.height.toFixed(1)} px tall`).toBeGreaterThanOrEqual(24);
  });
}

test("a service is edited in its own row and its stored notes are sent back unchanged", async ({ page }) => {
  const { updates } = await openExternalServices(page);

  const row = page.locator("tbody tr").nth(0);
  await expect(row).toContainText("Stripe payments");
  await row.getByRole("button", { name: /^edit/i }).click();

  // The first field of the row is its name; the row itself has to carry the fields in place.
  const nameField = row.locator("input").first();
  await expect(nameField, "the row does not turn into fields in place").toHaveValue("Stripe payments");
  await expect(nameField).toBeVisible();
  await expect(page.locator("main form"), "editing a row opened the create dialog").toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await nameField.fill("Stripe payments EU");
  await row.getByRole("button", { name: /^save/i }).click();

  await expect.poll(() => updates.length, { message: "the row edit sent no update request" }).toBe(1);
  expect(updates[0].url).toMatch(/\/api\/v1\/external-services\/svc-stripe$/);
  expect(updates[0].body).toEqual(
    expect.objectContaining({
      name: "Stripe payments EU",
      kind: "SaaS",
      environment: "Production",
      endpoint: "https://api.stripe.com",
      provider: "Stripe, Inc.",
      protocol: "HTTPS",
      port: 443,
      notes: "Renewal handled by finance",
    }),
  );

  const savedRow = page.getByRole("row", { name: /Stripe payments EU/ });
  await expect(savedRow).toBeVisible({ timeout: 10000 });
  await expect(savedRow.getByRole("button", { name: /^edit/i })).toBeVisible();
});

test("at 390 px the table scrolls inside its own box and the page does not scroll sideways", async ({ page }) => {
  await openExternalServices(page, PHONE);

  const narrow = await page.evaluate(() => {
    const main = document.querySelector("main");
    const search = main?.querySelector('input[aria-label="Search external services"]');
    const table = main?.querySelector("table");
    if (!main || !search || !table) return null;

    type Ancestor = {
      tag: string;
      className: string;
      overflowX: string;
      client: number;
      scroll: number;
      containsSearch: boolean;
      isScrollBox: boolean;
    };
    const ancestors: Ancestor[] = [];
    let scrollBox: Ancestor | null = null;
    for (let element = table.parentElement; element && element !== document.documentElement; element = element.parentElement) {
      const style = getComputedStyle(element);
      const entry: Ancestor = {
        tag: element.tagName,
        className: typeof element.className === "string" ? element.className : "",
        overflowX: style.overflowX,
        client: element.clientWidth,
        scroll: element.scrollWidth,
        containsSearch: element.contains(search),
        isScrollBox: false,
      };
      if (!scrollBox && (style.overflowX === "auto" || style.overflowX === "scroll")) {
        entry.isScrollBox = true;
        scrollBox = entry;
      }
      ancestors.push(entry);
    }

    return {
      ancestors,
      scrollBox,
      documentScroll: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
    };
  });

  expect(narrow, "the page renders no search box and table to measure").not.toBeNull();
  const { ancestors, scrollBox, documentScroll, viewportWidth } = narrow!;
  expect(scrollBox, "no box of its own scrolls the table sideways").not.toBeNull();
  expect(scrollBox!.containsSearch, "the table scrolls the whole page sideways, bar included").toBe(false);
  expect(
    scrollBox!.scroll,
    `the table's own box is ${scrollBox!.client} px wide and its content ${scrollBox!.scroll} px: it does not scroll`,
  ).toBeGreaterThan(scrollBox!.client);

  const spilled = ancestors
    .filter((entry) => !entry.isScrollBox && entry.scroll > entry.client + 1)
    .map((entry) => `${entry.tag}.${entry.className.split(" ").slice(0, 3).join(".")} scroll=${entry.scroll} client=${entry.client}`);
  expect(spilled, "ancestors of the table that scroll sideways").toEqual([]);
  expect(documentScroll, "the document scrolls sideways").toBeLessThanOrEqual(viewportWidth);
});
