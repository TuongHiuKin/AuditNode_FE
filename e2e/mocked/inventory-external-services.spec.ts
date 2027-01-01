import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * External services as the third tab of the Inventory page, in a real browser with the API
 * mocked: the tab and its address, the old address redirect (also after a reload), the
 * breadcrumb, the buttons each tab shows, the search box in the card's filter bar with record /
 * search / edit / delete on the tab, the Shared with me note, the phone layout and an axe scan
 * at 1440x900 and 390x844.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const EPSILON = 0.5;
const BLOCKING = new Set(["serious", "critical"]);
const SEARCH_PLACEHOLDER = "Search name, kind or provider";
const SEARCH_LABEL = "Search external services";
const SHARED_NOTE = "External services are not shared. Switch to My catalog to manage yours.";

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

type Api = {
  rows: Row[];
  listRequests: string[];
  updates: { url: string; body: Record<string, unknown> }[];
  creates: Record<string, unknown>[];
  deletes: string[];
};

async function mockApi(page: Page, api: Api) {
  await page.route(/\/api\/v1\/auth\/(?:login|refresh)$/, (route) =>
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
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, async (route) => {
    const request = route.request();
    api.listRequests.push(request.url());
    if (request.method() === "POST") {
      const body = request.postDataJSON() as Record<string, unknown>;
      api.creates.push(body);
      const created: Row = {
        id: `svc-recorded-${api.rows.length}`,
        name: String(body.name ?? ""),
        kind: String(body.kind ?? ""),
        endpoint: (body.endpoint as string | null) ?? null,
        provider: (body.provider as string | null) ?? null,
        protocol: (body.protocol as string | null) ?? null,
        port: (body.port as number | null) ?? null,
        environment: String(body.environment ?? ""),
        notes: null,
        ownerUserId: "mock-owner",
        dependentApplicationCount: 0,
      };
      api.rows.push(created);
      return route.fulfill({ status: 201, json: created });
    }
    const search = new URL(request.url()).searchParams.get("search")?.trim().toLowerCase() ?? "";
    const rows = search
      ? api.rows.filter((row) =>
          [row.name, row.kind, row.provider ?? ""].some((text) => text.toLowerCase().includes(search)),
        )
      : api.rows;
    return route.fulfill({ json: rows });
  });
  await page.route(/\/api\/v1\/external-services\/[^/?]+$/, async (route) => {
    const request = route.request();
    const id = request.url().split("/").pop() ?? "";
    if (request.method() === "PUT") {
      const body = request.postDataJSON() as Record<string, unknown>;
      api.updates.push({ url: request.url(), body });
      const row = api.rows.find((candidate) => candidate.id === id);
      if (!row) return route.fulfill({ status: 404, json: {} });
      for (const [key, value] of Object.entries(body)) {
        if (value !== null && value !== undefined) (row as Record<string, unknown>)[key] = value;
      }
      return route.fulfill({ status: 204 });
    }
    if (request.method() === "DELETE") {
      api.deletes.push(id);
      api.rows = api.rows.filter((candidate) => candidate.id !== id);
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ status: 404, json: {} });
  });
}

function newApi(): Api {
  return { rows: fixtureRows(), listRequests: [], updates: [], creates: [], deletes: [] };
}

const mainTab = (page: Page, name: string) =>
  page.locator("main").getByRole("link", { name, exact: true });
const mainButton = (page: Page, name: string) =>
  page.locator("main").getByRole("button", { name, exact: true });
const searchBox = (page: Page) => page.locator(`main input[aria-label="${SEARCH_LABEL}"]`);

/** Signs in at desktop width and lands on /inventory/servers. */
async function signIn(page: Page, api: Api) {
  await page.setViewportSize(DESKTOP);
  await mockApi(page, api);
  await page.goto("/login");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(mainTab(page, "Servers")).toBeVisible({ timeout: 20000 });
  await expect(page).toHaveURL(/\/inventory\/servers$/);
}

/** Signs in, clicks the third tab and waits for its rows. */
async function openExternalTab(page: Page, api: Api) {
  await signIn(page, api);
  await mainTab(page, "External services").click();
  await expect(page).toHaveURL(/\/inventory\/external-services$/);
  await expect(page.getByRole("row", { name: /Stripe payments/ })).toBeVisible({ timeout: 15000 });
}

test("the third tab opens /inventory/external-services with the breadcrumb, the three tabs and no sidebar entry", async ({
  page,
}) => {
  const api = newApi();
  await signIn(page, api);

  // The sidebar has no External services entry; the tab is the way in.
  await expect(
    page.locator("#app-sidebar").getByRole("link", { name: "External services", exact: true }),
  ).toHaveCount(0);

  await mainTab(page, "External services").click();
  await expect(page).toHaveURL(/\/inventory\/external-services$/);
  await expect(page.getByRole("row", { name: /Stripe payments/ })).toBeVisible({ timeout: 15000 });

  const header = page.locator("header").first();
  await expect(header).toContainText(/inventory/i);
  await expect(header).toContainText(/external services/i);
  await expect(page.getByRole("heading", { name: "External services", exact: true })).toBeVisible();

  for (const name of ["Servers", "Applications", "External services"]) {
    await expect(mainTab(page, name), `the ${name} tab is missing`).toBeVisible();
  }
  // Inventory stays highlighted on the third tab.
  await expect(page.locator('#app-sidebar a[href="/inventory"]')).toHaveClass(/bg-primary\/10/);
});

test("the old /external-services address redirects to the new one and a reload keeps it", async ({ page }) => {
  const api = newApi();
  await signIn(page, api);

  await page.goto("/external-services");
  await expect(page).toHaveURL(/\/inventory\/external-services$/);
  await expect(page.getByRole("row", { name: /Stripe payments/ })).toBeVisible({ timeout: 15000 });

  await page.reload();
  await expect(page).toHaveURL(/\/inventory\/external-services$/);
  await expect(page.getByRole("row", { name: /Stripe payments/ })).toBeVisible({ timeout: 15000 });
});

test("each of the three tabs shows exactly its own top row buttons", async ({ page }) => {
  const api = newApi();
  await signIn(page, api);

  // Servers: Import, Export and Register Entity.
  for (const name of ["Import", "Export", "Register Entity"]) {
    await expect(mainButton(page, name), `Servers is missing ${name}`).toBeVisible();
  }
  await expect(mainButton(page, "Move to server")).toHaveCount(0);
  await expect(mainButton(page, "Record service")).toHaveCount(0);

  // Applications: adds Move to server.
  await mainTab(page, "Applications").click();
  await expect(page).toHaveURL(/\/inventory\/applications$/);
  await expect(mainButton(page, "Move to server")).toBeVisible();
  await expect(mainButton(page, "Record service")).toHaveCount(0);

  // External services: Record service in place of Register Entity, and nothing else.
  await mainTab(page, "External services").click();
  await expect(page).toHaveURL(/\/inventory\/external-services$/);
  await expect(mainButton(page, "Record service")).toBeVisible();
  for (const name of ["Import", "Export", "Move to server", "Register Entity"]) {
    await expect(mainButton(page, name), `${name} should not be shown on the External services tab`).toHaveCount(0);
  }
});

test("the search box in the filter bar records, searches, edits and deletes a service on the tab", async ({
  page,
}) => {
  const api = newApi();
  await openExternalTab(page, api);

  // Record: the Record service button of the top row opens the unchanged dialog.
  await mainButton(page, "Record service").click();
  const dialog = page.getByRole("dialog", { name: "Record external service" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/^Name\b/).fill("Payments gateway");
  await dialog.getByRole("button", { name: "Record service", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Payments gateway/ })).toBeVisible({ timeout: 10000 });
  expect(api.creates).toEqual([expect.objectContaining({ name: "Payments gateway", environment: "Production" })]);

  // Search from the card's filter bar reaches the list route and hides the other rows.
  const search = searchBox(page);
  await expect(search).toHaveAttribute("placeholder", SEARCH_PLACEHOLDER);
  await search.fill("Legacy");
  await expect(page.getByRole("row", { name: /Legacy mail relay/ })).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole("row", { name: /Stripe payments/ })).toHaveCount(0);
  expect(api.listRequests.some((url) => url.includes("search=Legacy")), "no list request carried the search").toBe(true);

  await search.fill("");
  await expect(page.getByRole("row", { name: /Stripe payments/ })).toBeVisible({ timeout: 10000 });
  await expect(page.locator("main table tbody tr")).toHaveCount(4, { timeout: 10000 });

  // Edit in the row with the icon Edit button named after the service.
  const stripeRow = page.getByRole("row", { name: /Stripe payments/ });
  await stripeRow.getByRole("button", { name: "Edit Stripe payments" }).click();
  const nameField = stripeRow.locator("input").first();
  await expect(nameField).toHaveValue("Stripe payments");
  await nameField.fill("Stripe payments EU");
  await stripeRow.getByRole("button", { name: /^save/i }).click();

  await expect.poll(() => api.updates.length, { message: "the row edit sent no update request" }).toBe(1);
  expect(api.updates[0].url).toMatch(/\/api\/v1\/external-services\/svc-stripe$/);
  expect(api.updates[0].body).toEqual(
    expect.objectContaining({ name: "Stripe payments EU", notes: "Renewal handled by finance" }),
  );
  await expect(page.getByRole("row", { name: /Stripe payments EU/ })).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole("button", { name: "Edit Stripe payments EU" })).toBeVisible();

  // Delete with its question.
  page.on("dialog", (question) => question.accept());
  await page.getByRole("button", { name: "Delete Stripe payments EU" }).click();
  await expect.poll(() => api.deletes.length, { message: "the delete sent no request" }).toBe(1);
  expect(api.deletes).toEqual(["svc-stripe"]);
  await expect(page.getByRole("row", { name: /Stripe payments EU/ })).toHaveCount(0, { timeout: 10000 });
});

test("in Shared with me the tab shows only the note, disables Record service and sends no list request", async ({
  page,
}) => {
  const api = newApi();
  await openExternalTab(page, api);
  const requestsBefore = api.listRequests.length;
  expect(requestsBefore, "the mine view never loaded the list").toBeGreaterThan(0);

  await page.locator("header").first().getByRole("button", { name: "Shared with me" }).click();

  await expect(page.locator("main").getByText(SHARED_NOTE)).toBeVisible({ timeout: 10000 });
  await expect(page.locator("main table tbody tr")).toHaveCount(0);
  await expect(page.locator("main").getByText(/No external services recorded yet/)).toHaveCount(0);
  await expect(mainButton(page, "Record service")).toBeDisabled();
  await expect(mainButton(page, "Record service")).toHaveAttribute("title", "You do not have permission to do this.");

  await page.waitForTimeout(400);
  expect(api.listRequests.length, "the shared view requested the external services list").toBe(requestsBefore);

  // Back to My catalog brings the rows back.
  await page.locator("header").first().getByRole("button", { name: "My catalog" }).click();
  await expect(page.getByRole("row", { name: /Stripe payments/ })).toBeVisible({ timeout: 10000 });
});

test("at 390x844 the three tabs stay inside the screen, keep apart and the page never scrolls sideways", async ({
  page,
}) => {
  const api = newApi();
  await signIn(page, api);

  await page.setViewportSize(PHONE);
  await expect
    .poll(() => page.locator("#app-sidebar").evaluate((element) => element.getBoundingClientRect().right), {
      timeout: 5000,
    })
    .toBeLessThanOrEqual(0);

  await mainTab(page, "External services").click();
  await expect(page).toHaveURL(/\/inventory\/external-services$/);
  await expect(page.getByRole("row", { name: /Stripe payments/ })).toBeVisible({ timeout: 15000 });

  const tabs = [
    mainTab(page, "Servers"),
    mainTab(page, "Applications"),
    mainTab(page, "External services"),
  ];
  for (const tab of tabs) {
    await tab.scrollIntoViewIfNeeded();
    await expect(tab).toBeInViewport();
  }

  const layout = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    const links = Array.from(main.querySelectorAll("a")).filter((link) =>
      ["Servers", "Applications", "External services"].includes((link.textContent ?? "").trim()),
    ) as HTMLElement[];
    const box = (element: HTMLElement) => {
      const r = element.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    };
    let bar: HTMLElement = links[0];
    for (let element: HTMLElement | null = links[0]; element && element !== main; element = element.parentElement) {
      if (links.every((link) => element!.contains(link))) {
        bar = element;
        break;
      }
    }
    const input = main.querySelector('input[aria-label="Search external services"]') as HTMLElement | null;
    const button = Array.from(main.querySelectorAll("button")).find(
      (candidate) => (candidate.textContent ?? "").trim() === "Record service",
    ) as HTMLElement | undefined;
    return {
      tabs: links.map(box),
      tabBar: box(bar),
      search: input ? box(input) : null,
      button: button ? box(button) : null,
      documentScroll: document.documentElement.scrollWidth,
      bodyScroll: document.body.scrollWidth,
      viewport: window.innerWidth,
    };
  });

  expect(layout.tabs, "the three tabs are not on the page").toHaveLength(3);
  expect(layout.documentScroll, "the document scrolls sideways").toBeLessThanOrEqual(layout.viewport);
  expect(layout.bodyScroll, "the body scrolls sideways").toBeLessThanOrEqual(layout.viewport);
  expect(layout.tabBar.x, "the tab bar starts left of the viewport").toBeGreaterThanOrEqual(-EPSILON);
  expect(layout.tabBar.right, "the tab bar leaves the viewport on the right").toBeLessThanOrEqual(
    layout.viewport + EPSILON,
  );

  const overlaps: string[] = [];
  for (let i = 0; i < layout.tabs.length; i += 1) {
    for (let j = i + 1; j < layout.tabs.length; j += 1) {
      const a = layout.tabs[i];
      const b = layout.tabs[j];
      const width = Math.min(a.right, b.right) - Math.max(a.x, b.x);
      const height = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
      if (width > EPSILON && height > EPSILON) {
        overlaps.push(`tab ${i + 1} and tab ${j + 1} overlap by ${width.toFixed(1)}x${height.toFixed(1)} px`);
      }
    }
  }
  expect(overlaps, "tabs that cover each other at 390 px").toEqual([]);

  for (const [label, box] of [
    ["search box", layout.search],
    ["Record service button", layout.button],
  ] as const) {
    expect(box, `the ${label} is not on the page`).not.toBeNull();
    expect(box!.x, `the ${label} starts left of the viewport`).toBeGreaterThanOrEqual(-EPSILON);
    expect(box!.right, `the ${label} ends at x=${box!.right.toFixed(1)} in a 390 px viewport`).toBeLessThanOrEqual(
      layout.viewport + EPSILON,
    );
  }

  // The dialog still opens and closes on a phone.
  await mainButton(page, "Record service").click();
  const dialog = page.getByRole("dialog", { name: "Record external service" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

for (const viewport of [DESKTOP, PHONE]) {
  test(`the External services tab has no serious or critical axe violations at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    const api = newApi();
    await signIn(page, api);
    if (viewport.width < DESKTOP.width) {
      await page.setViewportSize(viewport);
      await expect
        .poll(() => page.locator("#app-sidebar").evaluate((element) => element.getBoundingClientRect().right), {
          timeout: 5000,
        })
        .toBeLessThanOrEqual(0);
    }
    await mainTab(page, "External services").click();
    await expect(page.getByRole("row", { name: /Stripe payments/ })).toBeVisible({ timeout: 15000 });

    const results = await new AxeBuilder({ page }).analyze();
    const blocking = results.violations.filter((violation) => BLOCKING.has(violation.impact ?? ""));
    const rest = results.violations.filter((violation) => !BLOCKING.has(violation.impact ?? ""));
    test.info().annotations.push({
      type: "a11y",
      description: `external services tab ${viewport.width}x${viewport.height}: ${rest.map((v) => `${v.id} (${v.impact}): ${v.nodes.length}`).join("; ") || "no non-blocking violations"}`,
    });
    expect(
      blocking.map((violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s)`),
      "new blocking rules on the External services tab",
    ).toEqual([]);
  });
}
