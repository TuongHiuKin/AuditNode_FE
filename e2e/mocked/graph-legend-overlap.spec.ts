import { test, expect, type Locator, type Page } from "@playwright/test";

/**
 * The live status legend must never cover the graph toolbar, the React Flow controls or the
 * MiniMap, on the dependency canvas and on the topology canvas, at desktop and phone width, and
 * in both of its forms (the "off" chip and the wide legend of the last snapshot).
 *
 * jsdom has no layout, so this behaviour can only be proven in a real browser with the API
 * mocked. The graph is empty on purpose: the controls, the minimap, the toolbar and the legend
 * are drawn whether or not a node exists.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

type LegendForm = "off" | "wide";
type CanvasName = "dependency" | "topology";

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

const probeRow = (suffix: string, status: "UP" | "DOWN" | "UNKNOWN") => ({
  portMappingId: `mapping-legend-${suffix}`,
  serverId: `srv-legend-${suffix}`,
  applicationId: `app-legend-${suffix}`,
  portNumber: 8080,
  protocol: "TCP",
  probeEnabled: true,
  probeKind: "TCP",
  probeHttpPath: null,
  status,
  latencyMs: 12,
  checkedAt: "2026-12-23T10:00:00Z",
  changedAt: "2026-12-23T10:00:00Z",
  canEdit: false,
});

const probeRows = [
  probeRow("up", "UP"),
  probeRow("down", "DOWN"),
  probeRow("unknown", "UNKNOWN"),
];

type Box = { x: number; y: number; width: number; height: number };

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function format(box: Box): string {
  return `x=${box.x.toFixed(1)} y=${box.y.toFixed(1)} w=${box.width.toFixed(1)} h=${box.height.toFixed(1)}`;
}

async function boxOf(locator: Locator, name: string): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box, `${name} has no layout box`).not.toBeNull();
  return box as Box;
}

async function mockApi(page: Page, form: LegendForm) {
  await page.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({
      json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] },
    }),
  );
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

  let probeRequests = 0;
  await page.route(/\/api\/v1\/probe-status$/, (route) => {
    probeRequests += 1;
    if (form === "off") {
      return route.fulfill({ json: [] });
    }
    // The first snapshot carries the rows; the next reload fails, which is what puts the
    // legend into its widest form: "Live status (last snapshot)" with the three counts.
    if (probeRequests === 1) {
      return route.fulfill({ json: probeRows });
    }
    return route.fulfill({ status: 500, json: { error: "unavailable" } });
  });
}

async function openCanvas(page: Page, canvas: CanvasName) {
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });

  await page
    .getByRole("link", { name: canvas === "dependency" ? "Dependencies" : "Topology Map", exact: true })
    .click();
  await expect(page).toHaveURL(
    canvas === "dependency" ? /\/dependency-manager$/ : /\/topology$/,
  );
  await expect(page.locator(".react-flow")).toBeVisible({ timeout: 15000 });
}

async function expectLegendClearOfCanvasChrome(page: Page, form: LegendForm) {
  const legend = form === "off"
    ? page.locator('div[title="Live status is off: no port has probing enabled."]')
    : page.getByRole("group", { name: "Live status legend" });
  await expect(legend).toBeVisible();

  const canvas = page.locator(".react-flow").first();
  const toolbar = page
    .getByTitle("Export Canvas to PNG")
    .locator("xpath=..");
  const controls = page.locator(".react-flow__controls").first();
  const minimap = page.locator(".react-flow__minimap").first();

  await expect(toolbar).toBeVisible();
  await expect(controls).toBeVisible();
  await expect(minimap).toBeVisible();

  const legendBox = await boxOf(legend, "legend");
  const canvasBox = await boxOf(canvas, "canvas");
  const toolbarBox = await boxOf(toolbar, "toolbar");
  const controlsBox = await boxOf(controls, "controls");
  const minimapBox = await boxOf(minimap, "minimap");

  expect(
    overlaps(legendBox, toolbarBox),
    `the legend [${format(legendBox)}] covers the toolbar [${format(toolbarBox)}]`,
  ).toBe(false);
  expect(
    overlaps(legendBox, controlsBox),
    `the legend [${format(legendBox)}] covers the React Flow controls [${format(controlsBox)}]`,
  ).toBe(false);
  expect(
    overlaps(legendBox, minimapBox),
    `the legend [${format(legendBox)}] covers the MiniMap [${format(minimapBox)}]`,
  ).toBe(false);

  expect(
    legendBox.x >= canvasBox.x - 0.5,
    `the legend [${format(legendBox)}] leaves the canvas on the left [${format(canvasBox)}]`,
  ).toBe(true);
  expect(
    legendBox.y >= canvasBox.y - 0.5,
    `the legend [${format(legendBox)}] leaves the canvas on the top [${format(canvasBox)}]`,
  ).toBe(true);
  expect(
    legendBox.x + legendBox.width <= canvasBox.x + canvasBox.width + 0.5,
    `the legend [${format(legendBox)}] leaves the canvas on the right [${format(canvasBox)}]`,
  ).toBe(true);
  expect(
    legendBox.y + legendBox.height <= canvasBox.y + canvasBox.height + 0.5,
    `the legend [${format(legendBox)}] leaves the canvas on the bottom [${format(canvasBox)}]`,
  ).toBe(true);

  // Every toolbar button (the four toolbar buttons and the zoom/fit controls) must be the
  // element on top at its own centre, so no overlay can swallow a click.
  const covered = await page.evaluate(() => {
    const exportButton = document.querySelector<HTMLElement>('button[title="Export Canvas to PNG"]');
    const toolbarColumn = exportButton?.parentElement;
    const buttons = [
      ...(toolbarColumn ? Array.from(toolbarColumn.querySelectorAll<HTMLElement>("button")) : []),
      ...Array.from(document.querySelectorAll<HTMLElement>(".react-flow__controls-button")),
    ];
    const missed: string[] = [];
    for (const button of buttons) {
      const rect = button.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      const top = document.elementFromPoint(x, y);
      if (!top || !(top === button || button.contains(top))) {
        missed.push(
          `${button.getAttribute("title") ?? button.getAttribute("aria-label") ?? button.className} at (${x.toFixed(1)}, ${y.toFixed(1)}) hit ${top ? (top.getAttribute("title") ?? top.className) : "nothing"}`,
        );
      }
    }
    return missed;
  });
  expect(covered, "toolbar buttons not clickable at their centre").toEqual([]);
}

function defineCases(
  canvas: CanvasName,
  viewport: { width: number; height: number },
  size: "desktop" | "phone",
) {
  for (const form of ["off", "wide"] as LegendForm[]) {
    test(`${canvas} canvas at ${size} (${viewport.width}x${viewport.height}) keeps the ${form} legend clear of the canvas chrome`, async ({ page }) => {
      await page.setViewportSize(DESKTOP);
      await mockApi(page, form);
      await openCanvas(page, canvas);

      if (viewport.width !== DESKTOP.width || viewport.height !== DESKTOP.height) {
        await page.setViewportSize(viewport);
        // Under 768 px the sidebar becomes a drawer over the canvas and slides out to
        // -translate-x-full over 200 ms. Wait until its right edge has reached the left edge of
        // the viewport, so the measurements below see the phone layout at rest.
        await expect
          .poll(
            () =>
              page
                .locator("#app-sidebar")
                .evaluate((element) => element.getBoundingClientRect().right),
            { timeout: 5000 },
          )
          .toBeLessThanOrEqual(0);
      }

      if (form === "off") {
        await expect(page.getByText("Live status off", { exact: true })).toBeVisible({
          timeout: 15000,
        });
      } else {
        const legend = page.getByRole("group", { name: "Live status legend" });
        await expect(legend).toContainText("Live status (last snapshot)", { timeout: 20000 });
        await expect(legend).toContainText("Up");
        await expect(legend).toContainText("Down");
        await expect(legend).toContainText("Unknown");
      }

      await expectLegendClearOfCanvasChrome(page, form);
    });
  }
}

test.describe("Live status legend clear of the graph toolbar", () => {
  for (const canvas of ["dependency", "topology"] as CanvasName[]) {
    for (const [size, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
      defineCases(canvas, viewport, size);
    }
  }
});
