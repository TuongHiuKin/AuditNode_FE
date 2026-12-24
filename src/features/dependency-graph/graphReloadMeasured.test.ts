import { describe, expect, it } from "vitest";
import type { Edge, Node } from "@xyflow/react";
import { mergeUnsavedAdditions } from "@/features/dependency-graph/graphContract";

/**
 * FE-238: when a loaded graph is applied to the canvas, a box that is already drawn keeps the
 * measured size React Flow gave it. A loaded node without `measured` is hidden until React Flow
 * measures it again, and in that gap the applications inside a server sit at the wrong place,
 * so a mouse press in the gap grabs the server instead of a connection handle.
 *
 * `mergeUnsavedAdditions` is where the loaded graph meets the canvas, so the size is carried
 * there: from the canvas node with the same id, for every loaded node, also when the version
 * changed. A loaded node that is new to the canvas has nothing to carry, and a server box whose
 * fixed size differs from the canvas box (it grew) keeps no stale measured size.
 */
type Snapshot = { nodes: Node[]; edges: Edge[] };

const SERVER_SIZE = { width: 300, height: 200 };
const APP_SIZE = { width: 240, height: 44 };
const MEASURED_SERVER = { width: 300, height: 200 };

/** A server node as `mapDependencyGraph` builds it: its fixed size sits in `style` and `data`. */
const serverNode = (id: string, height: number, measured?: { width: number; height: number }): Node => ({
  id,
  type: "serverNode",
  position: { x: 100, y: 100 },
  style: { width: SERVER_SIZE.width, height },
  data: {
    server: { serverId: id, hostname: `${id}-host`, ipAddress: "10.0.0.1" },
    width: SERVER_SIZE.width,
    height,
  },
  ...(measured ? { measured } : {}),
});

/** An application node: it has no fixed size of its own, it is drawn at the measured one. */
const appNode = (id: string, name: string, parentId: string, measured?: { width: number; height: number }): Node => ({
  id,
  type: "appNode",
  position: { x: 40, y: 60 },
  parentId,
  extent: "parent",
  data: {
    app: {
      id,
      appId: `app-${id}`,
      serverId: parentId,
      portMappingId: id,
      appName: name,
      portNumber: 8080,
      protocol: "TCP",
    },
  },
  ...(measured ? { measured } : {}),
});

const measuredOf = (result: { nodes: Node[] }, id: string) =>
  result.nodes.find((node) => node.id === id)?.measured;

describe("a loaded graph keeps the measured size of the boxes already on the canvas", () => {
  it("keeps the measured size of the canvas node when the same version is loaded again", () => {
    const loaded: Snapshot = {
      nodes: [serverNode("srv-1", SERVER_SIZE.height), appNode("mapping-1", "Order service", "srv-1")],
      edges: [],
    };
    // The canvas holds the same graph as React Flow drew it: both nodes are measured.
    const canvas: Snapshot = {
      nodes: [
        serverNode("srv-1", SERVER_SIZE.height, MEASURED_SERVER),
        appNode("mapping-1", "Order service", "srv-1", APP_SIZE),
      ],
      edges: [],
    };

    const result = mergeUnsavedAdditions({ loaded, baseline: loaded, canvas, sameVersion: true });

    expect(measuredOf(result, "srv-1"), "the server box keeps the size it was measured at").toEqual(MEASURED_SERVER);
    expect(measuredOf(result, "mapping-1"), "the application keeps the size it was measured at").toEqual(APP_SIZE);
  });

  it("keeps the measured size of the canvas node when the version changed", () => {
    const loaded: Snapshot = {
      nodes: [serverNode("srv-1", SERVER_SIZE.height), appNode("mapping-1", "Order service", "srv-1")],
      edges: [],
    };
    const canvas: Snapshot = {
      nodes: [
        serverNode("srv-1", SERVER_SIZE.height, MEASURED_SERVER),
        appNode("mapping-1", "Order service", "srv-1", APP_SIZE),
      ],
      edges: [],
    };

    const result = mergeUnsavedAdditions({ loaded, baseline: loaded, canvas });

    expect(measuredOf(result, "srv-1"), "a new version still carries the measured server size").toEqual(MEASURED_SERVER);
    expect(measuredOf(result, "mapping-1"), "a new version still carries the measured app size").toEqual(APP_SIZE);
  });

  it("gives a loaded node that is new to the canvas no measured size", () => {
    const baseline: Snapshot = { nodes: [serverNode("srv-1", SERVER_SIZE.height)], edges: [] };
    const loaded: Snapshot = {
      nodes: [
        serverNode("srv-1", SERVER_SIZE.height),
        serverNode("srv-new", SERVER_SIZE.height),
        appNode("mapping-new", "New service", "srv-new"),
      ],
      edges: [],
    };
    const canvas: Snapshot = { nodes: [serverNode("srv-1", SERVER_SIZE.height, MEASURED_SERVER)], edges: [] };

    const result = mergeUnsavedAdditions({ loaded, baseline, canvas });

    expect(measuredOf(result, "srv-1")).toEqual(MEASURED_SERVER);
    expect(measuredOf(result, "srv-new"), "a box that was not on the canvas has no measured size yet").toBeUndefined();
    expect(measuredOf(result, "mapping-new"), "an app that was not on the canvas has no measured size yet").toBeUndefined();
  });

  it("does not carry the measured size when the loaded server box has another fixed size", () => {
    const canvas: Snapshot = {
      nodes: [serverNode("srv-1", SERVER_SIZE.height, MEASURED_SERVER), appNode("mapping-1", "Order service", "srv-1", APP_SIZE)],
      edges: [],
    };
    // The server box grew between the two answers: 340 tall instead of 200.
    const loaded: Snapshot = {
      nodes: [serverNode("srv-1", 340), appNode("mapping-1", "Order service", "srv-1")],
      edges: [],
    };

    const result = mergeUnsavedAdditions({ loaded, baseline: loaded, canvas });

    expect(measuredOf(result, "srv-1"), "a stale 200-tall measured size must not win over the 340-tall box").toBeUndefined();
    expect(result.nodes.find((node) => node.id === "srv-1")?.style).toEqual(expect.objectContaining({ height: 340 }));
  });

  it("carries nothing when the canvas node has no measured size", () => {
    const loaded: Snapshot = {
      nodes: [serverNode("srv-1", SERVER_SIZE.height), appNode("mapping-1", "Order service", "srv-1")],
      edges: [],
    };
    const canvas: Snapshot = {
      nodes: [serverNode("srv-1", SERVER_SIZE.height), appNode("mapping-1", "Order service", "srv-1")],
      edges: [],
    };

    const result = mergeUnsavedAdditions({ loaded, baseline: loaded, canvas, sameVersion: true });

    expect(measuredOf(result, "srv-1")).toBeUndefined();
    expect(measuredOf(result, "mapping-1")).toBeUndefined();
  });
});
