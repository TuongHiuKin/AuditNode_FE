import { test, expect, type Page } from "@playwright/test";

/**
 * The move dialog on a 390 px wide screen: the application, its present server and port, the
 * target port field, the box and the conflict sentence of a conflicting row are all inside the
 * dialog without scrolling the table sideways. API mocked as in move-applications.spec.ts.
 */

const PHONE = { width: 390, height: 844 };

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
        id: "app-4",
        appCode: "APP-004",
        appName: "Payments gateway",
        ownerTeam: "Payments",
        risk: "High",
        techStack: "Go 1.24",
        capabilities: OWNER,
        deployments: [{ portMappingId: "dm-4", serverId: "srv-frankfurt", portNumber: 8080, protocol: "HTTP" }],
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
    effectivePermission: "owner",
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
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities: server.capabilities,
  }));
}

async function mockApi(page: Page): Promise<void> {
  const model = fixture();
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
  await page.route(/\/api\/v1\/servers(?:\?|$)/, (route) =>
    route.fulfill({ json: paged(serverRows(model)) }),
  );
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
    for (const item of body.items) {
      const found = findDeployment(model, item.portMappingId);
      if (!found) continue;
      found.deployment.serverId = body.targetServerId;
      found.deployment.portNumber = portOf(model, item);
    }
    return route.fulfill({ json: answer });
  });
}

test("at 390 px the conflicting row fits the dialog without scrolling the table sideways", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await mockApi(page);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });
  await page.locator("main").getByRole("link", { name: "Applications", exact: true }).click();
  await expect(page).toHaveURL(/\/inventory\/applications$/);
  await expect(page.locator("main tbody tr", { hasText: "APP-001" }).first()).toBeVisible({ timeout: 15000 });

  await page.locator("main").getByRole("button", { name: "Move to server" }).click();
  await expect(page.getByText("Move Selection Mode")).toBeVisible();
  await page.locator("main tbody tr", { hasText: "APP-001" }).first().click();
  await page.locator("main").getByRole("button", { name: "Move to server" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible({ timeout: 10000 });
  await expect(dialog.getByRole("combobox")).toBeVisible();

  const combo = dialog.getByRole("combobox");
  await combo.click();
  await dialog.getByRole("option", { name: /frankfurt-01/ }).click();
  await expect(combo).toHaveValue("frankfurt-01");

  const row = dialog.locator("tr", { hasText: "Checkout web" }).first();
  const sentence = row.getByText("Port 8080 is used by Payments gateway on this server");
  await expect(sentence).toBeVisible({ timeout: 10000 });

  const dialogBox = await dialog.boundingBox();
  expect(dialogBox, "the dialog has a box").toBeTruthy();
  expect(dialogBox!.x).toBeGreaterThanOrEqual(-0.5);
  expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(390.5);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "the page does not scroll sideways").toBeLessThanOrEqual(1);

  const tableScroll = await dialog.evaluate((element) => {
    const table = element.querySelector("table")!;
    let node: HTMLElement | null = table.parentElement;
    let scroller: HTMLElement | null = null;
    while (node && node !== element) {
      if (/(auto|scroll)/.test(window.getComputedStyle(node).overflowX)) {
        scroller = node;
        break;
      }
      node = node.parentElement;
    }
    return {
      scrollerScrollWidth: scroller?.scrollWidth ?? -1,
      scrollerClientWidth: scroller?.clientWidth ?? -1,
      tableScrollWidth: table.scrollWidth,
      tableClientWidth: table.clientWidth,
    };
  });
  expect(tableScroll.scrollerClientWidth, "the table sits in a scroller inside the dialog").toBeGreaterThan(0);
  expect(
    tableScroll.scrollerScrollWidth,
    `the table's scroller does not scroll sideways (${tableScroll.scrollerScrollWidth}/${tableScroll.scrollerClientWidth})`,
  ).toBeLessThanOrEqual(tableScroll.scrollerClientWidth + 1);
  expect(
    tableScroll.tableScrollWidth,
    `the table does not scroll sideways (${tableScroll.tableScrollWidth}/${tableScroll.tableClientWidth})`,
  ).toBeLessThanOrEqual(tableScroll.tableClientWidth + 1);

  const insideDialog = (rect: { x: number; y: number; width: number; height: number } | null, name: string) => {
    expect(rect, `${name} has a box`).toBeTruthy();
    expect(rect!.x, `${name} starts at x=${rect!.x.toFixed(1)}`).toBeGreaterThanOrEqual(dialogBox!.x - 0.5);
    expect(
      rect!.x + rect!.width,
      `${name} ends at x=${(rect!.x + rect!.width).toFixed(1)}`,
    ).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width + 0.5);
    expect(
      rect!.x + rect!.width,
      `${name} stays inside the screen`,
    ).toBeLessThanOrEqual(390.5);
  };

  const firstCell = row.locator("td").first();
  await expect(firstCell).toContainText("Checkout web");
  await expect(firstCell).toContainText("hanoi-web-01");
  const folded = firstCell.getByText(/hanoi-web-01/);
  insideDialog(await folded.boundingBox(), "the present server under the application name");
  const presentPort = firstCell.getByText(/\b8080\b/);
  insideDialog(await presentPort.boundingBox(), "the present port under the application name");

  const portField = row.locator('input[type="number"], input[type="text"]').first();
  await expect(portField).toBeVisible();
  insideDialog(await portField.boundingBox(), "the target port field");

  const box = row.locator('input[type="checkbox"]').first();
  await expect(box).toBeVisible();
  insideDialog(await box.boundingBox(), "the move box");

  insideDialog(await sentence.boundingBox(), "the conflict sentence");

  for (const name of ["Move", "Cancel"]) {
    const button = dialog.getByRole("button", { name, exact: true });
    await expect(button).toBeVisible();
    insideDialog(await button.boundingBox(), `${name}`);
  }
});
