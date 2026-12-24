import { test, expect, type Locator, type Page } from "@playwright/test";

/**
 * The Register New Entity dialog keeps one box when the tab changes and when the form grows, and
 * the server of a new application is found by typing its hostname or IP address in a combobox
 * whose list stays fully on screen.
 *
 * jsdom has no layout, so the dialog box, its fixed rows and the clipping of the server list are
 * measured in a real browser with the API mocked.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const EPSILON = 0.5;
const SERVER_COUNT = 30;

type Size = { width: number; height: number };
type Box = { x: number; y: number; width: number; height: number };
type Frame = { dialog: Box; title: Box; tabs: Box; footer: Box };
type MeasuredCase = { label: string; frame: Frame };

const SERVERS = Array.from({ length: SERVER_COUNT }, (_, index) => {
  const n = String(index + 1).padStart(2, "0");
  return {
    id: `srv-${n}`,
    hostname: `web-node-${n}`,
    ipAddress: `10.90.0.${index + 1}`,
    osType: "Ubuntu 24.04",
    environment: "Production",
    status: "Active",
    datacenterId: "dc-1",
    labels: [],
    canEdit: true,
  };
});

const DATACENTER = { id: "dc-1", name: "Mock Region 1", location: "Hanoi" };

function format(box: Box): string {
  return `x=${box.x.toFixed(1)} y=${box.y.toFixed(1)} w=${box.width.toFixed(1)} h=${box.height.toFixed(1)}`;
}

function boxDelta(reference: Box, current: Box): string | null {
  const keys = ["x", "y", "width", "height"] as const;
  const changed = keys.filter((key) => Math.abs(reference[key] - current[key]) > EPSILON);
  if (changed.length === 0) return null;
  return changed.map((key) => `${key} ${reference[key].toFixed(1)} -> ${current[key].toFixed(1)}`).join(", ");
}

async function mockApi(page: Page) {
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
  // Two pages on purpose: the dialog must list every page of the user's servers.
  await page.route(/\/api\/v1\/servers(?:\?|$)/, (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    if (cursor) {
      return route.fulfill({ json: { items: SERVERS.slice(25), nextCursor: null, hasNextPage: false } });
    }
    return route.fulfill({ json: { items: SERVERS.slice(0, 25), nextCursor: "page-2", hasNextPage: true } });
  });
  await page.route(/\/api\/v1\/datacenters(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [DATACENTER], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/applications(?:\?|$)/, (route) =>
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

const modal = (page: Page) => page.locator("#register-modal-wrapper");
const listOptions = (dialog: Locator) => dialog.getByRole("listbox").getByRole("option");

async function openRegister(page: Page) {
  await page.locator("main").getByRole("button", { name: "Register Entity", exact: true }).click();
  await expect(modal(page)).toBeVisible({ timeout: 10000 });
}

async function selectTab(page: Page, tab: "New Server" | "New Application" | "New Datacenter") {
  await modal(page).getByRole("button", { name: tab, exact: true }).click();
  await expect(modal(page).getByRole("button", { name: tab, exact: true })).toBeVisible();
}

/**
 * Below the `md` breakpoint the sidebar leaves as a 200 ms drawer; above it the sidebar is the
 * docked 256 px column. Waiting for that layout keeps every measurement at rest.
 */
async function settle(page: Page, viewport: Size) {
  await page.setViewportSize(viewport);
  if (viewport.width < 768) {
    await expect
      .poll(
        () =>
          page
            .locator("#app-sidebar")
            .evaluate((element) => element.getBoundingClientRect().right),
        { timeout: 5000 },
      )
      .toBeLessThanOrEqual(EPSILON);
  } else {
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
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
}

async function boxOf(locator: Locator, name: string): Promise<Box> {
  await expect(locator, `the ${name} is not visible`).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `the ${name} has no layout box`).not.toBeNull();
  return box as Box;
}

async function measureDialog(page: Page): Promise<Frame> {
  const dialog = modal(page);
  return {
    dialog: await boxOf(dialog, "register dialog"),
    title: await boxOf(dialog.getByRole("heading", { name: "Register New Entity" }), "dialog title"),
    tabs: await boxOf(dialog.getByRole("button", { name: "New Server", exact: true }), "tab row"),
    footer: await boxOf(
      dialog.getByRole("button", { name: /^(Submit Server|Deploy App|Create Datacenter)$/ }),
      "submit button",
    ),
  };
}

async function addLabels(page: Page, count: number) {
  const dialog = modal(page);
  for (let index = 0; index < count; index += 1) {
    await dialog.getByPlaceholder("Key (e.g. Env)").fill(`env-${index}`);
    await dialog.getByPlaceholder("Value (e.g. Prod)").fill(`value-${index}`);
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
  }
  await expect(dialog.getByText(`env-${count - 1}:`)).toBeVisible();
}

const TABS = ["New Server", "New Application", "New Datacenter"] as const;

for (const viewport of [DESKTOP, PHONE]) {
  test(`the register dialog keeps one box on the three tabs at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await mockApi(page);
    await signIn(page);
    await openRegister(page);

    const cases: MeasuredCase[] = [];

    for (const tab of TABS) {
      await page.setViewportSize(DESKTOP);
      await selectTab(page, tab);
      await settle(page, viewport);
      cases.push({ label: `${tab} with no labels`, frame: await measureDialog(page) });
    }

    // The labels are typed at desktop width so the measurement is of the dialog box, not of the
    // label row under a phone viewport.
    for (const tab of ["New Server", "New Application"] as const) {
      await page.setViewportSize(DESKTOP);
      await selectTab(page, tab);
      await addLabels(page, 8);
      await settle(page, viewport);
      cases.push({ label: `${tab} with 8 labels`, frame: await measureDialog(page) });
    }

    const reference = cases[0];
    const findings: string[] = [];
    for (const item of cases.slice(1)) {
      for (const key of ["dialog", "title", "tabs", "footer"] as const) {
        const delta = boxDelta(reference.frame[key], item.frame[key]);
        if (delta) findings.push(`${item.label} ${key} moved from "${reference.label}": ${delta}`);
      }
    }
    for (const item of cases) {
      const box = item.frame.dialog;
      if (box.height > viewport.height + EPSILON) {
        findings.push(
          `${item.label}: dialog is ${box.height.toFixed(1)} px tall, taller than the ${viewport.height} px screen`,
        );
      }
      if (
        box.x < -EPSILON ||
        box.y < -EPSILON ||
        box.x + box.width > viewport.width + EPSILON ||
        box.y + box.height > viewport.height + EPSILON
      ) {
        findings.push(`${item.label}: dialog [${format(box)}] leaves the ${viewport.width}x${viewport.height} screen`);
      }
    }

    expect(findings, "the register dialog must keep one fixed box on every tab and with many labels").toEqual([]);
  });

  test(`the server list with ${SERVER_COUNT} servers is fully visible at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await mockApi(page);
    await signIn(page);
    await openRegister(page);
    await selectTab(page, "New Application");
    await settle(page, viewport);

    const dialog = modal(page);
    const field = dialog.getByRole("combobox", { name: "Select Server" });
    await expect(field).toHaveAttribute("role", "combobox");
    await field.click();
    // Every mocked server answers this IP prefix, so the open list holds all of them.
    await field.fill("10.90.");
    await expect(listOptions(dialog)).toHaveCount(SERVER_COUNT);

    const facts = await page.evaluate(() => {
      const listbox = document.querySelector('[role="listbox"]');
      if (!listbox) return null;
      const own = listbox.getBoundingClientRect();
      let left = own.left;
      let top = own.top;
      let right = own.right;
      let bottom = own.bottom;
      const clippedBy: string[] = [];
      for (let node = listbox.parentElement; node && node !== document.documentElement; node = node.parentElement) {
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        const name = node.id ? `#${node.id}` : node.tagName.toLowerCase();
        if (style.overflowX !== "visible") {
          const nextLeft = Math.max(left, rect.left);
          const nextRight = Math.min(right, rect.right);
          if (nextRight < right - 0.5 || nextLeft > left + 0.5) clippedBy.push(`${name} (x)`);
          left = nextLeft;
          right = nextRight;
        }
        if (style.overflowY !== "visible") {
          const nextTop = Math.max(top, rect.top);
          const nextBottom = Math.min(bottom, rect.bottom);
          if (nextBottom < bottom - 0.5 || nextTop > top + 0.5) clippedBy.push(`${name} (y)`);
          top = nextTop;
          bottom = nextBottom;
        }
      }
      return {
        own: { x: own.x, y: own.y, width: own.width, height: own.height },
        visible: { x: left, y: top, width: right - left, height: bottom - top },
        clippedBy,
        screen: { width: window.innerWidth, height: window.innerHeight },
      };
    });

    expect(facts, "the open server list has no [role=listbox] element in the page").not.toBeNull();
    const { own, visible, clippedBy, screen } = facts as {
      own: Box;
      visible: Box;
      clippedBy: string[];
      screen: Size;
    };

    const findings: string[] = [];
    if (own.width <= 0 || own.height <= 0) findings.push(`the list box has no size: ${format(own)}`);
    if (clippedBy.length > 0) findings.push(`the list is cut off by ${clippedBy.join(", ")}: visible ${format(visible)} of ${format(own)}`);
    if (Math.abs(visible.width - own.width) > EPSILON || Math.abs(visible.height - own.height) > EPSILON) {
      findings.push(`only ${format(visible)} of the list box ${format(own)} is visible`);
    }
    if (own.x < -EPSILON || own.y < -EPSILON || own.x + own.width > screen.width + EPSILON || own.y + own.height > screen.height + EPSILON) {
      findings.push(`the list box [${format(own)}] leaves the ${screen.width}x${screen.height} screen`);
    }

    expect(findings, "the open server list must be completely visible").toEqual([]);
  });
}

test("typing an IP address finds a server and Enter chooses it", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  await signIn(page);
  await openRegister(page);
  await selectTab(page, "New Application");

  const dialog = modal(page);
  const field = dialog.getByRole("combobox", { name: "Select Server" });
  await expect(field).toHaveAttribute("role", "combobox");
  await field.fill("10.90.0.7");

  await expect(listOptions(dialog)).toHaveCount(1);
  await expect(listOptions(dialog)).toContainText("web-node-07");
  await expect(listOptions(dialog)).toContainText("10.90.0.7");

  await field.press("Enter");

  await expect(field).toHaveValue("web-node-07");
  await expect(listOptions(dialog)).toHaveCount(0);
});

test("text that matches no server is refused at the field and nothing is created", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  let applicationsPosted = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/applications") {
      applicationsPosted += 1;
    }
  });
  await signIn(page);
  await openRegister(page);
  await selectTab(page, "New Application");

  const dialog = modal(page);
  await dialog.locator("#ownerTeam").fill("QA");
  await dialog.locator("#appCode").fill("REG-01");
  await dialog.locator("#appName").fill("Ghost Server App");

  const field = dialog.getByRole("combobox", { name: "Select Server" });
  await expect(field).toHaveAttribute("role", "combobox");
  await field.fill("ghost-host");
  await expect(dialog.getByText(/no match/i)).toBeVisible();
  await expect(listOptions(dialog)).toHaveCount(0);

  await dialog.getByRole("button", { name: "Deploy App" }).click();

  await expect(dialog.getByRole("alert")).toContainText(/server/i);
  await expect(field).toHaveAttribute("aria-invalid", "true");
  expect(applicationsPosted, "an application was posted while the server field held unmatched text").toBe(0);
});
