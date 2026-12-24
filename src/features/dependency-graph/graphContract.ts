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

const EXTERNAL_COLUMN_GAP = 120;
const EXTERNAL_COLUMN_TOP = 120;
const EXTERNAL_ROW_STEP = 110;
const APP_NODE_WIDTH = 240;
const APP_NODE_HEIGHT = 44;
const EXTERNAL_NODE_WIDTH = 220;
const EXTERNAL_NODE_HEIGHT = 64;
const BOX_NODE_TYPES = new Set(["serverNode", "groupNode", "boundaryFrame"]);

/** A node's box size, measured size first, the way the canvas reads it. */
function boxSize(node: Node): { width: number; height: number } {
  const data = node.data as { width?: unknown; height?: unknown } | undefined;
  const width = Number(node.measured?.width ?? node.width ?? node.style?.width ?? data?.width ?? 0);
  const height = Number(node.measured?.height ?? node.height ?? node.style?.height ?? data?.height ?? 0);
  return {
    width: Number.isFinite(width) ? width : 0,
    height: Number.isFinite(height) ? height : 0,
  };
}

/** Flow position of a node's top-left corner, following its parent chain. */
function absoluteFlowPosition(node: Node, byId: Map<string, Node>): { x: number; y: number } {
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
  return { x, y };
}

/**
 * The place of an external service that has no saved position: a column 120 px right of the
 * farthest box (server, group or frame, a box inside a parent counted with its absolute place)
 * and `rowIndex` rows below the top, 110 px apart. The nodes handed in should carry the places
 * and sizes they are drawn with (saved ones applied).
 */
export function externalServiceColumnPlace(nodes: Node[], rowIndex: number): { x: number; y: number } {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  let farthestRight = 0;
  for (const node of nodes) {
    if (!BOX_NODE_TYPES.has(node.type ?? "")) continue;
    const place = absoluteFlowPosition(node, byId);
    farthestRight = Math.max(farthestRight, place.x + boxSize(node).width);
  }
  return { x: farthestRight + EXTERNAL_COLUMN_GAP, y: EXTERNAL_COLUMN_TOP + rowIndex * EXTERNAL_ROW_STEP };
}

/** The size a node is drawn with: the fixed app and external sizes, the measured box first otherwise. */
function renderedNodeSize(node: Node): { width: number; height: number } {
  if (node.type === "appNode") return { width: APP_NODE_WIDTH, height: APP_NODE_HEIGHT };
  if (node.type === "externalServiceNode") return { width: EXTERNAL_NODE_WIDTH, height: EXTERNAL_NODE_HEIGHT };
  return boxSize(node);
}

type FlowBox = { x: number; y: number; width: number; height: number };

function boxesOverlap(left: FlowBox, right: FlowBox): boolean {
  const epsilon = 0.5;
  return left.x < right.x + right.width - epsilon
    && left.x + left.width > right.x + epsilon
    && left.y < right.y + right.height - epsilon
    && left.y + left.height > right.y + epsilon;
}

/**
 * The boxes an external service may not be dropped on: the other external services and the
 * applications or restricted resources standing outside a box.
 */
function columnOccupants(nodes: Node[]): FlowBox[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return nodes.flatMap<FlowBox>((node) => {
    const standsInTheColumn = node.type === "externalServiceNode"
      || ((node.type === "appNode" || node.type === "restricted") && !node.parentId);
    if (!standsInTheColumn) return [];
    const place = absoluteFlowPosition(node, byId);
    return [{ x: place.x, y: place.y, ...renderedNodeSize(node) }];
  });
}

/**
 * The first row of the column that keeps a clear margin: its 220 x 64 box touches no other
 * external service box and no application or restricted resource standing outside a box.
 * The column place itself comes from `externalServiceColumnPlace`; a row whose box would cover
 * one of those nodes is skipped.
 */
export function freeExternalColumnRow(nodes: Node[]): number {
  const columnX = externalServiceColumnPlace(nodes, 0).x;
  const occupied = columnOccupants(nodes);
  let row = 0;
  for (;;) {
    const candidate: FlowBox = {
      x: columnX,
      y: EXTERNAL_COLUMN_TOP + row * EXTERNAL_ROW_STEP,
      width: EXTERNAL_NODE_WIDTH,
      height: EXTERNAL_NODE_HEIGHT,
    };
    if (!occupied.some((box) => boxesOverlap(candidate, box))) return row;
    row += 1;
  }
}

/**
 * Where an external service dropped at `preferred` stands: a drop aimed at the external column
 * takes the first free row of that column, so it never lands on a saved service or on an item
 * standing there; any other drop stays under the pointer.
 */
export function droppedExternalPlace(nodes: Node[], preferred: { x: number; y: number }): { x: number; y: number } {
  const columnX = externalServiceColumnPlace(nodes, 0).x;
  const aimedAtColumn = preferred.x < columnX + EXTERNAL_NODE_WIDTH
    && preferred.x + EXTERNAL_NODE_WIDTH > columnX;
  if (!aimedAtColumn) return preferred;
  return externalServiceColumnPlace(nodes, freeExternalColumnRow(nodes));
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
  // saved. A saved place comes back through `restoreTopologyState`; until one is saved they
  // stand in the column beside the farthest box.
  (data.externalServices ?? []).forEach((service) => {
    nodes.push({
      id: `external-${service.id}`,
      type: "externalServiceNode",
      position: externalServiceColumnPlace(nodes, freeExternalColumnRow(nodes)),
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
  const sourceExternal = source ? externalServiceData(source) : undefined;
  const targetExternal = target ? externalServiceData(target) : undefined;

  if (sourceExternal && targetExternal) {
    return "Two external services cannot be connected. Connect an application to an external service.";
  }
  if (sourceExternal) {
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
  if (type === "external") return "externalServiceNode";
  return type;
}

export function toTopologyState(nodes: Node[], edges: Edge[], version = 0): TopologyState {
  // An external service is stored as a node of type `external` with the service id as its
  // reference. The API types a node id as a Guid, so the canvas id `external-<id>` cannot be
  // stored: a stable GUID of the service id takes its place. Its links still travel through the
  // dependency sync, so an edge touching an external service is left out of this payload.
  const edgeEndpoints = new Set(nodes.filter((node) => !isExternalServiceNode(node)).map((node) => node.id));

  return {
    version,
    nodes: nodes.map((node) => {
      const external = externalServiceData(node);
      if (external) {
        return {
          id: stableGraphUuid(`external:${external.id}`),
          nodeType: "external",
          label: external.name ?? "",
          x: node.position.x,
          y: node.position.y,
          width: dimension(node, "width"),
          height: dimension(node, "height"),
          parentNodeId: node.parentId ?? null,
          referenceId: external.id,
        };
      }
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
    edges: edges.filter((edge) => edgeEndpoints.has(edge.source) && edgeEndpoints.has(edge.target)).map((edge) => ({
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
    // The scoped command API knows the stored node ids only; an external service is not one of
    // them, so a moved external service never becomes a command.
    if (isExternalServiceNode(node)) return;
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
    const external = externalServiceData(node);
    if (external?.id) liveByIdentity.set(external.id, node);
  });

  const nodes = state.nodes.flatMap<Node>((saved) => {
    const live = liveByIdentity.get(saved.referenceId ?? "") ?? liveByIdentity.get(saved.id);
    if (live) {
      if (live.type === "externalServiceNode") {
        // An external service keeps the canvas id its edges point at: the stored id is a GUID of
        // its own, not the live node id the dependency sync draws edges to.
        return [{ ...live, position: { x: saved.x, y: saved.y } }];
      }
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
  // A live external service the saved state does not name has no saved place: it goes to the
  // column beside the restored boxes (a state written before external services were stored names
  // none of them, and an external service without a connection never reaches the map answer).
  // Its live edges are merged in afterwards, because they travel through the dependency sync
  // rather than through the saved state.
  //
  // The base edge set is the one both paths must agree on: the saved edges when the state has
  // any, otherwise the live ones. Computing it once means adding an external node cannot be what
  // drops the internal live edges of a state that only stored nodes.
  const baseEdges = state.edges.length > 0 ? edges : liveGraph.edges;
  const restoredIds = new Set(nodes.map((node) => node.id));
  const liveExternals = liveGraph.nodes.filter((node) => node.type === "externalServiceNode");
  const unplacedExternals = liveExternals.filter((node) => !restoredIds.has(node.id));
  const placedExternals: Node[] = [];
  for (const node of unplacedExternals) {
    const row = freeExternalColumnRow([...nodes, ...placedExternals]);
    placedExternals.push({ ...node, position: externalServiceColumnPlace(nodes, row) });
  }
  const mergedNodes = [...nodes, ...placedExternals];
  if (liveExternals.length > 0) {
    const externalIds = new Set(liveExternals.map((node) => node.id));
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

const REARRANGE_START_X = 100;
const REARRANGE_START_Y = 100;
const REARRANGE_COLUMN_GAP = 120;
const REARRANGE_ROW_GAP = 120;
const REARRANGE_CONTAINER_PADDING_X = 40;
const REARRANGE_CONTAINER_PADDING_TOP = 60;
const REARRANGE_CONTAINER_PADDING_BOTTOM = 40;
const REARRANGE_BOX_GAP = 40;
const REARRANGE_APP_X = 40;
const REARRANGE_APP_TOP = 60;
const REARRANGE_APP_STEP = 60;

function isBoxNode(node: Node): boolean {
  return BOX_NODE_TYPES.has(node.type ?? "");
}

/** An application or a restricted resource: a node laid out in rows, inside a box or on its own. */
function isRowItem(node: Node): boolean {
  return node.type === "appNode" || node.type === "restricted";
}

/** The node with the size it is drawn at; a stale measured size would win over the new one. */
function resizeBox(node: Node, size: { width: number; height: number }): Node {
  const resized: Node = {
    ...node,
    style: { ...node.style, width: size.width, height: size.height },
    measured: undefined,
  };
  if (node.type === "serverNode") {
    return { ...resized, data: { ...node.data, width: size.width, height: size.height } };
  }
  return resized;
}

/**
 * Lays the graph out again: servers in a grid, applications in rows inside their server, groups
 * and frames around their content, external services in the column beside the farthest box.
 * Applications and restricted resources that stand inside a group or frame get rows of their own
 * below the child boxes; those that stand outside every box form an own block below the grid.
 * External services take the first free row of the column. Every node keeps its id, its parent
 * and its data; nothing is saved until Save.
 */
export function rearrangeGraph(nodes: Node[]): Node[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const childrenOf = (id: string) => nodes.filter((node) => node.parentId === id);
  const boxesOf = (id: string) => childrenOf(id).filter(isBoxNode);
  const rowItemsOf = (id: string) => childrenOf(id).filter(isRowItem);
  const itemHeight = (node: Node) => (node.type === "appNode" ? APP_NODE_HEIGHT : boxSize(node).height);
  const itemsHeight = (items: Node[]) => items.length === 0
    ? 0
    : (items.length - 1) * REARRANGE_APP_STEP + Math.max(...items.map(itemHeight));

  const sizes = new Map<string, { width: number; height: number }>();
  const boxSizeOf = (node: Node): { width: number; height: number } => {
    const known = sizes.get(node.id);
    if (known) return known;
    let size: { width: number; height: number };
    if (node.type === "serverNode") {
      const items = rowItemsOf(node.id);
      size = {
        width: SERVER_BOX_WIDTH,
        height: Math.max(serverBoxHeight(items.length), REARRANGE_APP_TOP + itemsHeight(items)),
      };
    } else {
      const childBoxes = boxesOf(node.id);
      const items = rowItemsOf(node.id);
      if (childBoxes.length === 0 && items.length === 0) {
        const own = boxSize(node);
        size = {
          width: Math.max(own.width, SERVER_BOX_WIDTH),
          height: Math.max(own.height, SERVER_BOX_MIN_HEIGHT),
        };
      } else {
        const childSizes = childBoxes.map(boxSizeOf);
        const boxesWidth = childSizes.reduce((total, child) => total + child.width, 0)
          + Math.max(0, childBoxes.length - 1) * REARRANGE_BOX_GAP;
        const boxesHeight = Math.max(0, ...childSizes.map((child) => child.height));
        const gapAboveItems = boxesHeight > 0 && items.length > 0 ? REARRANGE_BOX_GAP : 0;
        const contentWidth = Math.max(boxesWidth, items.length > 0 ? APP_NODE_WIDTH : 0);
        size = {
          width: contentWidth + 2 * REARRANGE_CONTAINER_PADDING_X,
          height: boxesHeight + gapAboveItems + itemsHeight(items)
            + REARRANGE_CONTAINER_PADDING_TOP + REARRANGE_CONTAINER_PADDING_BOTTOM,
        };
      }
    }
    sizes.set(node.id, size);
    return size;
  };

  const placed = new Map<string, Node>();
  const placeChildren = (parent: Node) => {
    const children = childrenOf(parent.id);
    const childBoxes = children.filter(isBoxNode);
    const items = children.filter(isRowItem);
    let cursor = REARRANGE_CONTAINER_PADDING_X;
    let boxesHeight = 0;
    for (const child of childBoxes) {
      const size = boxSizeOf(child);
      placed.set(child.id, {
        ...resizeBox(child, size),
        position: { x: cursor, y: REARRANGE_CONTAINER_PADDING_TOP },
      });
      cursor += size.width + REARRANGE_BOX_GAP;
      boxesHeight = Math.max(boxesHeight, size.height);
      placeChildren(child);
    }
    const itemsTop = REARRANGE_CONTAINER_PADDING_TOP
      + (boxesHeight > 0 && items.length > 0 ? boxesHeight + REARRANGE_BOX_GAP : 0);
    items.forEach((item, index) => {
      placed.set(item.id, {
        ...item,
        position: { x: REARRANGE_APP_X, y: itemsTop + index * REARRANGE_APP_STEP },
        measured: undefined,
      });
    });
  };

  // A box whose parent is not a box of its own starts a new cell of the grid.
  const roots = nodes.filter((node) => isBoxNode(node)
    && (!node.parentId || !byId.has(node.parentId) || !isBoxNode(byId.get(node.parentId)!)));
  const rootSizes = roots.map(boxSizeOf);
  const columns = Math.min(3, Math.max(2, Math.ceil(Math.sqrt(roots.length))));
  const columnWidth = Math.max(0, ...rootSizes.map((size) => size.width));
  const rowCount = Math.ceil(roots.length / columns);
  const rowHeights: number[] = [];
  for (let row = 0; row < rowCount; row += 1) {
    rowHeights.push(Math.max(
      0,
      ...rootSizes.slice(row * columns, row * columns + columns).map((size) => size.height),
    ));
  }
  const rowTops: number[] = [];
  for (let row = 0; row < rowCount; row += 1) {
    rowTops.push(row === 0 ? REARRANGE_START_Y : rowTops[row - 1] + rowHeights[row - 1] + REARRANGE_ROW_GAP);
  }
  let gridBottom = REARRANGE_START_Y;
  roots.forEach((root, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    placed.set(root.id, {
      ...resizeBox(root, rootSizes[index]),
      position: {
        x: REARRANGE_START_X + column * (columnWidth + REARRANGE_COLUMN_GAP),
        y: rowTops[row],
      },
    });
    gridBottom = Math.max(gridBottom, rowTops[row] + rootSizes[index].height);
    placeChildren(root);
  });

  // Applications and restricted resources standing outside every box get an own block below the
  // grid, one row each, clear of every box and of the external column.
  const looseItems = nodes.filter((node) => isRowItem(node)
    && (!node.parentId || !byId.has(node.parentId) || !isBoxNode(byId.get(node.parentId)!)));
  const looseTop = roots.length > 0 ? gridBottom + REARRANGE_ROW_GAP : REARRANGE_START_Y;
  looseItems.forEach((item, index) => {
    placed.set(item.id, {
      ...item,
      position: { x: REARRANGE_START_X, y: looseTop + index * REARRANGE_APP_STEP },
      measured: undefined,
    });
  });

  const arranged = nodes.map((node) => placed.get(node.id) ?? node);
  const withoutExternals = arranged.filter((node) => node.type !== "externalServiceNode");
  const placedExternals: Node[] = [];
  return arranged.map((node) => {
    if (node.type !== "externalServiceNode") return node;
    const row = freeExternalColumnRow([...withoutExternals, ...placedExternals]);
    const next = { ...node, position: externalServiceColumnPlace(withoutExternals, row), measured: undefined };
    placedExternals.push(next);
    return next;
  });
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
 * The fixed size a node carries itself: `width`/`height`, then its `style`, then the size a server
 * box keeps in its data. A node without one (an application, an external service) is drawn at the
 * size it is measured at.
 */
function fixedNodeSize(node: Node): { width: number | null; height: number | null } {
  const read = (value: unknown): number | null => {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
    return null;
  };
  const style = node.style as Record<string, unknown> | undefined;
  const data = node.data as Record<string, unknown> | undefined;
  return {
    width: read(node.width) ?? read(style?.width) ?? read(data?.width),
    height: read(node.height) ?? read(style?.height) ?? read(data?.height),
  };
}

/**
 * A loaded node keeps the size React Flow measured for the canvas node with the same id. Without
 * it the node is drawn hidden until it is measured again, and the applications inside it sit at
 * the wrong place meanwhile. A loaded box with another fixed size (a server box that grew) keeps
 * no measured size, so a stale size cannot win over the new one.
 */
function keepMeasuredSize(loaded: Node, canvasNode: Node | undefined): Node {
  if (!canvasNode?.measured) return loaded;
  const loadedSize = fixedNodeSize(loaded);
  const canvasSize = fixedNodeSize(canvasNode);
  if (loadedSize.width !== canvasSize.width || loadedSize.height !== canvasSize.height) return loaded;
  return { ...loaded, measured: canvasNode.measured };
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
    const canvasNode = canvasNodeById.get(node.id);
    // A box that is already drawn stays drawn: the loaded node brings the canvas measured size.
    const withMeasured = keepMeasuredSize(node, canvasNode);
    if (!sameVersion) {
      loadedNodes.push(withMeasured);
      continue;
    }
    if (!canvasNode) {
      // Deleted on the canvas since the baseline: stays deleted while nobody else changed the graph.
      if (!baselineNodeIds.has(node.id)) loadedNodes.push(withMeasured);
      continue;
    }
    loadedNodes.push(baselineNodeIds.has(node.id) ? keepCanvasPlacement(withMeasured, canvasNode) : withMeasured);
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
