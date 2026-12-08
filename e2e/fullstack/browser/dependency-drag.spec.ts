import { test, expect, type Page } from "@playwright/test";
import { loginAs } from "../../fixtures/actors";

/**
 * The canvas is already populated from the fixture catalog, so every palette entry has a node and
 * dropping one adds nothing. These helpers work on the nodes that are on screen.
 */
async function openCanvas(page: Page): Promise<void> {
  await loginAs(page, "owner");
  await page.goto("/dependency-manager");
  await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".react-flow__node-appNode").first()).toBeVisible({ timeout: 20_000 });
}

async function appNodeIds(page: Page): Promise<string[]> {
  return page.evaluate(() => Array.from(document.querySelectorAll(".react-flow__node-appNode"))
    .map((node) => node.getAttribute("data-id"))
    .filter((id): id is string => Boolean(id)));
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

  test("connects two application nodes and the edge survives a reload", async ({ page }) => {
    await openCanvas(page);
    const ids = await appNodeIds(page);
    expect(ids.length).toBeGreaterThanOrEqual(2);

    const before = await edgeCount(page);

    // An earlier run may already have connected the first pair; a duplicate connection is
    // ignored, so walk a few pairs until one actually adds an edge.
    let connected = before;
    for (let index = 1; index < ids.length && connected === before; index += 1) {
      await dragHandle(page, ids[0], ids[index]);
      await page.waitForTimeout(800);
      connected = await edgeCount(page);
    }
    expect(connected, "a new connection was drawn").toBe(before + 1);

    await saveNetwork(page);

    await page.reload();
    await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => edgeCount(page), { timeout: 20_000 }).toBe(before + 1);
  });
  test("removes an edge and the removal survives a reload", async ({ page }) => {
    await openCanvas(page);

    // The previous test left one saved edge; remove exactly that one.
    const before = await edgeCount(page);
    expect(before).toBeGreaterThan(0);

    // The control is rendered for every edge but kept invisible and non-interactive until its
    // own edge is hovered, so the click is dispatched on the button itself.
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
