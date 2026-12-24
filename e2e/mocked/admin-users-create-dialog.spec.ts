import { test, expect, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * The Create user button and its dialog on the User management page, measured in a real browser
 * with the API mocked: no visible page title above the bar, the dialog at 1440x900, 390x844 and
 * 1280x560, the focus on Username and back on the button, the values emptied on closing, no
 * serious or critical axe violation with the dialog open, and a very long username truncated in
 * its column.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const LOW_WINDOW = { width: 1280, height: 560 };
const VERY_LOW_WINDOW = { width: 1280, height: 420 };
const BLOCKING = new Set(["serious", "critical"]);
const LONG_USERNAME = "averyveryverylongusernamewithoutanyspacesatall0123456789";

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

async function openAdminUsers(page: Page, viewport = DESKTOP, users: Row[] = fixtureUsers()) {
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
}

const barCreateButton = (page: Page) =>
  page.locator("main").getByRole("button", { name: "Create user", exact: true });

async function openDialog(page: Page) {
  await barCreateButton(page).click();
  const dialog = page.getByRole("dialog", { name: "Create user" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("shows no visible page title and starts the bar at the top padding", async ({ page }) => {
  await openAdminUsers(page);

  const heading = page.getByRole("heading", { name: "User management" });
  await expect(heading).toBeVisible();
  const headingBox = await heading.boundingBox();
  expect(headingBox, "the heading has no layout box").not.toBeNull();
  expect(
    Math.max(headingBox!.width, headingBox!.height),
    `the heading is ${headingBox!.width} x ${headingBox!.height} px, so it is visible`,
  ).toBeLessThanOrEqual(1);
  await expect(page.getByText("Manage identities and system administrators.")).toHaveCount(0);

  const gap = await page.evaluate(() => {
    const h1 = document.querySelector("main h1") as HTMLElement | null;
    const root = h1?.parentElement as HTMLElement | null;
    const search = document.querySelector('input[aria-label="Search users"]') as HTMLElement | null;
    if (!root || !search) return null;
    const padding = parseFloat(getComputedStyle(root).paddingTop);
    return { padding, empty: search.getBoundingClientRect().top - root.getBoundingClientRect().top };
  });
  expect(gap, "the page root or the search box is missing").not.toBeNull();
  expect(gap!.padding, "the page lost its top padding").toBeGreaterThan(0);
  expect(
    gap!.empty,
    `the search box starts ${gap!.empty.toFixed(1)} px below the page top, its padding is ${gap!.padding} px`,
  ).toBeLessThanOrEqual(gap!.padding + 1);
});

test("opens the dialog at 1440 px with the focus on Username, the buttons at the bottom right and the values emptied on closing", async ({
  page,
}) => {
  await openAdminUsers(page);
  const dialog = await openDialog(page);

  const box = await dialog.boundingBox();
  expect(box, "the dialog has no layout box").not.toBeNull();
  expect(box!.x, "the dialog leaves the viewport on the left").toBeGreaterThanOrEqual(0);
  expect(box!.y, "the dialog leaves the viewport at the top").toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width, "the dialog leaves the viewport on the right").toBeLessThanOrEqual(DESKTOP.width);
  expect(box!.y + box!.height, "the dialog leaves the viewport at the bottom").toBeLessThanOrEqual(DESKTOP.height);
  expect(box!.width, "the dialog is wider than 32rem").toBeLessThanOrEqual(512.5);

  await expect(dialog.getByRole("heading", { name: "Create user" })).toBeVisible();
  for (const name of ["Username", "Email", "Password", "Role"]) {
    await expect(dialog.getByLabel(name, { exact: true }), `the dialog has no field labelled ${name}`).toBeVisible();
  }
  const username = dialog.getByLabel("Username", { exact: true });
  await expect(username, "the focus is not on Username when the dialog opens").toBeFocused();

  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  const submit = dialog.getByRole("button", { name: "Create user", exact: true });
  const cancelBox = await cancel.boundingBox();
  const submitBox = await submit.boundingBox();
  expect(cancelBox, "the Cancel button has no layout box").not.toBeNull();
  expect(submitBox, "the dialog's Create user button has no layout box").not.toBeNull();
  expect(
    Math.abs(cancelBox!.y + cancelBox!.height / 2 - (submitBox!.y + submitBox!.height / 2)),
    "Cancel and Create user are not on the same line",
  ).toBeLessThanOrEqual(0.5);
  expect(cancelBox!.x + cancelBox!.width, "Cancel does not stand left of Create user").toBeLessThanOrEqual(
    submitBox!.x,
  );
  const rightGap = box!.x + box!.width - (submitBox!.x + submitBox!.width);
  const bottomGap = box!.y + box!.height - (submitBox!.y + submitBox!.height);
  expect(rightGap, `Create user stands ${rightGap.toFixed(1)} px from the dialog's right edge`).toBeLessThanOrEqual(26);
  expect(bottomGap, `Create user stands ${bottomGap.toFixed(1)} px from the dialog's bottom edge`).toBeLessThanOrEqual(
    26,
  );

  await username.fill("dave");
  await dialog.getByLabel("Password", { exact: true }).fill("Secret123!");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(barCreateButton(page), "the focus did not return to the Create user button").toBeFocused();

  const reopened = await openDialog(page);
  await expect(reopened.getByLabel("Username", { exact: true })).toHaveValue("");
  await expect(reopened.getByLabel("Email", { exact: true })).toHaveValue("");
  await expect(reopened.getByLabel("Password", { exact: true })).toHaveValue("");
  await expect(reopened.getByLabel("Role", { exact: true })).toHaveValue("user");

  await reopened.getByRole("button", { name: "Close", exact: true }).click();
  await expect(reopened).toHaveCount(0);
});

test("at 390 px the dialog fits the page and shows every field and button", async ({ page }) => {
  await openAdminUsers(page, PHONE);
  const dialog = await openDialog(page);

  const box = await dialog.boundingBox();
  expect(box, "the dialog has no layout box").not.toBeNull();
  expect(box!.x, "the dialog starts left of the viewport").toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width, `the dialog ends at x=${(box!.x + box!.width).toFixed(1)} in a 390 px viewport`).toBeLessThanOrEqual(
    PHONE.width,
  );
  expect(box!.y, "the dialog starts above the viewport").toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height, "the dialog ends below the viewport").toBeLessThanOrEqual(PHONE.height);

  for (const name of ["Username", "Email", "Password", "Role"]) {
    const box2 = await dialog.getByLabel(name, { exact: true }).boundingBox();
    expect(box2, `the ${name} field has no layout box`).not.toBeNull();
    expect(box2!.x + box2!.width, `the ${name} field runs past the viewport`).toBeLessThanOrEqual(PHONE.width);
  }
  for (const name of ["Cancel", "Create user"]) {
    const buttonBox = await dialog.getByRole("button", { name, exact: true }).boundingBox();
    expect(buttonBox, `the ${name} button has no layout box`).not.toBeNull();
    expect(buttonBox!.x + buttonBox!.width, `the ${name} button runs past the viewport`).toBeLessThanOrEqual(
      PHONE.width,
    );
  }

  const widths = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    viewport: window.innerWidth,
  }));
  expect(widths.document, `the document is ${widths.document} px wide in a ${widths.viewport} px viewport`).toBeLessThanOrEqual(
    widths.viewport,
  );
  expect(widths.body, `the body is ${widths.body} px wide in a ${widths.viewport} px viewport`).toBeLessThanOrEqual(
    widths.viewport,
  );

  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("at 1280x560 the dialog stays inside the window and only the fields scroll in a lower window", async ({
  page,
}) => {
  await openAdminUsers(page);
  await page.setViewportSize(LOW_WINDOW);
  await page.waitForTimeout(300);
  const dialog = await openDialog(page);

  const title = dialog.getByRole("heading", { name: "Create user" });
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  const submit = dialog.getByRole("button", { name: "Create user", exact: true });
  const scroller = dialog.locator("form > div").first();
  const role = dialog.getByLabel("Role", { exact: true });

  const insideWindow = async (label: string, target: Locator, height: number) => {
    const box = await target.boundingBox();
    expect(box, `the ${label} has no layout box`).not.toBeNull();
    expect(box!.y, `the ${label} starts at y=${box!.y.toFixed(1)}, above the window`).toBeGreaterThanOrEqual(0);
    expect(
      box!.y + box!.height,
      `the ${label} ends at y=${(box!.y + box!.height).toFixed(1)} in a ${height} px window`,
    ).toBeLessThanOrEqual(height);
  };

  const expectRoleInFieldsBox = async () => {
    const roleBox = await role.boundingBox();
    const scrollerBox = await scroller.boundingBox();
    expect(roleBox, "the Role field has no layout box").not.toBeNull();
    expect(scrollerBox, "the fields box has no layout box").not.toBeNull();
    expect(roleBox!.y, "Role starts above the fields box").toBeGreaterThanOrEqual(scrollerBox!.y - 0.5);
    expect(roleBox!.y + roleBox!.height, "Role ends below the fields box").toBeLessThanOrEqual(
      scrollerBox!.y + scrollerBox!.height + 0.5,
    );
    await expect(role).toBeVisible();
  };

  // 1280x560: the dialog and its title, close button and buttons are all inside the window.
  for (const [label, target] of [
    ["dialog title", title],
    ["close button", close],
    ["Create user button", submit],
  ] as const) {
    await insideWindow(label, target, LOW_WINDOW.height);
  }
  await role.scrollIntoViewIfNeeded();
  await expectRoleInFieldsBox();

  // Lower than the dialog's own height: only the fields box scrolls; title and buttons stay put.
  await page.setViewportSize(VERY_LOW_WINDOW);
  await page.waitForTimeout(300);
  for (const [label, target] of [
    ["dialog title", title],
    ["close button", close],
    ["Create user button", submit],
  ] as const) {
    await insideWindow(label, target, VERY_LOW_WINDOW.height);
  }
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
  const submitTop = (await submit.boundingBox())!.y;
  await role.scrollIntoViewIfNeeded();
  const after = await scroller.evaluate((element) => ({ scrollTop: element.scrollTop }));
  expect(after.scrollTop, "the fields box did not scroll to show Role").toBeGreaterThan(0);
  await expectRoleInFieldsBox();

  for (const [label, target] of [
    ["dialog title", title],
    ["close button", close],
    ["Create user button", submit],
  ] as const) {
    await insideWindow(label, target, VERY_LOW_WINDOW.height);
  }
  expect((await title.boundingBox())!.y, "the title moved when the fields scrolled").toBeCloseTo(titleTop, 0);
  expect((await close.boundingBox())!.y, "the close button moved when the fields scrolled").toBeCloseTo(closeTop, 0);
  expect((await submit.boundingBox())!.y, "the Create user button moved when the fields scrolled").toBeCloseTo(
    submitTop,
    0,
  );
});

test("with the dialog open there are no serious or critical axe violations", async ({ page }) => {
  await openAdminUsers(page);
  await openDialog(page);

  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter((violation) => BLOCKING.has(violation.impact ?? ""));
  const rest = results.violations.filter((violation) => !BLOCKING.has(violation.impact ?? ""));
  test.info().annotations.push({
    type: "a11y",
    description: `create dialog: ${rest.map((v) => `${v.id} (${v.impact}): ${v.nodes.length}`).join("; ") || "no non-blocking violations"}`,
  });
  expect(
    blocking.map((violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s)`),
    "new blocking rules with the dialog open",
  ).toEqual([]);
});

test("a very long username truncates inside its column instead of running into the email", async ({ page }) => {
  const users = fixtureUsers();
  users[1] = { ...users[1], username: LONG_USERNAME };
  await openAdminUsers(page, DESKTOP, users);

  const link = page.getByRole("link", { name: LONG_USERNAME, exact: true });
  await expect(link).toBeVisible();
  await expect(link, "the link does not carry the full name in its title").toHaveAttribute("title", LONG_USERNAME);

  const measured = await link.evaluate((element) => {
    const linkBox = element.getBoundingClientRect();
    const emailCell = (element.closest("tr")?.children[1] as HTMLElement | null)?.getBoundingClientRect() ?? null;
    return {
      linkRight: Math.round(linkBox.right * 10) / 10,
      linkWidth: Math.round(linkBox.width * 10) / 10,
      emailLeft: emailCell ? Math.round(emailCell.left * 10) / 10 : null,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    };
  });
  expect(measured.emailLeft, "the email cell is missing").not.toBeNull();
  expect(
    measured.linkRight,
    `the link ends at x=${measured.linkRight}, the email cell starts at x=${measured.emailLeft}`,
  ).toBeLessThanOrEqual(measured.emailLeft!);
  expect(
    measured.scrollWidth,
    `the link does not truncate the name (content ${measured.scrollWidth} px in ${measured.clientWidth} px)`,
  ).toBeGreaterThan(measured.clientWidth);
});
