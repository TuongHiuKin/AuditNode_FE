import { test, expect, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * Moving several applications to another server from the Applications tab, driven in a real
 * browser with the API mocked: three applications from two servers, one of them held back by a
 * port an application already uses on the target server and moved on another port, the whole way
 * once with the keyboard alone, an axe scan with the dialog open, and the dialog at 390 px.
 *
 * The mocked API answers the preview and the move the way the endpoints do and keeps the moved
 * deployments, so the reloaded inventory shows the new server on an expanded row.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const BLOCKING = new Set(["serious", "critical"]);

type Capabilities = {
  canRead: boolean;
  canEditProperties: boolean;
  canCreate: boolean;
  canDelete: boolean;
  canChangeLabels: boolean;
  canChangeOwner: boolean;
  canManageGrants: boolean;
};

const OWNER: Capabilities = {
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: false,
  canManageGrants: true,
};

const VIEWER: Capabilities = {
  ...OWNER,
  canEditProperties: false,
  canCreate: false,
  canDelete: false,
  canChangeLabels: false,
};

type MockServer = { id: string; hostname: string; ipAddress: string; capabilities: Capabilities };
type MockDeployment = { portMappingId: string; serverId: string; portNumber: number; protocol: string };
type MockApp = {
  id: string;
  appCode: string;
  appName: string;
  ownerTeam: string;
  risk: string;
  techStack: string;
  capabilities: Capabilities;
  deployments: MockDeployment[];
};

type MockModel = { servers: MockServer[]; apps: MockApp[] };
type MoveItem = { portMappingId: string; portNumber?: number | string };
type MoveBody = { targetServerId: string; items: MoveItem[] };

function fixture(): MockModel {
  return {
    servers: [
      { id: "srv-hanoi", hostname: "hanoi-web-01", ipAddress: "10.0.5.11", capabilities: OWNER },
      { id: "srv-saigon", hostname: "saigon-db-01", ipAddress: "10.0.5.12", capabilities: OWNER },
      { id: "srv-readonly", hostname: "readonly-01", ipAddress: "10.0.5.14", capabilities: VIEWER },
      // The server list answers in two pages: this one is only reachable on the second.
      { id: "srv-frankfurt", hostname: "frankfurt-01", ipAddress: "10.0.5.13", capabilities: OWNER },
    ],
    apps: [
      {
        id: "app-1",
        appCode: "APP-001",
        appName: "Checkout web",
        ownerTeam: "Payments",
        risk: "High",
        techStack: "React 19",
        capabilities: OWNER,
        deployments: [{ portMappingId: "dm-1", serverId: "srv-hanoi", portNumber: 8080, protocol: "HTTP" }],
      },
      {
        id: "app-2",
        appCode: "APP-002",
        appName: "Reporting",
        ownerTeam: "Insights",
        risk: "Medium",
        techStack: "Vue 3",
        capabilities: OWNER,
        deployments: [{ portMappingId: "dm-2", serverId: "srv-saigon", portNumber: 5432, protocol: "TCP" }],
      },
      {
        id: "app-3",
        appCode: "APP-003",
        appName: "Ledger batch",
        ownerTeam: "Finance",
        risk: "Low",
        techStack: "Java 21",
        capabilities: OWNER,
        deployments: [{ portMappingId: "dm-3", serverId: "srv-hanoi", portNumber: 8081, protocol: "HTTP" }],
      },
      {
        id: "app-4",
        appCode: "APP-004",
        appName: "Payments gateway",
        ownerTeam: "Payments",
        risk: "High",
        techStack: "Go 1.24",
        capabilities: OWNER,
        deployments: [{ portMappingId: "dm-4", serverId: "srv-frankfurt", portNumber: 8080, protocol: "HTTP" }],
      },
      {
        id: "app-5",
        appCode: "APP-005",
        appName: "Shared audit",
        ownerTeam: "Compliance",
        risk: "Medium",
        techStack: "Python 3.13",
        capabilities: VIEWER,
        deployments: [{ portMappingId: "dm-5", serverId: "srv-hanoi", portNumber: 9000, protocol: "HTTP" }],
      },
    ],
  };
}

function findDeployment(model: MockModel, portMappingId: string) {
  for (const app of model.apps) {
    const deployment = app.deployments.find((item) => item.portMappingId === portMappingId);
    if (deployment) return { app, deployment };
  }
  return null;
}

function portOf(model: MockModel, item: MoveItem): number {
  if (item.portNumber !== undefined && item.portNumber !== null && item.portNumber !== "") {
    return Number(item.portNumber);
  }
  return findDeployment(model, item.portMappingId)?.deployment.portNumber ?? 0;
}

function answerPreview(model: MockModel, body: MoveBody) {
  const ports = body.items.map((item) => portOf(model, item));
  const counts = new Map<number, number>();
  for (const port of ports) counts.set(port, (counts.get(port) ?? 0) + 1);

  return {
    items: body.items.map((item, index) => {
      const found = findDeployment(model, item.portMappingId);
      const targetPort = ports[index];
      let conflict: string | null = null;
      let conflictApplicationName: string | null = null;

      if (found?.deployment.serverId === body.targetServerId) {
        conflict = "already_on_target";
      } else if ((counts.get(targetPort) ?? 0) > 1) {
        conflict = "duplicate_in_request";
      } else {
        const holder = model.apps.find((app) => app.deployments.some(
          (deployment) => deployment.serverId === body.targetServerId && deployment.portNumber === targetPort,
        ));
        if (holder) {
          conflict = "port_in_use";
          conflictApplicationName = holder.appName;
        }
      }

      const server = model.servers.find((itemServer) => itemServer.id === found?.deployment.serverId);
      return {
        portMappingId: item.portMappingId,
        applicationId: found?.app.id ?? "",
        applicationName: found?.app.appName ?? "",
        currentServerId: server?.id ?? "",
        currentServerHostname: server?.hostname ?? "",
        currentPort: found?.deployment.portNumber ?? 0,
        targetPort,
        conflict,
        conflictApplicationName,
      };
    }),
  };
}

function applyMove(model: MockModel, body: MoveBody): void {
  for (const item of body.items) {
    const found = findDeployment(model, item.portMappingId);
    if (!found) continue;
    found.deployment.serverId = body.targetServerId;
    found.deployment.portNumber = portOf(model, item);
  }
}

function applicationRows(model: MockModel) {
  return model.apps.map((app) => ({
    id: app.id,
    appCode: app.appCode,
    appName: app.appName,
    ownerTeam: app.ownerTeam,
    risk: app.risk,
    icon: "box",
    techStack: app.techStack,
    servers: app.deployments.map((deployment) => {
      const server = model.servers.find((item) => item.id === deployment.serverId)!;
      return {
        portMappingId: deployment.portMappingId,
        id: server.id,
        hostname: server.hostname,
        ipAddress: server.ipAddress,
        portNumber: deployment.portNumber,
        protocol: deployment.protocol,
      };
    }),
    labels: [],
    ownerUserId: "mock-owner",
    effectivePermission: app.capabilities.canEditProperties ? "owner" : "viewer",
    sharedLabelIds: [],
    capabilities: app.capabilities,
  }));
}

function serverRows(model: MockModel) {
  return model.servers.map((server) => ({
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
    effectivePermission: server.capabilities.canEditProperties ? "owner" : "viewer",
    sharedLabelIds: [],
    capabilities: server.capabilities,
  }));
}

/** Answers the page's API from the model; the server list spans two pages. */
async function mockApi(page: Page): Promise<MockModel> {
  const model = fixture();
  const paged = (items: unknown[], nextCursor: string | null = null) => ({
    items,
    nextCursor,
    hasNextPage: nextCursor !== null,
  });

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
    const rows = serverRows(model);
    if (url.searchParams.get("cursor") === "page-2") return route.fulfill({ json: paged(rows.slice(3)) });
    return route.fulfill({ json: paged(rows.slice(0, 3), "page-2") });
  });

  await page.route(/\/api\/v1\/applications(?:\?|$)/, (route) =>
    route.fulfill({ json: paged(applicationRows(model)) }),
  );

  await page.route(/\/api\/v1\/applications\/[^/]+$/, (route) => {
    const id = route.request().url().split("/").pop();
    const row = applicationRows(model).find((candidate) => candidate.id === id);
    return row ? route.fulfill({ json: row }) : route.fulfill({ status: 404, json: {} });
  });

  await page.route(/\/api\/v1\/applications\/deployments\/move\/preview$/, (route) =>
    route.fulfill({ json: answerPreview(model, route.request().postDataJSON() as MoveBody) }),
  );

  await page.route(/\/api\/v1\/applications\/deployments\/move$/, (route) => {
    const body = route.request().postDataJSON() as MoveBody;
    const answer = answerPreview(model, body);
    if (answer.items.some((item) => item.conflict !== null)) {
      return route.fulfill({ status: 409, json: answer });
    }
    applyMove(model, body);
    return route.fulfill({ json: answer });
  });

  return model;
}

async function openApplications(page: Page, viewport = DESKTOP): Promise<MockModel> {
  await page.setViewportSize(viewport);
  const model = await mockApi(page);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });
  await page.locator("main").getByRole("link", { name: "Applications", exact: true }).click();
  await expect(page).toHaveURL(/\/inventory\/applications$/);
  await expect(page.locator("main tbody tr", { hasText: "APP-001" }).first()).toBeVisible({ timeout: 15000 });
  return model;
}

function appRow(page: Page, appCode: string): Locator {
  return page.locator("main tbody tr", { hasText: appCode }).first();
}

async function startMoveSelection(page: Page): Promise<void> {
  await page.locator("main").getByRole("button", { name: "Move to server" }).click();
  await expect(page.getByText("Move Selection Mode")).toBeVisible();
}

async function openMoveDialog(page: Page): Promise<Locator> {
  await page.locator("main").getByRole("button", { name: "Move to server" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible({ timeout: 10000 });
  await expect(dialog.getByRole("combobox")).toBeVisible();
  return dialog;
}

function deploymentRow(dialog: Locator, appName: string): Locator {
  return dialog.locator("tr", { hasText: appName }).first();
}

function portField(dialog: Locator, appName: string): Locator {
  return deploymentRow(dialog, appName).locator('input[type="number"], input[type="text"]').first();
}

async function chooseServer(dialog: Locator, hostname: string): Promise<void> {
  const combo = dialog.getByRole("combobox");
  await combo.click();
  await dialog.getByRole("option", { name: new RegExp(hostname) }).click();
  await expect(combo).toHaveValue(hostname);
}

/** Tabs from wherever the focus is until `target` has it; fails naming the element it stopped on. */
async function tabTo(page: Page, target: Locator, max = 120): Promise<void> {
  if (await target.count() === 0) throw new Error("the control the keyboard should reach is not on the page");
  for (let press = 0; press < max; press += 1) {
    await page.keyboard.press("Tab");
    const reached = await target.evaluate((element) => element === document.activeElement).catch(() => false);
    if (reached) return;
  }
  const stopped = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 200) ?? "nothing");
  throw new Error(`Tab never reached the target; the focus stopped on ${stopped}`);
}

test("three applications from two servers: one conflict solved by another port, then moved", async ({ page }) => {
  await openApplications(page);
  await startMoveSelection(page);
  for (const code of ["APP-001", "APP-002", "APP-003"]) await appRow(page, code).click();
  await expect(page.getByText(/3 applications/i)).toBeVisible();

  const dialog = await openMoveDialog(page);
  const checkout = deploymentRow(dialog, "Checkout web");
  await expect(checkout).toContainText("hanoi-web-01");
  await expect(deploymentRow(dialog, "Reporting")).toContainText("saigon-db-01");
  await expect(deploymentRow(dialog, "Ledger batch")).toContainText("hanoi-web-01");

  await chooseServer(dialog, "frankfurt-01");
  const move = dialog.getByRole("button", { name: "Move", exact: true });

  // Payments gateway already listens on 8080 on the target server.
  await expect(checkout).toContainText("Port 8080 is used by Payments gateway on this server", { timeout: 10000 });
  await expect(checkout.locator("input").first()).toHaveAttribute("aria-invalid", "true");
  await expect(move).toBeDisabled();

  await portField(dialog, "Checkout web").fill("8082");
  await expect(checkout).not.toContainText("is used by", { timeout: 10000 });
  await expect(move).toBeEnabled();

  await move.click();
  const toast = page.locator("[data-sonner-toast]").first();
  await expect(toast).toContainText("frankfurt-01", { timeout: 10000 });
  await expect(toast).toContainText("3");
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Move Selection Mode")).toHaveCount(0);

  // The reloaded inventory shows the new server on the expanded row.
  await expect(appRow(page, "APP-001")).toBeVisible({ timeout: 10000 });
  await appRow(page, "APP-001").click();
  await expect(page.locator("main tbody tr", { hasText: "8082" }).first()).toBeVisible({ timeout: 10000 });
  await expect(page.locator("main tbody tr", { hasText: "frankfurt-01" }).first()).toBeVisible({ timeout: 10000 });
});

test("the whole way once with the keyboard only", async ({ page }) => {
  await openApplications(page);

  // Nothing but Tab, Space and Enter from here on: the entry button, the row box, the dialog,
  // the server list and the move itself.
  await page.evaluate(() => {
    document.body.tabIndex = -1;
    document.body.focus();
  });

  const entry = page.locator("main").getByRole("button", { name: "Move to server" });
  await tabTo(page, entry);
  await page.keyboard.press("Enter");
  await expect(page.getByText("Move Selection Mode")).toBeVisible();

  const ledgerBox = page.locator("main tbody tr").nth(2).locator('input[type="checkbox"], [role="checkbox"]').first();
  await tabTo(page, ledgerBox);
  await page.keyboard.press("Space");
  await expect(page.getByText(/1 applications?/i)).toBeVisible();

  await tabTo(page, page.locator("main").getByRole("button", { name: "Move to server" }));
  await page.keyboard.press("Enter");

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible({ timeout: 10000 });
  await expect.poll(
    () => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))),
    { timeout: 10000, message: "the focus moved into the dialog" },
  ).toBe(true);

  const combo = dialog.getByRole("combobox");
  await tabTo(page, combo);
  await page.keyboard.type("frankfurt");
  await expect(dialog.getByRole("option", { name: /frankfurt-01/ })).toBeVisible({ timeout: 10000 });
  await page.keyboard.press("Enter");
  await expect(combo).toHaveValue("frankfurt-01");

  const move = dialog.getByRole("button", { name: "Move", exact: true });
  await expect(move, "the preview answered before the move is reachable").toBeEnabled({ timeout: 10_000 });
  await tabTo(page, move);
  await page.keyboard.press("Enter");

  const toast = page.locator("[data-sonner-toast]").first();
  await expect(toast).toContainText("frankfurt-01", { timeout: 10000 });
  await expect(dialog).toBeHidden();
});

test("with the dialog open there are no serious or critical axe violations", async ({ page }) => {
  await openApplications(page);
  await startMoveSelection(page);
  await appRow(page, "APP-001").click();
  await appRow(page, "APP-002").click();
  const dialog = await openMoveDialog(page);
  await chooseServer(dialog, "frankfurt-01");
  await expect(deploymentRow(dialog, "Checkout web")).toContainText(
    "Port 8080 is used by Payments gateway on this server",
    { timeout: 10000 },
  );

  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter((violation) => BLOCKING.has(violation.impact ?? ""));
  const rest = results.violations.filter((violation) => !BLOCKING.has(violation.impact ?? ""));
  test.info().annotations.push({
    type: "axe",
    description: `move applications dialog: ${rest.map((v) => `${v.id} (${v.impact}): ${v.nodes.length}`).join("; ") || "no non-blocking violations"}`,
  });
  expect(
    blocking.map((violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length}`),
    "serious or critical axe violations with the move dialog open",
  ).toEqual([]);
});

test("at 390 px the dialog fits the page, its table scrolls inside it and both buttons stay visible", async ({ page }) => {
  await openApplications(page, PHONE);
  await startMoveSelection(page);
  await appRow(page, "APP-001").click();
  await appRow(page, "APP-002").click();
  const dialog = await openMoveDialog(page);

  const box = await dialog.boundingBox();
  expect(box, "the dialog has a box").toBeTruthy();
  expect(box!.x, `the dialog starts at x=${box!.x.toFixed(1)}`).toBeGreaterThanOrEqual(-0.5);
  expect(box!.x + box!.width, `the dialog ends at x=${(box!.x + box!.width).toFixed(1)}`).toBeLessThanOrEqual(390.5);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "the page does not scroll sideways").toBeLessThanOrEqual(1);

  const scroller = await dialog.evaluate((element) => {
    const table = element.querySelector("table");
    let node: HTMLElement | null = table?.parentElement ?? null;
    while (node && node !== element) {
      const style = window.getComputedStyle(node);
      if (/(auto|scroll)/.test(style.overflowX)) {
        return { scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
      }
      node = node.parentElement;
    }
    return null;
  });
  expect(scroller, "the deployment table scrolls inside the dialog").not.toBeNull();

  for (const name of ["Move", "Cancel"]) {
    const button = dialog.getByRole("button", { name, exact: true });
    await expect(button).toBeVisible();
    const rect = await button.boundingBox();
    expect(rect, `${name} has a box`).toBeTruthy();
    expect(rect!.x, `${name} starts at x=${rect!.x.toFixed(1)}`).toBeGreaterThanOrEqual(-0.5);
    expect(rect!.x + rect!.width, `${name} ends at x=${(rect!.x + rect!.width).toFixed(1)}`)
      .toBeLessThanOrEqual(390.5);
    expect(rect!.y + rect!.height, `${name} ends at y=${(rect!.y + rect!.height).toFixed(1)}`)
      .toBeLessThanOrEqual(844.5);
  }
});
