import { describe, expect, it } from "vitest";
import type { Edge, Node } from "@xyflow/react";
import * as graphContract from "@/features/dependency-graph/graphContract";
import {
  mapDependencyGraph,
  mergeUnsavedAdditions,
  restoreTopologyState,
  toTopologyState,
  validateConnection,
} from "@/features/dependency-graph/graphContract";

/**
 * FE-224: external services stand in a column of their own beside the farthest server, their
 * place is saved and restored with the graph, a "Rearrange" button lays everything out again,
 * and two external services still cannot be connected - now with a reason.
 *
 * The contract these tests pin (the RED card's hand-off to GREEN):
 *
 * 1. `externalServiceColumnPlace(nodes, rowIndex)` in `graphContract.ts` returns the place of an
 *    external service that has no saved position:
 *      x = right edge of the farthest box + 120,  y = 120 + rowIndex * 110
 *    A "box" is a node of type `serverNode`, `groupNode` or `boundaryFrame`. A box inside a parent
 *    box counts with its absolute place (its position plus its ancestors' positions). A box's
 *    size is read the way `nodeSize` reads it in `useDependencyLogic.ts`: `measured` first, then
 *    `width` / `height`, then `style.width` / `style.height`, then `data.width` / `data.height`.
 *    When the canvas holds no box at all the column starts at x = 120 (the same 120 px gap,
 *    measured from x = 0). Both places that today write `x: 900, y: 120 + index * 110`
 *    (`mapDependencyGraph` and `useDependencyLogic.fetchAndMapGraph`) must use this function.
 *
 * 2. `toTopologyState` writes an external service as a node with `nodeType: "external"`, the
 *    external service id as `referenceId`, and a GUID of its own as node id (the API types a
 *    node id as a Guid, so `external-<id>` cannot be stored). The id is stable: the same service
 *    gets the same id on every save. `restoreTopologyState` puts a stored external service back
 *    at its saved place, keeping the live node id and data so the edges of the dependency sync
 *    still point at it. An external service of a state saved before this change (a state without
 *    external entries) is placed in the column computed from the restored boxes and is part of
 *    the loaded graph, not an unsaved addition.
 *
 * 3. `rearrangeGraph(nodes)` returns the same nodes laid out again: servers in a grid,
 *    applications in rows inside their server, groups and frames around their content, external
 *    services in the column.
 *
 * 4. `validateConnection` refuses a connection between two external services with
 *    "Two external services cannot be connected. Connect an application to an external service."
 *    and keeps its own reason when an external service is the source of a connection to an
 *    application.
 */

type Place = { x: number; y: number };

/**
 * The two functions FE-224 adds. They are read through a typed cast so this file loads today and
 * every test reports its own missing behaviour instead of the whole file failing to import.
 */
type Fe224Additions = {
  externalServiceColumnPlace?: (nodes: Node[], rowIndex: number) => Place;
  rearrangeGraph?: (nodes: Node[]) => Node[];
};
const contract = graphContract as unknown as Fe224Additions;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXTERNAL_COLUMN_GAP = 120;
const EXTERNAL_COLUMN_TOP = 120;
const EXTERNAL_ROW_STEP = 110;
const APP_NODE_SIZE = { width: 240, height: 44 };
const EXTERNAL_NODE_SIZE = { width: 220, height: 64 };

type Box = { x: number; y: number; width: number; height: number };
const BOX_TYPES = new Set(["serverNode", "groupNode", "boundaryFrame"]);

function serverNode(id: string, x: number, y: number, width = 300, height = 200, extra: Partial<Node> = {}): Node {
  return {
    id,
    type: "serverNode",
    position: { x, y },
    style: { width, height },
    data: { server: { serverId: id, hostname: `${id}-host`, ipAddress: "10.0.0.1" }, width, height },
    ...extra,
  };
}

function externalNode(id: string, serviceId: string, name: string, x: number, y: number): Node {
  return {
    id: `external-${id}`,
    type: "externalServiceNode",
    position: { x, y },
    data: {
      service: {
        id: serviceId, name, kind: "SaaS", provider: name, endpoint: null, port: 443,
        environment: "Production", dependentApplicationCount: 1,
      },
    },
  };
}

function serverDto(id: string, applicationCount: number) {
  return {
    id,
    serverId: id,
    hostname: `${id}-host`,
    ipAddress: "10.0.0.1",
    labels: [],
    canEdit: true,
    applications: Array.from({ length: applicationCount }, (_, index) => ({
      id: `mapping-${id}-${index + 1}`,
      appId: `app-${id}-${index + 1}`,
      serverId: id,
      portMappingId: `mapping-${id}-${index + 1}`,
      name: `${id} app ${index + 1}`,
      port: 8000 + index,
      protocol: "TCP",
      canEdit: true,
    })),
  };
}

function externalDto(id: string, name: string) {
  return {
    id,
    name,
    kind: "SaaS",
    provider: name,
    endpoint: null,
    protocol: "HTTPS",
    port: 443,
    environment: "Production",
    dependentApplicationCount: 1,
  };
}

function sizeOf(node: Node): { width: number; height: number } {
  if (node.type === "appNode") return APP_NODE_SIZE;
  if (node.type === "externalServiceNode") return EXTERNAL_NODE_SIZE;
  const data = node.data as { width?: unknown; height?: unknown } | undefined;
  const width = Number(node.measured?.width ?? node.width ?? node.style?.width ?? data?.width ?? 0);
  const height = Number(node.measured?.height ?? node.height ?? node.style?.height ?? data?.height ?? 0);
  return {
    width: Number.isFinite(width) ? width : 0,
    height: Number.isFinite(height) ? height : 0,
  };
}

function absoluteBox(node: Node, byId: Map<string, Node>): Box {
  let x = node.position.x;
  let y = node.position.y;
  let parentId = node.parentId;
  const seen = new Set<string>([node.id]);
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    parentId = parent.parentId;
  }
  const size = sizeOf(node);
  return { x, y, width: size.width, height: size.height };
}

function intersects(left: Box, right: Box, epsilon = 0.5): boolean {
  return left.x < right.x + right.width - epsilon
    && left.x + left.width > right.x + epsilon
    && left.y < right.y + right.height - epsilon
    && left.y + left.height > right.y + epsilon;
}

function contains(outer: Box, inner: Box, tolerance = 0.5): boolean {
  return inner.x >= outer.x - tolerance
    && inner.y >= outer.y - tolerance
    && inner.x + inner.width <= outer.x + outer.width + tolerance
    && inner.y + inner.height <= outer.y + outer.height + tolerance;
}

function isAncestor(candidateId: string, node: Node, byId: Map<string, Node>): boolean {
  let parentId = node.parentId;
  const seen = new Set<string>([node.id]);
  while (parentId && !seen.has(parentId)) {
    if (parentId === candidateId) return true;
    seen.add(parentId);
    parentId = byId.get(parentId)?.parentId;
  }
  return false;
}

function formatBox(box: Box): string {
  return `x=${box.x} y=${box.y} w=${box.width} h=${box.height}`;
}

/** Every way the arranged graph still covers a box, puts an app outside its server or breaks a parent. */
function layoutProblems(nodes: Node[]): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const problems: string[] = [];
  const boxes = nodes.filter((node) => BOX_TYPES.has(node.type ?? "") || node.type === "externalServiceNode");
  const boxById = new Map(boxes.map((node) => [node.id, absoluteBox(node, byId)]));

  boxes.forEach((box, index) => {
    for (const other of boxes.slice(index + 1)) {
      if (isAncestor(other.id, box, byId) || isAncestor(box.id, other, byId)) continue;
      if (intersects(boxById.get(box.id)!, boxById.get(other.id)!)) {
        problems.push(
          `${box.id} [${formatBox(boxById.get(box.id)!)}] overlaps ${other.id} [${formatBox(boxById.get(other.id)!)}]`,
        );
      }
    }
  });

  for (const parent of boxes.filter((node) => BOX_TYPES.has(node.type ?? ""))) {
    const parentBox = boxById.get(parent.id)!;
    for (const child of boxes.filter((node) => node.parentId === parent.id)) {
      if (!contains(parentBox, boxById.get(child.id)!)) {
        problems.push(
          `${child.id} [${formatBox(boxById.get(child.id)!)}] is outside its parent ${parent.id} [${formatBox(parentBox)}]`,
        );
      }
    }
  }

  const applications = nodes.filter((node) => node.type === "appNode");
  for (const application of applications) {
    const own = absoluteBox(application, byId);
    const parent = application.parentId ? byId.get(application.parentId) : undefined;
    if (!parent) {
      problems.push(`${application.id} has no server box as its parent`);
      continue;
    }
    const parentBox = absoluteBox(parent, byId);
    if (!contains(parentBox, own)) {
      problems.push(`${application.id} [${formatBox(own)}] is outside ${parent.id} [${formatBox(parentBox)}]`);
    }
    const siblings = applications.filter((node) => node.parentId === application.parentId && node.id !== application.id);
    for (const sibling of siblings) {
      const siblingBox = absoluteBox(sibling, byId);
      if (intersects(own, siblingBox)) {
        problems.push(`${application.id} [${formatBox(own)}] overlaps ${sibling.id} [${formatBox(siblingBox)}]`);
      }
    }
  }

  return problems;
}

/** Where the column stands for these boxes: 120 px right of the farthest box (no external counted). */
function columnXOf(nodes: Node[]): number {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const boxes = nodes.filter((node) => BOX_TYPES.has(node.type ?? ""));
  const farthestRight = Math.max(
    ...boxes.map((box) => {
      const placed = absoluteBox(box, byId);
      return placed.x + placed.width;
    }),
  );
  return farthestRight + EXTERNAL_COLUMN_GAP;
}

describe("external service column placement", () => {
  it("starts the column 120 px right of nothing when the canvas holds no box", () => {
    expect(typeof contract.externalServiceColumnPlace, "FE-224 adds externalServiceColumnPlace to graphContract.ts").toBe("function");
    const place = contract.externalServiceColumnPlace!;
    expect(place([], 0)).toEqual({ x: 120, y: 120 });
    expect(place([], 3)).toEqual({ x: 120, y: EXTERNAL_COLUMN_TOP + 3 * EXTERNAL_ROW_STEP });
  });

  it("stands 120 px right of a single server box", () => {
    expect(typeof contract.externalServiceColumnPlace).toBe("function");
    const place = contract.externalServiceColumnPlace!;

    expect(place([serverNode("srv-1", 100, 100, 300, 200)], 0)).toEqual({ x: 520, y: 120 });
  });

  it("clears the farthest right edge of seven servers of different width and height", () => {
    expect(typeof contract.externalServiceColumnPlace).toBe("function");
    const place = contract.externalServiceColumnPlace!;
    const servers = [
      serverNode("srv-1", 100, 100, 300, 200),
      serverNode("srv-2", 550, 100, 450, 640),
      serverNode("srv-3", 1150, 100, 520, 200),
      serverNode("srv-4", 100, 900, 300, 200),
      serverNode("srv-5", 550, 900, 420, 320),
      serverNode("srv-6", 1150, 900, 300, 200),
      serverNode("srv-7", 1600, 900, 300, 260),
    ];
    expect(servers).toHaveLength(7);
    const farthestRight = 1600 + 300;

    const rows = [0, 1, 2].map((index) => place(servers, index));

    expect(rows).toEqual([
      { x: farthestRight + EXTERNAL_COLUMN_GAP, y: 120 },
      { x: farthestRight + EXTERNAL_COLUMN_GAP, y: 120 + EXTERNAL_ROW_STEP },
      { x: farthestRight + EXTERNAL_COLUMN_GAP, y: 120 + 2 * EXTERNAL_ROW_STEP },
    ]);
    for (const server of servers) {
      const box = absoluteBox(server, new Map(servers.map((node) => [node.id, node])));
      for (const row of rows) {
        const externalBox = { ...row, ...EXTERNAL_NODE_SIZE };
        expect(intersects(box, externalBox), `row ${JSON.stringify(row)} covers ${server.id}`).toBe(false);
      }
    }
  });

  it("counts a box inside a parent with its absolute place", () => {
    expect(typeof contract.externalServiceColumnPlace).toBe("function");
    const place = contract.externalServiceColumnPlace!;
    const frame: Node = {
      id: "frame-1",
      type: "boundaryFrame",
      position: { x: 100, y: 100 },
      style: { width: 400, height: 300 },
      data: { name: "Zone" },
    };
    // Inside the frame at (320, 60): absolute right edge 100 + 320 + 300 = 720, past the frame's 500.
    const innerServer = serverNode("srv-in", 320, 60, 300, 200, { parentId: "frame-1" });
    const innerGroup: Node = {
      id: "group-1",
      type: "groupNode",
      position: { x: 40, y: 60 },
      parentId: "frame-1",
      style: { width: 200, height: 150 },
      data: { label: "Cluster" },
    };

    expect(place([frame, innerServer, innerGroup], 0)).toEqual({ x: 720 + EXTERNAL_COLUMN_GAP, y: 120 });
  });

  it("reads the size of a box the way the hook measures a node, measured size first", () => {
    expect(typeof contract.externalServiceColumnPlace).toBe("function");
    const place = contract.externalServiceColumnPlace!;
    const measured: Node = {
      id: "srv-measured",
      type: "serverNode",
      position: { x: 100, y: 100 },
      measured: { width: 500, height: 300 },
      data: { server: { serverId: "srv-measured" } },
    };

    expect(place([measured], 0)).toEqual({ x: 100 + 500 + EXTERNAL_COLUMN_GAP, y: 120 });
  });

  it("places the projected external services of mapDependencyGraph in the column beside the farthest server", () => {
    const graph = mapDependencyGraph({
      servers: [serverDto("srv-1", 1), serverDto("srv-2", 1)],
      externalServices: [externalDto("svc-1", "Stripe"), externalDto("svc-2", "SendGrid")],
      connections: [],
    } as never);
    // The grid puts the two 300 wide servers at x 100 and 550: the farthest right edge is 850.
    const externals = graph.nodes.filter((node) => node.type === "externalServiceNode");

    expect(externals.map((node) => node.position)).toEqual([
      { x: 850 + EXTERNAL_COLUMN_GAP, y: 120 },
      { x: 850 + EXTERNAL_COLUMN_GAP, y: 120 + EXTERNAL_ROW_STEP },
    ]);
  });

  it("places a projected external service at x 120 when the map has no server", () => {
    const graph = mapDependencyGraph({
      servers: [],
      externalServices: [externalDto("svc-1", "Stripe")],
      connections: [],
    } as never);

    expect(graph.nodes.find((node) => node.type === "externalServiceNode")?.position).toEqual({ x: 120, y: 120 });
  });
});

describe("external service position saved with the graph", () => {
  const server = serverNode("srv-1", 100, 100, 300, 200);
  const app = (id: string): Node => ({
    id,
    type: "appNode",
    parentId: "srv-1",
    extent: "parent",
    position: { x: 40, y: 60 },
    data: {
      app: {
        id, appId: `app-${id}`, serverId: "srv-1", portMappingId: id, appName: `App ${id}`,
        portNumber: 443, protocol: "HTTPS",
      },
    },
  });
  const stripe = externalNode("svc-1", "svc-1", "Stripe", 970, 240);
  const SAVED_EXTERNAL_ID = "44444444-4444-4444-8444-444444444444";

  it("stores an external service as an external node with its service id as reference", () => {
    const state = toTopologyState([server, app("mapping-1"), stripe], []);

    const stored = state.nodes.filter((node) => node.nodeType === "external");
    expect(stored).toHaveLength(1);
    expect(stored[0]).toEqual(expect.objectContaining({
      nodeType: "external",
      referenceId: "svc-1",
      label: "Stripe",
      x: 970,
      y: 240,
      parentNodeId: null,
    }));
    expect(stored[0].id, "the API types a node id as a Guid, so the stored id must be one").toMatch(UUID_PATTERN);
    expect(stored[0].id).not.toBe(stripe.id);
    expect(state.nodes.map((node) => node.id)).toEqual(expect.arrayContaining(["srv-1", "mapping-1"]));

    const again = toTopologyState([server, app("mapping-1"), stripe], []);
    expect(again.nodes.find((node) => node.nodeType === "external")?.id, "the stored id is stable").toBe(stored[0].id);
  });

  it("keeps the edges that touch an external service out of the saved state", () => {
    const edges: Edge[] = [
      { id: "edge-internal", source: "mapping-1", target: "mapping-2" },
      { id: "edge-external", source: "mapping-1", target: stripe.id },
    ];

    const state = toTopologyState([server, app("mapping-1"), app("mapping-2"), stripe], edges);

    expect(state.edges.map((edge) => edge.id)).toEqual(["edge-internal"]);
  });

  it("restores the saved place of an external service over the live column place", () => {
    const live = mapDependencyGraph({
      servers: [serverDto("srv-1", 1)],
      externalServices: [externalDto("svc-1", "Stripe")],
      connections: [{
        id: "dep-1", sourceAppId: "app-srv-1-1", targetAppId: null, destinationPortMappingId: null,
        destinationServerId: null, externalServiceId: "svc-1", connectionType: "HTTPS", canEdit: true,
      }],
    } as never);
    expect(
      live.nodes.find((node) => node.type === "externalServiceNode")?.position,
      "precondition: the live graph puts the external service in the column",
    ).toEqual({ x: 400 + EXTERNAL_COLUMN_GAP, y: 120 });

    const restored = restoreTopologyState({
      version: 2,
      nodes: [
        { id: "srv-1", nodeType: "server", label: "srv-1-host", x: 100, y: 100, width: 300, height: 200, parentNodeId: null, referenceId: "srv-1" },
        { id: "mapping-srv-1-1", nodeType: "application", label: "srv-1 app 1", x: 40, y: 60, width: null, height: null, parentNodeId: "srv-1", referenceId: "mapping-srv-1-1" },
        { id: SAVED_EXTERNAL_ID, nodeType: "external", label: "Stripe", x: 660, y: 420, width: null, height: null, parentNodeId: null, referenceId: "svc-1" },
      ],
      edges: [],
    }, live);

    const externals = restored.nodes.filter((node) => node.type === "externalServiceNode");
    expect(externals).toHaveLength(1);
    expect(externals[0].id, "the restored node keeps the live id its edges point at").toBe("external-svc-1");
    expect(externals[0].position).toEqual({ x: 660, y: 420 });
    expect((externals[0].data as { service: { name: string } }).service.name).toBe("Stripe");
    expect(restored.edges.find((edge) => edge.data?.dependencyId === "dep-1")?.target).toBe(externals[0].id);
  });

  it("puts an external service of a state saved before this change in the column and keeps it out of the unsaved additions", () => {
    const live = mapDependencyGraph({
      servers: [serverDto("srv-1", 1), serverDto("srv-2", 1)],
      externalServices: [externalDto("svc-1", "Stripe"), externalDto("svc-2", "SendGrid")],
      connections: [],
    } as never);

    // A state written before external services were stored: nodes for the two servers only, and
    // the operator had moved them. The second server's right edge is 1100 + 300 = 1400.
    const restored = restoreTopologyState({
      version: 4,
      nodes: [
        { id: "srv-1", nodeType: "server", label: "srv-1-host", x: 700, y: 100, width: 300, height: 200, parentNodeId: null, referenceId: "srv-1" },
        { id: "srv-2", nodeType: "server", label: "srv-2-host", x: 1100, y: 100, width: 300, height: 200, parentNodeId: null, referenceId: "srv-2" },
      ],
      edges: [],
    }, live);

    const externals = restored.nodes.filter((node) => node.type === "externalServiceNode");
    expect(externals.map((node) => node.position)).toEqual([
      { x: 1400 + EXTERNAL_COLUMN_GAP, y: 120 },
      { x: 1400 + EXTERNAL_COLUMN_GAP, y: 120 + EXTERNAL_ROW_STEP },
    ]);

    // A reload of the same graph keeps them where the column puts them, drawn once, nothing dropped.
    const merged = mergeUnsavedAdditions({ loaded: restored, baseline: restored, canvas: restored, sameVersion: true });
    expect(merged.nodes.filter((node) => node.type === "externalServiceNode")).toHaveLength(2);
    expect(merged.dropped).toEqual([]);
  });
});

describe("rearrange", () => {
  const appsOf = (serverId: string, count: number): Node[] => Array.from({ length: count }, (_, index) => ({
    id: `mapping-${serverId}-${index + 1}`,
    type: "appNode",
    parentId: serverId,
    extent: "parent",
    position: { x: 0, y: 0 },
    data: {
      app: {
        id: `mapping-${serverId}-${index + 1}`,
        appId: `app-${serverId}-${index + 1}`,
        serverId,
        portMappingId: `mapping-${serverId}-${index + 1}`,
        appName: `${serverId} app ${index + 1}`,
        portNumber: 8000 + index,
        protocol: "TCP",
      },
    },
  })) as Node[];

  const serverWithApps = (id: string, count: number, extra: Partial<Node> = {}): Node =>
    serverNode(id, 0, 0, 300, Math.max(200, 80 + count * 60), extra);

  /** The graph a user leaves behind: every box on top of every other, containers too small. */
  function messyGraph(): Node[] {
    const group: Node = {
      id: "group-1", type: "groupNode", position: { x: 0, y: 0 },
      style: { width: 120, height: 90 }, data: { label: "Cluster" },
    };
    const frame: Node = {
      id: "frame-1", type: "boundaryFrame", position: { x: 0, y: 0 },
      style: { width: 120, height: 90 }, data: { name: "Zone" },
    };
    return [
      serverWithApps("srv-1", 3),
      serverWithApps("srv-2", 2),
      serverWithApps("srv-3", 1),
      serverWithApps("srv-4", 2),
      ...appsOf("srv-1", 3),
      ...appsOf("srv-2", 2),
      ...appsOf("srv-3", 1),
      ...appsOf("srv-4", 2),
      group,
      serverWithApps("srv-5", 2, { parentId: "group-1", extent: "parent", position: { x: 5, y: 5 } }),
      ...appsOf("srv-5", 2),
      frame,
      serverWithApps("srv-6", 1, { parentId: "frame-1", extent: "parent", position: { x: 5, y: 5 } }),
      ...appsOf("srv-6", 1),
      externalNode("svc-1", "svc-1", "Stripe", 0, 0),
      externalNode("svc-2", "svc-2", "SendGrid", 0, 0),
    ];
  }

  it("lays the boxes out without overlap, applications inside their server and containers around their content", () => {
    expect(typeof contract.rearrangeGraph, "FE-224 adds rearrangeGraph to graphContract.ts").toBe("function");
    const nodes = messyGraph();
    const arranged = contract.rearrangeGraph!(nodes);

    expect(arranged).toHaveLength(nodes.length);
    expect(arranged.map((node) => node.id).sort()).toEqual(nodes.map((node) => node.id).sort());
    expect(layoutProblems(arranged)).toEqual([]);
  });

  it("puts the servers in a grid, not in one line", () => {
    expect(typeof contract.rearrangeGraph).toBe("function");
    const arranged = contract.rearrangeGraph!(messyGraph());
    const rootServers = arranged.filter((node) => node.type === "serverNode" && !node.parentId);
    expect(rootServers).toHaveLength(4);

    const columns = new Set(rootServers.map((node) => node.position.x));
    const rows = new Set(rootServers.map((node) => node.position.y));
    expect(columns.size, `the four root servers sit in ${columns.size} column(s)`).toBeGreaterThanOrEqual(2);
    expect(rows.size, `the four root servers sit in ${rows.size} row(s)`).toBeGreaterThanOrEqual(2);
  });

  it("puts the external services in the column beside the farthest box, one below the other", () => {
    expect(typeof contract.rearrangeGraph).toBe("function");
    const arranged = contract.rearrangeGraph!(messyGraph());
    const byId = new Map(arranged.map((node) => [node.id, node]));
    const externals = arranged.filter((node) => node.type === "externalServiceNode");
    expect(externals).toHaveLength(2);

    const expectedX = columnXOf(arranged);
    expect(externals.map((node) => node.position.x)).toEqual([expectedX, expectedX]);
    expect(externals[0].position.y).toBe(EXTERNAL_COLUMN_TOP);
    expect(externals[1].position.y).toBe(EXTERNAL_COLUMN_TOP + EXTERNAL_ROW_STEP);
    const firstBox = absoluteBox(externals[0], byId);
    const secondBox = absoluteBox(externals[1], byId);
    expect(intersects(firstBox, secondBox)).toBe(false);
    for (const box of arranged.filter((node) => BOX_TYPES.has(node.type ?? ""))) {
      const placed = absoluteBox(box, byId);
      expect(intersects(placed, firstBox), `the column covers ${box.id}`).toBe(false);
      expect(intersects(placed, secondBox), `the column covers ${box.id}`).toBe(false);
    }
  });
});

describe("refusing two external services", () => {
  const service = (id: string, name: string) => ({
    id, name, kind: "SaaS", provider: name, endpoint: null, port: 443,
    environment: "Production", dependentApplicationCount: 0,
  });
  const nodes: Node[] = [
    { id: "mapping-1", type: "appNode", position: { x: 0, y: 0 }, data: { app: { appId: "app-1", portMappingId: "mapping-1", appName: "Caller" } } },
    { id: "external-a", type: "externalServiceNode", position: { x: 0, y: 0 }, data: { service: service("svc-a", "Stripe") } },
    { id: "external-b", type: "externalServiceNode", position: { x: 0, y: 0 }, data: { service: service("svc-b", "SendGrid") } },
  ];
  const TWO_EXTERNALS = "Two external services cannot be connected. Connect an application to an external service.";

  it("refuses a connection between two external services with a reason", () => {
    expect(validateConnection({ source: "external-a", target: "external-b" }, nodes, [])).toBe(TWO_EXTERNALS);
  });

  it("keeps its own reason when an external service is the source of a connection to an application", () => {
    expect(validateConnection({ source: "external-a", target: "mapping-1" }, nodes, []))
      .toBe("An external service cannot call into your infrastructure.");
  });

  it("still accepts an application depending on an external service", () => {
    expect(validateConnection({ source: "mapping-1", target: "external-a" }, nodes, [])).toBeNull();
  });
});
