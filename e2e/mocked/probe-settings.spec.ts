import { test, expect } from "@playwright/test";

/**
 * Probe settings on a port mapping, with the API mocked. This proves the panel is reachable from
 * the inventory drawer and that the request it sends is the one the route accepts; the backend
 * behaviour itself is covered by the API integration suite.
 */

const application = {
  id: "app-probe-1",
  appCode: "PRB-01",
  appName: "Probe target",
  ownerTeam: "core",
  risk: "Low",
  techStack: ".NET",
  labels: [],
  capabilities: {
    canRead: true,
    canEditProperties: true,
    canCreate: true,
    canDelete: true,
    canChangeLabels: true,
    canChangeOwner: false,
    canManageGrants: true,
  },
  servers: [
    {
      portMappingId: "mapping-probe-1",
      id: "srv-probe-1",
      hostname: "probe-host",
      ipAddress: "10.0.0.5",
      portNumber: 8080,
      protocol: "TCP",
    },
  ],
};

const probeRow = {
  portMappingId: "mapping-probe-1",
  serverId: "srv-probe-1",
  applicationId: "app-probe-1",
  portNumber: 8080,
  protocol: "TCP",
  probeEnabled: false,
  probeKind: "TCP",
  probeHttpPath: null,
  status: "UNKNOWN",
  latencyMs: null,
  checkedAt: null,
  changedAt: null,
  canEdit: true,
};

test("an owner enables HTTP probing on a port mapping", async ({ page }) => {
  await page.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({
      json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] },
    }),
  );
  await page.route(/\/api\/v1\/applications\/app-probe-1$/, (route) => route.fulfill({ json: application }));
  await page.route(/\/api\/v1\/applications(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [application], nextCursor: null, hasNextPage: false } }),
  );
  await page.route(/\/api\/v1\/(?:servers|datacenters|labels)(?:\?|$)/, (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, hasNextPage: false } }),
  );

  let saved: unknown = null;
  await page.route(/\/api\/v1\/probe-status\/mapping-probe-1\/settings$/, async (route) => {
    saved = route.request().postDataJSON();
    await route.fulfill({
      json: { ...probeRow, probeEnabled: true, probeKind: "HTTP", probeHttpPath: "/health" },
    });
  });
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [probeRow] }));

  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();

  await page.getByRole("link", { name: "Applications", exact: true }).click();
  await expect(page.getByText("Probe target")).toBeVisible({ timeout: 15000 });
  const row = page.locator("main tbody tr", { hasText: "Probe target" }).first();
  await row.getByRole("button", { name: "Edit" }).click();
  await row.getByRole("button", { name: "More details" }).click();

  await page.getByRole("radio", { name: /probe-host/i }).check();
  const enable = page.getByLabel("Enable probing");
  await expect(enable).toBeVisible();
  await enable.check();
  await page.getByLabel("Protocol").selectOption("HTTP");
  await page.getByLabel("HTTP path").fill("/health");
  await page.getByRole("button", { name: /save probe settings/i }).click();

  await expect.poll(() => saved).toEqual({ enabled: true, kind: "HTTP", httpPath: "/health" });
  await expect(page.getByText("Probe settings saved")).toBeVisible();
});
