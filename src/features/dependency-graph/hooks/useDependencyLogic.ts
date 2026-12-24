import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  useNodesState,
  useEdgesState,
  addEdge,
  useReactFlow,
  MarkerType,
  type Node,
  type InternalNode,
  type Edge,
  EdgeChangeset,
  type Connection,
  NodeChangeset,
} from "@xyflow/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import apiClient, { type Schemas } from "@/shared/api/client";
import { serializeCatalogParams } from "@/features/catalog/api/catalogApi";
import { type AppNodeData, PaletteApp, type ServerNodeData, SelectedItem } from "@/features/dependency-graph/types";
import { useAppPalette } from "@/features/dependency-graph/hooks/useAppPalette";
import { toast } from "sonner";
import { useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
import { registerSharedCatalogInvalidator } from "@/shared/catalog/catalogCache";
import { exportToExcel } from "@/shared/utils/exportUtils";
import { getErrorMessage } from "@/shared/utils/errorUtils";
import {
  buildDependencySyncRequest,
  buildTopologyCommandBatch,
  droppedExternalPlace,
  externalServiceColumnPlace,
  freeExternalColumnRow,
  hasDeploymentId,
  mapDependencyGraph,
  mergeUnsavedAdditions,
  rearrangeGraph,
  restoreTopologyState,
  serverBoxHeight,
  stableGraphUuid,
  toTopologyState,
  validateConnection,
  type DependencyMapResponse,
  type SaveTopologyState,
  type TopologyState,
  type PendingTopologyChanges,
} from "@/features/dependency-graph/graphContract";


const edgeStyle = { stroke: "#3b82f6", strokeWidth: 2 };
const edgeMarker = { type: MarkerType.ArrowClosed, color: "#3b82f6" };

const CONFLICT_MESSAGE = "The graph changed elsewhere. Your new items are kept on the canvas - check them and save again. Moves and deletions made before the conflict may be lost.";
const APP_DROP_OFFSET_X = 120;
const APP_DROP_OFFSET_Y = 22;
const APP_NODE_WIDTH = 240;
const APP_NODE_HEIGHT = 44;

/** What one load of the dependency map produced, plus the query key it was read for. */
interface LoadedGraph {
  nodes: Node[];
  edges: Edge[];
  version: number;
  loadError: string | null;
  requestKey: string;
}

function nodeSize(node: Node): { width: number; height: number } {
  const data = node.data as { width?: unknown; height?: unknown } | undefined;
  const width = Number(node.measured?.width ?? node.width ?? node.style?.width ?? data?.width ?? 0);
  const height = Number(node.measured?.height ?? node.height ?? node.style?.height ?? data?.height ?? 0);
  return {
    width: Number.isFinite(width) ? width : 0,
    height: Number.isFinite(height) ? height : 0,
  };
}

/** Top-left flow position of a node, following its parent chain. */
function absoluteNodePosition(node: Node, byId: Map<string, Node>): { x: number; y: number } {
  let x = node.position.x;
  let y = node.position.y;
  let current = node;
  const seen = new Set<string>([node.id]);
  while (current.parentId && !seen.has(current.parentId)) {
    seen.add(current.parentId);
    const parent = byId.get(current.parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    current = parent;
  }
  return { x, y };
}

function nodeDepth(node: Node, byId: Map<string, Node>): number {
  let depth = 0;
  let parentId = node.parentId;
  const seen = new Set<string>([node.id]);
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    depth += 1;
    parentId = byId.get(parentId)?.parentId;
  }
  return depth;
}

function boxContainsPoint(topLeft: { x: number; y: number }, size: { width: number; height: number }, point: { x: number; y: number }): boolean {
  return point.x >= topLeft.x && point.x <= topLeft.x + size.width
    && point.y >= topLeft.y && point.y <= topLeft.y + size.height;
}

/**
 * Nodes a save leaves in the loaded graph. The map answer names an external service only when it
 * has a connection, so a service without one stays an unsaved addition across a reload.
 */
function storedBaselineNodes(nodes: Node[], edges: Edge[]): Node[] {
  const connectedExternalIds = new Set(
    edges
      .filter((edge) => nodes.some((node) => node.id === edge.source && node.type === "appNode"))
      .map((edge) => edge.target),
  );
  return nodes.filter((node) => node.type !== "externalServiceNode" || connectedExternalIds.has(node.id));
}

const emptyPendingChanges = (): PendingTopologyChanges => ({
  changedNodeIds: new Set<string>(),
  deletedNodeIds: new Set<string>(),
  createdEdgeIds: new Set<string>(),
  changedEdgeIds: new Set<string>(),
  deletedEdgeIds: new Set<string>(),
});

export function useDependencyLogic() {
  const { view, sharedEnabled, filters } = useCatalogAccess();
  const graphScopeKey = `${view}:${filters.ownerUserId ?? "all"}`;
  const canCreateGraphStructure = view === "mine";
  const topologyVersionRef = useRef(0);
  const pendingChangesRef = useRef<PendingTopologyChanges>(emptyPendingChanges());
  /** The graph as the last load or save left it: the base that tells unsaved additions apart. */
  const baselineGraphRef = useRef<{ nodes: Node[]; edges: Edge[] }>({ nodes: [], edges: [] });
  const nodesRef = useRef<Node[]>([]);
  const edgesRef = useRef<Edge[]>([]);
  const lastAppliedLoadRef = useRef<{ keyId: string; graph: unknown } | null>(null);
  /** The query key of the graph the canvas is currently drawn from. */
  const lastAppliedKeyRef = useRef<string | null>(null);
  /** A loaded graph that arrived while the user was dragging, kept until the drag has ended. */
  const pendingLoadRef = useRef<LoadedGraph | null>(null);
  const [nodes, setNodes] = useState<Node[]>([]);
  // A drag in progress: a box being moved or a connection being pulled. A loaded graph that
  // arrives meanwhile waits for the drag to end instead of cutting it off.
  const [draggingBoxId, setDraggingBoxId] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const dragActive = draggingBoxId !== null || isConnecting;
  const dragActiveRef = useRef(false);
  const canEditGraph = view === "mine" || nodes.some((node) => node.data?.canEdit === true);
  const isAuditor = view === "shared" && canEditGraph;
  const onNodesChange = useCallback(
    (changes: NodeChangeset<Node>) => {
      for (const change of changes) {
        if (change.type === "position" && typeof change.dragging === "boolean") {
          setDraggingBoxId((current) => {
            if (change.dragging) return change.id;
            return current === change.id ? null : current;
          });
        } else if (change.type === "remove") {
          // A dragged node that is removed never reports the end of its drag.
          setDraggingBoxId((current) => (current === change.id ? null : current));
        }
      }
      const allowedChanges = view === "shared"
        ? new NodeChangeset(changes.toArray().filter((change) => "id" in change && nodes.some((node) => node.id === change.id && node.data?.canEdit === true)))
        : changes;
      if (isAuditor) {
        for (const change of allowedChanges) {
          if (change.type === "position" || (change.type === "dimensions" && change.resizing === true)) {
            (pendingChangesRef.current.changedNodeIds as Set<string>).add(change.id);
          } else if (change.type === "remove") {
            (pendingChangesRef.current.deletedNodeIds as Set<string>).add(change.id);
            (pendingChangesRef.current.changedNodeIds as Set<string>).delete(change.id);
          }
        }
      }
      setNodes((current) => allowedChanges.applyTo(current));
    },
    [isAuditor, nodes, view]
  );
  const [edges, setEdges] = useEdgesState<Edge>([]);
  const onEdgesChange = useCallback((changes: EdgeChangeset<Edge>) => {
    const allowedChanges = view === "shared"
      ? new EdgeChangeset(changes.toArray().filter((change) => "id" in change && edges.some((edge) => edge.id === change.id && edge.data?.canEdit === true)))
      : changes;
    if (isAuditor) {
      for (const change of allowedChanges) {
        if (change.type === "remove") {
          (pendingChangesRef.current.deletedEdgeIds as Set<string>).add(change.id);
          (pendingChangesRef.current.changedEdgeIds as Set<string>).delete(change.id);
        }
      }
    }
    setEdges((current) => allowedChanges.applyTo(current));
  }, [edges, isAuditor, setEdges, view]);
  const { availableApps, availableExternalServices, isLoading: isAppsLoading, refetch: refetchApps } = useAppPalette();
  const [selectedItem, setSelectedItem] = useState<SelectedItem>({ type: null, id: null });
  const [rightPanelData, setRightPanelData] = useState<any>(null);

  const [selectedEnv, setSelectedEnv] = useState("All");
  const [selectedDatacenter, setSelectedDatacenter] = useState("All");
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);

  const [isSyncing, setIsSyncing] = useState(false);

  const reactFlowInstance = useReactFlow();
  const queryClient = useQueryClient();

  const isExplicitFetchRef = useRef(false);

  useEffect(() => {
    topologyVersionRef.current = 0;
    pendingChangesRef.current = emptyPendingChanges();
    baselineGraphRef.current = { nodes: [], edges: [] };
    lastAppliedKeyRef.current = null;
    nodesRef.current = [];
    edgesRef.current = [];
    setNodes([]);
    setEdges([]);
    setSelectedItem({ type: null, id: null });
    setRightPanelData(null);
    setSelectedEnv("All");
    setSelectedDatacenter("All");
    setSelectedLabels([]);
  }, [graphScopeKey, setEdges]);

  useEffect(() => registerSharedCatalogInvalidator(() => {
    if (view !== "shared") return;
    topologyVersionRef.current = 0;
    pendingChangesRef.current = emptyPendingChanges();
    baselineGraphRef.current = { nodes: [], edges: [] };
    lastAppliedKeyRef.current = null;
    nodesRef.current = [];
    edgesRef.current = [];
    setNodes([]);
    setEdges([]);
    setSelectedItem({ type: null, id: null });
    setRightPanelData(null);
    void queryClient.cancelQueries({ queryKey: ["catalog-graph"] }).then(() => {
      queryClient.removeQueries({ queryKey: ["catalog-graph"] });
    });
  }), [queryClient, setEdges, view]);

  const isNarrowedGraph = selectedEnv !== "All"
    || selectedDatacenter !== "All"
    || selectedLabels.length > 0;

  const requireCompleteGraph = useCallback(() => {
    if (!isNarrowedGraph) return true;
    toast.error("Set Environment and Datacenter to All and clear Labels before saving or syncing the complete graph.");
    return false;
  }, [isNarrowedGraph]);

  // ── Scoped Export Algorithm ─────────────────────────────────────────────


  const exportGroupAuditMatrix = useCallback(async (groupId: string, groupLabel: string) => {
    // 1. Identify all child nodes recursively (handling apps inside servers inside groups)
    const childNodes = nodes.filter(n => n.parentId === groupId);
    const serverIds = childNodes.filter(n => n.type === 'serverNode').map(n => n.id);
    
    // Find apps that are either directly in group OR in a server that is in group
    const appNodesInGroup = nodes.filter(n => 
      n.type === 'appNode' && (n.parentId === groupId || (n.parentId && serverIds.includes(n.parentId)))
    );

    const groupNodeIds = new Set([groupId, ...childNodes.map(n => n.id), ...appNodesInGroup.map(n => n.id)]);

    // 2. Filter edges where BOTH source and target are within the group boundaries
    const scopedEdges = edges.filter(e => 
      groupNodeIds.has(e.source) && groupNodeIds.has(e.target)
    );

    // 3. Map into Audit Matrix Format
    const auditData = scopedEdges.map(edge => {
      const sourceNode = nodes.find(n => n.id === edge.source);
      const targetNode = nodes.find(n => n.id === edge.target);
      const sourceApp = sourceNode?.type === "appNode" ? (sourceNode.data as AppNodeData).app : undefined;
      const targetApp = targetNode?.type === "appNode" ? (targetNode.data as AppNodeData).app : undefined;
      const sourceServer = sourceNode?.type === "serverNode" ? (sourceNode.data as ServerNodeData).server : undefined;
      const targetServer = targetNode?.type === "serverNode" ? (targetNode.data as ServerNodeData).server : undefined;
      
      return {
        "Source Component": sourceApp?.appName || sourceServer?.hostname || "Unknown",
        "Source IP": sourceServer?.ipAddress || "Internal",
        "Target Component": targetApp?.appName || targetServer?.hostname || "Unknown",
        "Target IP": targetServer?.ipAddress || "Internal",
        "Port": targetApp?.portNumber || edge.data?.protocol || "Any",
        "Protocol": edge.data?.protocol || "TCP",
        "Port Mapping ID": targetApp?.portMappingId || "N/A",
        "Catalog owner": filters.ownerUserId || (view === "mine" ? "Mine" : "Shared"),
      };
    });

    if (auditData.length === 0) {
      toast.error("No connections found within this group to export.");
      return;
    }

    const date = new Date().toISOString().split('T')[0];
    const cleanGroupLabel = groupLabel.replace(/\s+/g, '_');
    const catalogName = (filters.ownerUserId || `${view}-catalog`)
      .replace(/[^a-zA-Z0-9_-]+/g, "_");
    try {
      await exportToExcel(auditData, `${catalogName}_${cleanGroupLabel}_AuditMatrix_${date}`);
      toast.success(`Exported ${auditData.length} connections for ${groupLabel}`);
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, "Failed to export audit matrix."));
    }
  }, [edges, nodes, filters.ownerUserId, view]);

  const checkEmptyFrame = useCallback((type: 'groupNode' | 'boundaryFrame') => {
    const hasEmpty = nodes.some(n => {
      if (n.type !== type) return false;
      return !nodes.some(child => child.parentId === n.id);
    });
    if (hasEmpty) {
      toast.error(`Use the existing empty ${type === 'groupNode' ? 'Group Box' : 'Boundary Frame'} before creating another one.`);
      return true;
    }
    return false;
  }, [nodes]);

  const addGroupBox = useCallback(() => {
    if (checkEmptyFrame('groupNode')) return;
    setDrawingMode('groupBox');
    toast.info("Draw a frame on the canvas to create a Group");
  }, [checkEmptyFrame]);

  const addBoundaryFrame = useCallback(async () => {
    if (checkEmptyFrame('boundaryFrame')) return;
    setDrawingMode('boundaryFrame');
    toast.info("Draw a frame on the canvas to create a Boundary Frame");
  }, [checkEmptyFrame]);

  const onNodeDragStop = useCallback(
    async (_: MouseEvent | TouchEvent, node: Node) => {
      if (node.type === "boundaryFrame" || node.type === "appNode") return;
      if (isAuditor) (pendingChangesRef.current.changedNodeIds as Set<string>).add(node.id);

      const frames = nodes.filter((n) => n.type === "boundaryFrame");

      const intersectingFrame = frames.find((frame) => {
        const frameX = frame.position.x;
        const frameY = frame.position.y;
        const frameW = frame.measured?.width || Number(frame.style?.width) || 0;
        const frameH = frame.measured?.height || Number(frame.style?.height) || 0;

        const internalNode = node as InternalNode;
        const nodeAbsX = internalNode.internals?.positionAbsolute?.x || node.position.x;
        const nodeAbsY = internalNode.internals?.positionAbsolute?.y || node.position.y;
        const nodeW = node.measured?.width || 0;
        const nodeH = node.measured?.height || 0;

        const nodeCenterX = nodeAbsX + nodeW / 2;
        const nodeCenterY = nodeAbsY + nodeH / 2;

        return (
          nodeCenterX >= frameX &&
          nodeCenterX <= frameX + frameW &&
          nodeCenterY >= frameY &&
          nodeCenterY <= frameY + frameH
        );
      });

      setNodes((nds) =>
        nds.map((n) => {
          if (n.id === node.id) {
            if (intersectingFrame) {
              const internalDragNode = node as InternalNode;
              const relativeX = (internalDragNode.internals?.positionAbsolute?.x || node.position.x) - intersectingFrame.position.x;
              const relativeY = (internalDragNode.internals?.positionAbsolute?.y || node.position.y) - intersectingFrame.position.y;

              return {
                ...n,
                parentId: intersectingFrame.id,
                extent: "parent",
                position: { x: relativeX, y: relativeY },
              };
            } else {
              const internalDragNode = node as InternalNode;
              return {
                ...n,
                parentId: undefined,
                extent: undefined,
                position: internalDragNode.internals?.positionAbsolute || node.position,
              };
            }
          }
          return n;
        })
      );

      // Eager saving removed - wait for user to click Save Network State
    },
    [isAuditor, nodes, setNodes]
  );


  // ── Sync to Database ─────────────────────────────────────────────────────
  const handleSync = useCallback(async () => {
    if (!requireCompleteGraph()) return;
    if (!canEditGraph) {
      toast.error("You only have Viewer access to this graph.");
      return;
    }
    if (isAuditor) {
      toast.info("Auditor changes must be saved as scoped graph commands.");
      return;
    }
    setIsSyncing(true);
    try {
      const currentNodes = reactFlowInstance.getNodes();
      const currentEdges = reactFlowInstance.getEdges();
      const request: SaveTopologyState = {
        ...toTopologyState(currentNodes, currentEdges, topologyVersionRef.current),
        ...buildDependencySyncRequest(currentNodes, currentEdges),
        version: topologyVersionRef.current,
      };
      await apiClient.put("/api/v1/topology/state", request, { catalogRequest: true, catalogView: view });
      topologyVersionRef.current += 1;
      
      toast.success("Network state synchronized successfully");
      
      // Reset edge animations/colors to "saved" state by refetching
      await queryClient.invalidateQueries({ queryKey: ["catalog-graph", "dependency-map"] });
    } catch (error: unknown) {
      console.error("Sync failed:", error);
      toast.error(getErrorMessage(error, "Failed to synchronize network state"));
    } finally {
      setIsSyncing(false);
    }
  }, [canEditGraph, isAuditor, reactFlowInstance, queryClient, requireCompleteGraph, view]);

  // ── Fetch all servers to determine mapping status ────────────────────────
  const { data: allServers = [] } = useQuery<Schemas["ServerResponseDto"][]>({
    queryKey: ["catalog-graph", "all-servers", view, filters.ownerUserId ?? "all"],
    queryFn: async () => {
      const response = await apiClient.get<{ items: Schemas["ServerResponseDto"][] }>("/api/v1/servers", { params: { view, limit: 100, ownerUserId: filters.ownerUserId || undefined }, catalogRequest: true, catalogView: view });
      const data = response.data.items ?? [];
      return data as Schemas["ServerResponseDto"][];
    },
    enabled: view === "mine" || sharedEnabled,
  });

  const unmappedServers = allServers.filter(
    (srv: Schemas["ServerResponseDto"]) => !nodes.some((n) => n.id === srv.id && n.type === "serverNode")
  );

  const canDrawServer = unmappedServers.length > 0;

  // ── Draw to Create Logic ──────────────────────────────────────────
  const [drawingMode, setDrawingMode] = useState<'server' | 'groupBox' | 'boundaryFrame' | null>(null);
  const [drawBox, setDrawBox] = useState<{ 
    screenStartX: number; screenStartY: number; screenCurrentX: number; screenCurrentY: number;
    flowStartX: number; flowStartY: number; flowCurrentX: number; flowCurrentY: number;
  } | null>(null);

  const onPaneMouseDown = useCallback((event: React.MouseEvent) => {
    if (!drawingMode) return;
    if (drawingMode === 'server' && !canDrawServer) return;

    const flowPos = reactFlowInstance.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const screenX = event.clientX - rect.left;
    const screenY = event.clientY - rect.top;

    setDrawBox({
      screenStartX: screenX,
      screenStartY: screenY,
      screenCurrentX: screenX,
      screenCurrentY: screenY,
      flowStartX: flowPos.x,
      flowStartY: flowPos.y,
      flowCurrentX: flowPos.x,
      flowCurrentY: flowPos.y,
    });
  }, [drawingMode, canDrawServer, reactFlowInstance]);

  const onPaneMouseMove = useCallback((event: React.MouseEvent) => {
    if (!drawBox) return;

    const flowPos = reactFlowInstance.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const screenX = event.clientX - rect.left;
    const screenY = event.clientY - rect.top;

    setDrawBox((prev) => prev ? ({
      ...prev,
      screenCurrentX: screenX,
      screenCurrentY: screenY,
      flowCurrentX: flowPos.x,
      flowCurrentY: flowPos.y,
    }) : null);
  }, [drawBox, reactFlowInstance]);

  const onPaneMouseUp = useCallback(async () => {
    if (!drawBox || !drawingMode) return;

    const width = Math.abs(drawBox.flowCurrentX - drawBox.flowStartX);
    const height = Math.abs(drawBox.flowCurrentY - drawBox.flowStartY);
    const x = Math.min(drawBox.flowStartX, drawBox.flowCurrentX);
    const y = Math.min(drawBox.flowStartY, drawBox.flowCurrentY);

    if (width > 50 && height > 50) {
      if (drawingMode === 'server' && unmappedServers.length > 0) {
        const targetServer = unmappedServers[0];
        const newNode: Node = {
          id: targetServer.id!,
          type: "serverNode",
          position: { x, y },
          style: { width, height },
          data: {
            server: {
              serverId: targetServer.id,
              hostname: targetServer.hostname,
              ipAddress: targetServer.ipAddress,
              osType: targetServer.osType
            },
            width,
            height
          },
          zIndex: -1,
        };
        setNodes((nds) => nds.concat(newNode));
      } else if (drawingMode === 'groupBox') {
        const id = crypto.randomUUID();
        const newNode: Node = {
          id,
          type: 'groupNode',
          position: { x, y },
          data: { 
            label: "New Infrastructure Cluster",
            onExportAudit: exportGroupAuditMatrix
          },
          style: { width, height },
          zIndex: -1,
          selected: true,
        };
        setNodes((nds) => nds.concat(newNode));
      } else if (drawingMode === 'boundaryFrame') {
        const id = crypto.randomUUID();
        const newNode: Node = {
          id,
          type: "boundaryFrame",
          position: { x, y },
          style: { width, height },
          data: { name: "New Group" },
          zIndex: -1,
          draggable: true,
          dragHandle: '.custom-drag-handle',
          selected: true,
        };
        setNodes((nds) => [...nds, newNode]);
      }
    }

    setDrawBox(null);
    setDrawingMode(null);
  }, [drawBox, unmappedServers, setNodes, drawingMode, exportGroupAuditMatrix]);

  // ── Fetch and Map Graph Logic (Internal) ────────────────────────────────
  const fetchAndMapGraph = useCallback(async (
    env: string,
    dc: string,
    labelIds: string[] = [],
    signal?: AbortSignal,
  ) => {
    try {
      const response = await apiClient.get<DependencyMapResponse>(
        "/api/v1/topology/map",
        {
          params: {
            environment: env === "All" ? undefined : env,
            datacenterId: dc === "All" ? undefined : dc,
            labelIds: labelIds.length > 0 ? labelIds : undefined,
            ownerUserId: filters.ownerUserId || undefined,
          },
          signal,
          paramsSerializer: serializeCatalogParams,
          catalogRequest: true,
          catalogView: view,
        }
      );
      const data = response.data;
      const hasLabelFilter = labelIds.length > 0;
      // The map answers servers with their label key/value; resolve the chosen ids to those pairs
      // so the label layout groups the same labels the filter names. The chosen label may sit on a
      // later page of the label list, so read pages until every id is found or there are no more.
      const resolvedLabelPairs = new Set<string>();
      if (hasLabelFilter) {
        type LabelListPage = {
          items?: Array<{ id: string; key: string; value: string }>;
          nextCursor?: string | null;
          hasNextPage?: boolean;
        };
        const remainingIds = new Set(labelIds);
        let cursor: string | null = null;
        do {
          const labelsResponse: { data: LabelListPage } = await apiClient.get<LabelListPage>("/api/v1/labels", {
            params: { view, limit: 100, cursor: cursor ?? undefined, ownerUserId: filters.ownerUserId || undefined },
            signal,
            catalogRequest: true,
            catalogView: view,
          });
          const page: LabelListPage | undefined = labelsResponse.data;
          for (const label of page?.items ?? []) {
            if (remainingIds.has(label.id)) {
              resolvedLabelPairs.add(`${label.key}=${label.value}`);
              remainingIds.delete(label.id);
            }
          }
          cursor = remainingIds.size > 0 && page?.hasNextPage ? page.nextCursor ?? null : null;
        } while (cursor !== null && remainingIds.size > 0);
      }

      const mappedNodes: Node[] = [];
      const mappedEdges: Edge[] = [];
      let savedTopologyState: TopologyState | null = null;
      let stateLoadError: string | null = null;

      // Restore canonical state only when inventory labels are not filtering the graph.
      if (!hasLabelFilter) {
        try {
          const framesResponse = await apiClient.get<TopologyState>("/api/v1/topology/state", { signal, params: { ownerUserId: filters.ownerUserId || undefined }, catalogRequest: true, catalogView: view });
          const candidateState = framesResponse.data;
          if (!Array.isArray(candidateState.nodes) || !Array.isArray(candidateState.edges)) {
            throw new Error("Invalid topology state response.");
          }
          savedTopologyState = candidateState;
          candidateState.nodes.filter((frame) => frame.nodeType === "frame").forEach((frame) => {
            const safeX = (typeof frame.x === 'number' && !isNaN(frame.x)) ? frame.x : 0;
            const safeY = (typeof frame.y === 'number' && !isNaN(frame.y)) ? frame.y : 0;
            
            mappedNodes.push({
              id: frame.id,
              type: "boundaryFrame",
              position: { x: safeX, y: safeY },
              style: { width: frame.width || 400, height: frame.height || 300 },
              data: { name: frame.label || "Unknown Group" },
              zIndex: -2,
              draggable: true,
              dragHandle: '.custom-drag-handle',
            });
          });
        } catch (e) {
          console.error("Failed to fetch frames", e);
          stateLoadError = getErrorMessage(e, "The saved graph state could not be loaded.");
        }
      }

      const rawData = data as any;
      if (!hasLabelFilter && rawData.nodes && Array.isArray(rawData.nodes)) {
        rawData.nodes.forEach((n: any) => mappedNodes.push(n));
        rawData.edges?.forEach((e: any) => mappedEdges.push(e));
      } else if (hasLabelFilter) {
        // ── 3-Tier Nesting Algorithm (Khi có filter theo Label) ──
        const labelGroups = new Map<string, { labelName: string; frameId: string; servers: any[] }>();

        data.servers?.forEach((srv: any) => {
          const matchLabel = (srv.labels || []).find((l: any) =>
            resolvedLabelPairs.has(`${l.key}=${l.value}`)
          );
          if (matchLabel) {
            const groupKey = `${matchLabel.key}=${matchLabel.value}`;
            const frameId = stableGraphUuid(`label:${groupKey}`);
            if (!labelGroups.has(groupKey)) {
              labelGroups.set(groupKey, {
                labelName: `Label: ${groupKey}`,
                frameId,
                servers: [],
              });
            }
            labelGroups.get(groupKey)!.servers.push(srv);
          }
        });

        let currentFrameY = 100;
        const START_FRAME_X = 100;
        const SERVER_WIDTH = 300;
        const SERVER_COLUMN_STEP = 340;
        const SERVER_ROW_GAP = 20;
        const FRAME_LEFT = 50;
        const FRAME_TOP = 80;
        const FRAME_BOTTOM = 40;
        const FRAME_ROW_GAP = 100;

        labelGroups.forEach((group) => {
          const cols = Math.min(3, Math.max(1, group.servers.length));
          const rows = Math.ceil(group.servers.length / cols);
          const drawnApplications = group.servers.map((srv) =>
            ((srv.applications ?? []) as Array<Record<string, unknown>>).filter((app, appIdx: number) =>
              hasDeploymentId(app.portMappingId || app.id || `app-${appIdx}`)));
          const serverHeights = drawnApplications.map((applications) => serverBoxHeight(applications.length));
          const rowHeights = Array.from({ length: rows }, (_, row) =>
            Math.max(0, ...serverHeights.slice(row * cols, row * cols + cols)));
          const rowTops = rowHeights.map((_, row) =>
            FRAME_TOP
            + rowHeights.slice(0, row).reduce((total, value) => total + value, 0)
            + row * SERVER_ROW_GAP);
          const frameWidth = SERVER_WIDTH + 2 * FRAME_LEFT + (cols - 1) * SERVER_COLUMN_STEP;
          const frameHeight = FRAME_TOP
            + rowHeights.reduce((total, value) => total + value, 0)
            + (rows - 1) * SERVER_ROW_GAP
            + FRAME_BOTTOM;

          // Tier 1: Boundary Frame Node
          mappedNodes.push({
            id: group.frameId,
            type: "boundaryFrame",
            position: { x: START_FRAME_X, y: currentFrameY },
            style: { width: frameWidth, height: frameHeight },
            data: { name: group.labelName },
            zIndex: -2,
            draggable: true,
            dragHandle: ".custom-drag-handle",
          });

          // Tier 2: Server Node (tọa độ tương đối bên trong Frame)
          group.servers.forEach((srv: any, srvIdx: number) => {
            const col = srvIdx % cols;
            const row = Math.floor(srvIdx / cols);
            const serverNodeId = srv.serverId || srv.id || `srv-${srvIdx}`;
            const height = serverHeights[srvIdx];

            mappedNodes.push({
              id: serverNodeId,
              type: "serverNode",
              position: { x: FRAME_LEFT + col * SERVER_COLUMN_STEP, y: rowTops[row] },
              parentId: group.frameId,
              extent: "parent",
              style: { width: SERVER_WIDTH, height },
              data: {
                canEdit: srv.canEdit,
                server: {
                  serverId: serverNodeId,
                  hostname: srv.hostname,
                  ipAddress: srv.ipAddress,
                  osType: srv.osType,
                  labels: srv.labels,
                },
                width: SERVER_WIDTH,
                height,
              },
              zIndex: -1,
            });

            // Tier 3: App Node (tọa độ tương đối bên trong Server)
            drawnApplications[srvIdx].forEach((app: any, appIdx: number) => {
              const deploymentId = app.portMappingId || app.id || `app-${appIdx}`;
              mappedNodes.push({
                id: deploymentId,
                type: "appNode",
                position: { x: 40, y: 60 + appIdx * 60 },
                parentId: serverNodeId,
                extent: "parent",
                data: {
                  canEdit: app.canEdit,
                  app: {
                    id: deploymentId,
                    appId: app.appId || app.id,
                    serverId: app.serverId || serverNodeId,
                    appName: app.name || app.appName,
                    portNumber: app.port || app.portNumber,
                    protocol: app.protocol || "TCP",
                    risk: app.riskLevel || app.risk,
                    portMappingId: deploymentId,
                  },
                },
                zIndex: 0,
              });
            });
          });

          currentFrameY += frameHeight + FRAME_ROW_GAP;
        });

        // Map connections to ReactFlow edges
        data.connections?.forEach((conn: any, connIdx: number) => {
          mappedEdges.push({
            id: `e-${connIdx}`,
            source: conn.sourceAppId || "",
            target: conn.targetAppId || "",
            type: "floatingSmooth",
            animated: true,
            markerEnd: edgeMarker,
            style: edgeStyle,
            data: { protocol: "TCP", canEdit: conn.canEdit },
          });
        });
      } else {
        // Fallback 2-Tier bình thường khi không filter theo Label
        const MAX_COLUMNS = 3;
        const X_SPACING = 450;
        const ROW_GAP = 150;
        const START_X = 100;
        const START_Y = 100;
        const SERVER_WIDTH = 300;

        const layoutServers = (data.servers ?? []).map((srv) => {
          const applications = (srv.applications ?? []).filter((app) => hasDeploymentId(app.portMappingId));
          return { srv, applications, height: serverBoxHeight(applications.length) };
        });
        const rowCount = Math.ceil(layoutServers.length / MAX_COLUMNS);
        const rowTops: number[] = [];
        for (let row = 0; row < rowCount; row += 1) {
          const previousRowHeights = layoutServers
            .slice((row - 1) * MAX_COLUMNS, row * MAX_COLUMNS)
            .map((entry) => entry.height);
          rowTops.push(row === 0 ? START_Y : rowTops[row - 1] + Math.max(0, ...previousRowHeights) + ROW_GAP);
        }

        layoutServers.forEach(({ srv, applications, height }, srvIdx: number) => {
          const col = srvIdx % MAX_COLUMNS;
          const row = Math.floor(srvIdx / MAX_COLUMNS);
          const serverNodeId = srv.serverId;

          mappedNodes.push({
            id: serverNodeId,
            type: "serverNode",
            position: { 
              x: START_X + (col * X_SPACING), 
              y: rowTops[row] 
            },
            style: { width: SERVER_WIDTH, height },
            data: {
              canEdit: srv.canEdit,
              server: {
                serverId: srv.serverId,
                hostname: srv.hostname,
                ipAddress: srv.ipAddress,
                osType: srv.osType,
                labels: srv.labels,
              },
              width: SERVER_WIDTH,
              height
            },
            zIndex: -1,
          });

          applications.forEach((app: any, appIdx: number) => {
            mappedNodes.push({
              id: app.portMappingId,
              type: "appNode",
              position: { x: 40, y: 60 + appIdx * 60 },
              parentId: serverNodeId,
              extent: "parent",
              data: {
                canEdit: app.canEdit,
                app: {
                  id: app.portMappingId,
                  appId: app.appId,
                  serverId: app.serverId,
                  appName: app.name,
                  portNumber: app.port,
                  protocol: app.protocol,
                  risk: app.riskLevel,
                  portMappingId: app.portMappingId
                }
              },
              zIndex: 0,
            });
          });
        });

        // Map connections to ReactFlow edges
        data.connections?.forEach((conn: any, connIdx: number) => {
          mappedEdges.push({
            id: `e-${connIdx}`,
            source: conn.sourceAppId || "",
            target: conn.targetAppId || "",
            type: "floatingSmooth",
            animated: true,
            markerEnd: edgeMarker,
            style: edgeStyle,
            data: { protocol: "TCP" },
          });
        });
      }

      // Third-party services the projection returned. Nodes are built here rather than in
      // mapDependencyGraph because this function is the one that assembles `mappedNodes`.
      (data.externalServices ?? []).forEach((service) => {
        mappedNodes.push({
          id: `external-${service.id}`,
          type: "externalServiceNode",
          position: externalServiceColumnPlace(mappedNodes, freeExternalColumnRow(mappedNodes)),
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

      const exactEdges = mapDependencyGraph(data).edges.map((edge) => ({
        ...edge,
        markerEnd: edgeMarker,
        style: edgeStyle,
      }));
      const liveGraph = { nodes: mappedNodes, edges: exactEdges };
      const restored = savedTopologyState ? restoreTopologyState(savedTopologyState, liveGraph) : liveGraph;
      const editableNodeIds = new Set(restored.nodes
        .filter((node) => node.data?.canEdit === true)
        .map((node) => node.id));
      return {
        ...restored,
        edges: restored.edges.map((edge) => ({
          ...edge,
          data: {
            ...edge.data,
            canEdit: view === "mine" || (editableNodeIds.has(edge.source) && editableNodeIds.has(edge.target)),
          },
        })),
        version: savedTopologyState?.version ?? 0,
        loadError: stateLoadError,
      };
    } catch (err) {
      console.error("Failed to fetch dependency map", err);
      throw err;
    }
  }, [filters.ownerUserId, view]);

  // ── Fetch graph data with useQuery ────────────────────────────────────────
  const graphQueryKey = useMemo(
    () => ["catalog-graph", "dependency-map", graphScopeKey, selectedEnv, selectedDatacenter, selectedLabels],
    [graphScopeKey, selectedEnv, selectedDatacenter, selectedLabels],
  );
  const graphQueryKeyId = JSON.stringify(graphQueryKey);

  const graphQuery = useQuery({
    queryKey: graphQueryKey,
    queryFn: async ({ queryKey, signal }) => {
      const [, , , env, dc, labels] = queryKey as [string, string, string, string, string, string[]];
      const result = await fetchAndMapGraph(env, dc, labels, signal);
      return { ...result, requestKey: JSON.stringify(queryKey) };
    },
    enabled: view === "mine" || sharedEnabled,
    // A visit to the page reads the graph again: a cached answer may be drawn while the read is
    // in flight, but only the answer to this visit's read is the base of a save.
    staleTime: 0,
    refetchOnMount: "always",
    // A lost and restored network must not reload the graph over the canvas.
    refetchOnReconnect: false,
    // Every answer is its own object, so a refetch that repeats the same graph is still applied.
    structuralSharing: false,
  });
  const { isLoading: isGraphLoading, data: loadedGraph } = graphQuery;

  const applyLoadedGraph = useCallback((result: LoadedGraph) => {
    const loaded = { nodes: result.nodes, edges: result.edges };
    const canvas = { nodes: nodesRef.current, edges: edgesRef.current };
    // A reload of the same scope that carries the version the canvas is already based on is not a
    // conflict: nobody else changed the graph, so the canvas keeps its layout and its deletions.
    // A load for another scope or filter (a new layout) is not that reload and wins as before.
    const sameGraph = lastAppliedKeyRef.current === result.requestKey;
    const sameVersion = sameGraph && result.version === topologyVersionRef.current;
    const merged = mergeUnsavedAdditions({ loaded, baseline: baselineGraphRef.current, canvas, sameVersion });
    baselineGraphRef.current = { nodes: result.nodes, edges: result.edges };
    nodesRef.current = merged.nodes;
    edgesRef.current = merged.edges;
    setNodes(merged.nodes);
    setEdges(merged.edges);
    topologyVersionRef.current = result.version;
    lastAppliedKeyRef.current = result.requestKey;
    // Pending scoped changes survive such a reload too, otherwise a kept move or deletion would
    // never reach the next save.
    if (!sameVersion) pendingChangesRef.current = emptyPendingChanges();
    if (merged.dropped.length > 0) {
      toast.error(merged.dropped.join(" "));
    }
  }, [setEdges, setNodes]);

  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  useEffect(() => {
    edgesRef.current = edges;
  }, [edges]);

  useEffect(() => {
    dragActiveRef.current = dragActive;
  }, [dragActive]);

  // A reload of the same scope (409, Auto-Map, refetch) is applied when a new answer arrives; a
  // different scope starts over, so its first answer is applied even if it came from the cache.
  useEffect(() => {
    lastAppliedLoadRef.current = null;
    pendingLoadRef.current = null;
  }, [graphQueryKeyId]);

  useEffect(() => {
    if (!loadedGraph || loadedGraph.requestKey !== graphQueryKeyId) return;
    const applied = lastAppliedLoadRef.current;
    if (applied && applied.keyId === graphQueryKeyId && applied.graph === loadedGraph) return;
    lastAppliedLoadRef.current = { keyId: graphQueryKeyId, graph: loadedGraph };
    if (dragActiveRef.current) {
      // The user is dragging a box or a connection: the newest answer waits for the drag to end
      // instead of replacing the canvas under the pointer.
      pendingLoadRef.current = loadedGraph;
      return;
    }
    pendingLoadRef.current = null;
    applyLoadedGraph(loadedGraph);
  }, [applyLoadedGraph, graphQueryKeyId, loadedGraph]);

  // A loaded graph that waited for a drag arrives here, after the refs above hold the canvas as
  // the drag left it: its moved boxes, its new connection and its deletions.
  useEffect(() => {
    if (dragActive) return;
    const pending = pendingLoadRef.current;
    if (!pending) return;
    pendingLoadRef.current = null;
    applyLoadedGraph(pending);
  }, [applyLoadedGraph, dragActive]);

  const graphErrorMessage = graphQuery.error
    ? getErrorMessage(graphQuery.error, "The dependency graph could not be loaded.")
    : null;
  const graphLoadError = graphErrorMessage ?? loadedGraph?.loadError ?? null;
  const graphLoaded = loadedGraph !== undefined
    && loadedGraph.requestKey === graphQueryKeyId
    && graphQuery.isFetchedAfterMount
    && !graphQuery.isFetching;
  const canSaveGraph = graphLoaded && graphLoadError === null;

  const retryGraphLoad = useCallback(async () => {
    await graphQuery.refetch();
  }, [graphQuery]);

  // Explicitly derived loading flag that clears once data is present or queries finish
  const isLoading = (isGraphLoading || isAppsLoading) && nodes.length === 0;



  // ── Connect two nodes ──────────────────────────────────────────────────────
  const onConnect = useCallback(
    (params: Connection) => {
      if (view === "shared" && [params.source, params.target].some((id) =>
        !nodes.some((node) => node.id === id && node.data?.canEdit === true))) {
        toast.error("Both applications must be inside your Editor grant.");
        return;
      }
      const validationError = validateConnection(params, nodes, edges);
      if (validationError) {
        toast.error(validationError);
        return;
      }
      const newEdge: Edge = {
        ...params,
        id: crypto.randomUUID(),
        markerEnd: edgeMarker,
        style: edgeStyle,
        label: "TCP",
        data: { protocol: "TCP", canEdit: true },
      };
      if (isAuditor) (pendingChangesRef.current.createdEdgeIds as Set<string>).add(newEdge.id);
      setEdges((eds) => addEdge(newEdge, eds));
    },
    [edges, isAuditor, nodes, setEdges, view],
  );

  // ── Reconnect an edge ──────────────────────────────────────────────────────
  const onReconnect = useCallback(
    (oldEdge: Edge, newConnection: Connection) => {
      if (view === "shared" && (oldEdge.data?.canEdit !== true || [newConnection.source, newConnection.target].some((id) =>
        !nodes.some((node) => node.id === id && node.data?.canEdit === true)))) {
        toast.error("This connection is outside your Editor grant.");
        return;
      }
      const validationError = validateConnection(
        newConnection,
        nodes,
        edges.filter((edge) => edge.id !== oldEdge.id),
      );
      if (validationError) {
        toast.error(validationError);
        return;
      }
      setEdges((currentEdges) => currentEdges.map((edge) => {
        if (edge.id !== oldEdge.id) return edge;
        const { dependencyId, referenceId, destinationPortMappingId, destinationServerId, ...restData } = edge.data || {};
        return {
          ...edge,
          ...newConnection,
          data: Object.keys(restData).length > 0 ? restData : undefined,
        };
      }));
      if (isAuditor) (pendingChangesRef.current.changedEdgeIds as Set<string>).add(oldEdge.id);
    },
    [edges, isAuditor, nodes, setEdges, view]
  );

  // ── Connection drag (start/end) ────────────────────────────────────────────
  // React Flow reports the start and the end of a connection drag (including a cancelled one:
  // Escape or a release on empty canvas), so a graph load that arrives meanwhile can wait.
  const onConnectStart = useCallback(() => {
    setIsConnecting(true);
  }, []);

  const onConnectEnd = useCallback(() => {
    setIsConnecting(false);
  }, []);

  // ── Drag-over canvas ───────────────────────────────────────────────────────
  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }, []);

  // ── Drop app from palette ──────────────────────────────────────────────────
  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();

      // An external service is a leaf: it can never be a dependency source, so it
      // gets its own node type and drops without the parent/server lookup below.
      const externalServiceId = event.dataTransfer.getData("external-service/reactflow");
      if (externalServiceId) {
        const service = availableExternalServices.find((item) => item.id === externalServiceId);
        if (!service || nodes.some((node) => node.id === `external-${service.id}`)) return;
        const dropPosition = reactFlowInstance.screenToFlowPosition({ x: event.clientX, y: event.clientY });
        setNodes((current) => current.concat({
          id: `external-${service.id}`,
          type: "externalServiceNode",
          // A drop never lands on another external service or on an item standing outside a box:
          // such a drop takes the first free row of the external column instead.
          position: droppedExternalPlace(current, { x: dropPosition.x - 110, y: dropPosition.y - 30 }),
          data: { service },
        } as Node));
        return;
      }

      const appId = event.dataTransfer.getData("application/reactflow");
      if (!appId) return;

      const app = availableApps.find((a) => a.id === appId);
      if (!app || !hasDeploymentId(app.portMappingId)) return;

      const existing = nodes.find((node) => node.id === app.portMappingId);
      if (existing) {
        toast.error(`"${app.appName}" is already on the canvas.`);
        reactFlowInstance.fitView({ nodes: [{ id: existing.id }], duration: 500, padding: "50%" });
        return;
      }

      const dropPoint = reactFlowInstance.screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });

      // The innermost server box, group box or boundary frame under the drop point takes the app
      // as its child, so the app moves with that box and keeps a position relative to it. Nested
      // boxes resolve by depth: a box inside a frame wins over the frame.
      const nodeById = new Map(nodes.map((node) => [node.id, node]));
      const containers = nodes.filter((node) =>
        node.type === "serverNode" || node.type === "groupNode" || node.type === "boundaryFrame");
      let container: Node | undefined;
      let containerDepth = -1;
      for (const candidate of containers) {
        const topLeft = absoluteNodePosition(candidate, nodeById);
        if (!boxContainsPoint(topLeft, nodeSize(candidate), dropPoint)) continue;
        const depth = nodeDepth(candidate, nodeById);
        if (depth >= containerDepth) {
          container = candidate;
          containerDepth = depth;
        }
      }

      if (container?.type === "serverNode") {
        const server = container.data?.server as { serverId?: string } | undefined;
        const containerServerId = server?.serverId ?? container.id;
        // An application lives on its own server; the API refuses the nested placement.
        if (app.serverId && containerServerId && app.serverId !== containerServerId) {
          toast.error(`"${app.appName}" belongs to another server and cannot be placed in this server box.`);
          return;
        }
      }

      let parentId: string | undefined;
      let adjustedPosition = {
        x: dropPoint.x - APP_DROP_OFFSET_X,
        y: dropPoint.y - APP_DROP_OFFSET_Y,
      };
      if (container) {
        const topLeft = absoluteNodePosition(container, nodeById);
        const size = nodeSize(container);
        const relativeX = dropPoint.x - topLeft.x - APP_DROP_OFFSET_X;
        const relativeY = dropPoint.y - topLeft.y - APP_DROP_OFFSET_Y;
        adjustedPosition = {
          x: Math.min(Math.max(relativeX, 0), Math.max(0, size.width - APP_NODE_WIDTH)),
          y: Math.min(Math.max(relativeY, 0), Math.max(0, size.height - APP_NODE_HEIGHT)),
        };
        parentId = container.id;
      }

      const newNode: Node = {
        id: app.portMappingId,
        type: "appNode",
        position: adjustedPosition,
        parentId,
        extent: parentId ? "parent" : undefined,
        data: { app },
      };
      setNodes((nds) => nds.concat(newNode));

      // Force a refetch of application status to remove it from the palette list
      setTimeout(() => {
        refetchApps();
      }, 200);
    },
    [reactFlowInstance, nodes, setNodes, availableApps, availableExternalServices, refetchApps],
  );

  // ── Build dependency map for a node ────────────────────────────────────────
  const getDependencies = useCallback(
    (nodeId: string, currentNodes: any[], currentEdges: any[]) => {
      const calling = currentEdges
        .filter((e: any) => e.target === nodeId)
        .map((e: any) => currentNodes.find((n: any) => n.id === e.source)?.data?.app?.appName ?? "Unknown");

      const called = currentEdges
        .filter((e: any) => e.source === nodeId)
        .map((e: any) => currentNodes.find((n: any) => n.id === e.target)?.data?.app?.appName ?? "Unknown");

      return { calling, called };
    },
    [],
  );

  // ── Selection change → update right panel ─────────────────────────────────
  const onSelectionChange = useCallback(
    ({ nodes: selNodes, edges: selEdges }: { nodes: Node[]; edges: Edge[] }) => {
      if (selEdges.length > 0 && selNodes.length === 0) {
        const edge = selEdges[0];
        const sourceNode = nodes.find((n) => n.id === edge.source);
        const targetNode = nodes.find((n) => n.id === edge.target);
        if (sourceNode?.type === "restricted" || targetNode?.type === "restricted") {
          setSelectedItem({ type: null, id: null }); setRightPanelData(null); return;
        }
        setSelectedItem({ type: "edge", id: edge.id });
        setRightPanelData({
          edgeData: edge.data,
          sourceApp: sourceNode?.data?.app,
          targetApp: targetNode?.data?.app,
          protocol: edge.data?.protocol,
        });
        return;
      }

      if (selNodes.length > 0) {
        const node = selNodes[0];
        if (node.type === "restricted" || node.data?.isRestricted === true) {
          setSelectedItem({ type: null, id: null }); setRightPanelData(null); return;
        }
        if (node.type === "appNode") {
          const serverNode = node.parentId
            ? nodes.find((n) => n.id === node.parentId)
            : null;
          setSelectedItem({ type: "node", id: node.id });
          setRightPanelData({
            app: (node.data as any).app,
            server: serverNode?.data?.server,
            deps: getDependencies(node.id, nodes, edges),
          });
        } else {
          setSelectedItem({ type: "server", id: node.id });
          setRightPanelData({ server: (node.data as any).server });
        }
        return;
      }

      setSelectedItem({ type: null, id: null });
      setRightPanelData(null);
    },
    [nodes, edges, getDependencies],
  );

  // ── Auto-Map from DB ──────────────────────────────────────────────────────
  const handleAutoMap = useCallback(async (overrideEnv?: string) => {
    isExplicitFetchRef.current = true;
    
    // Step 1: UI Sync & Normalization
    let targetEnv = selectedEnv;
    if (overrideEnv) {
      // "production" -> "Production"
      const normalizedEnv = overrideEnv.charAt(0).toUpperCase() + overrideEnv.slice(1).toLowerCase();
      setSelectedEnv(normalizedEnv);
      targetEnv = normalizedEnv;
    }

    // Step 2: API Fetch with Race Condition Prevention
    // We explicitly invalidate the query with the specific key we want to fetch
    // This ensures React Query starts the fetch for the correct environment immediately
    await queryClient.invalidateQueries({ 
      queryKey: ["catalog-graph", "dependency-map", graphScopeKey, targetEnv, selectedDatacenter, selectedLabels]
    });

    setTimeout(() => {
      reactFlowInstance.fitView({ padding: 0.2, duration: 800 });
      isExplicitFetchRef.current = false;
    }, 500);
  }, [queryClient, reactFlowInstance, selectedEnv, selectedDatacenter, selectedLabels, graphScopeKey]);
  // ── Rearrange the canvas ──────────────────────────────────────────────────
  // Lays every box out again on the canvas only: nothing is asked, nothing is stored until Save.
  // In the shared view the moved nodes are recorded so the scoped save sends them.
  const handleRearrange = useCallback(() => {
    const current = nodesRef.current;
    const arranged = rearrangeGraph(current);
    if (isAuditor) {
      arranged.forEach((node, index) => {
        const before = current[index];
        if (before && (before.position.x !== node.position.x || before.position.y !== node.position.y)) {
          (pendingChangesRef.current.changedNodeIds as Set<string>).add(node.id);
        }
      });
    }
    nodesRef.current = arranged;
    setNodes(arranged);
    reactFlowInstance.fitView({ padding: 0.2, duration: 300 });
  }, [isAuditor, reactFlowInstance, setNodes]);

  const handleSaveNetworkState = useCallback(async () => {
    if (!requireCompleteGraph()) return;
    if (!canEditGraph) {
      toast.error("You only have Viewer access to this graph.");
      return;
    }
    if (!canSaveGraph) {
      toast.error(graphLoadError ?? "The graph is still loading. Save again once the graph of this scope has loaded.");
      return;
    }
    setIsSyncing(true);
    try {
      if (isAuditor) {
        const batch = buildTopologyCommandBatch(
          topologyVersionRef.current,
          pendingChangesRef.current,
          nodes,
          edges,
        );
        if (batch.operations.length === 0) {
          toast.info("No scoped graph changes to save.");
          return;
        }
        const response = await apiClient.post<{ version: number }>("/api/v1/topology/commands", batch, { catalogRequest: true, catalogView: view });
        topologyVersionRef.current = response.data.version;
        pendingChangesRef.current = emptyPendingChanges();
        await queryClient.invalidateQueries({
          queryKey: ["catalog-graph", "dependency-map", graphScopeKey, selectedEnv, selectedDatacenter, selectedLabels],
        });
      } else {
        const sentVersion = topologyVersionRef.current;
        const request: SaveTopologyState = {
          ...toTopologyState(nodes, edges, sentVersion),
          ...buildDependencySyncRequest(nodes, edges),
          version: sentVersion,
        };
        await apiClient.put("/api/v1/topology/state", request, { catalogRequest: true, catalogView: view });
        topologyVersionRef.current = sentVersion + 1;
        // The graph that was just accepted is the base the next save and reload compare against.
        // Only what the save really stored belongs there: an external service with no connection
        // is not in the topology state, so it must still count as an unsaved addition after a
        // reload instead of disappearing with the reload.
        baselineGraphRef.current = { nodes: storedBaselineNodes(nodes, edges), edges };
        pendingChangesRef.current = emptyPendingChanges();
      }
      toast.success("Network state saved successfully!");
    } catch (error: any) {
      console.error("Failed to save network state", error);
      if (error?.response?.status === 409) {
        pendingChangesRef.current = emptyPendingChanges();
        // Read the latest graph, then put the user's additions back on it through the merge.
        await graphQuery.refetch();
        toast.error(CONFLICT_MESSAGE, { duration: Infinity });
      } else {
        const apiTitle: unknown = error?.response?.data?.title;
        toast.error(typeof apiTitle === "string" && apiTitle.length > 0
          ? apiTitle
          : "Failed to save network state.");
      }
    } finally {
      setIsSyncing(false);
    }
  }, [canEditGraph, canSaveGraph, edges, graphLoadError, graphQuery, isAuditor, nodes, queryClient, requireCompleteGraph, selectedDatacenter, selectedEnv, selectedLabels, graphScopeKey, view]);

  return {
    nodes,
    setNodes,
    edges,
    setEdges,
    onNodesChange,
    onEdgesChange,
    onConnect,
    onDrop,
    onDragOver,
    onSelectionChange,
    isLoading,
    availableApps,
    availableExternalServices,
    isAppsLoading,
    selectedItem,
    setSelectedItem,
    rightPanelData,
    setRightPanelData,
    selectedEnv,
    setSelectedEnv,
    selectedDatacenter,
    setSelectedDatacenter,
    selectedLabels,
    setSelectedLabels,
    handleAutoMap,
    drawingMode,
    setDrawingMode,
    canDrawServer,
    drawBox,
    onPaneMouseDown,
    onPaneMouseMove,
    onPaneMouseUp,
    handleSaveNetworkState,
    onConnectStart,
    onConnectEnd,
    handleRearrange,
    onReconnect,
    handleSync,
    isSyncing,
    exportGroupAuditMatrix,
    addGroupBox,
    addBoundaryFrame,
    onNodeDragStop,
    canEditGraph,
    canCreateGraphStructure,
    canSaveGraph,
    graphLoadError,
    retryGraphLoad,
  };
}

