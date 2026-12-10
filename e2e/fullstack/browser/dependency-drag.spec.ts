import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { loginAs } from "../../fixtures/actors";
import { backend, loginActor, type Session } from "../../fixtures/throwaway";

/**
 * The bootstrap seeds servers but no applications, so a fresh database has no application node
 * to connect. This suite used to rely on applications that other specs (or earlier local runs)
 * had left behind, which made it pass on a reused volume and fail on every clean CI stack.
 * It now creates the two applications it connects. The API has no application delete, so they
 * stay; the unique names keep repeated runs from colliding.
 */
type Fixture = { source: { id: string; name: string }; target: { id: string; name: string } };
type Connection = { sourceAppId: string; targetAppId: string | null; externalServiceId: string | null };

let fixture: Fixture;
let owner: Session;
let originalConnections: string[];

async function connections(request: APIRequestContext): Promise<Connection[]> {
  const response = await request.get(`${backend}/api/v1/topology/map`, { headers: owner.headers });
  expect(response.status()).toBe(200);
  const body = await response.json() as { connections?: Connection[] };
  return body.connections ?? [];
}

const connectionKeys = (items: Connection[]) =>
  items.map((item) => `${item.sourceAppId}>${item.targetAppId ?? item.externalServiceId ?? ""}`).sort();

async function createApplication(request: APIRequestContext, serverId: string, name: string, port: number) {
  const response = await request.post(`${backend}/api/v1/Applications`, {
    headers: owner.headers,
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

async function openCanvas(page: Page): Promise<void> {
  await loginAs(page, "owner");
  await page.goto("/dependency-manager");
  await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
  await expect(appNode(page, fixture.source.name)).toBeVisible({ timeout: 20_000 });
  await expect(appNode(page, fixture.target.name)).toBeVisible({ timeout: 20_000 });
}

const appNode = (page: Page, name: string) =>
  page.locator(".react-flow__node-appNode").filter({ hasText: name }).first();

async function nodeId(page: Page, name: string): Promise<string> {
  const id = await appNode(page, name).getAttribute("data-id");
  expect(id, `node id of ${name}`).toBeTruthy();
  return id!;
}

async function edgeCount(page: Page): Promise<number> {
  return page.locator(".react-flow__edge").count();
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

async function saveNetwork(page: Page): Promise<void> {
  await page.getByRole("button", { name: /Save Network State/ }).click();
  await expect(page.getByText(/Network state saved/)).toBeVisible({ timeout: 20_000 });
}

test.describe("Dependency manager: connect, save, reload", () => {
  test.describe.configure({ mode: "serial" });
  test.setTimeout(120_000);

  test.beforeAll(async ({ request }) => {
    owner = await loginActor(request, "owner");
    const servers = await request.get(`${backend}/api/v1/Servers?view=mine&limit=1`, { headers: owner.headers });
    expect(servers.status()).toBe(200);
    const serverId = ((await servers.json()) as { items?: { id: string }[] }).items?.[0]?.id;
    expect(serverId, "precondition: the bootstrap seeded a server").toBeTruthy();

    const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    // A server cannot host two mappings on one port, so each run picks fresh ports.
    const port = 20000 + Math.floor(Math.random() * 9000);
    fixture = {
      source: await createApplication(request, serverId!, `drag-src-${stamp}`, port),
      target: await createApplication(request, serverId!, `drag-dst-${stamp}`, port + 1),
    };
    originalConnections = connectionKeys(await connections(request));
  });

  test("connects two application nodes and the edge survives a reload", async ({ page, request }) => {
    await openCanvas(page);
    const before = await edgeCount(page);

    await dragHandle(page, await nodeId(page, fixture.source.name), await nodeId(page, fixture.target.name));
    await expect.poll(() => edgeCount(page), { timeout: 10_000 }).toBe(before + 1);

    await saveNetwork(page);
    expect(connectionKeys(await connections(request)), "the saved set is the original plus this edge")
      .toEqual([...originalConnections, `${fixture.source.id}>${fixture.target.id}`].sort());

    await page.reload();
    await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => edgeCount(page), { timeout: 20_000 }).toBe(before + 1);
  });

  test("removes an edge and the removal survives a reload", async ({ page, request }) => {
    await openCanvas(page);

    // The previous test saved one edge; remove exactly that one.
    const before = await edgeCount(page);
    expect(before).toBeGreaterThan(0);

    // The control is rendered for every edge but kept invisible and non-interactive until its
    // own edge is hovered, so the click is dispatched on the button itself. New edges are
    // appended, so the last control belongs to the edge the previous test drew; the API check
    // below fails if a different edge was removed.
    await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll("button"))
        .filter((button) => button.getAttribute("title") === "Remove Connection");
      const last = buttons[buttons.length - 1];
      if (!last) throw new Error("no remove control");
      last.parentElement?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      last.click();
    });
    await expect.poll(() => edgeCount(page), { timeout: 15_000 }).toBe(before - 1);

    await saveNetwork(page);
    expect(connectionKeys(await connections(request)), "only this suite's edge was removed")
      .toEqual(originalConnections);

    await page.reload();
    await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => edgeCount(page), { timeout: 20_000 }).toBe(before - 1);
  });

  test("keeps a dropped external service on the canvas across a refetch", async ({ page }) => {
    await openCanvas(page);
    await page.getByRole("button", { name: /App Palette/ }).click();

    const item = page.locator("[data-external-service-id]").first();
    await expect(item).toBeVisible({ timeout: 20_000 });
    const serviceId = await item.getAttribute("data-external-service-id");
    expect(serviceId).toBeTruthy();

    const before = await page.getByTestId("external-service-node").count();
    await page.evaluate((id) => {
      const pane = document.querySelector(".react-flow__pane");
      if (!pane) throw new Error("canvas pane missing");
      const box = pane.getBoundingClientRect();
      const dataTransfer = new DataTransfer();
      dataTransfer.setData("external-service/reactflow", id);
      const options = {
        bubbles: true, cancelable: true,
        clientX: box.x + box.width / 2,
        clientY: box.y + box.height * 0.75,
        dataTransfer,
      };
      pane.dispatchEvent(new DragEvent("dragover", options));
      pane.dispatchEvent(new DragEvent("drop", options));
    }, serviceId!);

    await expect(page.getByTestId("external-service-node")).toHaveCount(before + 1, { timeout: 20_000 });

    // The node exists only in local state until a save succeeds, so a refetch is what proves the
    // graph query keeps it instead of rebuilding the canvas from the server payload alone.
    await page.getByRole("button", { name: /Auto-Map from DB/ }).click();
    await expect(page.getByTestId("external-service-node")).toHaveCount(before + 1, { timeout: 20_000 });

    // Saving is deliberately not asserted here: see the journal entry for the 400 that a save of
    // a dropped external service currently returns.
    await expect(page.getByTestId("external-service-node")).toBeVisible();
  });
});
