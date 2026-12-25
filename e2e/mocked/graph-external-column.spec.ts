import { test, expect, type Page, type Route } from "@playwright/test";

/**
 * FE-224 on the Dependencies page: external services stand in their own column beside the
 * farthest server and never cover a box; a place they were saved at survives a reload;
 * "Rearrange" lays the boxes out again and nothing is stored before Save; a drag between two
 * external services ends in the refusal message and draws no line.
 *
 * jsdom has no layout, so the boxes can only be measured in a browser. The API is mocked; the
 * mock keeps the topology state in memory and answers the next read with what a Save wrote, the
 * way the real API does. Every node is read in flow coordinates (the viewport transform is
 * undone), so the numbers do not depend on the zoom fitView picks.
 */

const DESKTOP = { width: 1440, height: 900 };
const COLUMN_GAP = 120;
const TOLERANCE = 2;

type Box = { x: number; y: number; width: number; height: number };
type NodeReading = { id: string; type: string; box: Box };
type SavedNode = {
  id: string;
  nodeType: string;
  label: string;
  x: number;
  y: number;
  width: number | null;
  height: number | null;
  parentNodeId: string | null;
  referenceId: string | null;
};
type SavedState = { version: number; nodes: SavedNode[]; edges: unknown[] };
type SavedPayload = { version: number; nodes: SavedNode[]; edges: unknown[] };

const BOX_TYPES = new Set(["serverNode", "groupNode", "boundaryFrame"]);
const TWO_EXTERNALS = "Two external services cannot be connected. Connect an application to an external service.";

function serverDto(id: string, applicationCount: number) {
  return {
    id,
    serverId: id,
    hostname: `${id}-host`,
    ipAddress: "10.0.0.1",
    labels: [],
    canEdit: true,
    applications: Array.from({ length: applicationCount }, (_, index) => ({
      id: `mapping-${id}-${index + 1}`,
      appId: `app-${id}-${index + 1}`,
      serverId: id,
      portMappingId: `mapping-${id}-${index + 1}`,
      name: `${id} app ${index + 1}`,
      port: 8000 + index,
      protocol: "TCP",
      canEdit: true,
    })),
  };
}

function externalDto(id: string, name: string) {
  return {
    id,
    name,
    kind: "SaaS",
    provider: name,
    endpoint: null,
    protocol: "HTTPS",
    port: 443,
    environment: "Production",
    dependentApplicationCount: 1,
  };
}

const SERVERS = [serverDto("srv-a", 3), serverDto("srv-b", 2)];
const EXTERNALS = [externalDto("svc-stripe", "Stripe"), externalDto("svc-mail", "SendGrid")];
const CONNECTIONS = [
  {
    id: "dep-internal", sourceAppId: "app-srv-a-1", targetAppId: "app-srv-b-1",
    destinationPortMappingId: "mapping-srv-b-1", destinationServerId: "srv-b",
    externalServiceId: null, connectionType: "HTTP", canEdit: true,
  },
  {
    id: "dep-stripe", sourceAppId: "app-srv-a-2", targetAppId: null,
    destinationPortMappingId: null, destinationServerId: null,
    externalServiceId: "svc-stripe", connectionType: "HTTPS", canEdit: true,
  },
  {
    id: "dep-mail", sourceAppId: "app-srv-b-2", targetAppId: null,
    destinationPortMappingId: null, destinationServerId: null,
    externalServiceId: "svc-mail", connectionType: "HTTPS", canEdit: true,
  },
];

const emptyCatalog = { items: [], nextCursor: null, hasNextPage: false };

async function mockApi(page: Page) {
  const writes: SavedPayload[] = [];
  let saved: SavedState = { version: 1, nodes: [], edges: [] };

  await page.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({
      json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] },
    }),
  );
  await page.route(/\/api\/v1\/labels(?:\?|$)/, (route) => route.fulfill({ json: emptyCatalog }));
  await page.route(/\/api\/v1\/(?:servers|applications|datacenters)(?:\?|$)/, (route) =>
    route.fulfill({ json: emptyCatalog }),
  );
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) => route.fulfill({ json: EXTERNALS }));
  await page.route(/\/api\/v1\/frames(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/topology\/map/, (route) =>
    route.fulfill({ json: { servers: SERVERS, externalServices: EXTERNALS, connections: CONNECTIONS } }),
  );
  await page.route(/\/api\/v1\/topology\/state(?:\?|$)/, async (route: Route) => {
    if (route.request().method() === "PUT") {
      const payload = route.request().postDataJSON() as SavedPayload;
      writes.push(payload);
      saved = { version: payload.version + 1, nodes: payload.nodes, edges: payload.edges };
      await route.fulfill({ json: {} });
      return;
    }
    await route.fulfill({ json: saved });
  });

  return { writes };
}

async function openDependencies(page: Page) {
  await page.setViewportSize(DESKTOP);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  // From here on every page load restores the session with POST /api/v1/auth/refresh (the app
  // asks for a new token on boot). The route is added only after the sign-in submit, because a
  // mocked refresh before it would sign the fresh browser context in and the login form would
  // never show.
  await page.route(/\/api\/v1\/auth\/refresh$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });

  await page.getByRole("link", { name: "Dependencies", exact: true }).click();
  await expect(page).toHaveURL(/\/dependency-manager$/);
  await expect(page.locator(".react-flow")).toBeVisible({ timeout: 15000 });
  await expect(page.locator(".react-flow__node-serverNode")).toHaveCount(2, { timeout: 15000 });
  await expect(page.locator(".react-flow__node-externalServiceNode")).toHaveCount(2, { timeout: 15000 });
  // A count also counts hidden nodes: React Flow renders a box hidden until it has measured it.
  await waitForEveryNodeVisible(page);
  // Let the first fitView settle so every box is measured on the same layout.
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

/** Every box on the canvas is drawn; a position read before that is a box nobody has measured. */
async function waitForEveryNodeVisible(page: Page): Promise<void> {
  await expect.poll(async () => page.evaluate(() => {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(".react-flow__node"));
    return nodes.filter((element) => getComputedStyle(element).visibility === "hidden").length;
  }), { timeout: 15000, message: "every box on the canvas is drawn" }).toBe(0);
}

/**
 * Reads the boxes once they are drawn. Rearrange drops the size React Flow measured for a box,
 * so every box is drawn hidden until it is measured again; while hidden, an application is placed
 * at the corner of its server. That place is nobody's place, so it is not read here.
 */
async function readDrawnNodes(page: Page): Promise<NodeReading[]> {
  await waitForEveryNodeVisible(page);
  return readNodes(page);
}

/** Every node on the canvas, measured in flow coordinates (viewport transform undone). */
async function readNodes(page: Page): Promise<NodeReading[]> {
  return page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>(".react-flow");
    const viewport = document.querySelector<HTMLElement>(".react-flow__viewport");
    if (!pane || !viewport) return [];
    const origin = pane.getBoundingClientRect();
    const transform = getComputedStyle(viewport).transform;
    const matrix = transform && transform !== "none" ? new DOMMatrixReadOnly(transform) : null;
    const scale = matrix && matrix.a ? matrix.a : 1;
    const tx = matrix ? matrix.e : 0;
    const ty = matrix ? matrix.f : 0;
    return Array.from(document.querySelectorAll<HTMLElement>(".react-flow__node")).map((element) => {
      const rect = element.getBoundingClientRect();
      const classes = element.className.split(/\s+/);
      const typeClass = classes.find((name) => name.startsWith("react-flow__node-"));
      return {
        id: element.getAttribute("data-id") ?? "",
        type: typeClass ? typeClass.replace("react-flow__node-", "") : "",
        box: {
          x: (rect.left - origin.left - tx) / scale,
          y: (rect.top - origin.top - ty) / scale,
          width: rect.width / scale,
          height: rect.height / scale,
        },
      };
    });
  });
}

function intersects(left: Box, right: Box, epsilon = 1): boolean {
  return left.x < right.x + right.width - epsilon
    && left.x + left.width > right.x + epsilon
    && left.y < right.y + right.height - epsilon
    && left.y + left.height > right.y + epsilon;
}

function contains(outer: Box, inner: Box, tolerance = 1.5): boolean {
  return inner.x >= outer.x - tolerance
    && inner.y >= outer.y - tolerance
    && inner.x + inner.width <= outer.x + outer.width + tolerance
    && inner.y + inner.height <= outer.y + outer.height + tolerance;
}

function formatBox(box: Box): string {
  return `x=${box.x.toFixed(1)} y=${box.y.toFixed(1)} w=${box.width.toFixed(1)} h=${box.height.toFixed(1)}`;
}

/** A box that covers another, or an external service that is not in the column beside the boxes. */
function canvasProblems(readings: NodeReading[]): string[] {
  const problems: string[] = [];
  const boxes = readings.filter((reading) => BOX_TYPES.has(reading.type));
  const externals = readings.filter((reading) => reading.type === "externalServiceNode");
  if (boxes.length === 0) problems.push("no box on the canvas");
  if (externals.length === 0) problems.push("no external service on the canvas");

  boxes.forEach((box, index) => {
    for (const other of boxes.slice(index + 1)) {
      if (!intersects(box.box, other.box)) continue;
      if (contains(box.box, other.box) || contains(other.box, box.box)) continue;
      problems.push(`${box.id} [${formatBox(box.box)}] covers ${other.id} [${formatBox(other.box)}]`);
    }
  });

  const farthestRight = Math.max(0, ...boxes.map((box) => box.box.x + box.box.width));
  const columnX = farthestRight + COLUMN_GAP;
  externals.forEach((external, index) => {
    for (const box of boxes) {
      if (intersects(external.box, box.box)) {
        problems.push(`${external.id} [${formatBox(external.box)}] covers ${box.id} [${formatBox(box.box)}]`);
      }
    }
    if (Math.abs(external.box.x - columnX) > TOLERANCE) {
      problems.push(`${external.id} stands at x ${external.box.x.toFixed(1)}, expected the column at ${columnX.toFixed(1)}`);
    }
    const expectedY = 120 + index * 110;
    if (Math.abs(external.box.y - expectedY) > TOLERANCE) {
      problems.push(`${external.id} stands at y ${external.box.y.toFixed(1)}, expected row ${expectedY}`);
    }
  });
  externals.forEach((external, index) => {
    for (const other of externals.slice(index + 1)) {
      if (intersects(external.box, other.box)) {
        problems.push(`${external.id} [${formatBox(external.box)}] covers ${other.id} [${formatBox(other.box)}]`);
      }
    }
  });

  return problems;
}

async function flowPosition(page: Page, nodeId: string): Promise<{ x: number; y: number }> {
  const reading = (await readNodes(page)).find((node) => node.id === nodeId);
  expect(reading, `node ${nodeId} is on the canvas`).toBeTruthy();
  return { x: reading!.box.x, y: reading!.box.y };
}

async function dragNode(
  page: Page,
  nodeId: string,
  deltaX: number,
  deltaY: number,
  grab: { x: number; y: number } = { x: 0.5, y: 0.5 },
) {
  const node = page.locator(`.react-flow__node[data-id="${nodeId}"]`).first();
  const box = await node.boundingBox();
  expect(box, `node ${nodeId} has a layout box`).toBeTruthy();
  const startX = box!.x + box!.width * grab.x;
  const startY = box!.y + box!.height * grab.y;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + deltaX, startY + deltaY, { steps: 12 });
  await page.mouse.up();
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

/** Width of the canvas pane; the details panel narrows it while it is open. */
async function canvasPaneWidth(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelector<HTMLElement>(".react-flow")?.getBoundingClientRect().width ?? 0);
}

/**
 * A selection opens the details panel, which narrows the canvas pane so the external column is
 * covered and the next drag cannot reach its node. Close it again, and wait for the pane to get
 * its width back.
 */
async function closeDetailsPanel(page: Page, canvasWidth: number) {
  const close = page.getByRole("button", { name: "Close panel" });
  if (!(await close.isVisible())) return;
  await close.click();
  await expect.poll(() => canvasPaneWidth(page), { timeout: 5000 }).toBeGreaterThanOrEqual(canvasWidth - 1);
}

async function dragHandle(page: Page, from: string, to: string) {
  const sourceHandle = page.locator(`.react-flow__node[data-id="${from}"] .react-flow__handle.source`).first();
  const targetHandle = page.locator(`.react-flow__node[data-id="${to}"] .react-flow__handle.target`).first();
  const fromBox = await sourceHandle.boundingBox();
  const toBox = await targetHandle.boundingBox();
  expect(fromBox, `${from} draws a source handle a drag can start at`).toBeTruthy();
  expect(toBox, `${to} draws a target handle`).toBeTruthy();

  await page.mouse.move(fromBox!.x + fromBox!.width / 2, fromBox!.y + fromBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(toBox!.x + toBox!.width / 2, toBox!.y + toBox!.height / 2, { steps: 20 });
  await page.mouse.up();
}

async function saveNetwork(page: Page) {
  await page.getByRole("button", { name: /Save Network State/ }).click();
  await expect(page.getByText(/Network state saved/)).toBeVisible({ timeout: 15000 });
}

test.describe("External services stand in their own column beside the farthest server", () => {
  test("opening the page puts every external service in the column and no box covers another", async ({ page }) => {
    await mockApi(page);
    await openDependencies(page);

    await expect.poll(async () => canvasProblems(await readNodes(page)), { timeout: 5000 }).toEqual([]);

    const readings = await readNodes(page);
    const externals = readings.filter((reading) => reading.type === "externalServiceNode");
    const boxes = readings.filter((reading) => BOX_TYPES.has(reading.type));
    const farthestRight = Math.max(...boxes.map((box) => box.box.x + box.box.width));
    expect(externals).toHaveLength(2);
    for (const external of externals) {
      expect(Math.abs(external.box.x - (farthestRight + COLUMN_GAP))).toBeLessThan(TOLERANCE);
    }
    expect(Math.abs(externals[0].box.x - externals[1].box.x)).toBeLessThan(TOLERANCE);
    expect(externals[1].box.y).toBeGreaterThan(externals[0].box.y);
    expect(intersects(externals[0].box, externals[1].box)).toBe(false);
  });

  test("a moved external service keeps its saved place after a reload", async ({ page }) => {
    const { writes } = await mockApi(page);
    await openDependencies(page);
    const before = await flowPosition(page, "external-svc-stripe");

    await dragNode(page, "external-svc-stripe", 160, 220);
    const moved = await flowPosition(page, "external-svc-stripe");
    expect(moved.x, "the drag moved the node").not.toBeCloseTo(before.x, 0);
    expect(writes, "nothing is stored before Save").toHaveLength(0);

    await saveNetwork(page);
    expect(writes).toHaveLength(1);
    const stored = writes[0].nodes.find((node) => node.nodeType === "external" && node.referenceId === "svc-stripe");
    expect(stored, "the save carries the external node with its service id as reference").toBeTruthy();
    expect(Math.abs(stored!.x - moved.x), "the saved x is the place on the canvas").toBeLessThan(TOLERANCE);
    expect(Math.abs(stored!.y - moved.y), "the saved y is the place on the canvas").toBeLessThan(TOLERANCE);

    await page.reload();
    await expect(page.locator(".react-flow")).toBeVisible({ timeout: 15000 });
    await expect(page.locator(".react-flow__node-externalServiceNode")).toHaveCount(2, { timeout: 15000 });
    await waitForEveryNodeVisible(page);

    const after = await flowPosition(page, "external-svc-stripe");
    expect(Math.abs(after.x - moved.x), "the saved place comes back after a reload").toBeLessThan(TOLERANCE);
    expect(Math.abs(after.y - moved.y), "the saved place comes back after a reload").toBeLessThan(TOLERANCE);
  });

  test("Rearrange lays the boxes out again, stores nothing until Save and the places survive a reload", async ({ page }) => {
    const { writes } = await mockApi(page);
    await openDependencies(page);

    // Mess the canvas the way dragging does: a server on top of the other, both external services
    // over the servers. A server box is grabbed at its top-left corner (its header), not at its
    // centre, which would grab an application inside it.
    const canvasWidth = await canvasPaneWidth(page);
    await dragNode(page, "srv-b", -420, 0, { x: 0.08, y: 0.06 });
    await closeDetailsPanel(page, canvasWidth);
    await dragNode(page, "external-svc-stripe", -760, 180);
    await closeDetailsPanel(page, canvasWidth);
    await dragNode(page, "external-svc-mail", -760, 240);
    await closeDetailsPanel(page, canvasWidth);
    const messed = canvasProblems(await readNodes(page));
    expect(messed.length, `precondition: the dragged canvas has a box covering another (${messed.join("; ")})`).toBeGreaterThan(0);
    expect(
      messed.some((problem) => problem.includes(" covers ")),
      `precondition: a dragged box covers another box (${messed.join("; ")})`,
    ).toBe(true);

    await page.getByRole("button", { name: /rearrange/i }).click();

    await expect.poll(async () => canvasProblems(await readNodes(page)), { timeout: 5000 }).toEqual([]);
    const arranged = new Map((await readDrawnNodes(page)).map((reading) => [reading.id, reading.box]));
    expect(writes, "Rearrange stores nothing before Save").toHaveLength(0);

    await saveNetwork(page);
    expect(writes).toHaveLength(1);

    await page.reload();
    await expect(page.locator(".react-flow")).toBeVisible({ timeout: 15000 });
    await expect(page.locator(".react-flow__node-externalServiceNode")).toHaveCount(2, { timeout: 15000 });
    await waitForEveryNodeVisible(page);

    const reloaded = await readNodes(page);
    for (const reading of reloaded) {
      const placed = arranged.get(reading.id);
      expect(placed, `${reading.id} is still on the canvas after the reload`).toBeTruthy();
      expect(Math.abs(reading.box.x - placed!.x), `${reading.id} keeps its x after a reload`).toBeLessThan(TOLERANCE);
      expect(Math.abs(reading.box.y - placed!.y), `${reading.id} keeps its y after a reload`).toBeLessThan(TOLERANCE);
    }
    expect(canvasProblems(reloaded)).toEqual([]);
  });

  test("a drag from one external service to another ends in the refusal message and draws no line", async ({ page }) => {
    await mockApi(page);
    await openDependencies(page);
    const edgesBefore = await page.locator(".react-flow__edge").count();

    await dragHandle(page, "external-svc-stripe", "external-svc-mail");

    await expect(page.getByText(TWO_EXTERNALS)).toBeVisible({ timeout: 10000 });
    await expect.poll(() => page.locator(".react-flow__edge").count(), { timeout: 5000 }).toBe(edgesBefore);
  });
});
