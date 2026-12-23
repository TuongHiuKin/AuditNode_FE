import { test, expect, type Page } from "@playwright/test";

/**
 * A server box on the dependency canvas must be as tall as its applications need: 300 wide and
 * `max(200, 80 + count * 60)` tall. The application cards are 240x44 at `{x: 40, y: 60 + index *
 * 60}` inside that box, so a fixed 200-tall box clamps the third card onwards into the box and
 * it lands on its neighbour.
 *
 * jsdom has no layout, so the real bounding boxes can only be measured in a browser. The API is
 * mocked; the canvas draws exactly the two servers this spec serves (4 and 10 applications).
 */

const APP_NODE_SIZE = { width: 240, height: 44 };

type Box = { x: number; y: number; width: number; height: number };

function intersects(left: Box, right: Box): boolean {
  return left.x < right.x + right.width
    && left.x + left.width > right.x
    && left.y < right.y + right.height
    && left.y + left.height > right.y;
}

function contains(outer: Box, inner: Box, tolerance = 0.5): boolean {
  return inner.x >= outer.x - tolerance
    && inner.y >= outer.y - tolerance
    && inner.x + inner.width <= outer.x + outer.width + tolerance
    && inner.y + inner.height <= outer.y + outer.height + tolerance;
}

function formatBox(box: Box): string {
  return `x=${box.x.toFixed(1)} y=${box.y.toFixed(1)} w=${box.width.toFixed(1)} h=${box.height.toFixed(1)}`;
}

const SERVERS = [
  { id: "srv-four", appCount: 4 },
  { id: "srv-ten", appCount: 10 },
];

const appId = (serverId: string, index: number) => `mapping-${serverId}-${index + 1}`;

const dependencyMap = {
  servers: SERVERS.map(({ id, appCount }) => ({
    id,
    serverId: id,
    hostname: `${id}-host`,
    ipAddress: "10.0.0.1",
    labels: [],
    canEdit: true,
    applications: Array.from({ length: appCount }, (_, index) => ({
      id: appId(id, index),
      appId: `app-${id}-${index + 1}`,
      serverId: id,
      portMappingId: appId(id, index),
      name: `${id} app ${index + 1}`,
      port: 8000 + index,
      protocol: "TCP",
      canEdit: true,
    })),
  })),
  connections: [],
};

async function mockApi(page: Page) {
  await page.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({ json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] } }),
  );
  await page.route(/\/api\/v1\/labels(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/(?:servers|applications|datacenters)(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, hasNextPage: false } }),
  );
  // The palette reads external services as a bare list, not a paged envelope.
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/topology\/state(?:\?|$)/, (route) =>
    route.fulfill({ json: { version: 0, nodes: [], edges: [] } }),
  );
  await page.route(/\/api\/v1\/topology\/map/, (route) => route.fulfill({ json: dependencyMap }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
}

async function readBox(page: Page, selector: string): Promise<Box> {
  const box = await page.locator(selector).boundingBox();
  expect(box, `${selector} has no layout box`).not.toBeNull();
  return box as Box;
}

async function measureLayout(page: Page) {
  const serverBoxes = new Map<string, Box>();
  for (const { id } of SERVERS) {
    serverBoxes.set(id, await readBox(page, `.react-flow__node-serverNode[data-id="${id}"]`));
  }

  const appBoxes = new Map<string, Box>();
  for (const { id, appCount } of SERVERS) {
    for (let index = 0; index < appCount; index += 1) {
      const currentId = appId(id, index);
      appBoxes.set(currentId, await readBox(page, `.react-flow__node-appNode[data-id="${currentId}"]`));
    }
  }

  const problems: string[] = [];
  for (const { id, appCount } of SERVERS) {
    const serverBox = serverBoxes.get(id)!;
    const own: Array<{ id: string; box: Box }> = [];
    for (let index = 0; index < appCount; index += 1) {
      const currentId = appId(id, index);
      const current = appBoxes.get(currentId)!;
      if (!contains(serverBox, current)) {
        problems.push(`${currentId} [${formatBox(current)}] is outside server ${id} [${formatBox(serverBox)}]`);
      }
      for (const earlier of own) {
        if (intersects(earlier.box, current)) {
          problems.push(`${earlier.id} [${formatBox(earlier.box)}] overlaps ${currentId} [${formatBox(current)}]`);
        }
      }
      own.push({ id: currentId, box: current });
    }
  }
  SERVERS.forEach(({ id }, index) => {
    for (const other of SERVERS.slice(index + 1)) {
      const left = serverBoxes.get(id)!;
      const right = serverBoxes.get(other.id)!;
      if (intersects(left, right)) {
        problems.push(`server ${id} [${formatBox(left)}] overlaps server ${other.id} [${formatBox(right)}]`);
      }
    }
  });

  return { problems, serverBoxes, appBoxes };
}

test.describe("Server box layout for applications", () => {
  test("a 4- and a 10-application server draw their cards inside the box without overlap", async ({ page }) => {
    await mockApi(page);
    await page.goto("/inventory");
    await page.locator("#login-username").fill("mock-owner");
    await page.locator("#login-password").fill("mock-password");
    await page.locator("#login-submit").click();
    await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });

    await page.getByRole("link", { name: "Dependencies" }).click();
    await expect(page).toHaveURL(/\/dependency-manager$/);
    await expect(page.locator(".react-flow")).toBeVisible({ timeout: 15000 });
    await expect(page.locator(".react-flow__node-appNode")).toHaveCount(14, { timeout: 15000 });
    await expect(page.locator(".react-flow__node-serverNode")).toHaveCount(2);

    // The viewport can still be settling when the nodes first appear, so measure until the
    // layout is stable instead of trusting one snapshot.
    await expect
      .poll(async () => (await measureLayout(page)).problems, { timeout: 5000 })
      .toEqual([]);

    const { serverBoxes, appBoxes } = await measureLayout(page);
    const four = serverBoxes.get("srv-four")!;
    const ten = serverBoxes.get("srv-ten")!;

    // 320 tall for 4 applications and 680 tall for 10, at whatever zoom the canvas uses.
    expect(ten.height).toBeGreaterThan(four.height);
    expect(ten.height / four.height).toBeCloseTo(680 / 320, 1);

    // The measured card really is the 240x44 application card, scaled by the same zoom on both axes.
    const sample = appBoxes.get(appId("srv-four", 0))!;
    expect(sample.width / APP_NODE_SIZE.width).toBeCloseTo(sample.height / APP_NODE_SIZE.height, 1);
  });
});
