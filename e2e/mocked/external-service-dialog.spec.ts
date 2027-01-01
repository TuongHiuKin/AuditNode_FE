import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * The top row and the Record external service dialog of the External services tab, measured in a
 * real browser with the API mocked: the top row holds the tabs and the Record service button at
 * 36 px while the search box sits in the card's filter bar, the dialog fits 1440x900, 1440x700
 * and 390x844 with its fields scrolling in a low window while both buttons stay in view, the
 * focus goes to Name and back to the Record service button, a recorded service closes the
 * dialog with its confirmation and the refreshed list, a refused request keeps the dialog with
 * its alert and values, and an axe scan with the dialog open reports no serious or critical
 * violation.
 */

const DESKTOP = { width: 1440, height: 900 };
const LOW_WINDOW = { width: 1440, height: 700 };
const PHONE = { width: 390, height: 844 };
const BLOCKING = new Set(["serious", "critical"]);
const DIALOG_TITLE = "Record external service";
const FIELDS = ["Name", "Type", "Environment", "Provider", "Endpoint", "Protocol", "Port"];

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

async function mockApi(page: Page, rows: Row[], options: { refuseCreate?: number } = {}) {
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
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fulfill({ json: rows });
    if (options.refuseCreate) {
      return route.fulfill({ status: options.refuseCreate, json: { message: "Request refused" } });
    }
    const body = request.postDataJSON() as Record<string, unknown>;
    const created: Row = {
      id: `svc-recorded-${rows.length}`,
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
    rows.push(created);
    return route.fulfill({ status: 201, json: created });
  });
  await page.route(/\/api\/v1\/external-services\/[^/?]+$/, async (route) => {
    if (route.request().method() !== "PUT") return route.fulfill({ status: 404, json: {} });
    const body = route.request().postDataJSON() as Record<string, unknown>;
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
async function openExternalServices(page: Page, viewport = DESKTOP, options: { refuseCreate?: number } = {}) {
  const rows = fixtureRows();
  const updates: Update[] = [];
  await page.setViewportSize(DESKTOP);
  await mockApi(page, rows, options);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  const tab = page.locator("main").getByRole("link", { name: "External services", exact: true });
  await expect(tab).toBeVisible({ timeout: 20000 });
  await tab.click();
  await expect(page).toHaveURL(/\/inventory\/external-services$/);
  await expect(page.locator("main").getByText("Stripe payments").first()).toBeVisible({ timeout: 15000 });
  await expect(page.locator("main table tbody tr")).toHaveCount(rows.length, { timeout: 15000 });
  if (viewport.width < DESKTOP.width || viewport.height < DESKTOP.height) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(300);
    if (viewport.width < DESKTOP.width) {
      await expect
        .poll(() => page.locator("#app-sidebar").evaluate((element) => element.getBoundingClientRect().right), {
          timeout: 5000,
        })
        .toBeLessThanOrEqual(0);
    }
  }
  return { rows, updates };
}

const barSearch = (page: Page) => page.locator('main input[aria-label="Search external services"]');
const barButton = (page: Page) =>
  page.locator("main").getByRole("button", { name: "Record service", exact: true });

async function openDialog(page: Page) {
  await barButton(page).click();
  const dialog = page.getByRole("dialog", { name: DIALOG_TITLE });
  await expect(dialog).toBeVisible();
  return dialog;
}

type Box = { x: number; y: number; width: number; height: number; right: number; bottom: number };

type LayoutMeasure = {
  search: Box;
  button: Box;
  tab: Box;
  topRow: Box;
  card: Box;
  paddingTop: number;
  rootTop: number;
  contentLeft: number;
  contentRight: number;
  plusIcons: number;
  forms: number;
  searchInCard: boolean;
  buttonInTopRow: boolean;
  buttonInCard: boolean;
  searchInTopRow: boolean;
};

async function measureLayout(page: Page): Promise<LayoutMeasure> {
  return page.evaluate(() => {
    const main = document.querySelector("main")!;
    const tab = Array.from(main.querySelectorAll("a")).find(
      (candidate) => (candidate.textContent ?? "").trim() === "Servers",
    ) as HTMLElement;
    const button = Array.from(main.querySelectorAll("button")).find(
      (candidate) => (candidate.textContent ?? "").trim() === "Record service",
    ) as HTMLElement;
    const input = main.querySelector('input[aria-label="Search external services"]') as HTMLElement;
    const table = main.querySelector("table") as HTMLElement;
    // The visible search box is the nearest bordered element around the input.
    let searchBox: HTMLElement = input;
    for (let element: HTMLElement | null = input; element && element !== main; element = element.parentElement) {
      if (parseFloat(getComputedStyle(element).borderTopWidth) > 0) {
        searchBox = element;
        break;
      }
    }
    const rect = (element: HTMLElement) => {
      const r = element.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
    };
    const common = (a: HTMLElement, b: HTMLElement): HTMLElement => {
      for (let element: HTMLElement | null = a; element; element = element.parentElement) {
        if (element.contains(b)) return element;
      }
      throw new Error("no common ancestor");
    };
    const scroller = main.lastElementChild as HTMLElement;
    const root = scroller.firstElementChild as HTMLElement;
    const style = getComputedStyle(root);
    const rootRect = root.getBoundingClientRect();
    const topRow = common(tab, button);
    const card = common(input, table);
    return {
      search: rect(searchBox),
      button: rect(button),
      tab: rect(tab),
      topRow: rect(topRow),
      card: rect(card),
      paddingTop: parseFloat(style.paddingTop),
      rootTop: rootRect.top,
      contentLeft: rootRect.left + parseFloat(style.paddingLeft),
      contentRight: rootRect.right - parseFloat(style.paddingRight),
      plusIcons: button.querySelectorAll("svg").length,
      forms: main.querySelectorAll("form").length,
      searchInCard: card.contains(input),
      buttonInTopRow: topRow.contains(button),
      buttonInCard: card.contains(button),
      searchInTopRow: topRow.contains(input),
    };
  });
}

for (const viewport of [DESKTOP, LOW_WINDOW]) {
  test(`the top row holds the tabs and the Record service button at 36 px while the search box sits in the card's filter bar at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await openExternalServices(page, viewport);
    const layout = await measureLayout(page);

    expect(layout.forms, "the create form is still on the page").toBe(0);
    expect(layout.plusIcons, "the Record service button carries no plus icon").toBeGreaterThanOrEqual(1);
    expect(layout.buttonInTopRow, "Record service is not in the top row").toBe(true);
    expect(layout.buttonInCard, "Record service is still inside the card instead of the top row").toBe(false);
    expect(layout.searchInTopRow, "the search box is still in the top row").toBe(false);
    expect(layout.searchInCard, "the search box is not inside the card").toBe(true);

    expect(
      Math.abs(layout.button.height - 36),
      `the Record service button is ${layout.button.height.toFixed(1)} px tall instead of 36 px`,
    ).toBeLessThanOrEqual(0.6);
    expect(
      layout.search.height,
      `the search box is ${layout.search.height.toFixed(1)} px tall`,
    ).toBeGreaterThanOrEqual(24);

    const tabMiddle = layout.tab.y + layout.tab.height / 2;
    const buttonMiddle = layout.button.y + layout.button.height / 2;
    expect(
      Math.abs(tabMiddle - buttonMiddle),
      `the tab's middle is at y=${tabMiddle.toFixed(1)}, the button's at y=${buttonMiddle.toFixed(1)}`,
    ).toBeLessThanOrEqual(1);

    expect(
      Math.abs(layout.button.right - layout.contentRight),
      `the Record service button ends at x=${layout.button.right.toFixed(1)}, the content area at x=${layout.contentRight.toFixed(1)}`,
    ).toBeLessThanOrEqual(1);
    expect(layout.paddingTop, "the page lost its top padding").toBeGreaterThan(0);
    expect(
      Math.abs(layout.topRow.y - (layout.rootTop + layout.paddingTop)),
      `the top row starts at y=${layout.topRow.y.toFixed(1)}, the content area at y=${(layout.rootTop + layout.paddingTop).toFixed(1)}`,
    ).toBeLessThanOrEqual(1);

    expect(layout.search.y, "the search box is not below the top row").toBeGreaterThanOrEqual(
      layout.topRow.bottom - 1,
    );
    expect(layout.search.x, "the search box starts left of the card").toBeGreaterThanOrEqual(layout.card.x - 1);
    expect(
      layout.search.x - layout.card.x,
      "the search box is not at the left edge of the filter bar",
    ).toBeLessThanOrEqual(24);
    expect(layout.search.right, "the search box leaves the card").toBeLessThanOrEqual(layout.card.right + 1);

    const widths = await page.evaluate(() => ({
      document: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }));
    expect(
      widths.document,
      `the document is ${widths.document} px wide in a ${widths.viewport} px viewport`,
    ).toBeLessThanOrEqual(widths.viewport);
  });
}

test("at 390 px the top row and the filter bar stay inside the page", async ({ page }) => {
  await openExternalServices(page, PHONE);
  const layout = await measureLayout(page);

  expect(layout.forms, "the create form is still on the page").toBe(0);
  expect(
    Math.abs(layout.button.height - 36),
    `the Record service button is ${layout.button.height.toFixed(1)} px tall instead of 36 px`,
  ).toBeLessThanOrEqual(0.6);

  for (const [label, box] of [
    ["search box", layout.search],
    ["Record service button", layout.button],
  ] as const) {
    expect(box.x, `the ${label} starts left of the viewport`).toBeGreaterThanOrEqual(0);
    expect(box.right, `the ${label} ends at x=${box.right.toFixed(1)} in a 390 px viewport`).toBeLessThanOrEqual(
      PHONE.width,
    );
  }
  expect(layout.search.width, `the search box is ${layout.search.width.toFixed(1)} px wide`).toBeGreaterThanOrEqual(
    240,
  );
  await expect(barSearch(page)).toBeVisible();
  await expect(barButton(page)).toBeVisible();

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

test("the Record service button opens the dialog at 1440 px with the focus on Name, the buttons at the bottom right and the values emptied on closing", async ({
  page,
}) => {
  await openExternalServices(page);
  const dialog = await openDialog(page);

  const box = await dialog.boundingBox();
  expect(box, "the dialog has no layout box").not.toBeNull();
  expect(box!.x, "the dialog leaves the viewport on the left").toBeGreaterThanOrEqual(0);
  expect(box!.y, "the dialog leaves the viewport at the top").toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width, "the dialog leaves the viewport on the right").toBeLessThanOrEqual(DESKTOP.width);
  expect(box!.y + box!.height, "the dialog leaves the viewport at the bottom").toBeLessThanOrEqual(DESKTOP.height);
  expect(box!.width, "the dialog is wider than 32rem").toBeLessThanOrEqual(512.5);

  await expect(dialog.getByRole("heading", { name: DIALOG_TITLE })).toBeVisible();
  for (const name of FIELDS) {
    await expect(dialog.getByLabel(new RegExp(`^${name}\\b`)), `the dialog has no field labelled ${name}`).toBeVisible();
  }
  const nameField = dialog.getByLabel(/^Name\b/);
  await expect(nameField, "the focus is not on Name when the dialog opens").toBeFocused();

  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  const submit = dialog.getByRole("button", { name: "Record service", exact: true });
  const cancelBox = await cancel.boundingBox();
  const submitBox = await submit.boundingBox();
  expect(cancelBox, "the Cancel button has no layout box").not.toBeNull();
  expect(submitBox, "the dialog's Record service button has no layout box").not.toBeNull();
  expect(
    Math.abs(cancelBox!.y + cancelBox!.height / 2 - (submitBox!.y + submitBox!.height / 2)),
    "Cancel and Record service are not on the same line",
  ).toBeLessThanOrEqual(0.5);
  expect(cancelBox!.x + cancelBox!.width, "Cancel does not stand left of Record service").toBeLessThanOrEqual(
    submitBox!.x,
  );
  const rightGap = box!.x + box!.width - (submitBox!.x + submitBox!.width);
  const bottomGap = box!.y + box!.height - (submitBox!.y + submitBox!.height);
  expect(rightGap, `Record service stands ${rightGap.toFixed(1)} px from the dialog's right edge`).toBeLessThanOrEqual(
    26,
  );
  expect(
    bottomGap,
    `Record service stands ${bottomGap.toFixed(1)} px from the dialog's bottom edge`,
  ).toBeLessThanOrEqual(26);

  await nameField.fill("Payments gateway");
  await dialog.getByLabel(/^Port\b/).fill("8443");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(barButton(page), "the focus did not return to the Record service button").toBeFocused();

  const reopened = await openDialog(page);
  await expect(reopened.getByLabel(/^Name\b/)).toHaveValue("");
  await expect(reopened.getByLabel(/^Type\b/)).toHaveValue("SaaS");
  await expect(reopened.getByLabel(/^Environment\b/)).toHaveValue("Production");
  await expect(reopened.getByLabel(/^Protocol\b/)).toHaveValue("HTTPS");
  await expect(reopened.getByLabel(/^Port\b/)).toHaveValue("");

  await reopened.getByRole("button", { name: "Close", exact: true }).click();
  await expect(reopened).toHaveCount(0);
  await expect(barButton(page), "the focus did not return to the Record service button after Close").toBeFocused();
});

test("at 390x844 the dialog fits the page and shows every field and both buttons", async ({ page }) => {
  await openExternalServices(page, PHONE);
  const dialog = await openDialog(page);

  const box = await dialog.boundingBox();
  expect(box, "the dialog has no layout box").not.toBeNull();
  expect(box!.x, "the dialog starts left of the viewport").toBeGreaterThanOrEqual(0);
  expect(
    box!.x + box!.width,
    `the dialog ends at x=${(box!.x + box!.width).toFixed(1)} in a 390 px viewport`,
  ).toBeLessThanOrEqual(PHONE.width);
  expect(box!.y, "the dialog starts above the viewport").toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height, "the dialog ends below the viewport").toBeLessThanOrEqual(PHONE.height);

  for (const name of FIELDS) {
    const fieldBox = await dialog.getByLabel(new RegExp(`^${name}\\b`)).boundingBox();
    expect(fieldBox, `the ${name} field has no layout box`).not.toBeNull();
    expect(fieldBox!.x + fieldBox!.width, `the ${name} field runs past the viewport`).toBeLessThanOrEqual(PHONE.width);
  }
  for (const name of ["Cancel", "Record service", "Close"]) {
    const buttonBox = await dialog.getByRole("button", { name, exact: true }).boundingBox();
    expect(buttonBox, `the ${name} button has no layout box`).not.toBeNull();
    expect(buttonBox!.y, `the ${name} button starts above the viewport`).toBeGreaterThanOrEqual(0);
    expect(
      buttonBox!.y + buttonBox!.height,
      `the ${name} button ends below the viewport`,
    ).toBeLessThanOrEqual(PHONE.height);
    expect(
      buttonBox!.x + buttonBox!.width,
      `the ${name} button runs past the viewport`,
    ).toBeLessThanOrEqual(PHONE.width);
  }

  // The last field is reachable inside the dialog.
  await dialog.getByLabel(/^Port\b/).scrollIntoViewIfNeeded();
  await expect(dialog.getByLabel(/^Port\b/)).toBeInViewport();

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

  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("at 1440x700 the dialog stays inside the window and only the fields scroll while both buttons stay in view", async ({
  page,
}) => {
  await openExternalServices(page, LOW_WINDOW);
  const dialog = await openDialog(page);

  const title = dialog.getByRole("heading", { name: DIALOG_TITLE });
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  const submit = dialog.getByRole("button", { name: "Record service", exact: true });
  const port = dialog.getByLabel(/^Port\b/);
  const scroller = dialog.locator("form > div").first();

  const insideWindow = async (label: string, box: { x: number; y: number; width: number; height: number } | null) => {
    expect(box, `the ${label} has no layout box`).not.toBeNull();
    expect(box!.y, `the ${label} starts at y=${box!.y.toFixed(1)}, above the window`).toBeGreaterThanOrEqual(0);
    expect(
      box!.y + box!.height,
      `the ${label} ends at y=${(box!.y + box!.height).toFixed(1)} in a ${LOW_WINDOW.height} px window`,
    ).toBeLessThanOrEqual(LOW_WINDOW.height);
  };

  await insideWindow("dialog title", await title.boundingBox());
  await insideWindow("close button", await close.boundingBox());
  await insideWindow("Cancel button", await cancel.boundingBox());
  await insideWindow("Record service button", await submit.boundingBox());

  const before = await scroller.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    scrollTop: element.scrollTop,
  }));
  expect(
    before.scrollHeight,
    `the fields box is ${before.scrollHeight} px of content in ${before.clientHeight} px, so it does not scroll`,
  ).toBeGreaterThan(before.clientHeight);
  expect(before.scrollTop, "the fields box is already scrolled").toBe(0);

  const titleTop = (await title.boundingBox())!.y;
  const closeTop = (await close.boundingBox())!.y;
  const cancelTop = (await cancel.boundingBox())!.y;
  const submitTop = (await submit.boundingBox())!.y;

  await port.scrollIntoViewIfNeeded();
  const after = await scroller.evaluate((element) => element.scrollTop);
  expect(after, "the fields box did not scroll to show Port").toBeGreaterThan(0);
  const portBox = await port.boundingBox();
  const scrollerBox = await scroller.boundingBox();
  expect(portBox, "the Port field has no layout box").not.toBeNull();
  expect(scrollerBox, "the fields box has no layout box").not.toBeNull();
  expect(portBox!.y + portBox!.height, "Port ends below the fields box").toBeLessThanOrEqual(
    scrollerBox!.y + scrollerBox!.height + 0.5,
  );
  await expect(port).toBeInViewport();

  await insideWindow("dialog title", await title.boundingBox());
  await insideWindow("close button", await close.boundingBox());
  await insideWindow("Cancel button", await cancel.boundingBox());
  await insideWindow("Record service button", await submit.boundingBox());
  expect((await title.boundingBox())!.y, "the title moved when the fields scrolled").toBeCloseTo(titleTop, 0);
  expect((await close.boundingBox())!.y, "the close button moved when the fields scrolled").toBeCloseTo(closeTop, 0);
  expect((await cancel.boundingBox())!.y, "the Cancel button moved when the fields scrolled").toBeCloseTo(
    cancelTop,
    0,
  );
  expect((await submit.boundingBox())!.y, "the Record service button moved when the fields scrolled").toBeCloseTo(
    submitTop,
    0,
  );
});

test("a recorded service closes the dialog, shows External service recorded. and refreshes the list", async ({
  page,
}) => {
  const { rows } = await openExternalServices(page);
  const dialog = await openDialog(page);

  await dialog.getByLabel(/^Name\b/).fill("Payments gateway");
  await dialog.getByLabel(/^Type\b/).selectOption("Database");
  await dialog.getByLabel(/^Environment\b/).selectOption("Staging");
  await dialog.getByLabel(/^Provider\b/).fill("Adyen");
  await dialog.getByLabel(/^Endpoint\b/).fill("https://api.adyen.test");
  await dialog.getByLabel(/^Protocol\b/).fill("TCP");
  await dialog.getByLabel(/^Port\b/).fill("8443");
  await dialog.getByRole("button", { name: "Record service", exact: true }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("External service recorded.")).toBeVisible();

  const recorded = page.getByRole("row", { name: /Payments gateway/ });
  await expect(recorded, "the refreshed list does not show the recorded service").toBeVisible({ timeout: 10000 });
  await expect(recorded).toContainText("Database");
  await expect(recorded).toContainText("https://api.adyen.test:8443");
  await expect(recorded).toContainText("Adyen");
  await expect(recorded).toContainText("Staging");
  await expect(page.locator("main table tbody tr")).toHaveCount(rows.length, { timeout: 10000 });
  await expect(barButton(page), "the focus did not return to the Record service button").toBeFocused();
});

test("a refused request keeps the dialog open with the typed values and an alert inside the dialog", async ({
  page,
}) => {
  const { rows } = await openExternalServices(page, DESKTOP, { refuseCreate: 409 });
  const dialog = await openDialog(page);

  await dialog.getByLabel(/^Name\b/).fill("Payments gateway");
  await dialog.getByLabel(/^Provider\b/).fill("Adyen");
  await dialog.getByLabel(/^Port\b/).fill("8443");
  await dialog.getByRole("button", { name: "Record service", exact: true }).click();

  const alert = dialog.getByRole("alert");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("You already recorded a service with this name.");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel(/^Name\b/)).toHaveValue("Payments gateway");
  await expect(dialog.getByLabel(/^Provider\b/)).toHaveValue("Adyen");
  await expect(dialog.getByLabel(/^Port\b/)).toHaveValue("8443");
  await expect(page.locator("main table tbody tr"), "the list changed on a refused request").toHaveCount(rows.length);

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("with the dialog open there are no serious or critical axe violations", async ({ page }) => {
  await openExternalServices(page);
  await openDialog(page);

  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter((violation) => BLOCKING.has(violation.impact ?? ""));
  const rest = results.violations.filter((violation) => !BLOCKING.has(violation.impact ?? ""));
  test.info().annotations.push({
    type: "a11y",
    description: `record service dialog: ${rest.map((v) => `${v.id} (${v.impact}): ${v.nodes.length}`).join("; ") || "no non-blocking violations"}`,
  });
  expect(
    blocking.map((violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s)`),
    "new blocking rules with the dialog open",
  ).toEqual([]);
});
