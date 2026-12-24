import { describe, expect, it } from "vitest";
import type { Edge, Node } from "@xyflow/react";
import * as graphContract from "@/features/dependency-graph/graphContract";
import {
  buildDependencySyncRequest,
  buildTopologyCommandBatch,
  mapDependencyGraph,
  restoreTopologyState,
  toTopologyState,
  validateConnection,
} from "@/features/dependency-graph/graphContract";

const map = {
  servers: [
    {
      id: "server-node-1",
      serverId: "server-1",
      hostname: "server-one",
      ipAddress: "10.0.0.1",
      canEdit: true,
      labels: [{ key: "tier", value: "api" }],
      applications: [
        { id: "mapping-1", appId: "app-1", serverId: "server-1", portMappingId: "mapping-1", name: "Shared App", port: 8080, protocol: "HTTP", canEdit: true },
      ],
    },
    {
      id: "server-node-2",
      serverId: "server-2",
      hostname: "server-two",
      ipAddress: "10.0.0.2",
      canEdit: false,
      labels: [{ key: "tier", value: "worker" }],
      applications: [
        { id: "mapping-2", appId: "app-1", serverId: "server-2", portMappingId: "mapping-2", name: "Shared App", port: 9090, protocol: "TCP", canEdit: false },
        { id: "mapping-3", appId: "app-2", serverId: "server-2", portMappingId: "mapping-3", name: "Target App", port: 443, protocol: "HTTPS", canEdit: false },
      ],
    },
  ],
  connections: [
    { id: "dependency-1", sourceAppId: "app-1", targetAppId: "app-2", destinationPortMappingId: "mapping-3", destinationServerId: "server-2", externalServiceId: null, connectionType: "HTTP", canEdit: false },
  ],
};

describe("Phase 7 graph contract", () => {
  it("uses deployment identity so one app on two servers creates two unique nodes", () => {
    const graph = mapDependencyGraph(map);
    const appNodes = graph.nodes.filter((node) => node.type === "appNode");
    expect(appNodes.map((node) => node.id)).toEqual(["mapping-1", "mapping-2", "mapping-3"]);
    expect(appNodes[0].data.app).toEqual(expect.objectContaining({
      appId: "app-1",
      serverId: "server-1",
      portMappingId: "mapping-1",
    }));
    expect(graph.edges[0]).toEqual(expect.objectContaining({
      target: "mapping-3",
      data: expect.objectContaining({ dependencyId: "dependency-1" }),
    }));
  });

  it("gives each dependency edge a stable UUID of its own instead of the dependency id", () => {
    const graph = mapDependencyGraph(map);
    const edge = graph.edges[0];
    expect(edge.id, "the edge id must not be the dependency id").not.toBe("dependency-1");
    expect(edge.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(edge.data).toEqual(expect.objectContaining({ dependencyId: "dependency-1" }));

    // The same dependency maps to the same edge id on a second call.
    expect(mapDependencyGraph(map).edges[0].id).toBe(edge.id);

    // Two dependencies of both kinds get two ids, neither of them a dependency id.
    const twoDependencies = {
      ...map,
      externalServices: [{
        id: "stripe-1", name: "Stripe", kind: "payment", provider: "Stripe",
        endpoint: "https://api.stripe.com", protocol: "HTTPS", port: 443,
        environment: "Production", dependentApplicationCount: 1,
      }],
      connections: [
        ...map.connections,
        {
          id: "dependency-2", sourceAppId: "app-1", targetAppId: null,
          destinationPortMappingId: null, destinationServerId: null,
          externalServiceId: "stripe-1", connectionType: "HTTPS", canEdit: true,
        },
      ],
    };
    const both = mapDependencyGraph(twoDependencies);
    expect(both.edges).toHaveLength(2);
    expect(both.edges[0].id).not.toBe(both.edges[1].id);
    expect(both.edges.map((candidate) => candidate.data?.dependencyId)).toEqual(["dependency-1", "dependency-2"]);
    expect(both.edges[0].id).not.toBe("dependency-1");
    expect(both.edges[1].id).not.toBe("dependency-2");
    expect(both.edges[1].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });

  it("sends the dependency id as referenceId when a mapped graph is saved", () => {
    const graph = mapDependencyGraph(map);
    const state = toTopologyState(graph.nodes, graph.edges);
    expect(state.edges).toHaveLength(1);
    expect(state.edges[0]).toEqual(expect.objectContaining({
      id: graph.edges[0].id,
      sourceNodeId: "mapping-1",
      targetNodeId: "mapping-3",
      referenceId: "dependency-1",
    }));
  });

  it("builds sync DTOs from typed node data without parsing node IDs", () => {
    const graph = mapDependencyGraph(map);
    expect(buildDependencySyncRequest(graph.nodes, graph.edges)).toEqual({
      dependencies: [{
        sourceAppId: "app-1",
        destAppId: "app-2",
        destinationPortMappingId: "mapping-3",
        externalServiceId: null,
      }],
    });
  });

  it("sends an external service id and no app destination for a third-party dependency", () => {
    const graph = mapDependencyGraph(map);
    const externalNode: Node = {
      id: "external-stripe",
      type: "externalServiceNode",
      position: { x: 0, y: 0 },
      data: {
        service: {
          id: "stripe-1", name: "Stripe", kind: "payment", provider: "Stripe",
          endpoint: "https://api.stripe.com", port: 443, environment: "Production",
          dependentApplicationCount: 0,
        },
      },
    };
    const edge: Edge = { id: "external-edge", source: "mapping-1", target: "external-stripe" };
    expect(buildDependencySyncRequest([...graph.nodes, externalNode], [edge])).toEqual({
      dependencies: [{
        sourceAppId: "app-1",
        destAppId: null,
        destinationPortMappingId: null,
        externalServiceId: "stripe-1",
      }],
    });
  });

  it("refuses a connection that starts at an external service", () => {
    const service = {
      id: "stripe-1", name: "Stripe", kind: "payment", provider: "Stripe",
      endpoint: null, port: null, environment: "Production", dependentApplicationCount: 0,
    };
    const nodes: Node[] = [
      { id: "external-stripe", type: "externalServiceNode", position: { x: 0, y: 0 }, data: { service } },
      { id: "mapping-1", type: "appNode", position: { x: 0, y: 0 }, data: { app: { appId: "app-1", portMappingId: "mapping-1", appName: "Caller" } } },
    ];
    expect(validateConnection({ source: "external-stripe", target: "mapping-1" }, nodes, []))
      .toBe("An external service cannot call into your infrastructure.");
  });

  it("accepts an app depending on an external service", () => {
    const service = {
      id: "stripe-1", name: "Stripe", kind: "payment", provider: "Stripe",
      endpoint: null, port: null, environment: "Production", dependentApplicationCount: 0,
    };
    const nodes: Node[] = [
      { id: "mapping-1", type: "appNode", position: { x: 0, y: 0 }, data: { app: { appId: "app-1", portMappingId: "mapping-1", appName: "Caller" } } },
      { id: "external-stripe", type: "externalServiceNode", position: { x: 0, y: 0 }, data: { service } },
    ];
    expect(validateConnection({ source: "mapping-1", target: "external-stripe" }, nodes, [])).toBeNull();
  });

  it("restores a saved external dependency as a node and an edge after a reload", () => {
    const withExternal = {
      ...map,
      externalServices: [{
        id: "stripe-1", name: "Stripe", kind: "payment", provider: "Stripe",
        endpoint: "https://api.stripe.com", protocol: "HTTPS", port: 443,
        environment: "Production", dependentApplicationCount: 1,
      }],
      connections: [
        ...map.connections,
        {
          id: "external-dependency", sourceAppId: "app-1", targetAppId: null,
          destinationPortMappingId: null, destinationServerId: null,
          externalServiceId: "stripe-1", connectionType: "HTTPS", canEdit: true,
        },
      ],
    };
    const graph = mapDependencyGraph(withExternal);
    const externalNode = graph.nodes.find((node) => node.id === "external-stripe-1");
    expect(externalNode?.type).toBe("externalServiceNode");
    expect((externalNode?.data as { service: { name: string } }).service.name).toBe("Stripe");
    const edge = graph.edges.find((candidate) => candidate.data?.dependencyId === "external-dependency");
    expect(edge?.target).toBe("external-stripe-1");
    expect(edge?.source).toBe("mapping-1");
  });

  it("rejects self, duplicate and missing deployment connections", () => {
    const graph = mapDependencyGraph(map);
    expect(validateConnection({ source: "mapping-1", target: "mapping-2" }, graph.nodes, [])).toMatch(/itself/i);
    expect(validateConnection({ source: "mapping-1", target: "mapping-3" }, graph.nodes, graph.edges)).toMatch(/duplicate/i);
    const missingPort = graph.nodes.map((node) => node.id === "mapping-3"
      ? { ...node, data: { app: { ...(node.data.app as object), portMappingId: "" } } }
      : node) as Node[];
    expect(validateConnection({ source: "mapping-1", target: "mapping-3" }, missingPort, [])).toMatch(/deployment/i);
  });

  it("serializes complete canonical topology state without losing frames or handles", () => {
    const nodes: Node[] = [
      { id: "frame-1", type: "boundaryFrame", position: { x: 10, y: 20 }, width: 500, height: 300, data: { name: "Payments" } },
      { id: "mapping-3", type: "appNode", parentId: "frame-1", position: { x: 30, y: 40 }, data: { app: { appId: "app-2", serverId: "server-2", portMappingId: "mapping-3", appName: "Target", portNumber: 443, protocol: "HTTPS", icon: "", techStack: "", ownerId: "" } } },
    ];
    const edges: Edge[] = [{ id: "edge-1", source: "mapping-3", target: "mapping-3", sourceHandle: "out", targetHandle: "in", type: "floatingSmooth", label: "HTTPS" }];
    const state = toTopologyState(nodes, edges);
    expect(state.nodes[0]).toEqual(expect.objectContaining({ nodeType: "frame", label: "Payments", width: 500, height: 300 }));
    expect(state.nodes[1]).toEqual(expect.objectContaining({ parentNodeId: "frame-1", referenceId: "mapping-3" }));
    expect(state.edges[0]).toEqual(expect.objectContaining({ sourceHandle: "out", targetHandle: "in", edgeType: "floatingSmooth", label: "HTTPS" }));
  });


  it("stores an external node with its service id while its edges still travel through the dependency sync", () => {
    // FE-224: the API takes a node of the external type with a reference id, so the place of an
    // external service is saved with the graph. Its edges are still the dependency sync's job.
    const nodes: Node[] = [
      { id: "mapping-3", type: "appNode", position: { x: 0, y: 0 }, data: { app: { appId: "app-2", serverId: "server-2", portMappingId: "mapping-3", appName: "Target", portNumber: 443, protocol: "HTTPS", icon: "", techStack: "", ownerId: "" } } },
      { id: "external-service-1", type: "externalServiceNode", position: { x: 80, y: 0 }, data: { service: { id: "service-1", name: "Stripe", kind: "payment" } } },
    ];
    const edges: Edge[] = [
      { id: "edge-app", source: "mapping-3", target: "mapping-3" },
      { id: "edge-external", source: "mapping-3", target: "external-service-1" },
    ];

    const state = toTopologyState(nodes, edges);

    expect(state.nodes.find((node) => node.nodeType === "external")).toEqual(expect.objectContaining({
      nodeType: "external", referenceId: "service-1", x: 80, y: 0,
    }));
    expect(state.nodes.map((node) => node.id)).toEqual(expect.arrayContaining(["mapping-3"]));
    expect(state.edges.map((edge) => edge.id)).toEqual(["edge-app"]);
  });
  it("restores saved layout by deployment reference and keeps frames", () => {
    const live = mapDependencyGraph(map);
    const restored = restoreTopologyState({
      nodes: [
        { id: "frame-1", nodeType: "frame", label: "Payments", x: 5, y: 6, width: 500, height: 300, parentNodeId: null, referenceId: null },
        { id: "mapping-3", nodeType: "application", label: "Target", x: 40, y: 50, width: null, height: null, parentNodeId: "frame-1", referenceId: "mapping-3" },
      ],
      edges: [],
    }, live);
    expect(restored.nodes.find((node) => node.id === "frame-1")?.data.name).toBe("Payments");
    expect(restored.nodes.find((node) => node.id === "mapping-3")).toEqual(expect.objectContaining({
      position: { x: 40, y: 50 },
      parentId: "frame-1",
    }));
  });
  it("preserves opaque restricted nodes and rewritten boundary edges without references", () => {
    const restored = restoreTopologyState({ nodes: [
      { id: "visible", nodeType: "group", label: "Visible", x: 0, y: 0, width: null, height: null, parentNodeId: null, referenceId: null },
      { id: "opaque", nodeType: "restricted", label: "External Resource (Restricted)", x: 100, y: 0, width: null, height: null, parentNodeId: null, referenceId: null, isRestricted: true },
    ], edges: [{ id: "boundary", sourceNodeId: "visible", targetNodeId: "opaque", sourceHandle: "", targetHandle: "", edgeType: "floatingSmooth", label: "", referenceId: null }] }, { nodes: [], edges: [] });
    expect(restored.nodes.find((node) => node.id === "opaque")).toEqual(expect.objectContaining({ type: "restricted", draggable: false, connectable: false, deletable: false, data: { label: "External Resource (Restricted)", isRestricted: true } }));
    expect(restored.edges).toEqual([expect.objectContaining({ source: "visible", target: "opaque" })]);
  });


  it("adds the live external services back to a canvas that has a saved state", () => {
    // The canvas the server projects: one application, one external service, and the edge
    // between them. FE-90 keeps external nodes out of the saved state, so a saved state alone
    // rebuilds an internal-only graph; this is the merge that puts them back.
    const live = mapDependencyGraph({
      servers: [{
        id: "server-node-1", serverId: "server-1", hostname: "server-one", ipAddress: "10.0.0.1",
        canEdit: true, labels: [], applications: [
          { id: "mapping-1", appId: "app-1", serverId: "server-1", portMappingId: "mapping-1", name: "Billing", port: 443, protocol: "HTTPS", canEdit: true },
        ],
      }],
      externalServices: [{
        id: "svc-1", name: "Stripe", kind: "SaaS", provider: "Stripe", endpoint: "https://api.stripe.com",
        protocol: "HTTPS", port: 443, environment: "Production", dependentApplicationCount: 1,
      }],
      connections: [{
        id: "dep-1", sourceAppId: "app-1", targetAppId: null, destinationPortMappingId: null,
        destinationServerId: null, externalServiceId: "svc-1", connectionType: "Manual", canEdit: true,
      }],
    } as never);

    const restored = restoreTopologyState({
      nodes: [{ id: "mapping-1", nodeType: "application", label: "Billing", x: 40, y: 50, width: null, height: null, parentNodeId: null, referenceId: "mapping-1" }],
      edges: [],
    }, live);

    expect(restored.nodes.map((node) => node.id)).toContain("external-svc-1");
    expect(restored.edges.map((edge) => edge.data?.dependencyId)).toContain("dep-1");
    expect(restored.nodes.filter((node) => node.id === "external-svc-1")).toHaveLength(1);
    expect(restored.edges.filter((edge) => edge.data?.dependencyId === "dep-1")).toHaveLength(1);
  });


  it("keeps the internal live edges when a saved state has no edges of its own", () => {
    // A saved state can name nodes without edges while the projection still has them. Adding an
    // external node must not be what drops the internal ones.
    const live = mapDependencyGraph({
      servers: [
        {
          id: "server-node-1", serverId: "server-1", hostname: "server-one", ipAddress: "10.0.0.1",
          canEdit: true, labels: [], applications: [
            { id: "mapping-1", appId: "app-1", serverId: "server-1", portMappingId: "mapping-1", name: "Billing", port: 443, protocol: "HTTPS", canEdit: true },
            { id: "mapping-2", appId: "app-2", serverId: "server-1", portMappingId: "mapping-2", name: "Ledger", port: 8443, protocol: "HTTPS", canEdit: true },
          ],
        },
      ],
      externalServices: [{
        id: "svc-1", name: "Stripe", kind: "SaaS", provider: "Stripe", endpoint: "https://api.stripe.com",
        protocol: "HTTPS", port: 443, environment: "Production", dependentApplicationCount: 1,
      }],
      connections: [
        {
          id: "internal-1", sourceAppId: "app-1", targetAppId: "app-2", destinationPortMappingId: "mapping-2",
          destinationServerId: "server-1", externalServiceId: null, connectionType: "Manual", canEdit: true,
        },
        {
          id: "dep-1", sourceAppId: "app-1", targetAppId: null, destinationPortMappingId: null,
          destinationServerId: null, externalServiceId: "svc-1", connectionType: "Manual", canEdit: true,
        },
      ],
    } as never);

    const restored = restoreTopologyState({
      nodes: [
        { id: "mapping-1", nodeType: "application", label: "Billing", x: 40, y: 50, width: null, height: null, parentNodeId: null, referenceId: "mapping-1" },
        { id: "mapping-2", nodeType: "application", label: "Ledger", x: 40, y: 110, width: null, height: null, parentNodeId: null, referenceId: "mapping-2" },
      ],
      edges: [],
    }, live);

    const dependencyIds = restored.edges.map((edge) => edge.data?.dependencyId);
    expect(dependencyIds).toContain("internal-1");
    expect(dependencyIds).toContain("dep-1");
    expect(dependencyIds.filter((id) => id === "internal-1")).toHaveLength(1);
    expect(dependencyIds.filter((id) => id === "dep-1")).toHaveLength(1);
  });

  it("does not duplicate an external node the saved state already names", () => {
    const live = mapDependencyGraph({
      servers: [], externalServices: [{
        id: "svc-1", name: "Stripe", kind: "SaaS", provider: "Stripe", endpoint: "https://api.stripe.com",
        protocol: "HTTPS", port: 443, environment: "Production", dependentApplicationCount: 0,
      }], connections: [],
    } as never);
    const liveExternal = live.nodes.find((node) => node.id === "external-svc-1")!;

    const restored = restoreTopologyState({
      nodes: [{ id: "external-svc-1", nodeType: "externalServiceNode", label: "Stripe", x: 900, y: 120, width: null, height: null, parentNodeId: null, referenceId: null }],
      edges: [],
    }, live);

    expect(restored.nodes.filter((node) => node.id === "external-svc-1")).toHaveLength(1);
    expect(liveExternal).toBeTruthy();
  });

  it("builds a bounded Auditor command batch only from recorded graph events", () => {
    const nodeId = "11111111-1111-4111-8111-111111111111";
    const sourceId = "22222222-2222-4222-8222-222222222222";
    const targetId = "33333333-3333-4333-8333-333333333333";
    const edgeId = "44444444-4444-4444-8444-444444444444";
    const nodes: Node[] = [
      { id: nodeId, type: "serverNode", parentId: null as any, position: { x: 20, y: 30 }, style: { width: 200, height: 100 }, data: { server: { serverId: nodeId } } },
      { id: sourceId, type: "appNode", position: { x: 0, y: 0 }, data: { app: { appId: "app-1", portMappingId: sourceId } } },
      { id: targetId, type: "appNode", position: { x: 0, y: 0 }, data: { app: { appId: "app-2", portMappingId: targetId } } },
    ];
    const edges: Edge[] = [{ id: edgeId, source: sourceId, target: targetId, type: "floatingSmooth", label: "TCP" }];

    const batch = buildTopologyCommandBatch(12, {
      changedNodeIds: new Set([nodeId]),
      deletedNodeIds: new Set(),
      createdEdgeIds: new Set([edgeId]),
      changedEdgeIds: new Set(),
      deletedEdgeIds: new Set(),
    }, nodes, edges);

    expect(batch).toEqual({
      version: 12,
      operations: [
        expect.objectContaining({ type: "moveNode", nodeId, x: 20, y: 30, width: 200, height: 100 }),
        expect.objectContaining({ type: "createEdge", edgeId, sourceNodeId: sourceId, targetNodeId: targetId }),
      ],
    });
  });

  it("never emits commands for restricted nodes and collapses create-then-delete edge events", () => {
    const batch = buildTopologyCommandBatch(2, {
      changedNodeIds: new Set(["opaque", "group"]),
      deletedNodeIds: new Set(),
      createdEdgeIds: new Set(["temporary"]),
      changedEdgeIds: new Set(),
      deletedEdgeIds: new Set(["temporary"]),
    }, [
      { id: "opaque", type: "restricted", position: { x: 0, y: 0 }, data: { isRestricted: true } },
      { id: "group", type: "groupNode", position: { x: 0, y: 0 }, data: { label: "container" } },
    ], []);

    expect(batch.operations).toEqual([]);
  });

  // The live projection of a map with one internal dependency (dep-1: app-1 -> app-2) and one
  // external dependency (dep-2: app-1 -> Stripe). The external node is live-only: the API types
  // a node id as a Guid, so `external-svc-1` is never part of a saved state.
  const liveWithExternalDependency = () => mapDependencyGraph({
    servers: [{
      id: "server-node-1", serverId: "server-1", hostname: "server-one", ipAddress: "10.0.0.1",
      canEdit: true, labels: [], applications: [
        { id: "mapping-1", appId: "app-1", serverId: "server-1", portMappingId: "mapping-1", name: "Billing", port: 443, protocol: "HTTPS", canEdit: true },
        { id: "mapping-2", appId: "app-2", serverId: "server-1", portMappingId: "mapping-2", name: "Ledger", port: 8443, protocol: "HTTPS", canEdit: true },
      ],
    }],
    externalServices: [{
      id: "svc-1", name: "Stripe", kind: "SaaS", provider: "Stripe", endpoint: "https://api.stripe.com",
      protocol: "HTTPS", port: 443, environment: "Production", dependentApplicationCount: 1,
    }],
    connections: [
      {
        id: "dep-1", sourceAppId: "app-1", targetAppId: "app-2", destinationPortMappingId: "mapping-2",
        destinationServerId: "server-1", externalServiceId: null, connectionType: "Manual", canEdit: true,
      },
      {
        id: "dep-2", sourceAppId: "app-1", targetAppId: null, destinationPortMappingId: null,
        destinationServerId: null, externalServiceId: "svc-1", connectionType: "Manual", canEdit: true,
      },
    ],
  } as never);

  // A saved state where the dependency edge points at a canvas box the live projection does not
  // name under that id: the external service node is never stored, so the merged live graph also
  // offers the live edge of the same dependency. Both edges describe dep-2.
  const savedExternalEdge = (edgeId: string) => ({
    nodes: [
      { id: "mapping-1", nodeType: "application", label: "Billing", x: 40, y: 50, width: null, height: null, parentNodeId: null, referenceId: "mapping-1" },
      { id: "legacy-gateway", nodeType: "group", label: "Legacy gateway", x: 700, y: 50, width: null, height: null, parentNodeId: null, referenceId: null },
    ],
    edges: [{
      id: edgeId, sourceNodeId: "mapping-1", targetNodeId: "legacy-gateway", sourceHandle: "", targetHandle: "",
      edgeType: "floatingSmooth", label: "Manual", referenceId: "dep-2",
    }],
  });

  it("restores a saved edge under the old dependency id without drawing the live edge again", () => {
    const live = liveWithExternalDependency();

    const restored = restoreTopologyState(savedExternalEdge("dep-2"), live);

    expect(restored.edges).toHaveLength(1);
    expect(restored.edges[0]).toEqual(expect.objectContaining({ id: "dep-2", target: "legacy-gateway" }));
    expect(restored.edges[0].data).toEqual(expect.objectContaining({ dependencyId: "dep-2" }));
  });

  it("restores a saved edge under the new edge id without drawing the live edge again", () => {
    const live = liveWithExternalDependency();
    const liveEdge = live.edges.find((edge) => edge.data?.dependencyId === "dep-2");
    expect(liveEdge).toBeTruthy();
    // The mapped edge must no longer take the dependency id as its own id.
    expect(liveEdge!.id).not.toBe("dep-2");

    const restored = restoreTopologyState(savedExternalEdge(liveEdge!.id), live);

    expect(restored.edges).toHaveLength(1);
    expect(restored.edges[0].id).toBe(liveEdge!.id);
    expect(restored.edges[0].data).toEqual(expect.objectContaining({ dependencyId: "dep-2" }));
  });

  it("restores a live external edge that no saved edge covers", () => {
    const live = liveWithExternalDependency();

    const restored = restoreTopologyState({
      nodes: [
        { id: "mapping-1", nodeType: "application", label: "Billing", x: 40, y: 50, width: null, height: null, parentNodeId: null, referenceId: "mapping-1" },
        { id: "mapping-2", nodeType: "application", label: "Ledger", x: 40, y: 110, width: null, height: null, parentNodeId: null, referenceId: "mapping-2" },
      ],
      edges: [{
        id: "saved-internal", sourceNodeId: "mapping-1", targetNodeId: "mapping-2", sourceHandle: "", targetHandle: "",
        edgeType: "floatingSmooth", label: "Manual", referenceId: "dep-1",
      }],
    }, live);

    expect(restored.edges.map((edge) => edge.id)).toContain("saved-internal");
    const externalEdges = restored.edges.filter((edge) => edge.target === "external-svc-1");
    expect(externalEdges).toHaveLength(1);
    expect(externalEdges[0].data).toEqual(expect.objectContaining({ dependencyId: "dep-2" }));
  });
});

// FE-202: a server box is as tall as its applications need, the row below clears the tallest box
// of the row above, and a restored server keeps the size it was saved with.
const APP_NODE_SIZE = { width: 240, height: 44 };

type Box = { x: number; y: number; width: number; height: number };

function boxOfServer(node: Node): Box {
  return {
    x: node.position.x,
    y: node.position.y,
    width: Number(node.style?.width ?? 0),
    height: Number(node.style?.height ?? 0),
  };
}

function boxOfApplication(application: Node, server: Node): Box {
  return {
    x: server.position.x + application.position.x,
    y: server.position.y + application.position.y,
    width: APP_NODE_SIZE.width,
    height: APP_NODE_SIZE.height,
  };
}

function boxesIntersect(left: Box, right: Box): boolean {
  return left.x < right.x + right.width
    && left.x + left.width > right.x
    && left.y < right.y + right.height
    && left.y + left.height > right.y;
}

function boxInside(inner: Box, outer: Box): boolean {
  return inner.x >= outer.x
    && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height;
}

function formatBox(box: Box): string {
  return `x=${box.x} y=${box.y} w=${box.width} h=${box.height}`;
}

function serverFixture(serverId: string, applicationCount: number) {
  return {
    id: `server-node-${serverId}`,
    serverId,
    hostname: `${serverId}-host`,
    ipAddress: "10.0.0.1",
    canEdit: true,
    labels: [],
    applications: Array.from({ length: applicationCount }, (_, index) => ({
      id: `mapping-${serverId}-${index + 1}`,
      appId: `app-${serverId}-${index + 1}`,
      serverId,
      portMappingId: `mapping-${serverId}-${index + 1}`,
      name: `${serverId} app ${index + 1}`,
      port: 8000 + index,
      protocol: "TCP",
      canEdit: true,
    })),
  };
}

function expectedBoxHeight(applicationCount: number): number {
  return Math.max(200, 80 + applicationCount * 60);
}

describe("server box layout", () => {
  it.each([1, 3, 4, 10])("fits %i applications in a server box without overlap", (applicationCount) => {
    const graph = mapDependencyGraph({
      servers: [serverFixture("server-1", applicationCount)],
      connections: [],
    });
    const server = graph.nodes.find((node) => node.type === "serverNode")!;
    const height = expectedBoxHeight(applicationCount);

    expect(server.style?.width).toBe(300);
    expect(server.style?.height).toBe(height);
    expect(server.data).toEqual(expect.objectContaining({ width: 300, height }));

    const box = boxOfServer(server);
    const applications = graph.nodes.filter((node) => node.type === "appNode");
    expect(applications).toHaveLength(applicationCount);

    const problems: string[] = [];
    applications.forEach((application, index) => {
      const current = boxOfApplication(application, server);
      if (!boxInside(current, box)) {
        problems.push(`${application.id} [${formatBox(current)}] is outside server ${server.id} [${formatBox(box)}]`);
      }
      for (const other of applications.slice(index + 1)) {
        const otherBox = boxOfApplication(other, server);
        if (boxesIntersect(current, otherBox)) {
          problems.push(`${application.id} [${formatBox(current)}] overlaps ${other.id} [${formatBox(otherBox)}]`);
        }
      }
    });
    expect(problems).toEqual([]);
  });

  it("starts the second row of servers below the tallest box of the row above, keeping the grid gap", () => {
    const singleAppServers = [serverFixture("server-1", 1), serverFixture("server-2", 1), serverFixture("server-3", 1), serverFixture("server-4", 1)];
    const baseline = mapDependencyGraph({ servers: singleAppServers, connections: [] });
    const baselineBoxes = baseline.nodes.filter((node) => node.type === "serverNode").map(boxOfServer);
    const baselineTop = Math.min(...baselineBoxes.map((box) => box.y));
    const baselineFirstRowBottom = Math.max(
      ...baselineBoxes.filter((box) => box.y === baselineTop).map((box) => box.y + box.height),
    );
    const baselineSecondRow = baselineBoxes.find((box) => box.y > baselineTop)!;
    const gridGap = baselineSecondRow.y - baselineFirstRowBottom;
    expect(gridGap).toBe(150);

    const tallServers = [
      serverFixture("server-1", 10),
      serverFixture("server-2", 1),
      serverFixture("server-3", 1),
      serverFixture("server-4", 1),
    ];
    const tallCounts = [10, 1, 1, 1];
    const graph = mapDependencyGraph({ servers: tallServers, connections: [] });
    const serversWithBoxes = graph.nodes
      .filter((node) => node.type === "serverNode")
      .map((node, index) => ({ applications: tallCounts[index], box: boxOfServer(node) }));
    const top = Math.min(...serversWithBoxes.map(({ box }) => box.y));
    const firstRow = serversWithBoxes.filter(({ box }) => box.y === top);
    const secondRow = serversWithBoxes.filter(({ box }) => box.y > top);
    // The box each first-row server needs for its applications decides where the row ends.
    const firstRowBottom = Math.max(
      ...firstRow.map(({ applications, box }) => box.y + expectedBoxHeight(applications)),
    );

    expect(firstRow).toHaveLength(3);
    expect(secondRow).toHaveLength(1);
    firstRow.forEach(({ box }) => expect(boxesIntersect(box, secondRow[0].box)).toBe(false));
    expect(secondRow[0].box.y - firstRowBottom).toBe(gridGap);
  });

  it("restores a saved server with the saved position and size in both style and data", () => {
    const live = mapDependencyGraph({ servers: [serverFixture("server-1", 10)], connections: [] });
    const liveServer = live.nodes.find((node) => node.id === "server-1")!;
    expect(liveServer.style?.height).toBe(680);

    const restored = restoreTopologyState({
      nodes: [{
        id: "server-1",
        nodeType: "server",
        label: "server-1-host",
        x: 210,
        y: 120,
        width: 320,
        height: 520,
        parentNodeId: null,
        referenceId: "server-1",
      }],
      edges: [],
    }, live);

    const server = restored.nodes.find((node) => node.id === "server-1")!;
    expect(server.position).toEqual({ x: 210, y: 120 });
    expect(server.style).toEqual(expect.objectContaining({ width: 320, height: 520 }));
    expect(server.data).toEqual(expect.objectContaining({ width: 320, height: 520 }));
  });

  it("keeps the live server size when the saved node has no size", () => {
    const live = mapDependencyGraph({ servers: [serverFixture("server-1", 10)], connections: [] });

    const restored = restoreTopologyState({
      nodes: [{
        id: "server-1",
        nodeType: "server",
        label: "server-1-host",
        x: 210,
        y: 120,
        width: null,
        height: null,
        parentNodeId: null,
        referenceId: "server-1",
      }],
      edges: [],
    }, live);

    const server = restored.nodes.find((node) => node.id === "server-1")!;
    expect(server.position).toEqual({ x: 210, y: 120 });
    expect(server.style).toEqual(expect.objectContaining({ width: 300, height: 680 }));
    expect(server.data).toEqual(expect.objectContaining({ width: 300, height: 680 }));
  });
});

/**
 * A reload that follows a user's unsaved edits has to put those edits back on the canvas.
 * `mergeUnsavedAdditions` takes three graphs: the one the server just returned (`loaded`), the
 * canvas as it is right now (`canvas`) and the last graph that was loaded or saved (`baseline`).
 * Nodes and edges the canvas has and the baseline does not are the user's unsaved additions.
 */
describe("unsaved additions merged into a reloaded graph", () => {
  type Snapshot = { nodes: Node[]; edges: Edge[] };

  const serverNode = (id: string, hostname: string): Node => ({
    id,
    type: "serverNode",
    position: { x: 100, y: 100 },
    style: { width: 300, height: 200 },
    data: { server: { serverId: id, hostname, ipAddress: "10.0.0.1" }, width: 300, height: 200 },
  });

  const appNode = (id: string, name: string, parentId: string): Node => ({
    id,
    type: "appNode",
    position: { x: 40, y: 60 },
    parentId,
    extent: "parent",
    data: { app: { id, appId: `app-${id}`, serverId: parentId, portMappingId: id, appName: name, portNumber: 8080, protocol: "TCP" } },
  });

  const boxNode = (id: string, label: string): Node => ({
    id,
    type: "groupNode",
    position: { x: 620, y: 420 },
    style: { width: 320, height: 240 },
    data: { label },
  });

  const link = (id: string, source: string, target: string): Edge => ({
    id,
    source,
    target,
    data: { protocol: "TCP" },
  });

  const baseline: Snapshot = {
    nodes: [
      serverNode("srv-1", "server-one"),
      appNode("mapping-1", "Order service", "srv-1"),
      appNode("mapping-2", "Billing service", "srv-1"),
    ],
    edges: [],
  };

  it("keeps a group box drawn since the last load", () => {
    const box = boxNode("box-new", "New Infrastructure Cluster");
    const canvas: Snapshot = { nodes: [...baseline.nodes, box], edges: [] };

    const result = graphContract.mergeUnsavedAdditions({ loaded: baseline, baseline, canvas });

    const keptBox = result.nodes.find((node) => node.id === "box-new");
    expect(keptBox, "the drawn box is on the canvas after the reload").toBeDefined();
    expect(keptBox?.position).toEqual(box.position);
    expect(keptBox?.style).toEqual(box.style);
    expect(result.dropped).toEqual([]);
  });

  it("keeps an app dropped into a new group box together with its parent link", () => {
    const box = boxNode("box-new", "New Infrastructure Cluster");
    const dropped = appNode("mapping-3", "Dropped app", "box-new");
    const canvas: Snapshot = { nodes: [...baseline.nodes, box, dropped], edges: [] };

    const result = graphContract.mergeUnsavedAdditions({ loaded: baseline, baseline, canvas });

    const keptApp = result.nodes.find((node) => node.id === "mapping-3");
    expect(keptApp, "the dropped app is on the canvas after the reload").toBeDefined();
    expect(keptApp?.parentId, "the box stays the parent of the dropped app").toBe("box-new");
    expect(keptApp?.extent).toBe("parent");
    expect(keptApp?.position, "the position stays relative to the box").toEqual(dropped.position);
    expect(result.nodes.filter((node) => node.id === "mapping-1")).toHaveLength(1);
    expect(result.dropped).toEqual([]);
  });

  it("keeps a new connection between two apps the loaded graph still has", () => {
    const canvas: Snapshot = { nodes: baseline.nodes, edges: [link("edge-new", "mapping-1", "mapping-2")] };

    const result = graphContract.mergeUnsavedAdditions({ loaded: baseline, baseline, canvas });

    expect(result.edges.map((edge) => edge.id)).toContain("edge-new");
    expect(result.edges.find((edge) => edge.id === "edge-new")?.source).toBe("mapping-1");
    expect(result.dropped).toEqual([]);
  });

  it("drops an app addition whose parent is gone and names it", () => {
    const canvas: Snapshot = { nodes: [...baseline.nodes, appNode("mapping-9", "Orphan app", "srv-1")], edges: [] };
    const loaded: Snapshot = { nodes: [serverNode("srv-2", "server-two")], edges: [] };

    const result = graphContract.mergeUnsavedAdditions({ loaded, baseline, canvas });

    expect(result.nodes.map((node) => node.id)).toEqual(["srv-2"]);
    expect(result.dropped, "the app whose server is gone is named once").toHaveLength(1);
    expect(result.dropped[0]).toContain("Orphan app");
  });

  it("drops a new connection whose endpoint is gone and names it", () => {
    const canvas: Snapshot = { nodes: baseline.nodes, edges: [link("edge-new", "mapping-1", "mapping-2")] };
    const loaded: Snapshot = {
      nodes: [serverNode("srv-1", "server-one"), appNode("mapping-1", "Order service", "srv-1")],
      edges: [],
    };

    const result = graphContract.mergeUnsavedAdditions({ loaded, baseline, canvas });

    expect(result.edges.map((edge) => edge.id)).toEqual([]);
    expect(result.dropped, "the connection to the app that is gone is named once").toHaveLength(1);
    expect(result.dropped[0]).toContain("Billing service");
  });

  it("returns the loaded graph untouched when nothing is unsaved", () => {
    const loaded: Snapshot = {
      nodes: [...baseline.nodes, appNode("mapping-3", "New app", "srv-1")],
      edges: [link("edge-loaded", "mapping-1", "mapping-2")],
    };

    const result = graphContract.mergeUnsavedAdditions({ loaded, baseline, canvas: baseline });

    expect(result.nodes.map((node) => node.id)).toEqual(loaded.nodes.map((node) => node.id));
    expect(result.edges.map((edge) => edge.id)).toEqual(["edge-loaded"]);
    expect(result.dropped).toEqual([]);
  });
});
