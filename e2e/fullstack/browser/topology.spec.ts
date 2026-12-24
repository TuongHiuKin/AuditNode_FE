import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import {
  backend,
  createDatacenter,
  createServer,
  loginUi,
  newSession,
  type Account,
} from "../../fixtures/throwaway";

type ThrowawaySession = Awaited<ReturnType<typeof newSession>>;

/**
 * Builds the smallest catalog that puts an external service on the topology canvas, then
 * removes it. Every test runs on its own throwaway account with its own datacenter and server,
 * so the fixed port is free each time and no test sees another one's catalog. The cleanup in
 * `finally` removes the external service; its dependency row cascades away with it.
 */
async function withExternalDependency(
  request: APIRequestContext,
  name: string,
  environment: string,
  body: (context: { session: ThrowawaySession }) => Promise<void>,
) {
  const session = await newSession(request, "topology");
  const datacenter = await createDatacenter(request, session);
  const server = await createServer(request, session, datacenter.id, { hostname: "topology-server" });
  // Date.now() alone collides when several tests build a fixture inside the same second, and
  // appCode is unique per owner. A random suffix keeps them independent.
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const serviceResponse = await request.post(`${backend}/api/v1/external-services`, {
    headers: session.headers,
    data: { name, kind: "SaaS", environment, endpoint: "https://payments.example.test", port: 443, protocol: "HTTPS" },
  });
  expect(serviceResponse.status()).toBe(201);
  const service = await serviceResponse.json() as { id: string };

  try {
    const appResponse = await request.post(`${backend}/api/v1/Applications`, {
      headers: session.headers,
      data: {
        appCode: `TPL${stamp}`,
        appName: `topology-app-${stamp}`,
        ownerTeam: "Platform",
        risk: "LOW",
        // The account's server is new, so the fixed port is free every time.
        deployment: { serverId: server.id, portNumber: 8443, protocol: "HTTPS" },
        labels: [],
      },
    });
    expect(appResponse.status()).toBe(201);
    const application = await appResponse.json() as { id: string };

    // The account is new, so its dependency set starts empty and the fixture speaks for all of it.
    const stateResponse = await request.get(`${backend}/api/v1/topology/state`, { headers: session.headers });
    expect(stateResponse.status()).toBe(200);
    const state = await stateResponse.json() as { version?: number };
    expect(typeof state.version).toBe("number");

    const dependencyResponse = await request.put(`${backend}/api/v1/Dependencies/sync`, {
      headers: session.headers,
      data: {
        version: state.version,
        dependencies: [
          { sourceAppId: application.id, destAppId: null, destinationPortMappingId: null, externalServiceId: service.id },
        ],
      },
    });
    if (!dependencyResponse.ok()) {
      throw new Error(`dependency sync failed: ${dependencyResponse.status()} ${await dependencyResponse.text()}`);
    }

    await body({ session });
  } finally {
    await request.delete(`${backend}/api/v1/external-services/${service.id}`, { headers: session.headers });
  }
}

test.describe("Topology inventory", () => {
  // The page opens on All environments, so a fixture recorded in any environment is on the map
  // without touching the filter. Environment is a custom Dropdown (button + menu), not a native
  // select, so a test that narrows the environment opens that menu by its label.
  async function openTopology(page: Page, account: Account) {
    await loginUi(page, account);
    await page.goto("/topology");
    await expect(page.locator(".react-flow")).toBeVisible({ timeout: 20_000 });
  }

  test("an external service appears as its own node, distinct from infrastructure", async ({ page, request }) => {
    const name = `Topology External ${Date.now()}`;

    await withExternalDependency(request, name, "Production", async ({ session }) => {
      await openTopology(page, session.account);

      const node = page.getByTestId("external-service-node").filter({ hasText: name });
      await expect(node).toBeVisible({ timeout: 20_000 });
      // The kind renders on the node, which is what distinguishes a third-party system from a
      // server card that would also show a name.
      await expect(node).toContainText(/SaaS/i);
    });
  });

  test("filtering by environment hides an external service from another environment", async ({ page, request }) => {
    const name = `Topology Env ${Date.now()}`;

    // Recorded against Staging, so a Production filter must not surface it.
    await withExternalDependency(request, name, "Staging", async ({ session }) => {
      const staging = await request.get(`${backend}/api/v1/topology/map?environment=Staging`, { headers: session.headers });
      expect(staging.status()).toBe(200);
      const stagingBody = await staging.json() as { externalServices?: { name: string }[] };
      expect(stagingBody.externalServices?.some((service) => service.name === name)).toBe(true);

      const production = await request.get(`${backend}/api/v1/topology/map?environment=Production`, { headers: session.headers });
      expect(production.status()).toBe(200);
      const productionBody = await production.json() as { externalServices?: { name: string }[] };
      expect(
        productionBody.externalServices?.some((service) => service.name === name),
        "a Staging service must not leak into a Production-filtered map",
      ).toBe(false);

      await openTopology(page, session.account);
      const node = page.getByTestId("external-service-node").filter({ hasText: name });
      // The page opens on All environments, so the Staging service is on the map first.
      await expect(node).toBeVisible({ timeout: 20_000 });
      // Narrowing to Production is what has to hide it.
      await page.getByRole("button", { name: "Environment", exact: true }).click();
      await page.getByRole("button", { name: "Production", exact: true }).click();
      await expect(node).toHaveCount(0, { timeout: 20_000 });
    });
  });

  test("the canvas draws no edges between servers and external services", async ({ page, request }) => {
    const name = `Topology NoEdge ${Date.now()}`;

    await withExternalDependency(request, name, "Production", async ({ session }) => {
      await openTopology(page, session.account);

      const node = page.getByTestId("external-service-node").filter({ hasText: name });
      await expect(node).toBeVisible({ timeout: 20_000 });

      // Topology is an inventory of what exists where. Connections are drawn on the Dependency
      // page, so a leaked edge here would mean the two surfaces have blurred.
      await expect(page.locator(".react-flow__edge")).toHaveCount(0);
    });
  });
});
