import { test, expect, type Locator, type Page } from "@playwright/test";

/**
 * On a narrow screen every control of the inventory page and of the page header stays usable:
 * at 390x844 the tabs, the action buttons, the search field and the filter dropdowns all sit
 * inside the viewport width without covering each other, the Export menu opens on screen and
 * the export selection bar keeps Cancel, "Export Now" and "Export all matching rows" on screen. At 768x1024 and 900x1024
 * the header - one of the widest control groups being "Shared with me" - never loses a control
 * or the breadcrumb behind the clipped edge of `main`. At 1440x900 the page is unchanged: a
 * 64 px header row and one row each for the inventory actions and the filter toolbar.
 *
 * jsdom has no layout, so only a real browser with the API mocked can measure these boxes.
 */

const DESKTOP = { width: 1440, height: 900 };
const TABLET = { width: 768, height: 1024 };
const NARROW = { width: 900, height: 1024 };
const PHONE = { width: 390, height: 844 };
const EPSILON = 0.5;

type View = "mine" | "shared";
type Size = { width: number; height: number };
type Box = { x: number; y: number; width: number; height: number };
type NamedBox = { name: string; box: Box };
type NamedLocator = { name: string; locator: Locator };

const sharedLabel = {
  id: "label-scope-shared",
  key: "scope",
  value: "shared",
  ownerUserId: "mock-owner",
  kind: "business",
  isProtected: false,
  effectivePermission: "owner",
  sharedLabelIds: [],
  capabilities: {
    canRead: true,
    canEditProperties: true,
    canCreate: true,
    canDelete: true,
    canChangeLabels: true,
    canChangeOwner: false,
    canManageGrants: true,
  },
};

function overlaps(a: Box, b: Box): boolean {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > EPSILON && height > EPSILON;
}

function format(box: Box): string {
  return `x=${box.x.toFixed(1)} y=${box.y.toFixed(1)} w=${box.width.toFixed(1)} h=${box.height.toFixed(1)}`;
}

function crossesWidth(name: string, box: Box, width: number): string[] {
  if (box.x < -EPSILON || box.x + box.width > width + EPSILON) {
    return [`${name} [${format(box)}] leaves the ${width}px width`];
  }
  return [];
}

function leavesScreen(name: string, box: Box, screen: Size): string[] {
  const beyond =
    box.x < -EPSILON ||
    box.y < -EPSILON ||
    box.x + box.width > screen.width + EPSILON ||
    box.y + box.height > screen.height + EPSILON;
  return beyond ? [`${name} [${format(box)}] leaves the ${screen.width}x${screen.height} screen`] : [];
}

function leavesBox(name: string, box: Box, frame: Box, frameName: string): string[] {
  const beyond =
    box.x < frame.x - EPSILON ||
    box.y < frame.y - EPSILON ||
    box.x + box.width > frame.x + frame.width + EPSILON ||
    box.y + box.height > frame.y + frame.height + EPSILON;
  return beyond ? [`${name} [${format(box)}] is cut off by ${frameName} [${format(frame)}]`] : [];
}

function collisions(boxes: NamedBox[]): string[] {
  const found: string[] = [];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      if (overlaps(boxes[i].box, boxes[j].box)) {
        found.push(`${boxes[i].name} [${format(boxes[i].box)}] overlaps ${boxes[j].name} [${format(boxes[j].box)}]`);
      }
    }
  }
  return found;
}

function notOneRow(boxes: NamedBox[], label: string): string[] {
  const bandTop = Math.max(...boxes.map(({ box }) => box.y));
  const bandBottom = Math.min(...boxes.map(({ box }) => box.y + box.height));
  if (bandBottom - bandTop > 0) return [];
  return [`${label} is not one row: ${boxes.map(({ name, box }) => `${name} [${format(box)}]`).join(", ")}`];
}

type InventoryTarget = {
  name: string;
  url: RegExp;
  tab: string | null;
  crumbs: string[];
  filters: string[];
};

const SERVERS: InventoryTarget = {
  name: "/inventory/servers",
  url: /\/inventory\/servers$/,
  tab: null,
  crumbs: ["INVENTORY", "SERVER INVENTORY"],
  // The datacenter dropdown shows its selected option ("ALL" -> "All Datacenters"), not its label.
  filters: ["All Datacenters", "Environment", "Labels"],
};

const APPLICATIONS: InventoryTarget = {
  name: "/inventory/applications",
  url: /\/inventory\/applications$/,
  tab: "Applications",
  crumbs: ["INVENTORY", "APPLICATION INVENTORY"],
  filters: ["Risk Level", "Labels"],
};

const INVENTORY_PAGES: InventoryTarget[] = [SERVERS, APPLICATIONS];

async function mockApi(page: Page) {
  await page.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({
      json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] },
    }),
  );
  // canManageGrants is what puts "Share label" in the header.
  await page.route(/\/api\/v1\/labels(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [sharedLabel], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/(?:servers|applications|datacenters)(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
}

async function signIn(page: Page) {
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });
}

/**
 * Every viewport change waits for the layout it produced: below the `md` breakpoint the sidebar
 * slides out as a 200 ms drawer, above it the sidebar is the docked 256 px column.
 */
async function waitForPhoneLayout(page: Page) {
  await expect
    .poll(
      () =>
        page
          .locator("#app-sidebar")
          .evaluate((element) => element.getBoundingClientRect().right),
      { timeout: 5000 },
    )
    .toBeLessThanOrEqual(0);
  await expect(page.locator("header").getByRole("button", { name: "Open navigation" })).toBeVisible();
}

async function waitForDockedSidebar(page: Page) {
  await expect
    .poll(
      () =>
        page
          .locator("#app-sidebar")
          .evaluate((element) => element.getBoundingClientRect().width),
      { timeout: 5000 },
    )
    .toBeGreaterThan(200);
}

async function openInventoryTab(page: Page, target: InventoryTarget) {
  if (target.tab === null) return;
  await page.locator("main").getByRole("link", { name: target.tab, exact: true }).click();
  await expect(page).toHaveURL(target.url);
  await expect(page.locator("header")).toContainText(target.crumbs[target.crumbs.length - 1]);
}

async function openCase(page: Page, target: InventoryTarget, view: View, viewport: Size) {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  await signIn(page);
  await expect(page).toHaveURL(SERVERS.url);
  await openInventoryTab(page, target);
  if (view === "shared") {
    // The view is switched at desktop width so the narrow measurement is never hidden behind a
    // click on a control the narrow layout cannot reach yet.
    const header = page.locator("header");
    await header.getByRole("button", { name: "Shared with me" }).click();
    await expect(header.getByLabel("Shared catalog owner")).toBeVisible();
  }
  await page.setViewportSize(viewport);
  if (viewport.width < 768) {
    await waitForPhoneLayout(page);
  } else {
    await waitForDockedSidebar(page);
  }
  await expect(page.locator("main").getByPlaceholder("Filter results...")).toBeVisible();
  await expect(page.locator("header")).toContainText(target.crumbs[target.crumbs.length - 1]);
}

/**
 * A control is activated through the DOM click so the measurement that follows reflects the
 * layout at rest: Playwright's own click scrolls the nearest scroll container first, which the
 * phone layout hides the rest of the row behind.
 */
async function activateThroughDom(locator: Locator) {
  await locator.evaluate((element) => (element as HTMLElement).click());
}

async function boxesOf(items: NamedLocator[]): Promise<NamedBox[]> {
  const boxes: NamedBox[] = [];
  for (const item of items) {
    await expect(item.locator, `the ${item.name} is not on the page`).toBeVisible();
    const box = await item.locator.boundingBox();
    expect(box, `the ${item.name} has no layout box`).not.toBeNull();
    boxes.push({ name: item.name, box: box as Box });
  }
  return boxes;
}

/**
 * What the eye sees of the breadcrumb: one crumb span per crumb text, each clipped by any
 * ancestor between it and the header that hides its overflow (an ellipsis does exactly that),
 * and the union of those boxes. Locating it by its text keeps the check free of the class names
 * the fix is expected to change.
 */
async function breadcrumbBox(page: Page, crumbs: string[]): Promise<Box> {
  const box = await page.evaluate((texts) => {
    const header = document.querySelector("header");
    if (!header) return null;
    const leaves = texts.map((text) =>
      Array.from(header.querySelectorAll<HTMLElement>("*")).find(
        (element) => (element.textContent ?? "").trim() === text,
      ),
    );
    if (leaves.some((leaf) => !leaf)) return null;

    let left = Number.POSITIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    for (const leaf of leaves as HTMLElement[]) {
      const own = leaf.getBoundingClientRect();
      let l = own.left;
      let t = own.top;
      let r = own.right;
      let b = own.bottom;
      for (let ancestor = leaf.parentElement; ancestor && ancestor !== header; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        const clip = ancestor.getBoundingClientRect();
        if (style.overflowX !== "visible") {
          l = Math.max(l, clip.left);
          r = Math.min(r, clip.right);
        }
        if (style.overflowY !== "visible") {
          t = Math.max(t, clip.top);
          b = Math.min(b, clip.bottom);
        }
      }
      if (r <= l || b <= t) continue;
      left = Math.min(left, l);
      top = Math.min(top, t);
      right = Math.max(right, r);
      bottom = Math.max(bottom, b);
    }
    if (!Number.isFinite(left)) return null;
    return { x: left, y: top, width: right - left, height: bottom - top };
  }, crumbs);
  expect(box, `no visible breadcrumb in the header showing ${crumbs.join(" / ")}`).not.toBeNull();
  return box as Box;
}

function headerControls(page: Page, options: { shared: boolean }): NamedLocator[] {
  const header = page.locator("header");
  const controls: NamedLocator[] = [];
  if (options.shared) {
    controls.push({
      name: "Shared by",
      locator: header.locator('label:has(select[aria-label="Shared catalog owner"])'),
    });
  }
  controls.push(
    { name: "Share label", locator: header.getByRole("button", { name: "Share label" }) },
    { name: "My catalog", locator: header.getByRole("button", { name: "My catalog" }) },
    { name: "Shared with me", locator: header.getByRole("button", { name: "Shared with me" }) },
  );
  return controls;
}

async function headerBoxes(
  page: Page,
  options: { shared: boolean; crumbs: string[] },
): Promise<NamedBox[]> {
  const boxes = await boxesOf(headerControls(page, { shared: options.shared }));
  boxes.push({ name: "breadcrumb", box: await breadcrumbBox(page, options.crumbs) });
  return boxes;
}

function inventoryControls(page: Page, target: InventoryTarget): NamedLocator[] {
  const main = page.locator("main");
  return [
    { name: "Servers tab", locator: main.getByRole("link", { name: "Servers", exact: true }) },
    { name: "Applications tab", locator: main.getByRole("link", { name: "Applications", exact: true }) },
    { name: "External services tab", locator: main.getByRole("link", { name: "External services", exact: true }) },
    { name: "Import", locator: main.getByRole("button", { name: "Import", exact: true }) },
    { name: "Export", locator: main.getByRole("button", { name: "Export", exact: true }) },
    { name: "Register Entity", locator: main.getByRole("button", { name: "Register Entity", exact: true }) },
    { name: "search field", locator: main.getByPlaceholder("Filter results...") },
    ...target.filters.map((label) => ({
      name: `${label} filter`,
      locator: main.getByRole("button", { name: label, exact: true }),
    })),
  ];
}

function topRowControls(page: Page): NamedLocator[] {
  const main = page.locator("main");
  return [
    { name: "Servers tab", locator: main.getByRole("link", { name: "Servers", exact: true }) },
    { name: "Applications tab", locator: main.getByRole("link", { name: "Applications", exact: true }) },
    { name: "External services tab", locator: main.getByRole("link", { name: "External services", exact: true }) },
    { name: "Import", locator: main.getByRole("button", { name: "Import", exact: true }) },
    { name: "Export", locator: main.getByRole("button", { name: "Export", exact: true }) },
    { name: "Register Entity", locator: main.getByRole("button", { name: "Register Entity", exact: true }) },
  ];
}

function toolbarControls(page: Page, target: InventoryTarget): NamedLocator[] {
  const main = page.locator("main");
  return [
    { name: "search field", locator: main.getByPlaceholder("Filter results...") },
    ...target.filters.map((label) => ({
      name: `${label} filter`,
      locator: main.getByRole("button", { name: label, exact: true }),
    })),
  ];
}

test.describe("Inventory page fits a phone viewport", () => {
  for (const target of INVENTORY_PAGES) {
    test(`${target.name} keeps tabs, actions, search and filters inside 390 px and apart`, async ({
      page,
    }) => {
      await openCase(page, target, "mine", PHONE);

      const boxes = await boxesOf(inventoryControls(page, target));
      const cutOff = boxes.flatMap(({ name, box }) => crossesWidth(name, box, PHONE.width));
      expect(cutOff, `inventory controls that leave the ${PHONE.width}px viewport width`).toEqual([]);
      expect(collisions(boxes), "inventory controls that cover each other").toEqual([]);

      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollWidth, "the document scrolls sideways").toBeLessThanOrEqual(PHONE.width);
    });
  }
});

test.describe("Inventory export controls at phone width", () => {
  test("the Export menu opens inside the 390 px screen", async ({ page }) => {
    await openCase(page, SERVERS, "mine", PHONE);
    const main = page.locator("main");
    await activateThroughDom(main.getByRole("button", { name: "Export", exact: true }));

    const boxes = await boxesOf([
      { name: "excel menu item", locator: main.getByRole("button", { name: /^Selective Excel Export/ }) },
      { name: "csv menu item", locator: main.getByRole("button", { name: /^Selective Raw Data/ }) },
    ]);
    const offScreen = boxes.flatMap(({ name, box }) => leavesScreen(name, box, PHONE));
    expect(offScreen, `Export menu items that leave the ${PHONE.width}x${PHONE.height} screen`).toEqual([]);
  });

  test("the export selection bar keeps Cancel, Export Now and Export all matching rows inside the 390 px screen", async ({
    page,
  }) => {
    await openCase(page, SERVERS, "mine", PHONE);
    const main = page.locator("main");
    await activateThroughDom(main.getByRole("button", { name: "Export", exact: true }));
    await activateThroughDom(main.getByRole("button", { name: /^Selective Excel Export/ }));
    await expect(main.getByText("Export Selection Mode")).toBeVisible();

    const boxes = await boxesOf([
      { name: "Cancel", locator: main.getByRole("button", { name: "Cancel", exact: true }) },
      { name: "Export Now", locator: main.getByRole("button", { name: "Export Now", exact: true }) },
      { name: "Export all matching rows", locator: main.getByRole("button", { name: "Export all matching rows", exact: true }) },
    ]);
    const offScreen = boxes.flatMap(({ name, box }) => leavesScreen(name, box, PHONE));
    expect(offScreen, `selection bar buttons that leave the ${PHONE.width}x${PHONE.height} screen`).toEqual([]);
    expect(collisions(boxes), "selection bar buttons that cover each other").toEqual([]);
  });
});

test.describe("Page header fits a docked sidebar", () => {
  for (const viewport of [TABLET, NARROW]) {
    for (const view of ["mine", "shared"] as const) {
      test(`${viewport.width}x${viewport.height} in the ${view} view keeps every header control and the breadcrumb inside main`, async ({
        page,
      }) => {
        await openCase(page, SERVERS, view, viewport);

        const findings: string[] = [];
        for (const target of INVENTORY_PAGES) {
          await openInventoryTab(page, target);
          const mainBox = await page.locator("main").boundingBox();
          expect(mainBox, "main has no layout box").not.toBeNull();
          const boxes = await headerBoxes(page, { shared: view === "shared", crumbs: target.crumbs });
          for (const { name, box } of boxes) {
            findings.push(...leavesBox(`${target.name} ${name}`, box, mainBox as Box, "main"));
          }
          findings.push(
            ...collisions(boxes).map((line) => `${target.name}: ${line}`),
          );
        }
        expect(findings, `header boxes that leave main or cover each other at ${viewport.width}px`).toEqual([]);

        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(scrollWidth, "the document scrolls sideways").toBeLessThanOrEqual(viewport.width);
      });
    }
  }
});

test.describe("Page header and inventory rows at desktop width", () => {
  for (const view of ["mine", "shared"] as const) {
    test(`the ${view} view keeps the header 64 px in one row at 1440x900`, async ({ page }) => {
      await openCase(page, SERVERS, view, DESKTOP);

      const findings: string[] = [];
      for (const target of INVENTORY_PAGES) {
        await openInventoryTab(page, target);
        const headerBox = await page.locator("header").boundingBox();
        expect(headerBox, "the header has no layout box").not.toBeNull();
        const height = (headerBox as Box).height;
        expect(Math.abs(height - 64), `header height is ${height.toFixed(1)} px, expected 64`).toBeLessThanOrEqual(
          EPSILON,
        );

        const boxes = await headerBoxes(page, { shared: view === "shared", crumbs: target.crumbs });
        findings.push(...notOneRow(boxes, `${target.name} header`));
        findings.push(...collisions(boxes).map((line) => `${target.name}: ${line}`));
      }
      expect(findings, "the desktop header is expected to stay one 64 px row").toEqual([]);
    });

    test(`the ${view} view keeps the inventory top row and the toolbar in one row at 1440x900`, async ({
      page,
    }) => {
      const findings: string[] = [];
      for (const target of INVENTORY_PAGES) {
        await openCase(page, target, view, DESKTOP);
        const topRow = await boxesOf(topRowControls(page));
        const toolbar = await boxesOf(toolbarControls(page, target));
        findings.push(...notOneRow(topRow, `${target.name} top row`));
        findings.push(...notOneRow(toolbar, `${target.name} toolbar`));
        findings.push(...collisions(topRow).map((line) => `${target.name} top row: ${line}`));
        findings.push(...collisions(toolbar).map((line) => `${target.name} toolbar: ${line}`));
      }
      expect(findings, "the desktop inventory rows are expected to stay one row each").toEqual([]);
    });
  }
});
