import { test, expect, type Locator, type Page } from "@playwright/test";

/**
 * A button must not change size when it disables. jsdom has no layout, so the outer width of the
 * shared Button is measured here, in the mocked project, on real buttons of the Dependencies
 * page: the primary Save Network State button (disabled while the graph of the scope loads) and
 * a ghost icon button of the graph toolbar (disabled in the shared catalog view).
 *
 * On main the disabled look added a 1px border, which made every disabled button 2px wider than
 * the same button enabled.
 */

const DESKTOP = { width: 1440, height: 900 };
const emptyPage = { items: [], nextCursor: null, hasNextPage: false };

async function mockApi(page: Page, graphStateGate: Promise<void>) {
  await page.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({
      json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] },
    }),
  );
  await page.route(/\/api\/v1\/labels(?:\?|$)/, (route) => route.fulfill({ json: emptyPage }));
  await page.route(/\/api\/v1\/(?:servers|applications|datacenters)(?:\?|$)/, (route) =>
    route.fulfill({ json: emptyPage }),
  );
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/topology\/state(?:\?|$)/, async (route) => {
    await graphStateGate;
    await route.fulfill({ json: { version: 0, nodes: [], edges: [] } });
  });
  await page.route(/\/api\/v1\/topology\/map/, (route) =>
    route.fulfill({ json: { servers: [], connections: [] } }),
  );
  await page.route(/\/api\/v1\/frames/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
}

async function widthOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("the button has no box");
  return box.width;
}

/**
 * The width at rest: the button has finished whatever its own look animates when it changes
 * state, so a measurement cannot read a frame halfway through.
 */
async function restingWidthOf(locator: Locator): Promise<number> {
  await expect
    .poll(() => locator.evaluate((element) => element.getAnimations().length), {
      message: "the button keeps animating",
    })
    .toBe(0);
  return widthOf(locator);
}

test("a button keeps its outer width when it disables", async ({ page }) => {
  await page.setViewportSize(DESKTOP);

  let answerGraphState: () => void = () => undefined;
  const graphStateGate = new Promise<void>((resolve) => {
    answerGraphState = resolve;
  });
  await mockApi(page, graphStateGate);

  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });

  await page.getByRole("link", { name: "Dependencies", exact: true }).click();
  await expect(page).toHaveURL(/\/dependency-manager$/);
  await expect(page.locator(".react-flow")).toBeVisible({ timeout: 15000 });

  const save = page.getByRole("button", { name: "Save Network State" });
  await expect(save).toBeVisible();
  await expect(save).toBeDisabled();

  const groupButton = page.locator(
    'button[title="Add Group Box"], button[title="You cannot create graph containers in this catalog view"]',
  );
  await expect(groupButton).toBeVisible();
  await expect(groupButton).toBeEnabled();

  const disabledSaveWidth = await restingWidthOf(save);
  const enabledGhostWidth = await restingWidthOf(groupButton);

  answerGraphState();
  await expect(save).toBeEnabled({ timeout: 15000 });
  const enabledSaveWidth = await restingWidthOf(save);

  await page.getByRole("button", { name: "Shared with me" }).click();
  await expect(groupButton).toBeDisabled({ timeout: 15000 });
  const disabledGhostWidth = await restingWidthOf(groupButton);

  expect(
    disabledSaveWidth,
    `the disabled primary button is ${disabledSaveWidth}px wide, the enabled one ${enabledSaveWidth}px`,
  ).toBeCloseTo(enabledSaveWidth, 1);
  expect(
    disabledGhostWidth,
    `the disabled ghost button is ${disabledGhostWidth}px wide, the enabled one ${enabledGhostWidth}px`,
  ).toBeCloseTo(enabledGhostWidth, 1);
});
