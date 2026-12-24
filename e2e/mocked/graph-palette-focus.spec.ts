import { test, expect, type Page } from "@playwright/test";

/**
 * Review follow-ups for the App Palette on the Dependencies page: a closed palette stays out
 * of the tab order and out of the accessibility tree, closing it from the inside returns focus
 * to its toggle, an open palette keeps the filter bar usable at tablet and phone widths, and
 * opening or closing it never moves the canvas viewport.
 */

const DESKTOP = { width: 1440, height: 900 };
const TABLET = { width: 1024, height: 768 };
const PHONE = { width: 390, height: 844 };

const emptyPage = { items: [], nextCursor: null, hasNextPage: false };

type Box = { x: number; y: number; width: number; height: number };

async function mockApi(page: Page, externalServices: unknown[] = []) {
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
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) =>
    route.fulfill({ json: externalServices }),
  );
  await page.route(/\/api\/v1\/topology\/state(?:\?|$)/, (route) =>
    route.fulfill({ json: { version: 0, nodes: [], edges: [] } }),
  );
  await page.route(/\/api\/v1\/topology\/map/, (route) =>
    route.fulfill({ json: { servers: [], connections: [] } }),
  );
  await page.route(/\/api\/v1\/frames/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
}

async function waitForSidebarLayout(page: Page, width: number) {
  if (width < 768) {
    await expect
      .poll(
        () =>
          page
            .locator("#app-sidebar")
            .evaluate((element) => element.getBoundingClientRect().right),
        { timeout: 5000 },
      )
      .toBeLessThanOrEqual(0);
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
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

async function openDependencyCanvas(
  page: Page,
  viewport: { width: number; height: number },
  externalServices: unknown[] = [],
) {
  await page.setViewportSize(DESKTOP);
  await mockApi(page, externalServices);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });

  await page.getByRole("link", { name: "Dependencies", exact: true }).click();
  await expect(page).toHaveURL(/\/dependency-manager$/);
  await expect(page.locator(".react-flow")).toBeVisible({ timeout: 15000 });

  if (viewport.width !== DESKTOP.width || viewport.height !== DESKTOP.height) {
    await page.setViewportSize(viewport);
    await waitForSidebarLayout(page, viewport.width);
  }
  await expect(page.getByRole("button", { name: "+ App Palette" })).toBeVisible();
}

type BarGeometry = {
  error: string | null;
  bar: Box;
  controls: { name: string; box: Box; hitBy: string | null }[];
  palette: Box | null;
};

async function readBarAndControls(page: Page): Promise<BarGeometry> {
  return page.evaluate(() => {
    const empty = {
      error: null as string | null,
      bar: { x: 0, y: 0, width: 0, height: 0 },
      controls: [] as { name: string; box: Box; hitBy: string | null }[],
      palette: null as Box | null,
    };
    const norm = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
    const toBox = (el: Element): Box => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    };
    const describe = (el: Element | null): string => {
      if (!el) return "nothing";
      const labelled = el.getAttribute("aria-label") ?? el.getAttribute("title") ?? norm(el.textContent);
      return `${el.tagName.toLowerCase()}${labelled ? ` "${labelled.slice(0, 40)}"` : ""}`;
    };
    const flow = document.querySelector(".react-flow");
    if (!flow) return { ...empty, error: "no graph canvas on the page" };
    const toggle = Array.from(document.querySelectorAll<HTMLElement>("button")).find(
      (button) => norm(button.textContent) === "+ App Palette",
    );
    if (!toggle) return { ...empty, error: "no palette toggle" };
    let bar: Element | null = toggle.parentElement;
    while (bar && !bar.contains(flow) && !(bar.parentElement && bar.parentElement.contains(flow))) {
      bar = bar.parentElement;
    }
    if (!bar || bar.contains(flow)) return { ...empty, error: "the filter bar is not above the canvas row" };
    const barBox = toBox(bar);
    const controls = Array.from(bar.querySelectorAll<HTMLElement>("button, input, select, [role='button']"))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .map((el) => {
        const box = toBox(el);
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        const hit = !!top && (top === el || el.contains(top));
        const name = el.getAttribute("aria-label") ?? el.getAttribute("title") ?? norm(el.textContent);
        return { name, box, hitBy: hit ? null : describe(top) };
      });
    const list = document.querySelector<HTMLElement>('[role="group"][aria-label="Palette items"]');
    const panel = list?.parentElement ?? null;
    return {
      ...empty,
      bar: barBox,
      controls,
      palette: panel ? toBox(panel) : null,
    };
  });
}

/**
 * Waits until the palette drawer has come to rest. It slides in over 300 ms, and its box is
 * already at x >= 0 while it is still travelling: measured in Chromium and WebKit, the first
 * non-negative x arrives at about 60 ms while the drawer only stands at 256 px after about
 * 320 ms. A fixed wait after that poll therefore measured a moving panel on a slower runner.
 */
async function waitForPaletteAtRest(page: Page): Promise<void> {
  const panel = page.locator('[role="group"][aria-label="Palette items"]').locator("..");
  let previous = await panel.boundingBox();
  let still = 0;
  await expect
    .poll(
      async () => {
        const current = await panel.boundingBox();
        const unchanged = !!current && !!previous
          && Math.abs(current.x - previous.x) < 0.5
          && Math.abs(current.y - previous.y) < 0.5
          && Math.abs(current.width - previous.width) < 0.5
          && Math.abs(current.height - previous.height) < 0.5;
        previous = current;
        still = unchanged ? still + 1 : 0;
        return still >= 2;
      },
      { timeout: 5000, intervals: [80], message: "the App Palette came to rest" },
    )
    .toBe(true);
}

test.describe("Closed App Palette", () => {
  test("stays out of the tab order and out of the accessibility tree", async ({ page }) => {
    await openDependencyCanvas(page, DESKTOP);

    await expect(page.getByRole("group", { name: "Palette items" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Close", exact: true })).toHaveCount(0);
    await expect(page.locator('[aria-hidden="true"]').filter({ hasText: "App Palette" })).toHaveCount(1);
    await expect(page.locator("[inert]").filter({ hasText: "App Palette" })).toHaveCount(1);

    await page.evaluate(() => {
      document.body.tabIndex = -1;
      document.body.focus();
    });
    const reached: string[] = [];
    for (let step = 0; step < 60; step += 1) {
      await page.keyboard.press("Tab");
      const focused = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        if (!active || active === document.body) return null;
        const insideInert = Boolean(active.closest("[inert]"));
        const label =
          active.getAttribute("aria-label") ??
          active.getAttribute("title") ??
          (active.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40) ??
          active.tagName.toLowerCase();
        return { insideInert, label: `${active.tagName.toLowerCase()} "${label}"` };
      });
      if (!focused) break;
      if (focused.insideInert) reached.push(focused.label);
    }
    expect(reached, "keyboard focus reached an element of the closed palette").toEqual([]);
  });

  test("returns focus to the palette toggle when closed from inside the palette", async ({ page }) => {
    await openDependencyCanvas(page, DESKTOP);
    const toggle = page.getByRole("button", { name: "+ App Palette" });
    await toggle.click();
    await expect(page.getByRole("group", { name: "Palette items" })).toBeVisible();

    const closeButton = page.getByRole("button", { name: "Close", exact: true });
    await closeButton.focus();
    await page.keyboard.press("Enter");

    await expect(page.getByRole("group", { name: "Palette items" })).toHaveCount(0);
    await expect(toggle).toBeFocused();
  });
});

test.describe("Open App Palette at tablet and phone width", () => {
  for (const [size, viewport] of [
    ["tablet", TABLET],
    ["phone", PHONE],
  ] as const) {
    test(`at ${size} (${viewport.width}x${viewport.height}) keeps the filter bar uncovered and can be closed`, async ({
      page,
    }) => {
      await openDependencyCanvas(page, viewport);
      const toggle = page.getByRole("button", { name: "+ App Palette" });
      await toggle.click();
      const list = page.getByRole("group", { name: "Palette items" });
      await expect(list).toBeVisible();
      await expect
        .poll(async () => (await list.boundingBox())?.x ?? -1, { timeout: 5000 })
        .toBeGreaterThanOrEqual(0);
      await waitForPaletteAtRest(page);

      const geometry = await readBarAndControls(page);
      expect(geometry.error, geometry.error ?? "").toBeNull();
      const palette = geometry.palette as Box;
      const bar = geometry.bar as Box;
      const findings: string[] = [];
      if (palette.x < 0 || palette.x + palette.width > viewport.width) {
        findings.push(`the open palette leaves the ${viewport.width}px screen`);
      }
      if (
        Math.min(palette.x + palette.width, bar.x + bar.width) - Math.max(palette.x, bar.x) > 0.5 &&
        Math.min(palette.y + palette.height, bar.y + bar.height) - Math.max(palette.y, bar.y) > 0.5
      ) {
        findings.push("the open palette covers the filter bar");
      }
      for (const control of geometry.controls) {
        if (control.hitBy) {
          findings.push(`${control.name} is covered at its centre by ${control.hitBy}`);
        }
      }
      expect(findings, `problems with the open palette at ${viewport.width}x${viewport.height}`).toEqual([]);

      // At phone width the navigation drawer carries a close button of its own, so the
      // palette's close button is searched inside the palette.
      const closeButton = list
        .locator("..")
        .getByRole("button", { name: "Close", exact: true });
      await expect(closeButton).toBeVisible();
      await closeButton.click();
      await expect(list).toHaveCount(0);
      await expect(toggle).toBeVisible();
    });
  }
});

test.describe("Dropping from the open palette", () => {
  const services = [
    {
      id: "service-1",
      name: "Stripe API",
      kind: "payment",
      provider: "Stripe",
      endpoint: "api.stripe.com",
      port: 443,
      environment: "Production",
      dependentApplicationCount: 0,
    },
    {
      id: "service-2",
      name: "Twilio",
      kind: "messaging",
      provider: "Twilio",
      endpoint: "api.twilio.com",
      port: 443,
      environment: "Production",
      dependentApplicationCount: 0,
    },
  ];

  test("places the dropped service under the pointer on a moved palette and on a zoomed canvas", async ({
    page,
  }) => {
    await openDependencyCanvas(page, DESKTOP, services);
    await page.getByRole("button", { name: "+ App Palette" }).click();
    const list = page.getByRole("group", { name: "Palette items" });
    await expect(list).toBeVisible();
    await expect(page.locator("[data-external-service-id]").first()).toBeVisible({ timeout: 5000 });
    await page.waitForTimeout(400);

    const dropService = async (serviceId: string, fractionFromRight: number) =>
      page.evaluate(
        ({ id, fraction }) => {
          const pane = document.querySelector<HTMLElement>(".react-flow__pane");
          const viewport = document.querySelector<HTMLElement>(".react-flow__viewport");
          if (!pane || !viewport) throw new Error("canvas pane missing");
          const box = pane.getBoundingClientRect();
          const point = {
            x: box.x + box.width * fraction,
            y: box.y + box.height / 2,
          };
          const numbers = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/
            .exec(viewport.style.transform)
            ?.slice(1)
            .map(Number);
          const [tx, ty, zoom] = numbers && numbers.length === 3 ? numbers : [0, 0, 1];
          const dataTransfer = new DataTransfer();
          dataTransfer.setData("external-service/reactflow", id);
          const options = {
            bubbles: true,
            cancelable: true,
            clientX: point.x,
            clientY: point.y,
            dataTransfer,
          };
          pane.dispatchEvent(new DragEvent("dragover", options));
          pane.dispatchEvent(new DragEvent("drop", options));
          // React Flow stores the node in flow coordinates; compare in that same frame so a
          // viewport refit after the first node appears cannot hide a wrong drop position.
          const expected = {
            x: (point.x - box.x - tx) / zoom - 110,
            y: (point.y - box.y - ty) / zoom - 30,
          };
          return { point, zoom, expected };
        },
        { id: serviceId, fraction: fractionFromRight },
      );

    const readNodeFlowPosition = async (name: string) =>
      page.evaluate((serviceName) => {
        const nodes = Array.from(
          document.querySelectorAll<HTMLElement>('[data-testid="external-service-node"]'),
        );
        const node = nodes.find((element) => (element.textContent ?? "").includes(serviceName));
        if (!node) return null;
        const wrapper = node.closest(".react-flow__node") as HTMLElement | null;
        const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(wrapper?.style.transform ?? "");
        return match ? { x: Number(match[1]), y: Number(match[2]) } : null;
      }, name);

    // The palette has moved into the canvas row and the canvas is pushed aside.
    const first = await dropService("service-1", 0.7);
    await expect(page.getByTestId("external-service-node")).toHaveCount(1, { timeout: 5000 });
    const firstPosition = await readNodeFlowPosition("Stripe API");
    expect(firstPosition, "the dropped service node has a flow position").not.toBeNull();
    expect(
      Math.abs(firstPosition!.x - first.expected.x),
      `flow x ${firstPosition!.x} against the drop point ${first.expected.x}`,
    ).toBeLessThanOrEqual(2);
    expect(Math.abs(firstPosition!.y - first.expected.y)).toBeLessThanOrEqual(2);

    // A zoomed canvas: the same mapping still lands the node under the drop point.
    await page.locator(".react-flow__controls-zoomout").click();
    await page.locator(".react-flow__controls-zoomout").click();
    await page.waitForTimeout(500);
    const second = await dropService("service-2", 0.5);
    expect(second.zoom).toBeGreaterThan(1);
    await expect(page.getByTestId("external-service-node")).toHaveCount(2, { timeout: 5000 });
    const secondPosition = await readNodeFlowPosition("Twilio");
    expect(secondPosition, "the dropped service node has a flow position").not.toBeNull();
    expect(
      Math.abs(secondPosition!.x - second.expected.x),
      `zoomed flow x ${secondPosition!.x} against the drop point ${second.expected.x} at zoom ${second.zoom}`,
    ).toBeLessThanOrEqual(2);
    expect(Math.abs(secondPosition!.y - second.expected.y)).toBeLessThanOrEqual(2);
  });
});

test.describe("App Palette movement leaves the canvas viewport alone", () => {
  test("opening and closing does not change zoom or position, and pushes the canvas aside while open", async ({
    page,
  }) => {
    await openDependencyCanvas(page, DESKTOP);
    const readViewport = () =>
      page.evaluate(() => {
        const viewport = document.querySelector<HTMLElement>(".react-flow__viewport");
        const flow = document.querySelector<HTMLElement>(".react-flow");
        if (!viewport || !flow) return null;
        const box = flow.getBoundingClientRect();
        return {
          transform: viewport.style.transform,
          canvasX: box.left,
          canvasWidth: box.width,
        };
      });

    const before = await readViewport();
    expect(before, "the canvas viewport is on the page").not.toBeNull();

    const toggle = page.getByRole("button", { name: "+ App Palette" });
    await toggle.click();
    await expect(page.getByRole("group", { name: "Palette items" })).toBeVisible();
    await page.waitForTimeout(400);
    const open = await readViewport();
    expect(open, "the canvas viewport is on the page").not.toBeNull();
    expect(open!.transform, "opening the palette changed the canvas viewport").toBe(before!.transform);
    expect(
      Math.abs(open!.canvasWidth - (before!.canvasWidth - 288)),
      "the open palette pushes the canvas aside by its own width",
    ).toBeLessThanOrEqual(1);

    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("group", { name: "Palette items" })).toHaveCount(0);
    await page.waitForTimeout(400);
    const closed = await readViewport();
    expect(closed, "the canvas viewport is on the page").not.toBeNull();
    expect(closed!.transform, "closing the palette changed the canvas viewport").toBe(before!.transform);
    expect(Math.abs(closed!.canvasWidth - before!.canvasWidth)).toBeLessThanOrEqual(1);
    expect(Math.abs(closed!.canvasX - before!.canvasX)).toBeLessThanOrEqual(1);
  });
});
