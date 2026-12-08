import { expect, test, type APIRequestContext } from "@playwright/test";
import { actor, loginAs } from "../../fixtures/actors";
import { crossBrowserGaps } from "../../fixtures/cross-browser";

const backend = process.env.E2E_BACKEND_URL ?? "http://localhost:15000";

type DependencyItem = {
  sourceAppId: string;
  destAppId: string | null;
  destinationPortMappingId: string | null;
  externalServiceId: string | null;
};

/**
 * `PUT /Dependencies/sync` replaces the owner's whole dependency set, and the server refuses a
 * request that would remove a dependency a topology edge still references. A fixture that sent
 * only its own dependency therefore failed on any database that already held some. Reading the
 * current set first lets the fixture speak for the whole set: its own item plus what exists.
 */
async function currentDependencies(
  request: APIRequestContext,
  headers: Record<string, string>,
): Promise<DependencyItem[]> {
  const response = await request.get(`${backend}/api/v1/topology/map`, { headers });
  expect(response.status()).toBe(200);
  const body = await response.json() as { connections?: Array<{
    sourceAppId: string;
    targetAppId: string | null;
    destinationPortMappingId: string | null;
    externalServiceId: string | null;
  }> };
  return (body.connections ?? []).map((connection) => ({
    sourceAppId: connection.sourceAppId,
    destAppId: connection.targetAppId,
    destinationPortMappingId: connection.destinationPortMappingId,
    externalServiceId: connection.externalServiceId,
  }));
}

async function token(request: APIRequestContext) {
  const credentials = actor("owner");
  const response = await request.post(`${backend}/api/v1/auth/login`, { data: credentials });
  expect(response.status()).toBe(200);
  const body = await response.json() as { accessToken: string };
  return { Authorization: `Bearer ${body.accessToken}` };
}

/**
 * Builds the smallest catalog that puts an external service on the topology canvas, then
 * removes it. Creating the fixture in the test keeps it independent of whatever the bootstrap
 * happened to seed; the cleanup in `finally` keeps repeated runs from piling up duplicates.
 */
async function withExternalDependency(
  request: APIRequestContext,
  name: string,
  environment: string,
  body: (context: { headers: Record<string, string> }) => Promise<void>,
) {
  const headers = await token(request);
  // Date.now() alone collides when several tests build a fixture inside the same second, and
  // appCode is globally unique per owner. A random suffix keeps them independent.
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const serviceResponse = await request.post(`${backend}/api/v1/external-services`, {
    headers,
    data: { name, kind: "SaaS", environment, endpoint: "https://payments.example.test", port: 443, protocol: "HTTPS" },
  });
  expect(serviceResponse.status()).toBe(201);
  const service = await serviceResponse.json() as { id: string };

  try {
    // Reuse a bootstrapped server. Creating one needs a datacenter id and status vocabulary
    // that the fixture has no business duplicating; the seed already owns a valid server.
    const serversResponse = await request.get(`${backend}/api/v1/Servers`, { headers });
    expect(serversResponse.status()).toBe(200);
    const serverPage = await serversResponse.json() as { items?: { id: string }[] };
    const serverId = (serverPage.items ?? [])[0]?.id;
    expect(serverId).toBeTruthy();

    const appResponse = await request.post(`${backend}/api/v1/Applications`, {
      headers,
      data: {
        appCode: `TPL${stamp}`,
        appName: `topology-app-${stamp}`,
        ownerTeam: "Platform",
        risk: "LOW",
        // Port must differ per test too: the same server cannot host two mappings on one port.
        deployment: { serverId, portNumber: 18000 + Math.floor(Math.random() * 2000), protocol: "HTTPS" },
        labels: [],
      },
    });
    expect(appResponse.status()).toBe(201);
    const application = await appResponse.json() as { id: string };

    // The whole current set is needed, not just this fixture's item: see currentDependencies.
    const original = await currentDependencies(request, headers);

    // `version` is required for optimistic concurrency, so read it after the dependency set,
    // because a sync bumps the version.
    const stateResponse = await request.get(`${backend}/api/v1/topology/state`, { headers });
    expect(stateResponse.status()).toBe(200);
    const state = await stateResponse.json() as { version?: number };
    expect(typeof state.version).toBe("number");

    const dependencyResponse = await request.put(`${backend}/api/v1/Dependencies/sync`, {
      headers,
      data: {
        version: state.version,
        // Everything already on record plus this fixture's own dependency. Without the existing
        // items the server reads the request as "delete all of those" and refuses it.
        dependencies: [
          ...original,
          { sourceAppId: application.id, destAppId: null, destinationPortMappingId: null, externalServiceId: service.id },
        ],
      },
    });
    if (!dependencyResponse.ok()) {
      throw new Error(`dependency sync failed: ${dependencyResponse.status()} ${await dependencyResponse.text()}`);
    }

    try {
      await body({ headers });
    } finally {
      // Put the original set back so a reused database does not accumulate fixture rows.
      const latest = await request.get(`${backend}/api/v1/topology/state`, { headers });
      expect(latest.status()).toBe(200);
      const latestState = await latest.json() as { version?: number };
      const restore = await request.put(`${backend}/api/v1/Dependencies/sync`, {
        headers,
        data: { version: latestState.version, dependencies: original },
      });
      expect(restore.ok(), `dependency restore failed: ${restore.status()} ${await restore.text()}`).toBe(true);
    }
  } finally {
    await request.delete(`${backend}/api/v1/external-services/${service.id}`, { headers });
  }
}

test.describe("Topology inventory", () => {
  // The page opens filtered to Development. A fixture recorded in another environment would
  // therefore be invisible for a reason that has nothing to do with what these tests assert,
  // so every test selects "All" first and narrows deliberately where that is the point.
  // Environment is a custom Dropdown (button + menu), not a native select.
  async function openTopology(page: import("@playwright/test").Page) {
    await loginAs(page, "owner");
    await page.goto("/topology");
    // The Dropdown renders its current value, not its label, so the trigger reads "Development"
    // on first load. Clicking by label name would never match.
    await page.getByRole("button", { name: "Development", exact: true }).click();
    // Options are plain buttons inside a portal, not menu items.
    await page.getByRole("button", { name: "All", exact: true }).click();
  }

  test("an external service appears as its own node, distinct from infrastructure", async ({ page, request, browserName }) => {
    test.skip(browserName === "webkit", crossBrowserGaps.topologyExternalService);
    // Known failure on every engine: the dependency-sync fixture returns 400 on this database.
    const name = `Topology External ${Date.now()}`;

    await withExternalDependency(request, name, "Production", async () => {
      await openTopology(page);

      const node = page.getByTestId("external-service-node").filter({ hasText: name });
      await expect(node).toBeVisible({ timeout: 20_000 });
      // The kind renders on the node, which is what distinguishes a third-party system from a
      // server card that would also show a name.
      await expect(node).toContainText(/SaaS/i);
    });
  });

  test("filtering by environment hides an external service from another environment", async ({ page, request, browserName }) => {
    test.skip(browserName === "webkit", crossBrowserGaps.topologyExternalService);
    // Known failure on every engine: the dependency-sync fixture returns 400 on this database.
    const name = `Topology Env ${Date.now()}`;

    // Recorded against Staging, so a Production filter must not surface it.
    await withExternalDependency(request, name, "Staging", async ({ headers }) => {
      const staging = await request.get(`${backend}/api/v1/topology/map?environment=Staging`, { headers });
      expect(staging.status()).toBe(200);
      const stagingBody = await staging.json() as { externalServices?: { name: string }[] };
      expect(stagingBody.externalServices?.some((service) => service.name === name)).toBe(true);

      const production = await request.get(`${backend}/api/v1/topology/map?environment=Production`, { headers });
      expect(production.status()).toBe(200);
      const productionBody = await production.json() as { externalServices?: { name: string }[] };
      expect(
        productionBody.externalServices?.some((service) => service.name === name),
        "a Staging service must not leak into a Production-filtered map",
      ).toBe(false);

      await openTopology(page);
      await expect(page.getByTestId("external-service-node").filter({ hasText: name })).toHaveCount(0, { timeout: 20_000 });
    });
  });

  test("the canvas draws no edges between servers and external services", async ({ page, request, browserName }) => {
    test.skip(browserName === "webkit", crossBrowserGaps.topologyExternalService);
    // Known failure on every engine: the dependency-sync fixture returns 400 on this database.
    const name = `Topology NoEdge ${Date.now()}`;

    await withExternalDependency(request, name, "Production", async () => {
      await openTopology(page);

      const node = page.getByTestId("external-service-node").filter({ hasText: name });
      await expect(node).toBeVisible({ timeout: 20_000 });

      // Topology is an inventory of what exists where. Connections are drawn on the Dependency
      // page, so a leaked edge here would mean the two surfaces have blurred.
      await expect(page.locator(".react-flow__edge")).toHaveCount(0);
    });
  });
});
