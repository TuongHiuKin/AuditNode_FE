import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import {
  backend,
  createDatacenter,
  createServer,
  loginUi,
  newSession,
  type Session,
} from "../../fixtures/throwaway";

/**
 * The dependency graph is drawn on every visit to the page, and Save never makes a drawn box, a
 * dropped application or a drawn connection disappear.
 *
 * The default query client keeps a graph fresh for five minutes (src/app/App.tsx), so a second
 * visit inside that window used to show an empty canvas, and a save from that canvas carried
 * version 0 and came back 409. Both specs use their own throwaway account, server and three
 * applications: two the saved graph names and one that is only in the palette.
 */

type StateNode = {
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

type StateEdge = {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  sourceHandle: string;
  targetHandle: string;
  edgeType: string;
  label: string;
  referenceId: string | null;
};

type TopologyState = { version: number; nodes: StateNode[]; edges: StateEdge[] };

type FixtureApp = { name: string; portMappingId: string };

type Owner = Awaited<ReturnType<typeof newSession>>;

type Fixture = {
  owner: Owner;
  serverId: string;
  source: FixtureApp;
  target: FixtureApp;
  boxed: FixtureApp;
};

async function stateOf(request: APIRequestContext, session: Session): Promise<TopologyState> {
  const response = await request.get(`${backend}/api/v1/topology/state`, { headers: session.headers });
  expect(response.status(), "precondition: read graph state").toBe(200);
  return await response.json() as TopologyState;
}

async function createApplication(request: APIRequestContext, session: Session, serverId: string, name: string, port: number) {
  const response = await request.post(`${backend}/api/v1/Applications`, {
    headers: session.headers,
    data: {
      appCode: name.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 40),
      appName: name,
      ownerTeam: "Platform",
      risk: "LOW",
      deployment: { serverId, portNumber: port, protocol: "HTTPS" },
      labels: [],
    },
  });
  expect(response.status(), `precondition: create application ${name}`).toBe(201);
  const body = await response.json() as { id: string };
  return { id: body.id, name };
}

/** The deployment row a fresh application got on the server: its node id on the canvas. */
async function portMappingOf(request: APIRequestContext, session: Session, serverId: string, appId: string) {
  const response = await request.get(`${backend}/api/v1/Infrastructure/servers/${serverId}/deployed-apps`, { headers: session.headers });
  expect(response.status(), "precondition: deployed apps of the server").toBe(200);
  const rows = await response.json() as { items?: { appId: string; portMappingId: string }[] } | { appId: string; portMappingId: string }[];
  const list = Array.isArray(rows) ? rows : rows.items ?? [];
  const mapping = list.find((row) => row.appId === appId);
  expect(mapping?.portMappingId, `precondition: port mapping of ${appId}`).toBeTruthy();
  return mapping!.portMappingId;
}

/**
 * A saved graph that already holds the server and two of its applications, and reports version 1
 * to the page. The third application is not in the saved graph, so it is only reachable through
 * the palette, like an application the operator adds to a graph that was laid out before.
 */
async function seededGraph(request: APIRequestContext, tag: string): Promise<Fixture> {
  const owner = await newSession(request, tag);
  const datacenter = await createDatacenter(request, owner);
  const server = await createServer(request, owner, datacenter.id, { hostname: `${tag}-server` });

  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const basePort = 20000 + Math.floor(Math.random() * 30000);
  const sourceApp = await createApplication(request, owner, server.id, `${tag}-src-${stamp}`, basePort);
  const targetApp = await createApplication(request, owner, server.id, `${tag}-dst-${stamp}`, basePort + 1);
  const boxedApp = await createApplication(request, owner, server.id, `${tag}-boxed-${stamp}`, basePort + 2);

  const sourceMappingId = await portMappingOf(request, owner, server.id, sourceApp.id);
  const targetMappingId = await portMappingOf(request, owner, server.id, targetApp.id);
  const boxedMappingId = await portMappingOf(request, owner, server.id, boxedApp.id);

  const current = await stateOf(request, owner);
  const seeded = await request.put(`${backend}/api/v1/topology/state`, {
    headers: owner.headers,
    data: {
      version: current.version,
      nodes: [
        { id: server.id, nodeType: "server", label: server.hostname, x: 100, y: 100, width: 300, height: 200, parentNodeId: null, referenceId: server.id },
        { id: sourceMappingId, nodeType: "application", label: sourceApp.name, x: 40, y: 60, width: null, height: null, parentNodeId: server.id, referenceId: sourceMappingId },
        { id: targetMappingId, nodeType: "application", label: targetApp.name, x: 40, y: 120, width: null, height: null, parentNodeId: server.id, referenceId: targetMappingId },
      ],
      edges: [],
      dependencies: [],
    },
  });
  expect(seeded.status(), `precondition: saved graph state: ${await seeded.text()}`).toBe(204);

  return {
    owner,
    serverId: server.id,
    source: { name: sourceApp.name, portMappingId: sourceMappingId },
    target: { name: targetApp.name, portMappingId: targetMappingId },
    boxed: { name: boxedApp.name, portMappingId: boxedMappingId },
  };
}

/** Saves the same graph again from outside the page, which moves the version on the server. */
async function raiseVersion(request: APIRequestContext, owner: Session): Promise<number> {
  const current = await stateOf(request, owner);
  const response = await request.put(`${backend}/api/v1/topology/state`, {
    headers: owner.headers,
    data: { version: current.version, nodes: current.nodes, edges: current.edges, dependencies: [] },
  });
  return response.status();
}

const appNode = (page: Page, name: string) =>
  page.locator(".react-flow__node-appNode").filter({ hasText: name }).first();

async function nodeId(page: Page, name: string): Promise<string> {
  const id = await appNode(page, name).getAttribute("data-id");
  expect(id, `node id of ${name}`).toBeTruthy();
  return id!;
}

async function openDependencies(page: Page, owner: Owner): Promise<void> {
  await loginUi(page, owner.account);
  await page.goto("/dependency-manager");
  await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
}

/** Leaves the canvas for Inventory and comes back to Dependencies, the way a user does. */
async function visitInventoryAndBack(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Inventory" }).first().click();
  await expect(page).toHaveURL(/\/inventory/);
  // Wait for the Inventory page itself before the next click: a click on the sidebar link in the
  // same tick as the URL change can land before the page transition commits and navigate nowhere.
  await expect(page.getByRole("link", { name: "Applications", exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("link", { name: "Dependencies" }).first().click();
  await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
}

/**
 * Waits until this visit's graph is on the canvas: the answer has arrived and been applied (the
 * Save button is enabled only then) and the box a drag starts from is drawn and visible. A box
 * React Flow has not measured yet is drawn hidden, and a drag then grabs nothing.
 */
async function waitForThisVisit(page: Page, appName: string): Promise<void> {
  await expect(saveButton(page), "the graph of this visit is loaded").toBeEnabled({ timeout: 20_000 });
  await expect(appNode(page, appName), `${appName} is visible on this visit`).toBeVisible({ timeout: 20_000 });
}

/** Zooms the canvas out so a drawn box has room next to the boxes the graph drew. */
async function zoomOutCanvas(page: Page): Promise<void> {
  const zoomOut = page.locator(".react-flow__controls-zoomout");
  for (let click = 0; click < 6; click += 1) await zoomOut.click();
  await expect.poll(async () => page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>(".react-flow__viewport");
    const match = /scale\(([0-9.]+)\)/.exec(viewport?.style.transform ?? "");
    return match ? Number(match[1]) : 1;
  }), { timeout: 10_000, message: "the canvas zoomed out" }).toBeLessThanOrEqual(0.75);
}

/** Draws a group box in the free top-right corner of the canvas. */
async function drawGroupBox(page: Page): Promise<void> {
  await page.locator('button[title="Add Group Box"]').click();
  const pane = await page.locator(".react-flow__pane").first().boundingBox();
  expect(pane, "the canvas has a box").toBeTruthy();
  const startX = pane!.x + pane!.width - 280;
  const startY = pane!.y + 40;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 200, startY + 220, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator(".react-flow__node-groupNode"), "the drawn group box is on the canvas").toHaveCount(1, { timeout: 10_000 });
}

async function groupBoxCentre(page: Page): Promise<{ x: number; y: number }> {
  const box = await page.locator(".react-flow__node-groupNode").first().boundingBox();
  expect(box, "the group box is drawn").toBeTruthy();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}

/** The palette drawer slides in from the left; an item that is on screen means it is open. */
async function openPalette(page: Page): Promise<void> {
  const item = page.locator('[draggable="true"]').first();
  const current = await item.boundingBox();
  if (current && current.x >= 0) return;
  await page.getByRole("button", { name: /App Palette/ }).click();
  await expect.poll(async () => (await item.boundingBox())?.x ?? -1, { timeout: 10_000, message: "the App Palette drawer opened" })
    .toBeGreaterThanOrEqual(0);
}

async function closePalette(page: Page): Promise<void> {
  const item = page.locator('[draggable="true"]').first();
  const current = await item.boundingBox();
  if (!current || current.x < 0) return;
  // The details panel is a second drawer with a close button of its own; search the palette's.
  const palette = page.getByRole("group", { name: "Palette items" }).locator("..");
  await palette.getByRole("button", { name: "Close", exact: true }).click();
  await expect.poll(async () => (await item.boundingBox())?.x ?? 0, { timeout: 10_000, message: "the App Palette drawer closed" })
    .toBeLessThan(0);
}

/**
 * Playwright's dragTo does not carry a DataTransfer into React Flow's onDrop, so dispatch the same
 * HTML5 drop event a real drag produces, with the payload the palette's drag start writes.
 */
async function dropApp(page: Page, app: FixtureApp, at: { x: number; y: number }): Promise<void> {
  await openPalette(page);
  const item = page.locator('[draggable="true"]').filter({ hasText: app.name }).first();
  await expect(item, `the palette lists ${app.name}`).toBeVisible({ timeout: 10_000 });
  await page.evaluate(({ x, y, id }) => {
    const pane = document.querySelector(".react-flow__pane");
    if (!pane) throw new Error("canvas pane missing");
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("application/reactflow", id);
    const options = { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer };
    pane.dispatchEvent(new DragEvent("dragover", options));
    pane.dispatchEvent(new DragEvent("drop", options));
  }, { x: at.x, y: at.y, id: app.portMappingId });
  await expect(appNode(page, app.name), `${app.name} is drawn on the canvas`).toBeVisible({ timeout: 10_000 });
}

/**
 * Puts an application on the canvas when the page did not draw it from the saved graph. The
 * revisit bug leaves the canvas empty, so this spec has to add the two seeded applications itself
 * before it can connect them; on a canvas that drew them this does nothing.
 */
async function ensureAppOnCanvas(page: Page, app: FixtureApp, at: { x: number; y: number }): Promise<void> {
  const drawn = await appNode(page, app.name).waitFor({ state: "visible", timeout: 5_000 }).then(() => true).catch(() => false);
  if (drawn) return;
  await dropApp(page, app, at);
  await closePalette(page);
}

async function dragHandle(page: Page, from: string, to: string): Promise<void> {
  const sourceHandle = page.locator(`.react-flow__node[data-id="${from}"] .react-flow__handle.source`).first();
  const targetHandle = page.locator(`.react-flow__node[data-id="${to}"] .react-flow__handle.target`).first();
  const fromBox = await sourceHandle.boundingBox();
  const toBox = await targetHandle.boundingBox();
  expect(fromBox, "source handle is rendered").toBeTruthy();
  expect(toBox, "target handle is rendered").toBeTruthy();

  await page.mouse.move(fromBox!.x + fromBox!.width / 2, fromBox!.y + fromBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(toBox!.x + toBox!.width / 2, toBox!.y + toBox!.height / 2, { steps: 20 });
  await page.mouse.up();
}

async function expectInsideGroupBox(page: Page, name: string): Promise<void> {
  const box = await page.locator(".react-flow__node-groupNode").first().boundingBox();
  const node = await appNode(page, name).boundingBox();
  expect(box, "the group box is drawn").toBeTruthy();
  expect(node, `${name} is drawn`).toBeTruthy();
  const inside = node!.x >= box!.x - 1
    && node!.y >= box!.y - 1
    && node!.x + node!.width <= box!.x + box!.width + 1
    && node!.y + node!.height <= box!.y + box!.height + 1;
  expect(
    inside,
    `${name} [${node!.x},${node!.y} ${node!.width}x${node!.height}] sits inside the group box [${box!.x},${box!.y} ${box!.width}x${box!.height}]`,
  ).toBe(true);
}

const statePut = (page: Page) => page.waitForResponse(
  (response) => response.url().includes("/api/v1/topology/state") && response.request().method() === "PUT",
  { timeout: 20_000 },
);

const stateGet = (page: Page) => page.waitForResponse(
  (response) => response.url().includes("/api/v1/topology/state") && response.request().method() === "GET",
  { timeout: 20_000 },
);

const saveButton = (page: Page) => page.getByRole("button", { name: /Save Network State/ });

test.describe("Dependency manager: revisit, draw, drop, connect, save", () => {
  test.setTimeout(120_000);

  test("draws the graph on every visit and keeps a drawn box, a dropped app and a connection after save and reload", async ({ page, request }) => {
    const data = await seededGraph(request, "revisit");
    await openDependencies(page, data.owner);
    await expect(appNode(page, data.source.name)).toBeVisible({ timeout: 20_000 });
    await expect(appNode(page, data.target.name)).toBeVisible({ timeout: 20_000 });

    for (let visit = 1; visit <= 3; visit += 1) {
      await visitInventoryAndBack(page);
      await expect(appNode(page, data.source.name), `visit ${visit}: the graph is drawn again`).toBeVisible({ timeout: 15_000 });
    }

    await waitForThisVisit(page, data.source.name);
    await dragHandle(page, await nodeId(page, data.source.name), await nodeId(page, data.target.name));
    await expect.poll(() => page.locator(".react-flow__edge").count(), { timeout: 10_000 }).toBe(1);

    await zoomOutCanvas(page);
    await drawGroupBox(page);
    // The open palette pushes the canvas aside, so read the box position after it is open.
    await openPalette(page);
    await dropApp(page, data.boxed, await groupBoxCentre(page));
    await closePalette(page);
    await expectInsideGroupBox(page, data.boxed.name);

    const saveAnswer = statePut(page);
    await saveButton(page).click();
    const answer = await saveAnswer;
    expect(answer.status(), "the save is accepted once the graph and its version are loaded").toBeLessThan(300);
    await expect(page.getByText(/Network state saved/).first()).toBeVisible({ timeout: 20_000 });

    await page.reload();
    await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(".react-flow__node-groupNode"), "the saved box is drawn after the reload").toHaveCount(1, { timeout: 20_000 });
    await expect(appNode(page, data.boxed.name), "the saved app is drawn after the reload").toBeVisible({ timeout: 20_000 });
    await expectInsideGroupBox(page, data.boxed.name);
    await expect(page.locator(".react-flow__edge"), "the saved connection is drawn once after the reload").toHaveCount(1, { timeout: 20_000 });

    const saved = await stateOf(request, data.owner);
    const box = saved.nodes.find((node) => node.nodeType === "group");
    expect(box, "the saved state holds the drawn group box").toBeTruthy();
    expect(saved.nodes.find((node) => node.referenceId === data.boxed.portMappingId)?.parentNodeId, "the saved app names the box as its parent").toBe(box!.id);
    expect(saved.edges, "the saved state holds the one connection").toHaveLength(1);
  });

  test("keeps the new items and shows the conflict message when the version moved, and the second save stores them", async ({ page, request }) => {
    const data = await seededGraph(request, "conflict");
    await openDependencies(page, data.owner);
    await expect(appNode(page, data.source.name)).toBeVisible({ timeout: 20_000 });

    // The user leaves the canvas and comes back, then adds a connection, a box and an app.
    await visitInventoryAndBack(page);

    const pane = await page.locator(".react-flow__pane").first().boundingBox();
    expect(pane, "the canvas has a box").toBeTruthy();
    await ensureAppOnCanvas(page, data.source, { x: pane!.x + pane!.width * 0.45, y: pane!.y + pane!.height * 0.55 });
    await ensureAppOnCanvas(page, data.target, { x: pane!.x + pane!.width * 0.45, y: pane!.y + pane!.height * 0.78 });

    await waitForThisVisit(page, data.source.name);
    await dragHandle(page, await nodeId(page, data.source.name), await nodeId(page, data.target.name));
    await expect.poll(() => page.locator(".react-flow__edge").count(), { timeout: 10_000 }).toBe(1);

    await zoomOutCanvas(page);
    await drawGroupBox(page);
    // The open palette pushes the canvas aside, so read the box position after it is open.
    await openPalette(page);
    await dropApp(page, data.boxed, await groupBoxCentre(page));
    await closePalette(page);

    // Another request moves the version in between.
    expect(await raiseVersion(request, data.owner), "precondition: another request moved the version").toBe(204);

    const firstSave = statePut(page);
    const reloadAfterConflict = stateGet(page);
    await saveButton(page).click();
    const refusal = await firstSave;
    const putStatus = refusal.status();
    expect(putStatus, "the first save is refused by the version check").toBe(409);
    await reloadAfterConflict;

    await expect(
      page.locator(".react-flow__node-groupNode"),
      `after the ${putStatus} answer the group box drawn before the save must stay on the canvas`,
    ).toHaveCount(1, { timeout: 10_000 });
    await expect(
      appNode(page, data.boxed.name),
      `after the ${putStatus} answer the dropped app must stay on the canvas`,
    ).toBeVisible({ timeout: 10_000 });
    await expectInsideGroupBox(page, data.boxed.name);
    await expect(
      page.locator(".react-flow__edge"),
      `after the ${putStatus} answer the new connection must stay on the canvas`,
    ).toHaveCount(1, { timeout: 10_000 });
    await expect(
      page.getByText(/changed elsewhere/i).first(),
      "the conflict message stays on screen until it is closed",
    ).toBeVisible({ timeout: 10_000 });

    const secondSave = statePut(page);
    await saveButton(page).click();
    const accepted = await secondSave;
    expect(accepted.status(), "the second save after the conflict is accepted").toBeLessThan(300);
    await expect(page.getByText(/Network state saved/).first()).toBeVisible({ timeout: 20_000 });

    const saved = await stateOf(request, data.owner);
    const box = saved.nodes.find((node) => node.nodeType === "group");
    expect(box, "the second save stores the drawn group box").toBeTruthy();
    expect(saved.nodes.find((node) => node.referenceId === data.boxed.portMappingId)?.parentNodeId, "the second save stores the app inside the box").toBe(box!.id);
    expect(saved.edges, "the second save stores the new connection").toHaveLength(1);

    await page.reload();
    await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(".react-flow__node-groupNode"), "the saved box is drawn after the reload").toHaveCount(1, { timeout: 20_000 });
    await expectInsideGroupBox(page, data.boxed.name);
    await expect(page.locator(".react-flow__edge"), "the saved connection is drawn once after the reload").toHaveCount(1, { timeout: 20_000 });
  });
});
