import { test, expect, type Page } from "@playwright/test";

/**
 * The External services tab of the Inventory page: the tab opens the page inside the inventory
 * card with the search box in the card's filter bar, the Record service button in the top row,
 * a service edited in its own row, and no sideways page scroll on a phone. The API is mocked so
 * the measurements are about layout only; jsdom has no layout, so these boxes can only be
 * measured in a real browser.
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

/** Signs in at desktop width, then opens the third Inventory tab and waits for its rows. */
async function openExternalServices(page: Page, viewport = DESKTOP) {
  const rows = fixtureRows();
  const updates: Update[] = [];
  await page.setViewportSize(DESKTOP);
  await mockApi(page, rows, updates);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  const tab = page.locator("main").getByRole("link", { name: "External services", exact: true });
  await expect(tab).toBeVisible({ timeout: 20000 });
  await tab.click();
  await expect(page).toHaveURL(/\/inventory\/external-services$/);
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

test("the page header names the External services tab", async ({ page }) => {
  await openExternalServices(page);
  const header = page.locator("header").first();
  await expect(header).toContainText(/inventory/i);
  await expect(header).toContainText(/external services/i);
  await expect(page.getByRole("heading", { name: "External services", exact: true })).toBeVisible();
});

test("at 1440 px the search box sits in the card's filter bar, the Record service button in the top row and the table fills the card", async ({
  page,
}) => {
  await openExternalServices(page);

  const layout = await page.evaluate(() => {
    const main = document.querySelector("main");
    const tab = Array.from(main?.querySelectorAll("a") ?? []).find(
      (candidate) => (candidate.textContent ?? "").trim() === "Servers",
    ) as HTMLElement | undefined;
    const button = Array.from(main?.querySelectorAll("button") ?? []).find(
      (candidate) => (candidate.textContent ?? "").trim() === "Record service",
    ) as HTMLElement | undefined;
    const search = main?.querySelector('input[aria-label="Search external services"]') as HTMLElement | null;
    const table = main?.querySelector("table") as HTMLElement | null;
    if (!main || !tab || !button || !search || !table) return null;

    const box = (element: HTMLElement) => {
      const r = element.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    };
    const common = (a: HTMLElement, b: HTMLElement): HTMLElement => {
      for (let element: HTMLElement | null = a; element; element = element.parentElement) {
        if (element.contains(b)) return element;
      }
      throw new Error("no common ancestor");
    };
    const card = common(search, table);
    const topRow = common(tab, button);
    // The visible search box is the nearest bordered element around the input.
    let searchBox: HTMLElement = search;
    for (let element: HTMLElement | null = search; element && element !== main; element = element.parentElement) {
      if (parseFloat(getComputedStyle(element).borderTopWidth) > 0) {
        searchBox = element;
        break;
      }
    }
    const scroller = main.lastElementChild as HTMLElement;
    const root = scroller?.firstElementChild as HTMLElement;
    const rootStyle = getComputedStyle(root);
    const rootRect = root.getBoundingClientRect();
    let tableScroll: HTMLElement | null = null;
    for (let element: HTMLElement | null = table.parentElement; element && element !== main; element = element.parentElement) {
      const style = getComputedStyle(element);
      if (["auto", "scroll"].includes(style.overflowX) || ["auto", "scroll"].includes(style.overflowY)) {
        tableScroll = element;
        break;
      }
    }

    return {
      contentLeft: rootRect.left + parseFloat(rootStyle.paddingLeft),
      contentRight: rootRect.right - parseFloat(rootStyle.paddingRight),
      contentTop: rootRect.top + parseFloat(rootStyle.paddingTop),
      topRow: box(topRow),
      card: box(card),
      search: box(searchBox),
      button: box(button),
      table: box(table),
      tableScroll: tableScroll ? box(tableScroll) : null,
      tableScrollWidth: tableScroll?.clientWidth ?? 0,
      inside: {
        topRowHasSearch: topRow.contains(search),
        cardHasSearch: card.contains(search),
        cardHasTable: card.contains(table),
        cardHasButton: card.contains(button),
        topRowHasButton: topRow.contains(button),
        topRowHasTab: topRow.contains(tab),
      },
    };
  });

  expect(layout, "the page renders no tab, Record service button, search box and table").not.toBeNull();
  const {
    contentLeft,
    contentRight,
    contentTop,
    topRow,
    card,
    search,
    button,
    table,
    tableScroll,
    tableScrollWidth,
    inside,
  } = layout!;

  expect(inside.topRowHasButton, "Record service is not in the top row").toBe(true);
  expect(inside.topRowHasTab, "the tabs are not in the top row with Record service").toBe(true);
  expect(inside.topRowHasSearch, "the search box is still in the top row").toBe(false);
  expect(inside.cardHasSearch, "the search box is not inside the card").toBe(true);
  expect(inside.cardHasTable, "the table is not inside the card").toBe(true);
  expect(inside.cardHasButton, "Record service is still inside the card instead of the top row").toBe(false);

  expect(
    Math.abs(topRow.y - contentTop),
    `the top row starts at y=${topRow.y.toFixed(1)}, the content area at y=${contentTop.toFixed(1)}`,
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(button.right - contentRight),
    `the Record service button ends at x=${button.right.toFixed(1)}, the content area at x=${contentRight.toFixed(1)}`,
  ).toBeLessThanOrEqual(1);

  expect(
    Math.abs(card.x - contentLeft),
    `the card starts at x=${card.x.toFixed(1)}, the content area at x=${contentLeft.toFixed(1)}`,
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(card.right - contentRight),
    `the card ends at x=${card.right.toFixed(1)}, the content area at x=${contentRight.toFixed(1)}`,
  ).toBeLessThanOrEqual(1);

  expect(search.y, "the search box is not below the top row").toBeGreaterThanOrEqual(topRow.bottom - 1);
  expect(search.x, "the search box starts left of the card").toBeGreaterThanOrEqual(card.x - 1);
  expect(search.x - card.x, "the search box is not at the left edge of the filter bar").toBeLessThanOrEqual(24);
  expect(search.bottom, "the search box is not above the table").toBeLessThanOrEqual(table.y + 1);

  expect(tableScroll, "the table has no scroll box of its own").not.toBeNull();
  expect(
    Math.abs(tableScrollWidth - card.width),
    `the table's box is ${tableScrollWidth.toFixed(1)} px wide, the card ${card.width.toFixed(1)} px`,
  ).toBeLessThanOrEqual(2);
  expect(
    Math.abs(tableScroll!.bottom - card.bottom),
    `the table's box ends at y=${tableScroll!.bottom.toFixed(1)}, the card at y=${card.bottom.toFixed(1)}`,
  ).toBeLessThanOrEqual(2);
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
  await row.getByRole("button", { name: "Edit Stripe payments" }).click();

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
  await expect(savedRow.getByRole("button", { name: "Edit Stripe payments EU" })).toBeVisible();
  await expect(savedRow.getByRole("button", { name: "Delete Stripe payments EU" })).toBeVisible();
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
