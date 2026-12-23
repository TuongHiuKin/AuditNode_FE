import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { loginAs } from "../../fixtures/actors";
import { backend, loginActor, type Session } from "../../fixtures/throwaway";

/**
 * "Save Network State" on a canvas that was filled by "Auto-Map from DB".
 *
 * The dependency projection draws one edge per dependency row. The edge id must be the
 * canvas's own key, not the dependency id: a new edge whose id is an existing dependency id
 * is refused with 409. This spec opens the canvas on a graph state that names the nodes but
 * not the dependency edge, auto-maps, saves, reloads, and saves again.
 */
type Dependency = {
  sourceAppId: string;
  destAppId: string | null;
  destinationPortMappingId: string | null;
  externalServiceId: string | null;
};

type StateNode = {
  id: string;
  nodeType: string;
  label: string;
  x: number;
  y: number;
  width: number | null;
  height: number | null;
  parentNodeId: string | null;
  referenceId: string | null;
};

type StateEdge = {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  sourceHandle: string;
  targetHandle: string;
  edgeType: string;
  label: string;
  referenceId: string | null;
};

type TopologyState = { version: number; nodes: StateNode[]; edges: StateEdge[] };

type Connection = {
  id: string;
  sourceAppId: string;
  targetAppId: string | null;
  destinationPortMappingId: string | null;
  externalServiceId: string | null;
};

async function connectionsOf(request: APIRequestContext, session: Session): Promise<Connection[]> {
  const response = await request.get(`${backend}/api/v1/topology/map`, { headers: session.headers });
  expect(response.status()).toBe(200);
  const body = await response.json() as { connections?: Connection[] };
  return (body.connections ?? []).map((connection) => ({
    id: connection.id,
    sourceAppId: connection.sourceAppId,
    targetAppId: connection.targetAppId,
    destinationPortMappingId: connection.destinationPortMappingId,
    externalServiceId: connection.externalServiceId,
  }));
}

async function stateOf(request: APIRequestContext, session: Session): Promise<TopologyState> {
  const response = await request.get(`${backend}/api/v1/topology/state`, { headers: session.headers });
  expect(response.status()).toBe(200);
  return await response.json() as TopologyState;
}

async function createApplication(request: APIRequestContext, session: Session, serverId: string, name: string, port: number) {
  const response = await request.post(`${backend}/api/v1/Applications`, {
    headers: session.headers,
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

/** The deployment row a fresh application got on the server: its node id on the canvas. */
async function portMappingOf(request: APIRequestContext, session: Session, serverId: string, appId: string) {
  const response = await request.get(`${backend}/api/v1/Infrastructure/servers/${serverId}/deployed-apps`, { headers: session.headers });
  expect(response.status(), "precondition: deployed apps of the server").toBe(200);
  const rows = await response.json() as { items?: { appId: string; portMappingId: string }[] } | { appId: string; portMappingId: string }[];
  const list = Array.isArray(rows) ? rows : rows.items ?? [];
  const mapping = list.find((row) => row.appId === appId);
  expect(mapping?.portMappingId, `precondition: port mapping of ${appId}`).toBeTruthy();
  return mapping!.portMappingId;
}

async function saveNetworkState(page: Page): Promise<void> {
  const answer = page.waitForResponse(
    (response) => response.url().includes("/api/v1/topology/state") && response.request().method() === "PUT",
    { timeout: 20_000 },
  );
  await page.getByRole("button", { name: /Save Network State/ }).click();
  const response = await answer;
  if (response.status() >= 300) {
    throw new Error(`PUT /api/v1/topology/state answered ${response.status()}: ${await response.text()}`);
  }
  await expect(page.getByText(/Network state saved/)).toBeVisible({ timeout: 20_000 });
}

test.describe("Dependency manager: auto-map, save, reload, save", () => {
  test.setTimeout(120_000);

  test("saves an auto-mapped dependency edge on the first try and again after a reload", async ({ page, request }) => {
    const owner = await loginActor(request, "owner");

    // The bootstrap seeds a server but no applications, so the fixture brings its own pair.
    const servers = await request.get(`${backend}/api/v1/Servers?view=mine&limit=1`, { headers: owner.headers });
    expect(servers.status()).toBe(200);
    const serverId = ((await servers.json()) as { items?: { id: string }[] }).items?.[0]?.id;
    expect(serverId, "precondition: the bootstrap seeded a server").toBeTruthy();

    const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    // A server cannot host two mappings on one port, so each run picks fresh ports.
    const port = 21000 + Math.floor(Math.random() * 8000);
    const source = await createApplication(request, owner, serverId!, `automap-src-${stamp}`, port);
    const target = await createApplication(request, owner, serverId!, `automap-dst-${stamp}`, port + 1);
    const sourceMappingId = await portMappingOf(request, owner, serverId!, source.id);
    const targetMappingId = await portMappingOf(request, owner, serverId!, target.id);

    const originalDependencies: Dependency[] = (await connectionsOf(request, owner)).map((connection) => ({
      sourceAppId: connection.sourceAppId,
      destAppId: connection.targetAppId,
      destinationPortMappingId: connection.destinationPortMappingId,
      externalServiceId: connection.externalServiceId,
    }));
    const originalState = await stateOf(request, owner);

    // The graph state this spec opens on: the three nodes, no edge. The dependency row exists, so
    // the projection draws its edge while the saved state does not hold it yet.
    const seeded = await request.put(`${backend}/api/v1/topology/state`, {
      headers: owner.headers,
      data: {
        version: originalState.version,
        nodes: [
          { id: serverId, nodeType: "server", label: "automap-server", x: 100, y: 100, width: 300, height: 200, parentNodeId: null, referenceId: serverId },
          { id: sourceMappingId, nodeType: "application", label: source.name, x: 40, y: 60, width: null, height: null, parentNodeId: serverId, referenceId: sourceMappingId },
          { id: targetMappingId, nodeType: "application", label: target.name, x: 40, y: 120, width: null, height: null, parentNodeId: serverId, referenceId: targetMappingId },
        ],
        edges: [],
        dependencies: [
          ...originalDependencies,
          { sourceAppId: source.id, destAppId: target.id, destinationPortMappingId: targetMappingId, externalServiceId: null },
        ],
      },
    });
    expect(seeded.status(), `precondition: graph state without the edge: ${await seeded.text()}`).toBe(204);

    try {
      const fixtureConnection = (await connectionsOf(request, owner))
        .find((connection) => connection.sourceAppId === source.id && connection.targetAppId === target.id);
      expect(fixtureConnection, "precondition: the dependency row exists").toBeTruthy();
      const dependencyId = fixtureConnection!.id;

      await loginAs(page, "owner");
      await page.goto("/dependency-manager");
      await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
      await expect(page.locator(".react-flow__node-appNode").filter({ hasText: source.name }).first()).toBeVisible({ timeout: 20_000 });
      await expect(page.locator(".react-flow__node-appNode").filter({ hasText: target.name }).first()).toBeVisible({ timeout: 20_000 });

      await page.getByRole("button", { name: /Auto-Map from DB/ }).click();
      const edges = page.locator(".react-flow__edge");
      await expect(edges).toHaveCount(1, { timeout: 20_000 });
      const edgeId = await edges.first().getAttribute("data-id");
      expect(edgeId, "the mapped edge carries a data-id").toBeTruthy();

      await saveNetworkState(page);
      expect(edgeId, "the canvas edge must not take the dependency id").not.toBe(dependencyId);

      const afterFirstSave = await stateOf(request, owner);
      expect(afterFirstSave.edges).toHaveLength(1);
      expect(afterFirstSave.edges[0]).toEqual(expect.objectContaining({
        id: edgeId,
        sourceNodeId: sourceMappingId,
        targetNodeId: targetMappingId,
        referenceId: dependencyId,
      }));

      await page.reload();
      await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
      await expect(page.locator(".react-flow__node-appNode").filter({ hasText: target.name }).first()).toBeVisible({ timeout: 20_000 });
      // The saved edge comes back once, under the id it was saved with.
      await expect(page.locator(`.react-flow__edge[data-id="${edgeId}"]`)).toHaveCount(1, { timeout: 20_000 });
      await expect(page.locator(".react-flow__edge")).toHaveCount(1, { timeout: 20_000 });

      await saveNetworkState(page);
      expect((await stateOf(request, owner)).edges.map((edge) => edge.id)).toEqual([edgeId]);
    } finally {
      // Put the state and the dependency set back, so a repeated run and the specs after this one
      // see the database they expect. The API has no application delete, so the two applications
      // stay; their unique names keep repeated runs from colliding.
      const current = await stateOf(request, owner);
      const restored = await request.put(`${backend}/api/v1/topology/state`, {
        headers: owner.headers,
        data: { version: current.version, nodes: originalState.nodes, edges: originalState.edges, dependencies: originalDependencies },
      });
      expect(restored.ok(), `fixture restore failed: ${restored.status()} ${await restored.text()}`).toBe(true);
    }
  });
});
