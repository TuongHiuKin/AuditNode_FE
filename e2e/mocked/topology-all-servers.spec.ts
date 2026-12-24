import { test, expect, type Locator, type Page } from "@playwright/test";

/**
 * The Topology Map is the inventory of every server the user has recorded, so it opens with the
 * whole inventory: servers from Production, Staging and Development all at once, and a server
 * that has applications shows them without a click, while a server without applications stays a
 * compact box. Choosing Staging in the environment filter asks the API for Staging.
 *
 * jsdom has no layout, so the overlap and "fits the canvas" facts are proven here on the real
 * page. The API is mocked: five servers across the three environments (three with applications,
 * two without) and one external service.
 */

const DESKTOP = { width: 1440, height: 900 };

type Box = { x: number; y: number; width: number; height: number };

function overlaps(left: Box, right: Box): boolean {
  return left.x < right.x + right.width
    && left.x + left.width > right.x
    && left.y < right.y + right.height
    && left.y + left.height > right.y;
}

function formatBox(box: Box): string {
  return `x=${box.x.toFixed(1)} y=${box.y.toFixed(1)} w=${box.width.toFixed(1)} h=${box.height.toFixed(1)}`;
}

const APPS: Record<string, string[]> = {
  "prod-web": ["Prod Billing API", "Prod Auth API", "Prod Reports"],
  "staging-web": ["Staging Worker"],
  "staging-batch": [],
  "dev-api": ["Dev Console", "Dev Docs"],
  "dev-spare": [],
};

const ENVIRONMENT: Record<string, string> = {
  "prod-web": "Production",
  "staging-web": "Staging",
  "staging-batch": "Staging",
  "dev-api": "Development",
  "dev-spare": "Development",
};

const SERVER_IDS = Object.keys(APPS);
const EXTERNAL_ID = "topology-external-payments-gateway";
const COLLAPSED_ID = "staging-batch";
const EXPANDED_ID = "prod-web";

const mappingId = (serverId: string, index: number) => `mapping-${serverId}-${index + 1}`;

const topologyMap = {
  servers: SERVER_IDS.map((id) => ({
    id,
    serverId: id,
    hostname: `${id}-host`,
    ipAddress: "10.0.0.1",
    environment: ENVIRONMENT[id],
    labels: [],
    canEdit: true,
    applications: APPS[id].map((name, index) => ({
      id: mappingId(id, index),
      appId: `app-${id}-${index + 1}`,
      serverId: id,
      portMappingId: mappingId(id, index),
      name,
      port: 8000 + index,
      protocol: "TCP",
      canEdit: true,
    })),
  })),
  externalServices: [
    {
      id: "payments-gateway",
      name: "Payments Gateway",
      kind: "payment",
      provider: "AcmePay",
      endpoint: "https://pay.acme.test",
      protocol: "https",
      port: 443,
      environment: "Production",
      dependentApplicationCount: 2,
    },
  ],
  connections: [],
};

async function mockApi(page: Page, mapRequests: string[]) {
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
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/topology\/state(?:\?|$)/, (route) =>
    route.fulfill({ json: { version: 0, nodes: [], edges: [] } }),
  );
  await page.route(/\/api\/v1\/frames/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/topology\/map/, (route) => {
    mapRequests.push(route.request().url());
    return route.fulfill({ json: topologyMap });
  });
}

async function openTopology(page: Page) {
  await page.setViewportSize(DESKTOP);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });

  await page.getByRole("link", { name: "Topology Map", exact: true }).click();
  await expect(page).toHaveURL(/\/topology$/);
  await expect(page.locator(".react-flow")).toBeVisible({ timeout: 15000 });
}

async function boxOf(locator: Locator, name: string): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box, `${name} has no layout box`).not.toBeNull();
  return box as Box;
}

function insideCanvas(box: Box, canvas: Box): boolean {
  return box.x >= canvas.x - 0.5
    && box.y >= canvas.y - 0.5
    && box.x + box.width <= canvas.x + canvas.width + 0.5
    && box.y + box.height <= canvas.y + canvas.height + 0.5;
}

async function layoutProblems(page: Page): Promise<string[]> {
  const canvas = await boxOf(page.locator(".react-flow").first(), "canvas");
  const servers = new Map<string, Box>();
  for (const id of SERVER_IDS) {
    servers.set(id, await boxOf(page.locator(`.react-flow__node-topologyServerNode[data-id="${id}"]`), id));
  }
  const external = await boxOf(
    page.locator(`.react-flow__node-topologyExternalServiceNode[data-id="${EXTERNAL_ID}"]`),
    EXTERNAL_ID,
  );

  const problems: string[] = [];
  for (let i = 0; i < SERVER_IDS.length; i += 1) {
    for (let j = i + 1; j < SERVER_IDS.length; j += 1) {
      const left = servers.get(SERVER_IDS[i])!;
      const right = servers.get(SERVER_IDS[j])!;
      if (overlaps(left, right)) {
        problems.push(`server ${SERVER_IDS[i]} [${formatBox(left)}] overlaps server ${SERVER_IDS[j]} [${formatBox(right)}]`);
      }
    }
  }
  for (const id of SERVER_IDS) {
    const server = servers.get(id)!;
    if (overlaps(server, external)) {
      problems.push(`external service [${formatBox(external)}] overlaps server ${id} [${formatBox(server)}]`);
    }
    if (!insideCanvas(server, canvas)) {
      problems.push(`server ${id} [${formatBox(server)}] is outside the canvas [${formatBox(canvas)}]`);
    }
  }
  if (!insideCanvas(external, canvas)) {
    problems.push(`external service [${formatBox(external)}] is outside the canvas [${formatBox(canvas)}]`);
  }

  return problems;
}

test.describe("Topology map shows every server", () => {
  test("opens on all environments with every server and its application names in view", async ({ page }) => {
    const mapRequests: string[] = [];
    await mockApi(page, mapRequests);
    await openTopology(page);

    for (const id of SERVER_IDS) {
      await expect(
        page.locator(`.react-flow__node-topologyServerNode[data-id="${id}"]`),
        `server ${id} is missing from the map`,
      ).toBeVisible({ timeout: 15000 });
      await expect(page.getByText(`${id}-host`, { exact: true })).toBeVisible();
    }

    const expectedAppNames = SERVER_IDS.flatMap((id) => APPS[id]);
    const missingApps: string[] = [];
    for (const appName of expectedAppNames) {
      const appCard = page.getByText(appName, { exact: true });
      if ((await appCard.count()) === 0) {
        missingApps.push(appName);
      }
    }
    expect(missingApps, "application names hidden behind a click").toEqual([]);

    await expect.poll(() => mapRequests.length).toBeGreaterThan(0);
    const firstRequest = new URL(mapRequests[0]);
    expect(firstRequest.searchParams.has("environment"), `first map request was ${firstRequest.href}`).toBe(false);
  });

  test("choosing Staging asks the API for Staging", async ({ page }) => {
    const mapRequests: string[] = [];
    await mockApi(page, mapRequests);
    await openTopology(page);
    await expect.poll(() => mapRequests.length).toBeGreaterThan(0);

    const environmentButton = page.getByRole("button", { name: /^(Environment|All)$/ });
    await expect(environmentButton).toBeVisible();
    await environmentButton.click();

    const stagingOption = page.getByRole("button", { name: "Staging", exact: true });
    await expect(stagingOption, "the environment filter has no Staging option").toBeVisible({ timeout: 3000 });
    await stagingOption.click();

    await expect
      .poll(
        () => mapRequests.some((url) => new URL(url).searchParams.get("environment") === "Staging"),
        { timeout: 10000 },
      )
      .toBe(true);
  });

  test("draws expanded and collapsed boxes without overlap and inside the canvas", async ({ page }) => {
    const mapRequests: string[] = [];
    await mockApi(page, mapRequests);
    await openTopology(page);

    await expect(page.locator(".react-flow__node-topologyServerNode")).toHaveCount(SERVER_IDS.length, { timeout: 15000 });
    await expect(
      page.locator(`.react-flow__node-topologyExternalServiceNode[data-id="${EXTERNAL_ID}"]`),
    ).toBeVisible({ timeout: 15000 });

    // The viewport and the boxes settle after the data arrives, so measure until the layout is at rest.
    await expect.poll(() => layoutProblems(page), { timeout: 8000 }).toEqual([]);

    const expanded = await boxOf(page.locator(`.react-flow__node-topologyServerNode[data-id="${EXPANDED_ID}"]`), EXPANDED_ID);
    const collapsed = await boxOf(page.locator(`.react-flow__node-topologyServerNode[data-id="${COLLAPSED_ID}"]`), COLLAPSED_ID);
    expect(
      expanded.height,
      `a server with applications [${formatBox(expanded)}] must be taller than one without [${formatBox(collapsed)}]`,
    ).toBeGreaterThan(collapsed.height);
    await expect(page.getByText("No applications registered")).toHaveCount(0);
  });
});
