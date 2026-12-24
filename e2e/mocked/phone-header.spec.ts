import { test, expect, type Locator, type Page } from "@playwright/test";

/**
 * At 390x844 the page header must keep every control in its own place: the menu button, the
 * breadcrumb, the label filter, "Share label", "My catalog / Shared with me" and, in the shared
 * view, "Shared by". No two of those boxes may intersect each other, none may be cut off at the
 * viewport edge, and the document must not scroll sideways. At 1440x900 the header stays one
 * single row, 64 px high.
 *
 * jsdom has no layout, so only a real browser with the API mocked can prove the boxes.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const EPSILON = 0.5;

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

type Box = { x: number; y: number; width: number; height: number };

function overlaps(a: Box, b: Box): boolean {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > EPSILON && height > EPSILON;
}

function format(box: Box): string {
  return `x=${box.x.toFixed(1)} y=${box.y.toFixed(1)} w=${box.width.toFixed(1)} h=${box.height.toFixed(1)}`;
}

type PageTarget = {
  name: string;
  nav: string | null;
  url: RegExp;
  crumbs: string[];
  canvas: boolean;
};

const PAGES: PageTarget[] = [
  {
    name: "/dependency-manager",
    nav: "Dependencies",
    url: /\/dependency-manager$/,
    crumbs: ["DEPENDENCIES", "GRAPH MANAGER"],
    canvas: true,
  },
  {
    name: "/topology",
    nav: "Topology Map",
    url: /\/topology$/,
    crumbs: ["TOPOLOGY", "NETWORK MAP"],
    canvas: true,
  },
  {
    name: "/inventory/servers",
    nav: null,
    url: /\/inventory\/servers$/,
    crumbs: ["INVENTORY", "SERVER INVENTORY"],
    canvas: false,
  },
];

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
  await page.route(/\/api\/v1\/topology\/state(?:\?|$)/, (route) =>
    route.fulfill({ json: { version: 0, nodes: [], edges: [] } }),
  );
  await page.route(/\/api\/v1\/topology\/map/, (route) =>
    route.fulfill({ json: { servers: [], connections: [] } }),
  );
  await page.route(/\/api\/v1\/frames/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
}

async function signIn(page: Page) {
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });
}

async function openPage(page: Page, target: PageTarget) {
  if (target.nav !== null) {
    await page.getByRole("link", { name: target.nav, exact: true }).click();
  }
  await expect(page).toHaveURL(target.url);
  if (target.canvas) {
    await expect(page.locator(".react-flow")).toBeVisible({ timeout: 15000 });
  }
  // The page sets its breadcrumbs in an effect, so wait until the last crumb is drawn.
  await expect(page.locator("header")).toContainText(target.crumbs[target.crumbs.length - 1]);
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

type HeaderItem = { name: string; locator: Locator };

function headerControls(page: Page, options: { mobile: boolean; shared: boolean }): HeaderItem[] {
  const header = page.locator("header");
  const controls: HeaderItem[] = [];
  if (options.mobile) {
    controls.push({
      name: "menu button",
      locator: header.getByRole("button", { name: "Open navigation" }),
    });
  }
  if (options.shared) {
    controls.push({
      name: "Shared by",
      locator: header.locator('label:has(select[aria-label="Shared catalog owner"])'),
    });
  }
  controls.push(
    {
      name: "label filter",
      locator: header.locator('label:has(select[aria-label="Catalog label filter"])'),
    },
    { name: "Share label", locator: header.getByRole("button", { name: "Share label" }) },
    { name: "My catalog", locator: header.getByRole("button", { name: "My catalog" }) },
    { name: "Shared with me", locator: header.getByRole("button", { name: "Shared with me" }) },
  );
  return controls;
}

async function headerBoxes(
  page: Page,
  options: { mobile: boolean; shared: boolean; crumbs: string[] },
): Promise<{ name: string; box: Box }[]> {
  const boxes: { name: string; box: Box }[] = [];
  for (const control of headerControls(page, options)) {
    await expect(control.locator, `the ${control.name} is not in the header`).toBeVisible();
    const box = await control.locator.boundingBox();
    expect(box, `the ${control.name} has no layout box`).not.toBeNull();
    boxes.push({ name: control.name, box: box as Box });
  }
  boxes.push({ name: "breadcrumb", box: await breadcrumbBox(page, options.crumbs) });
  return boxes;
}

async function expectHeaderFitsPhone(
  page: Page,
  options: { shared: boolean; crumbs: string[] },
) {
  const viewport = page.viewportSize();
  const viewportWidth = viewport ? viewport.width : PHONE.width;
  const boxes = await headerBoxes(page, {
    mobile: true,
    shared: options.shared,
    crumbs: options.crumbs,
  });

  const collisions: string[] = [];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      if (overlaps(boxes[i].box, boxes[j].box)) {
        collisions.push(
          `${boxes[i].name} [${format(boxes[i].box)}] overlaps ${boxes[j].name} [${format(boxes[j].box)}]`,
        );
      }
    }
  }
  expect(collisions, "header boxes that intersect each other").toEqual([]);

  const cutOff = boxes
    .filter(({ box }) => box.x < -EPSILON || box.x + box.width > viewportWidth + EPSILON)
    .map(({ name, box }) => `${name} [${format(box)}] leaves the ${viewportWidth}px viewport`);
  expect(cutOff, "header boxes cut off at the viewport edge").toEqual([]);

  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth, "the document scrolls sideways").toBeLessThanOrEqual(viewportWidth);
}

/**
 * Below the `md` breakpoint the sidebar becomes a drawer that slides out over 200 ms. Wait until
 * its right edge has reached the left edge of the viewport, so the measurements see the phone
 * layout at rest.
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

async function openPhoneCase(page: Page, target: PageTarget, options: { shared?: boolean } = {}) {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  await signIn(page);
  await openPage(page, target);
  if (options.shared) {
    // The view is switched at desktop width so the phone measurement is never hidden behind a
    // click on a control that the phone layout cannot reach yet.
    await page.locator("header").getByRole("button", { name: "Shared with me" }).click();
    await expect(page.locator("header").getByLabel("Shared catalog owner")).toBeVisible();
  }
  await page.setViewportSize(PHONE);
  await waitForPhoneLayout(page);
  await expectHeaderFitsPhone(page, { shared: options.shared === true, crumbs: target.crumbs });
}

test.describe("Page header fits a phone viewport", () => {
  for (const target of PAGES) {
    test(`${target.name} keeps every header box apart and inside 390 px`, async ({ page }) => {
      await openPhoneCase(page, target);
    });
  }

  // The shared view adds the "Shared by" filter, the widest control group, on the page whose
  // breadcrumb carries the longest crumb.
  test("/inventory/servers in the shared view keeps every header box apart and inside 390 px", async ({
    page,
  }) => {
    await openPhoneCase(page, PAGES[2], { shared: true });
  });
});

test.describe("Page header controls at phone width", () => {
  test("Share label and Shared with me react to a normal click at 390x844", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await mockApi(page);
    await signIn(page);
    await openPage(page, PAGES[2]);
    await page.setViewportSize(PHONE);
    await waitForPhoneLayout(page);

    const header = page.locator("header");
    await header.getByRole("button", { name: "Share label" }).click();
    const dialog = page.getByRole("dialog", { name: "Share a label" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toBeHidden();

    await header.getByRole("button", { name: "Shared with me" }).click();
    await expect(header.getByLabel("Shared catalog owner")).toBeVisible();
    await expect(header.getByRole("button", { name: "Shared with me" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});

test.describe("Page header at desktop width", () => {
  for (const target of PAGES) {
    test(`${target.name} keeps one 64 px header row at 1440x900`, async ({ page }) => {
      await page.setViewportSize(DESKTOP);
      await mockApi(page);
      await signIn(page);
      await openPage(page, target);

      const headerBox = await page.locator("header").boundingBox();
      expect(headerBox, "the header has no layout box").not.toBeNull();
      const height = (headerBox as Box).height;
      expect(Math.abs(height - 64), `header height is ${height.toFixed(1)} px, expected 64`).toBeLessThanOrEqual(
        EPSILON,
      );

      const boxes = await headerBoxes(page, {
        mobile: false,
        shared: false,
        crumbs: target.crumbs,
      });
      // One row means every box shares a slice of the same vertical band.
      const bandTop = Math.max(...boxes.map(({ box }) => box.y));
      const bandBottom = Math.min(...boxes.map(({ box }) => box.y + box.height));
      expect(
        bandBottom - bandTop,
        `header boxes not in one row: ${boxes.map(({ name, box }) => `${name} [${format(box)}]`).join(", ")}`,
      ).toBeGreaterThan(0);
    });
  }
});
