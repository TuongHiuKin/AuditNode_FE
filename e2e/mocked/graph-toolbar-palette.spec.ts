import { test, expect, type Page } from "@playwright/test";

/**
 * The filter bar of the Topology Map and the Dependencies page is as high as the page header
 * above it, its controls stay uncut and uncovered at desktop, tablet and phone widths, and on
 * the dependency page the open App Palette leaves every control of the filter bar, the graph
 * toolbar, the zoom controls and the live status legend uncovered.
 *
 * jsdom has no layout, so this behaviour can only be proven in a real browser with the API
 * mocked. The graphs are empty on purpose: the filter bar, the toolbar, the zoom controls and
 * the legend are drawn whether or not a node exists.
 */

const DESKTOP = { width: 1440, height: 900 };
const TABLET = { width: 1024, height: 768 };
const PHONE = { width: 390, height: 844 };
const EPSILON = 0.5;
const HEADER_HEIGHT = 64;

type CanvasName = "dependency" | "topology";
type Size = { width: number; height: number };
type Box = { x: number; y: number; width: number; height: number };
type ControlReading = { name: string; box: Box; hitBy: string | null };
type Geometry = {
  error: string | null;
  header: Box | null;
  bar: Box | null;
  barControls: ControlReading[];
  toolbar: ControlReading[];
  zoom: ControlReading[];
  legend: ControlReading | null;
  palette: Box | null;
};

const emptyPage = { items: [], nextCursor: null, hasNextPage: false };

function overlaps(a: Box, b: Box): boolean {
  return (
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > EPSILON &&
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > EPSILON
  );
}

function format(box: Box): string {
  return `x=${box.x.toFixed(1)} y=${box.y.toFixed(1)} w=${box.width.toFixed(1)} h=${box.height.toFixed(1)}`;
}

async function mockApi(page: Page) {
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
  await page.route(/\/api\/v1\/topology\/state(?:\?|$)/, (route) =>
    route.fulfill({ json: { version: 0, nodes: [], edges: [] } }),
  );
  await page.route(/\/api\/v1\/topology\/map/, (route) =>
    route.fulfill({ json: { servers: [], connections: [] } }),
  );
  await page.route(/\/api\/v1\/frames/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
}

/**
 * Reads the page header, the graph filter bar, every control inside the bar, the graph toolbar
 * buttons, the zoom controls, the live status legend and the App Palette panel in one pass, so
 * every box and every hit test comes from the same layout frame. The bar is the strip that holds
 * the palette toggle (or, on the Topology Map, the search field) and sits next to the canvas,
 * never a class name the fix is expected to change.
 */
async function collectGeometry(page: Page, canvas: CanvasName): Promise<Geometry> {
  return page.evaluate((canvasName) => {
    const norm = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
    const toBox = (el: Element): Box => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    };
    const describe = (el: Element | null): string => {
      if (!el) return "nothing";
      const labelled = el.getAttribute("aria-label") ?? el.getAttribute("title") ?? norm(el.textContent);
      const cls = typeof el.className === "string" ? el.className.split(/\s+/).slice(0, 3).join(".") : "";
      return `${el.tagName.toLowerCase()}${labelled ? ` "${labelled.slice(0, 40)}"` : ""}${cls ? ` .${cls}` : ""}`;
    };
    const read = (el: HTMLElement, name: string): ControlReading => {
      const box = toBox(el);
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      const hit = !!top && (top === el || el.contains(top));
      return { name, box, hitBy: hit ? null : describe(top) };
    };
    const visibleControls = (root: Element | null, selector: string): HTMLElement[] =>
      root
        ? Array.from(root.querySelectorAll<HTMLElement>(selector)).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          })
        : [];
    const named = (el: HTMLElement): string =>
      el.getAttribute("aria-label") ??
      el.getAttribute("title") ??
      el.getAttribute("placeholder") ??
      (norm(el.textContent) || el.tagName.toLowerCase());

    const failed = (error: string): Geometry => ({
      error,
      header: null,
      bar: null,
      barControls: [],
      toolbar: [],
      zoom: [],
      legend: null,
      palette: null,
    });

    const header = document.querySelector("header");
    if (!header) return failed("no page header");

    const flow = document.querySelector(".react-flow");
    if (!flow) return failed("no graph canvas on the page");

    const buttons = Array.from(document.querySelectorAll<HTMLElement>("button"));
    const anchor: Element | null =
      canvasName === "dependency"
        ? buttons.find((button) => norm(button.textContent) === "+ App Palette") ?? null
        : document.querySelector<HTMLElement>('input[placeholder="Search servers & apps..."]');
    if (!anchor) return failed("no control to delimit the filter bar");

    // The bar is the outermost ancestor of its anchor that still leaves the canvas outside it:
    // the palette toggle and the search field both sit in the strip above the canvas row.
    let bar: Element | null = anchor.parentElement;
    while (bar && !bar.contains(flow) && !(bar.parentElement && bar.parentElement.contains(flow))) {
      bar = bar.parentElement;
    }
    if (!bar || bar.contains(flow)) return failed("the filter bar is not above the canvas row");

    const barControls = visibleControls(bar, "button, input, select, [role='button']").map((el) =>
      read(el, named(el)),
    );

    const exportButton = document.querySelector<HTMLElement>('button[title="Export Canvas to PNG"]');
    const toolbarColumn = exportButton?.parentElement ?? null;
    const toolbar = visibleControls(toolbarColumn, "button").map((el) => read(el, named(el)));

    const zoom = visibleControls(
      document.querySelector(".react-flow__controls"),
      ".react-flow__controls-button",
    ).map((el) => read(el, named(el)));

    const legendElement = document.querySelector<HTMLElement>(
      'div[title="Live status is off: no port has probing enabled."]',
    );
    const legend = legendElement ? read(legendElement, "live status legend") : null;

    const paletteList = document.querySelector<HTMLElement>('[role="group"][aria-label="Palette items"]');
    const palettePanel = paletteList?.parentElement ?? null;

    return {
      error: null,
      header: toBox(header),
      bar: toBox(bar),
      barControls,
      toolbar,
      zoom,
      legend,
      palette: palettePanel ? toBox(palettePanel) : null,
    };
  }, canvas);
}

async function waitForSidebarLayout(page: Page, width: number) {
  if (width < 768) {
    // Below md the sidebar is a drawer that slides out; wait until it has left the viewport.
    await expect
      .poll(
        () =>
          page
            .locator("#app-sidebar")
            .evaluate((element) => element.getBoundingClientRect().right),
        { timeout: 5000 },
      )
      .toBeLessThanOrEqual(0);
    await expect(page.locator("header").getByRole("button", { name: "Open navigation" })).toBeVisible();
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

async function openCanvas(page: Page, canvas: CanvasName, viewport: Size) {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });

  await page
    .getByRole("link", { name: canvas === "dependency" ? "Dependencies" : "Topology Map", exact: true })
    .click();
  await expect(page).toHaveURL(canvas === "dependency" ? /\/dependency-manager$/ : /\/topology$/);
  await expect(page.locator(".react-flow")).toBeVisible({ timeout: 15000 });

  if (viewport.width !== DESKTOP.width || viewport.height !== DESKTOP.height) {
    await page.setViewportSize(viewport);
    await waitForSidebarLayout(page, viewport.width);
  }
  await expect(
    canvas === "dependency"
      ? page.getByRole("button", { name: "+ App Palette" })
      : page.getByPlaceholder("Search servers & apps..."),
  ).toBeVisible();
}

test.describe("Graph filter bar is as high as the page header", () => {
  for (const canvas of ["dependency", "topology"] as CanvasName[]) {
    test(`${canvas} page at 1440x900: header and filter bar are both 64 px and the bar content is centred`, async ({
      page,
    }) => {
      await openCanvas(page, canvas, DESKTOP);
      const geometry = await collectGeometry(page, canvas);
      expect(geometry.error, geometry.error ?? "").toBeNull();
      expect(geometry.barControls.length, "the filter bar shows no control").toBeGreaterThan(0);

      const header = geometry.header as Box;
      const bar = geometry.bar as Box;
      expect(
        Math.abs(header.height - HEADER_HEIGHT),
        `the page header is ${header.height.toFixed(1)} px high, expected ${HEADER_HEIGHT}`,
      ).toBeLessThanOrEqual(EPSILON);
      expect(
        Math.abs(bar.height - header.height),
        `the ${canvas} filter bar [${format(bar)}] is ${bar.height.toFixed(1)} px high while the header above it is ${header.height.toFixed(1)} px`,
      ).toBeLessThanOrEqual(EPSILON);

      const top = Math.min(...geometry.barControls.map((control) => control.box.y));
      const bottom = Math.max(...geometry.barControls.map((control) => control.box.y + control.box.height));
      const topGap = top - bar.y;
      const bottomGap = bar.y + bar.height - bottom;
      expect(
        Math.abs(topGap - bottomGap),
        `the filter bar content sits ${topGap.toFixed(1)} px below the top edge of the bar and ${bottomGap.toFixed(1)} px above its bottom edge`,
      ).toBeLessThanOrEqual(1.5);
    });
  }
});

test.describe("Graph filter bar keeps every control usable at every width", () => {
  for (const canvas of ["dependency", "topology"] as CanvasName[]) {
    for (const [size, viewport] of [
      ["desktop", DESKTOP],
      ["tablet", TABLET],
      ["phone", PHONE],
    ] as const) {
      test(`${canvas} filter bar at ${size} (${viewport.width}x${viewport.height}) keeps every control inside the viewport, uncut and uncovered`, async ({
        page,
      }) => {
        await openCanvas(page, canvas, viewport);
        const geometry = await collectGeometry(page, canvas);
        expect(geometry.error, geometry.error ?? "").toBeNull();
        const bar = geometry.bar as Box;
        expect(geometry.barControls.length, "the filter bar shows no control").toBeGreaterThan(0);

        const findings: string[] = [];
        for (const control of geometry.barControls) {
          if (control.box.x < -EPSILON || control.box.x + control.box.width > viewport.width + EPSILON) {
            findings.push(`${control.name} [${format(control.box)}] leaves the ${viewport.width}px viewport`);
          } else if (
            control.box.y < bar.y - EPSILON ||
            control.box.y + control.box.height > bar.y + bar.height + EPSILON
          ) {
            findings.push(`${control.name} [${format(control.box)}] is cut off by the filter bar [${format(bar)}]`);
          }
          if (control.hitBy) {
            findings.push(
              `${control.name} [${format(control.box)}] is covered at its centre by ${control.hitBy}`,
            );
          }
        }
        for (let i = 0; i < geometry.barControls.length; i += 1) {
          const first = geometry.barControls[i];
          if (!first) continue;
          for (let j = i + 1; j < geometry.barControls.length; j += 1) {
            const second = geometry.barControls[j];
            if (second && overlaps(first.box, second.box)) {
              findings.push(
                `${first.name} [${format(first.box)}] overlaps ${second.name} [${format(second.box)}]`,
              );
            }
          }
        }
        expect(
          findings,
          `control problems in the ${canvas} filter bar at ${viewport.width}x${viewport.height}`,
        ).toEqual([]);
      });
    }
  }
});

test.describe("Open App Palette on the dependency page", () => {
  test("leaves every control of the filter bar, the graph toolbar, the zoom controls and the legend uncovered at 1440x900", async ({
    page,
  }) => {
    await openCanvas(page, "dependency", DESKTOP);
    const toggle = page.getByRole("button", { name: "+ App Palette" });
    await expect(toggle).toBeVisible();
    await toggle.click();

    const paletteList = page.getByRole("group", { name: "Palette items" });
    await expect(paletteList).toBeVisible();
    await expect
      .poll(async () => (await paletteList.boundingBox())?.x ?? -1, { timeout: 5000 })
      .toBeGreaterThanOrEqual(0);

    const geometry = await collectGeometry(page, "dependency");
    expect(geometry.error, geometry.error ?? "").toBeNull();
    const bar = geometry.bar as Box;
    expect(geometry.palette, "the App Palette panel has no layout box").not.toBeNull();
    const palette = geometry.palette as Box;
    expect(geometry.toolbar.length, "the graph toolbar buttons are not on the page").toBeGreaterThan(0);
    expect(geometry.zoom.length, "the zoom controls are not on the page").toBeGreaterThan(0);
    expect(geometry.legend, "the live status legend is not on the page").not.toBeNull();

    const findings: string[] = [];
    if (palette.x < -EPSILON || palette.x + palette.width > DESKTOP.width + EPSILON) {
      findings.push(`the open App Palette [${format(palette)}] is not on the ${DESKTOP.width}px screen`);
    }
    if (overlaps(palette, bar)) {
      findings.push(`the open App Palette [${format(palette)}] covers the filter bar [${format(bar)}]`);
    }
    const checked: ControlReading[] = [...geometry.barControls, ...geometry.toolbar, ...geometry.zoom];
    if (geometry.legend) checked.push(geometry.legend);
    for (const control of checked) {
      if (control.hitBy) {
        findings.push(
          `${control.name} [${format(control.box)}] is covered at its centre by ${control.hitBy}`,
        );
      }
    }
    expect(
      findings,
      `problems while the App Palette is open [palette ${format(palette)}, bar ${format(bar)}]`,
    ).toEqual([]);
  });
});
