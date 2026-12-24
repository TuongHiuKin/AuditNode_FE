import type { Connection, Edge, Node } from "@xyflow/react";
import type { Schemas } from "@/shared/api/client";
import type { AppNodeData, PaletteApp, PaletteExternalService, ServerNodeData } from "@/features/dependency-graph/types";

export interface DependencyApplicationDto {
  id: string;
  appId: string;
  serverId: string;
  name: string;
  portMappingId: string;
  port: number;
  protocol: string;
  riskLevel?: string;
  icon?: string;
  canEdit: boolean;
}

export interface DependencyServerDto {
  id: string;
  serverId: string;
  hostname: string;
  ipAddress: string;
  osType?: string;
  environment?: string;
  labels: Array<{ key: string; value: string }>;
  applications: DependencyApplicationDto[];
  canEdit: boolean;
}

export interface DependencyExternalServiceDto {
  id: string;
  name: string;
  kind: string;
  provider: string | null;
  endpoint: string | null;
  protocol: string | null;
  port: number | null;
  environment: string;
  dependentApplicationCount: number;
}

export interface DependencyConnectionDto {
  id: string;
  sourceAppId: string;
  targetAppId: string | null;
  destinationPortMappingId: string | null;
  destinationServerId: string | null;
  externalServiceId: string | null;
  connectionType: string;
  canEdit: boolean;
}

export interface DependencyMapResponse {
  servers: DependencyServerDto[];
  externalServices?: DependencyExternalServiceDto[];
  connections: DependencyConnectionDto[];
}

export type DependencySyncItem = Schemas["DependencyItemDto"];

export interface TopologyNodeState {
  id: string;
  nodeType: string;
  label: string;
  x: number;
  y: number;
  width: number | null;
  height: number | null;
  parentNodeId: string | null;
  referenceId: string | null;
  isRestricted?: boolean;
}

export interface TopologyEdgeState {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  sourceHandle: string;
  targetHandle: string;
  edgeType: string;
  label: string;
  referenceId: string | null;
}

export type TopologyState = Omit<Schemas["TopologyStateDto"], "version" | "nodes" | "edges"> & {
  version?: number;
  nodes: TopologyNodeState[];
  edges: TopologyEdgeState[];
};

export type SaveTopologyState = Omit<Schemas["SaveTopologyStateDto"], "version" | "nodes" | "edges" | "dependencies"> & {
  version: number;
  nodes: TopologyNodeState[];
  edges: TopologyEdgeState[];
  dependencies: DependencySyncItem[];
};

export interface PendingTopologyChanges {
  changedNodeIds: ReadonlySet<string>;
  deletedNodeIds: ReadonlySet<string>;
  createdEdgeIds: ReadonlySet<string>;
  changedEdgeIds: ReadonlySet<string>;
  deletedEdgeIds: ReadonlySet<string>;
}

export type TopologyCommand = Omit<Schemas["TopologyCommandDto"], "type" | "x" | "y" | "width" | "height"> & {
  type: "moveNode" | "deleteNode" | "createEdge" | "updateEdge" | "deleteEdge";
  x?: number;
  y?: number;
  width?: number | null;
  height?: number | null;
};

export type TopologyCommandBatch = Omit<Schemas["TopologyCommandBatchDto"], "version" | "operations"> & {
  version: number;
  operations: TopologyCommand[];
};

export type GraphAppNode = Node<AppNodeData, "appNode">;
export type GraphServerNode = Node<ServerNodeData, "serverNode">;
export type GraphNode = Node<Record<string, unknown>> | GraphAppNode | GraphServerNode;

const EMPTY_GUID = "00000000-0000-0000-0000-000000000000";

export function hasDeploymentId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value !== EMPTY_GUID;
}

const SERVER_BOX_WIDTH = 300;
const SERVER_BOX_MIN_HEIGHT = 200;
const SERVER_BOX_HEADER_HEIGHT = 80;
const APPLICATION_ROW_STEP = 60;

/** Height a server box needs to hold the given number of applications without overlap. */
export function serverBoxHeight(applicationCount: number): number {
  return Math.max(SERVER_BOX_MIN_HEIGHT, SERVER_BOX_HEADER_HEIGHT + applicationCount * APPLICATION_ROW_STEP);
}

export function stableGraphUuid(value: string): string {
  const hashes = [2166136261, 2166136261 ^ 0x9e3779b9, 2166136261 ^ 0x85ebca6b, 2166136261 ^ 0xc2b2ae35];
  for (const character of value) {
    for (let index = 0; index < hashes.length; index += 1) {
      hashes[index] ^= character.charCodeAt(0) + index;
      hashes[index] = Math.imul(hashes[index], 16777619) >>> 0;
    }
  }
  const hex = hashes.map((hash) => hash.toString(16).padStart(8, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function appData(node: Node): PaletteApp | undefined {
  if (node.type !== "appNode") return undefined;
  const app = node.data?.app;
  if (!app || typeof app !== "object") return undefined;
  return app as unknown as PaletteApp;
}

/** The third-party service behind an `externalServiceNode`, if this node is one. */
function externalServiceData(node: Node): PaletteExternalService | undefined {
  if (node.type !== "externalServiceNode") return undefined;
  const service = node.data?.service;
  if (!service || typeof service !== "object") return undefined;
  return service as unknown as PaletteExternalService;
}

export function isExternalServiceNode(node: Node): boolean {
  return externalServiceData(node) !== undefined;
}

export function mapDependencyGraph(data: DependencyMapResponse): { nodes: GraphNode[]; edges: Edge[] } {
  const nodes: GraphNode[] = [];
  const GRID_COLUMNS = 3;
  const COLUMN_STEP = 450;
  const ROW_GAP = 150;
  const GRID_START_X = 100;
  const GRID_START_Y = 100;
  const servers = data.servers ?? [];
  const drawnApplications = servers.map((server) => server.applications.filter((application) => hasDeploymentId(application.portMappingId)));
  const boxHeights = drawnApplications.map((applications) => serverBoxHeight(applications.length));
  const rowCount = Math.ceil(servers.length / GRID_COLUMNS);
  const rowTops: number[] = [];
  for (let row = 0; row < rowCount; row += 1) {
    const previousRowHeights = boxHeights.slice((row - 1) * GRID_COLUMNS, row * GRID_COLUMNS);
    rowTops.push(row === 0
      ? GRID_START_Y
      : rowTops[row - 1] + Math.max(0, ...previousRowHeights) + ROW_GAP);
  }

  servers.forEach((server, serverIndex) => {
    const serverNodeId = server.serverId || server.id;
    const height = boxHeights[serverIndex];
    const applications = drawnApplications[serverIndex];
    nodes.push({
      id: serverNodeId,
      type: "serverNode",
      position: {
        x: GRID_START_X + (serverIndex % GRID_COLUMNS) * COLUMN_STEP,
        y: rowTops[Math.floor(serverIndex / GRID_COLUMNS)],
      },
      style: { width: SERVER_BOX_WIDTH, height },
      data: {
        canEdit: server.canEdit,
        server: {
          serverId: server.serverId,
          hostname: server.hostname,
          ipAddress: server.ipAddress,
          osType: server.osType,
          labels: server.labels,
        },
        width: SERVER_BOX_WIDTH,
        height,
      },
      zIndex: -1,
    });

    applications.forEach((application, appIndex) => {
      nodes.push({
        id: application.portMappingId,
        type: "appNode",
        position: { x: 40, y: 60 + appIndex * 60 },
        parentId: serverNodeId,
        extent: "parent",
        data: {
          canEdit: application.canEdit,
          app: {
            id: application.portMappingId,
            appId: application.appId,
            serverId: application.serverId || server.serverId,
            portMappingId: application.portMappingId,
            appName: application.name,
            portNumber: application.port,
            protocol: application.protocol,
            risk: application.riskLevel,
            icon: application.icon ?? "",
            ownerId: "",
            techStack: "",
            isMapped: true,
          },
        },
      });
    });
  });

  const deploymentNodes = nodes.filter((node): node is GraphAppNode => node.type === "appNode");

  // Rebuild third-party nodes from the projection so a reload restores what the operator
  // saved. Position is derived, not stored: the canvas has no persisted layout for them.
  (data.externalServices ?? []).forEach((service, index) => {
    nodes.push({
      id: `external-${service.id}`,
      type: "externalServiceNode",
      position: { x: 900, y: 120 + index * 110 },
      data: {
        service: {
          id: service.id,
          name: service.name,
          kind: service.kind,
          provider: service.provider,
          endpoint: service.endpoint,
          port: service.port,
          environment: service.environment,
          dependentApplicationCount: service.dependentApplicationCount,
        },
      },
    });
  });

  const edges = (data.connections ?? []).flatMap<Edge>((connection) => {
    const source = deploymentNodes
      .filter((node) => node.data.app.appId === connection.sourceAppId)
      .sort((left, right) => left.data.app.portMappingId.localeCompare(right.data.app.portMappingId))[0];
    if (!source) return [];

    if (connection.externalServiceId) {
      const externalNode = nodes.find((node) => node.id === `external-${connection.externalServiceId}`);
      if (!externalNode) return [];
      return [{
        // The API refuses a new edge whose id already exists as a dependency id, so the edge
        // carries a key of its own and keeps the dependency id in `data.dependencyId`.
        id: stableGraphUuid(`dependency:${connection.id}`),
        source: source.id,
        target: externalNode.id,
        type: "floatingSmooth",
        animated: true,
        label: connection.connectionType,
        data: { protocol: connection.connectionType, dependencyId: connection.id, canEdit: connection.canEdit },
      }];
    }

    const target = deploymentNodes.find(
      (node) => node.data.app.portMappingId === connection.destinationPortMappingId,
    );
    if (!target) return [];
    return [{
      // Same reason as the external kind above: the edge key is not the dependency id.
      id: stableGraphUuid(`dependency:${connection.id}`),
      source: source.id,
      target: target.id,
      type: "floatingSmooth",
      animated: true,
      label: connection.connectionType,
      data: { protocol: connection.connectionType, dependencyId: connection.id, canEdit: connection.canEdit },
    }];
  });

  return { nodes, edges };
}

export function validateConnection(
  connection: Pick<Connection, "source" | "target">,
  nodes: Node[],
  edges: Edge[],
): string | null {
  if (!connection.source || !connection.target) return "Both deployments are required.";
  const source = nodes.find((node) => node.id === connection.source);
  const target = nodes.find((node) => node.id === connection.target);
  const sourceApp = source ? appData(source) : undefined;
  const targetApp = target ? appData(target) : undefined;
  const targetExternal = target ? externalServiceData(target) : undefined;

  if (source && externalServiceData(source)) {
    return "An external service cannot call into your infrastructure.";
  }
  if (!sourceApp) return "The calling side must be one of your deployments.";
  if (!targetApp && !targetExternal) return "A valid target deployment and port are required.";
  if (targetApp && !hasDeploymentId(targetApp.portMappingId)) {
    return "A valid target deployment and port are required.";
  }
  if (connection.source === connection.target) return "An application cannot depend on itself.";
  if (targetApp && sourceApp.appId === targetApp.appId) {
    return "An application cannot depend on itself.";
  }
  if (edges.some((edge) => edge.source === connection.source && edge.target === connection.target)) {
    return "This dependency is a duplicate.";
  }
  return null;
}

export function buildDependencySyncRequest(nodes: Node[], edges: Edge[]) {
  const dependencies = edges.flatMap((edge): DependencySyncItem[] => {
    const source = nodes.find((node) => node.id === edge.source);
    const target = nodes.find((node) => node.id === edge.target);
    const sourceApp = source ? appData(source) : undefined;
    const targetApp = target ? appData(target) : undefined;
    const targetExternal = target ? externalServiceData(target) : undefined;
    if (!sourceApp) return [];

    // An external destination carries the service id instead of an app/port pair.
    // The API enforces "exactly one destination", so these branches must not overlap.
    if (targetExternal) {
      return [{
        sourceAppId: sourceApp.appId,
        destAppId: null,
        destinationPortMappingId: null,
        externalServiceId: targetExternal.id,
      }];
    }
    if (!targetApp || !hasDeploymentId(targetApp.portMappingId)) return [];
    return [{
      sourceAppId: sourceApp.appId,
      destAppId: targetApp.appId,
      destinationPortMappingId: targetApp.portMappingId,
      externalServiceId: null,
    }];
  });
  return {
    dependencies: dependencies.filter((item, index) =>
      dependencies.findIndex((candidate) =>
        candidate.sourceAppId === item.sourceAppId &&
        candidate.destAppId === item.destAppId &&
        candidate.destinationPortMappingId === item.destinationPortMappingId &&
        candidate.externalServiceId === item.externalServiceId,
      ) === index,
    ),
  };
}

function dimension(node: Node, key: "width" | "height"): number | null {
  const direct = node[key];
  if (typeof direct === "number") return direct;
  const styled = node.style?.[key];
  return typeof styled === "number" ? styled : null;
}

function canonicalNodeType(type: string | undefined): "application" | "server" | "frame" | "group" {
  if (type === "appNode" || type === "topologyAppNode" || type === "application") return "application";
  if (type === "serverNode" || type === "topologyServerNode" || type === "server") return "server";
  if (type === "boundaryFrame" || type === "frame") return "frame";
  return "group";
}

function uiNodeType(type: string): string {
  if (type === "application") return "appNode";
  if (type === "server") return "serverNode";
  if (type === "frame") return "boundaryFrame";
  if (type === "group") return "groupNode";
  return type;
}

export function toTopologyState(nodes: Node[], edges: Edge[], version = 0): TopologyState {
  // External services are not topology rows: their node id is `external-<guid>`, which the API
  // cannot store (it types a node id as a Guid). Their links are saved through the dependency sync
  // instead, so they and the edges that touch them are left out of this payload.
  const stored = nodes.filter((node) => !isExternalServiceNode(node));
  const storedIds = new Set(stored.map((node) => node.id));

  return {
    version,
    nodes: stored.map((node) => {
      const app = appData(node);
      const server = node.data?.server as { serverId?: string; hostname?: string } | undefined;
      const label = String(node.data?.name ?? node.data?.label ?? app?.appName ?? server?.hostname ?? "");
      const referenceId = app?.portMappingId ?? server?.serverId ?? node.data?.referenceId;
      return {
        id: node.id,
        nodeType: canonicalNodeType(node.type),
        label,
        x: node.position.x,
        y: node.position.y,
        width: dimension(node, "width"),
        height: dimension(node, "height"),
        parentNodeId: node.parentId ?? null,
        referenceId: typeof referenceId === "string" && referenceId.length > 0 ? referenceId : null,
      };
    }),
    edges: edges.filter((edge) => storedIds.has(edge.source) && storedIds.has(edge.target)).map((edge) => ({
      id: edge.id,
      sourceNodeId: edge.source,
      targetNodeId: edge.target,
      sourceHandle: edge.sourceHandle ?? "",
      targetHandle: edge.targetHandle ?? "",
      edgeType: edge.type ?? "default",
      label: typeof edge.label === "string" ? edge.label : "",
      referenceId: typeof edge.data?.dependencyId === "string" ? edge.data.dependencyId : null,
    })),
  };
}

export function buildTopologyCommandBatch(
  version: number,
  pending: PendingTopologyChanges,
  nodes: Node[],
  edges: Edge[],
): TopologyCommandBatch {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const edgeById = new Map(edges.map((edge) => [edge.id, edge]));
  const operations: TopologyCommand[] = [];

  [...pending.changedNodeIds].sort().forEach((nodeId) => {
    const node = nodeById.get(nodeId);
    if (!node || node.type === "restricted" || node.data?.isRestricted) return;
    const state = toTopologyState([node], []).nodes[0];
    if (state.nodeType === "frame" || state.nodeType === "group") return;
    operations.push({
      type: "moveNode",
      nodeId,
      parentId: state.parentNodeId,
      x: state.x,
      y: state.y,
      width: state.width,
      height: state.height,
    });
  });
  [...pending.deletedNodeIds].sort().forEach((nodeId) => {
    operations.push({ type: "deleteNode", nodeId });
  });
  [...pending.createdEdgeIds].sort().forEach((edgeId) => {
    const edge = edgeById.get(edgeId);
    if (edge) operations.push(edgeCommand("createEdge", edge));
  });
  [...pending.changedEdgeIds].filter((id) => !pending.createdEdgeIds.has(id)).sort().forEach((edgeId) => {
    const edge = edgeById.get(edgeId);
    if (edge) operations.push(edgeCommand("updateEdge", edge));
  });
  [...pending.deletedEdgeIds]
    .filter((id) => !pending.createdEdgeIds.has(id))
    .sort()
    .forEach((edgeId) => operations.push({ type: "deleteEdge", edgeId }));

  return { version, operations };
}

function edgeCommand(type: "createEdge" | "updateEdge", edge: Edge): TopologyCommand {
  return {
    type,
    edgeId: edge.id,
    sourceNodeId: edge.source,
    targetNodeId: edge.target,
    sourceHandle: edge.sourceHandle ?? "",
    targetHandle: edge.targetHandle ?? "",
    edgeType: edge.type ?? "default",
    label: typeof edge.label === "string" ? edge.label : "",
  };
}

export function restoreTopologyState(
  state: TopologyState,
  liveGraph: { nodes: Node[]; edges: Edge[] },
): { nodes: Node[]; edges: Edge[] } {
  if (state.nodes.length === 0) return liveGraph;

  const liveByIdentity = new Map<string, Node>();
  liveGraph.nodes.forEach((node) => {
    liveByIdentity.set(node.id, node);
    const app = appData(node);
    if (app?.portMappingId) liveByIdentity.set(app.portMappingId, node);
    const server = node.data?.server as { serverId?: string } | undefined;
    if (server?.serverId) liveByIdentity.set(server.serverId, node);
  });

  const nodes = state.nodes.flatMap<Node>((saved) => {
    const live = liveByIdentity.get(saved.referenceId ?? "") ?? liveByIdentity.get(saved.id);
    if (live) {
      const savedSize = {
        ...(saved.width === null ? {} : { width: saved.width }),
        ...(saved.height === null ? {} : { height: saved.height }),
      };
      // A server node draws its box from `data.width/height`, so the saved size has to reach both.
      const isServer = saved.nodeType === "server" || saved.nodeType === "serverNode";
      return [{
        ...live,
        id: saved.id,
        type: uiNodeType(saved.nodeType),
        position: { x: saved.x, y: saved.y },
        parentId: saved.parentNodeId ?? undefined,
        extent: saved.parentNodeId ? "parent" : live.extent,
        style: { ...live.style, ...savedSize },
        ...(isServer ? { data: { ...live.data, ...savedSize } } : {}),
      }];
    }
    if (saved.nodeType === "restricted" || saved.isRestricted) return [{
      id: saved.id, type: "restricted", position: { x: saved.x, y: saved.y },
      data: { label: saved.label || "External Resource (Restricted)", isRestricted: true },
      draggable: false, connectable: false, deletable: false, selectable: true,
    }];
    if (saved.nodeType !== "frame" && saved.nodeType !== "group") return [];
    return [{
      id: saved.id,
      type: uiNodeType(saved.nodeType),
      position: { x: saved.x, y: saved.y },
      parentId: saved.parentNodeId ?? undefined,
      style: {
        ...(saved.width === null ? {} : { width: saved.width }),
        ...(saved.height === null ? {} : { height: saved.height }),
      },
      data: saved.nodeType === "frame"
        ? { name: saved.label, referenceId: saved.referenceId }
        : { label: saved.label, referenceId: saved.referenceId },
      zIndex: -2,
    }];
  });

  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges = state.edges.flatMap<Edge>((saved) => {
    if (!nodeIds.has(saved.sourceNodeId) || !nodeIds.has(saved.targetNodeId)) return [];
    return [{
      id: saved.id,
      source: saved.sourceNodeId,
      target: saved.targetNodeId,
      sourceHandle: saved.sourceHandle || undefined,
      targetHandle: saved.targetHandle || undefined,
      type: saved.edgeType,
      label: saved.label,
      data: { protocol: saved.label, dependencyId: saved.referenceId },
      deletable: saved.edgeType !== "restricted",
      reconnectable: saved.edgeType !== "restricted",
    }];
  });
  // External service nodes are deliberately not part of the saved topology state (their ids are
  // not GUIDs the API accepts). Restoring only the saved state would therefore drop every
  // external service on the first load after any save, so their live nodes and edges are merged
  // back in afterwards, keeping the position the projection computed for them.
  //
  // The base edge set is the one both paths must agree on: the saved edges when the state has
  // any, otherwise the live ones. Computing it once means adding an external node cannot be what
  // drops the internal live edges of a state that only stored nodes.
  const baseEdges = state.edges.length > 0 ? edges : liveGraph.edges;
  const restoredIds = new Set(nodes.map((node) => node.id));
  const externalNodes = liveGraph.nodes.filter(
    (node) => node.type === "externalServiceNode" && !restoredIds.has(node.id),
  );
  if (externalNodes.length > 0) {
    const externalIds = new Set(externalNodes.map((node) => node.id));
    const mergedNodes = [...nodes, ...externalNodes];
    const mergedIds = new Set(mergedNodes.map((node) => node.id));
    const keptEdgeIds = new Set(baseEdges.map((edge) => edge.id));
    // Graphs saved before the edge got its own id still hold the dependency id as the edge id, so
    // a saved edge can cover the same dependency as a live edge under a different id. Comparing
    // the dependency id as well keeps that edge from being drawn twice; an edge without one is
    // compared by id only.
    const keptDependencyIds = new Set(
      baseEdges
        .map((edge) => (typeof edge.data?.dependencyId === "string" ? edge.data.dependencyId : null))
        .filter((id): id is string => id !== null),
    );
    const externalEdges = liveGraph.edges.filter(
      (edge) => !keptEdgeIds.has(edge.id) &&
        !(typeof edge.data?.dependencyId === "string" && keptDependencyIds.has(edge.data.dependencyId)) &&
        (externalIds.has(edge.source) || externalIds.has(edge.target)) &&
        mergedIds.has(edge.source) && mergedIds.has(edge.target),
    );
    return { nodes: mergedNodes, edges: [...baseEdges, ...externalEdges] };
  }

  return { nodes, edges: baseEdges };
}

export interface GraphSnapshot {
  nodes: Node[];
  edges: Edge[];
}

export interface MergeUnsavedResult extends GraphSnapshot {
  /** One sentence per addition that could not be kept, naming what it was. */
  dropped: string[];
}

/** What a node is called in a message: the application name, the label, the hostname or its id. */
export function graphNodeLabel(node: Node | undefined, fallbackId: string): string {
  const data = node?.data as Record<string, unknown> | undefined;
  const app = data?.app as { appName?: unknown } | undefined;
  if (typeof app?.appName === "string" && app.appName.length > 0) return app.appName;
  if (typeof data?.label === "string" && data.label.length > 0) return data.label;
  if (typeof data?.name === "string" && data.name.length > 0) return data.name;
  const server = data?.server as { hostname?: unknown } | undefined;
  if (typeof server?.hostname === "string" && server.hostname.length > 0) return server.hostname;
  return fallbackId;
}

/**
 * Keeps the canvas place, parent and size of a node the loaded graph also carries. Node data
 * (name, risk, edit right) still comes from the loaded graph.
 */
function keepCanvasPlacement(loaded: Node, canvas: Node): Node {
  const style = canvas.style ? { ...loaded.style, ...canvas.style } : loaded.style;
  const width = canvas.style?.width;
  const height = canvas.style?.height;
  const isServer = loaded.type === "serverNode" || canvas.type === "serverNode";
  return {
    ...loaded,
    position: canvas.position,
    parentId: canvas.parentId,
    extent: canvas.extent,
    style,
    ...(isServer ? {
      data: {
        ...loaded.data,
        ...(width === undefined ? {} : { width }),
        ...(height === undefined ? {} : { height }),
      },
    } : {}),
  };
}

/**
 * Puts the user's unsaved additions back on a freshly reloaded graph.
 *
 * An addition is a node or an edge the canvas has and the last loaded or saved graph does not.
 * An addition stays when what it refers to still exists: its parent node, its two endpoints.
 * Everything the baseline had and the canvas no longer has comes back from `loaded`, and an
 * addition the loaded graph also carries is not drawn twice.
 *
 * With `sameVersion` the loaded graph is the one the canvas is already based on (nobody else
 * changed it): the canvas keeps the place, parent and size of a node it holds, and a node or
 * edge deleted on the canvas stays deleted. Without it the loaded graph wins, as after a
 * conflict where the message says moves and deletions may be lost.
 */
export function mergeUnsavedAdditions(input: {
  loaded: GraphSnapshot;
  baseline: GraphSnapshot;
  canvas: GraphSnapshot;
  sameVersion?: boolean;
}): MergeUnsavedResult {
  const { loaded, baseline, canvas, sameVersion = false } = input;
  const loadedNodeIds = new Set(loaded.nodes.map((node) => node.id));
  const loadedEdgeIds = new Set(loaded.edges.map((edge) => edge.id));
  const baselineNodeIds = new Set(baseline.nodes.map((node) => node.id));
  const baselineEdgeIds = new Set(baseline.edges.map((edge) => edge.id));
  const canvasNodeById = new Map(canvas.nodes.map((node) => [node.id, node]));
  const canvasEdgeIds = new Set(canvas.edges.map((edge) => edge.id));
  const baselineNodeById = new Map(baseline.nodes.map((node) => [node.id, node]));

  const dropped: string[] = [];
  const nodeAdditions = canvas.nodes.filter(
    (node) => !baselineNodeIds.has(node.id) && !loadedNodeIds.has(node.id),
  );

  // A drawn box and the app dropped into it are both additions, so a parent link may point at
  // another addition. Keep an addition whose parent is loaded or is itself kept.
  const keptNodeIds = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const node of nodeAdditions) {
      if (keptNodeIds.has(node.id)) continue;
      const parentId = node.parentId;
      if (!parentId || loadedNodeIds.has(parentId) || keptNodeIds.has(parentId)) {
        keptNodeIds.add(node.id);
        grew = true;
      }
    }
  }
  for (const node of nodeAdditions) {
    if (keptNodeIds.has(node.id)) continue;
    dropped.push(`Dropped ${graphNodeLabel(node, node.id)}: what it was placed in is no longer in the graph.`);
  }

  const loadedNodes: Node[] = [];
  for (const node of loaded.nodes) {
    if (!sameVersion) {
      loadedNodes.push(node);
      continue;
    }
    const canvasNode = canvasNodeById.get(node.id);
    if (!canvasNode) {
      // Deleted on the canvas since the baseline: stays deleted while nobody else changed the graph.
      if (!baselineNodeIds.has(node.id)) loadedNodes.push(node);
      continue;
    }
    loadedNodes.push(baselineNodeIds.has(node.id) ? keepCanvasPlacement(node, canvasNode) : node);
  }

  const nodes = [...loadedNodes, ...nodeAdditions.filter((node) => keptNodeIds.has(node.id))];
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges = loaded.edges.filter(
    (edge) => !(sameVersion && baselineEdgeIds.has(edge.id) && !canvasEdgeIds.has(edge.id)),
  );
  const edgeAdditions = canvas.edges.filter(
    (edge) => !baselineEdgeIds.has(edge.id) && !loadedEdgeIds.has(edge.id),
  );
  for (const edge of edgeAdditions) {
    const missingId = [edge.source, edge.target].find((id) => !nodeIds.has(id));
    if (!missingId) {
      edges.push(edge);
      continue;
    }
    const missing = canvasNodeById.get(missingId) ?? baselineNodeById.get(missingId);
    dropped.push(`Dropped the connection to ${graphNodeLabel(missing, missingId)}: that item is no longer in the graph.`);
  }

  return { nodes, edges, dropped };
}
