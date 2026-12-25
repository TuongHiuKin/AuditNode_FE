import { test, expect, type Page } from "@playwright/test";

/**
 * The Edit Resource drawer stays in the DOM while it is closed so that it can slide in. Closed,
 * it sits off screen and is inert: no control of it may take focus by Tab until the drawer opens,
 * and once it opens its fields are reached as before and take input.
 */

const DESKTOP = { width: 1440, height: 900 };

const OWNER = {
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: false,
  canManageGrants: true,
};

const servers = [
  { id: "srv-hanoi", hostname: "hanoi-web-01", ipAddress: "10.0.5.11" },
  { id: "srv-saigon", hostname: "saigon-db-01", ipAddress: "10.0.5.12" },
];

const applications = [
  { id: "app-1", appCode: "APP-001", appName: "Checkout web", port: 8080 },
  { id: "app-2", appCode: "APP-002", appName: "Reporting", port: 5432 },
  { id: "app-3", appCode: "APP-003", appName: "Ledger batch", port: 8081 },
];

function serverRow(server: { id: string; hostname: string; ipAddress: string }) {
  return {
    id: server.id,
    datacenterId: "dc-1",
    ipAddress: server.ipAddress,
    hostname: server.hostname,
    osType: "Ubuntu 24.04",
    environment: "Production",
    status: "Active",
    applications: [],
    labels: [],
    ownerUserId: "mock-owner",
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities: OWNER,
  };
}

function applicationRow(app: { id: string; appCode: string; appName: string; port: number }) {
  return {
    id: app.id,
    appCode: app.appCode,
    appName: app.appName,
    ownerTeam: "Payments",
    risk: "High",
    icon: "box",
    techStack: "React 19",
    servers: [
      {
        portMappingId: `dm-${app.id}`,
        id: "srv-hanoi",
        hostname: "hanoi-web-01",
        ipAddress: "10.0.5.11",
        portNumber: app.port,
        protocol: "HTTP",
      },
    ],
    labels: [],
    ownerUserId: "mock-owner",
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities: OWNER,
  };
}

async function mockApi(page: Page): Promise<void> {
  const paged = (items: unknown[]) => ({ items, nextCursor: null, hasNextPage: false });

  await page.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({ json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] } }),
  );
  await page.route(/\/api\/v1\/labels(?:\?|$)/, (route) => route.fulfill({ json: paged([]) }));
  await page.route(/\/api\/v1\/datacenters(?:\?|$)/, (route) =>
    route.fulfill({ json: paged([{ id: "dc-1", name: "Hanoi DC" }]) }),
  );
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/servers(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    const match = /\/api\/v1\/servers\/([^/]+)$/.exec(url.pathname);
    if (match) {
      const server = servers.find((candidate) => candidate.id === match[1]);
      return server ? route.fulfill({ json: serverRow(server) }) : route.fulfill({ status: 404, json: {} });
    }
    return route.fulfill({ json: paged(servers.map(serverRow)) });
  });
  await page.route(/\/api\/v1\/applications(?:\?|$)/, (route) =>
    route.fulfill({ json: paged(applications.map(applicationRow)) }),
  );
  await page.route(/\/api\/v1\/applications\/[^/]+$/, (route) => {
    const id = route.request().url().split("/").pop();
    const app = applications.find((candidate) => candidate.id === id);
    return app ? route.fulfill({ json: applicationRow(app) }) : route.fulfill({ status: 404, json: {} });
  });
}

async function openApplications(page: Page): Promise<void> {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });
  await page.locator("main").getByRole("link", { name: "Applications", exact: true }).click();
  await expect(page).toHaveURL(/\/inventory\/applications$/);
  await expect(page.locator("main tbody tr", { hasText: "APP-001" }).first()).toBeVisible({ timeout: 15000 });
}

type Stop = {
  tag: string;
  id: string;
  text: string;
  drawer: string | null;
  inert: boolean;
  x: number;
};

/** What has the focus right now, and whether it belongs to one of the drawers. */
async function focusStop(page: Page): Promise<Stop> {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) {
      return { tag: "body", id: "", text: "", drawer: null, inert: false, x: 0 };
    }
    const root = element.closest(".fixed.inset-0");
    const heading = root?.querySelector("h2")?.textContent?.trim() ?? null;
    return {
      tag: element.tagName.toLowerCase(),
      id: element.id,
      text: (element.innerText || element.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").slice(0, 40),
      drawer: heading,
      inert: element.closest("[inert]") !== null,
      x: Math.round(element.getBoundingClientRect().x),
    };
  });
}

async function tabWalk(page: Page, presses: number): Promise<Stop[]> {
  const stops: Stop[] = [];
  for (let i = 0; i < presses; i += 1) {
    await page.keyboard.press("Tab");
    stops.push(await focusStop(page));
  }
  return stops;
}

async function startFromBodyFocus(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.body.tabIndex = -1;
    document.body.focus();
  });
}

test("closed drawers take no focus in the tab order", async ({ page }) => {
  await openApplications(page);

  // The Edit Deployment drawer is gone: neither its heading nor its submit button is on the page.
  await expect.soft(page.getByRole("heading", { name: "Edit Deployment" }), "the Edit Deployment heading is gone").toHaveCount(0);
  await expect.soft(page.getByRole("button", { name: "Update Configuration" }), "the Update Configuration button is gone").toHaveCount(0);

  // The Edit Resource drawer is mounted and closed: off screen, inert, with its controls still in the DOM.
  const title = "Edit Resource";
  const root = page.locator(".fixed.inset-0", { has: page.getByRole("heading", { name: title }) });
  await expect(root, `the ${title} drawer is mounted while closed`).toHaveCount(1);
  await expect(root, `the closed ${title} drawer is inert`).toHaveAttribute("inert", "");
  const heading = page.getByRole("heading", { name: title });
  const box = await heading.boundingBox();
  expect(box, `the closed ${title} drawer has a box`).toBeTruthy();
  expect(box!.x, `the closed ${title} drawer sits off screen (x=${box!.x.toFixed(1)})`).toBeGreaterThanOrEqual(1440);
  const save = page.getByRole("button", { name: "Save Changes" });
  await expect(save).toHaveCount(1);
  expect((await save.boundingBox())!.x, "Save Changes is off screen while its drawer is closed").toBeGreaterThanOrEqual(1440);

  await startFromBodyFocus(page);
  const stops = await tabWalk(page, 60);
  const insideDrawers = stops.filter((stop) => stop.drawer !== null);
  expect(
    insideDrawers.map((stop) => `${stop.tag}#${stop.id} "${stop.text}" in ${stop.drawer} at x=${stop.x}`),
    "no stop of the tab walk lies inside a closed drawer",
  ).toEqual([]);
  expect(stops.some((stop) => stop.inert), "no stop is inside an inert subtree").toBe(false);
  // The walk is real: it passes the page's own controls, among them the entry button of a move.
  expect(stops.some((stop) => stop.text === "Move to server"), "the walk reaches Move to server").toBe(true);
  expect(stops.some((stop) => stop.text === "Edit"), "the walk reaches the row action buttons").toBe(true);
});

test("an open Edit Resource drawer can be reached by Tab and its first field takes input", async ({ page }) => {
  await openApplications(page);

  // The drawer opens from More details inside the row editor of the selected application.
  const row = page.locator("main tbody tr", { hasText: "APP-001" }).first();
  await row.getByRole("button", { name: "Edit" }).click();
  const more = row.getByRole("button", { name: "More details" });
  await expect(more).toBeVisible();
  await more.focus();
  await page.keyboard.press("Enter");

  const drawer = page.locator(".fixed.inset-0", { has: page.getByRole("heading", { name: "Edit Resource" }) });
  await expect(drawer).not.toHaveAttribute("inert", "");
  const name = drawer.locator("#appName");
  await expect(name).toHaveValue("Checkout web", { timeout: 10000 });

  // Tab from the opener reaches the drawer's own controls.
  const stops: Stop[] = [];
  for (let i = 0; i < 80 && !stops.some((stop) => stop.drawer === "Edit Resource"); i += 1) {
    await page.keyboard.press("Tab");
    stops.push(await focusStop(page));
  }
  expect(stops.some((stop) => stop.drawer === "Edit Resource"), "Tab reaches the open drawer").toBe(true);
  expect(stops.filter((stop) => stop.inert), "nothing reached while the drawer is open is inert").toEqual([]);

  // Tab goes on to the first field that takes input (the application code is read-only) and it edits as before.
  let reachedName = false;
  for (let i = 0; i < 10 && !reachedName; i += 1) {
    await page.keyboard.press("Tab");
    const stop = await focusStop(page);
    if (stop.id === "appName") reachedName = true;
  }
  expect(reachedName, "Tab reaches the application name field").toBe(true);
  await page.keyboard.press("End");
  await page.keyboard.type(" 2");
  await expect(name).toHaveValue("Checkout web 2");

  // And on to the drawer's save button, inside the drawer's own order.
  let reachedSave = false;
  for (let i = 0; i < 40 && !reachedSave; i += 1) {
    await page.keyboard.press("Tab");
    const stop = await focusStop(page);
    if (stop.tag === "button" && stop.text === "Save Changes") reachedSave = true;
  }
  expect(reachedSave, "Tab reaches Save Changes in the open drawer").toBe(true);

  // Closed again (Cancel), the drawer is inert and no longer in the tab order.
  await drawer.getByRole("button", { name: "Cancel" }).click();
  await expect(drawer).toHaveAttribute("inert", "");
  await startFromBodyFocus(page);
  const after = await tabWalk(page, 60);
  expect(after.filter((stop) => stop.drawer === "Edit Resource"), "the closed drawer leaves the tab order").toEqual([]);
});
