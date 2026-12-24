import { useState, useEffect, useCallback, useRef } from "react";
import {
  useNodesState,
  useEdgesState,
  useReactFlow,
  type Node,
  type Edge,
  type NodeChangeset,
} from "@xyflow/react";
import { useQuery } from "@tanstack/react-query";
import apiClient from "@/shared/api/client";
import { serializeCatalogParams } from "@/features/catalog/api/catalogApi";
import { SelectedItem } from "@/features/dependency-graph/types";
import type { DependencyMapResponse } from "@/features/dependency-graph/graphContract";
import type { TopologyEmptyReason } from "@/features/dependency-graph/topology-types";
import { serverNodeBox } from "@/features/dependency-graph/utils/topologyNodeSize";
import { useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";

const FIT_VIEW_PADDING = "8%";

export function useTopologyLogic() {
  const { view, sharedEnabled, filters } = useCatalogAccess();
  const [nodes, setNodes, applyNodeChanges] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selectedItem, setSelectedItem] = useState<SelectedItem>({ type: null, id: null });
  const [rightPanelData, setRightPanelData] = useState<any>(null);

  const [selectedEnv, setSelectedEnv] = useState("All");
  const [selectedDatacenter, setSelectedDatacenter] = useState("All");
  const [appSearchQuery, setAppSearchQuery] = useState("");
  const [selectedLabels, setSelectedLabels] = useState<string[]>([]);
  // Why the map of this visit has no server to draw, set when that visit's answer reaches the canvas.
  const [emptyState, setEmptyState] = useState<TopologyEmptyReason | null>(null);

  const reactFlowInstance = useReactFlow();
  const activeScopeRef = useRef(`${view}:${filters.ownerUserId ?? "all"}`);
  activeScopeRef.current = `${view}:${filters.ownerUserId ?? "all"}`;

  // Fold choices the user made during this visit, by server id. A server nobody touched keeps
  // the default its data asks for, so one that gains applications opens by itself.
  const foldChoicesRef = useRef<Map<string, boolean>>(new Map());
  // The filter key whose map is already in view, and the key still waiting for its nodes.
  const fittedKeyRef = useRef<string | null>(null);
  const pendingFitKeyRef = useRef<string | null>(null);

  useEffect(() => {
    setNodes([]);
    setEdges([]);
    setSelectedItem({ type: null, id: null });
    setRightPanelData(null);
    setAppSearchQuery("");
    setEmptyState(null);
    foldChoicesRef.current.clear();
    fittedKeyRef.current = null;
    pendingFitKeyRef.current = null;
  }, [view, filters.ownerUserId, setEdges, setNodes]);

  // A click on a server card reaches us as a replace change carrying the whole node. Remember
  // that one server's fold choice before the change is applied.
  const onNodesChange = useCallback(
    (changes: NodeChangeset<Node>) => {
      for (const change of changes) {
        if (change.type !== "replace") continue;
        const item = change.item;
        if (item.type !== "topologyServerNode") continue;
        const next = (item.data as { isExpanded?: unknown } | undefined)?.isExpanded;
        if (typeof next !== "boolean") continue;
        const current = nodes.find((node) => node.id === item.id);
        const expandedNow = (current?.data as { isExpanded?: unknown } | undefined)?.isExpanded;
        if (typeof expandedNow === "boolean" && expandedNow !== next) {
          foldChoicesRef.current.set(item.id, next);
        }
      }
      applyNodeChanges(changes);
    },
    [applyNodeChanges, nodes],
  );

  // ── Highlighting Logic based on Search ───────────────────────────────
  useEffect(() => {
    if (nodes.length === 0) return;

    setNodes((currentNodes) => {
      const query = appSearchQuery.toLowerCase().trim();
      
      if (!query) {
        // Reset styles if no query
        return currentNodes.map((node) => ({
          ...node,
          style: { ...node.style, opacity: 1, filter: "none" },
        }));
      }

      // 1. Define Matching Helpers
      const isServerDirectMatch = (node: Node) => {
        const srvData = (node.data as any).server || node.data || {};
        const hostname = (srvData.hostname || "").toLowerCase();
        const ip = (srvData.ipAddress || srvData.ip || "").toLowerCase();
        const label = (node.data as any).label?.toLowerCase() || "";
        return hostname.includes(query) || ip.includes(query) || label.includes(query);
      };

      const isAppMatch = (node: Node | any, isEmbedded = false) => {
        const appData = isEmbedded ? node : ((node.data as any).app || node.data || {});
        const name = (appData.appName || appData.name || appData.label || "").toLowerCase();
        const port = (appData.portNumber || appData.port || "").toString();
        return name.includes(query) || port.includes(query);
      };

      // 2. Identify Matched Servers (Rule B)
      const matchedServerIds = new Set<string>();
      currentNodes.forEach(node => {
        if (node.type === 'topologyServerNode' || node.type === 'serverNode') {
          // Rule B.1: Direct Match
          if (isServerDirectMatch(node)) {
            matchedServerIds.add(node.id);
            return;
          }

          // Rule B.2: Child Match (Embedded Apps)
          const apps = (node.data as any).apps || [];
          if (apps.some((app: any) => isAppMatch(app, true))) {
            matchedServerIds.add(node.id);
            return;
          }

          // Rule B.2: Child Match (Separate App Nodes)
          const hasChildMatch = currentNodes.some(child => 
            child.parentId === node.id && isAppMatch(child)
          );
          if (hasChildMatch) {
            matchedServerIds.add(node.id);
          }
        }
      });

      // 3. Apply Styling (Rule C)
      return currentNodes.map((node) => {
        // If it's a Server
        if (node.type === 'topologyServerNode' || node.type === 'serverNode') {
          const hasMatch = matchedServerIds.has(node.id);
          return {
            ...node,
            style: {
              ...node.style,
              opacity: hasMatch ? 1 : 0.3,
              filter: hasMatch 
                ? "brightness(1.1) drop-shadow(0 0 8px rgba(59, 130, 246, 0.3))" 
                : "grayscale(0.6)",
            },
          };
        }

        // If it's an Application
        if (node.type === 'appNode' || node.type === 'topologyAppNode') {
          const isDirectMatch = isAppMatch(node);
          const parentNode = node.parentId ? currentNodes.find(n => n.id === node.parentId) : null;
          const parentMatchedDirectly = parentNode && isServerDirectMatch(parentNode);

          let opacity = 1;
          if (!isDirectMatch) {
            opacity = parentMatchedDirectly ? 0.5 : 0.3;
          }

          return {
            ...node,
            style: {
              ...node.style,
              opacity,
            },
          };
        }

        return node;
      });
    });
  }, [appSearchQuery, setNodes]);

  // ── Listen for app double-click events from TopologyServerNode ────────
  useEffect(() => {
    const handleAppDblClick = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      setSelectedItem({ type: "node", id: detail.app.id });
      setRightPanelData({
        app: detail.app,
        server: detail.server,
      });
    };

    window.addEventListener("topology-app-dblclick", handleAppDblClick);
    return () => window.removeEventListener("topology-app-dblclick", handleAppDblClick);
  }, []);

  // ── Auto-Layout Logic ──────────────────────────────────────────────────
  // Servers flow through a fixed grid. External services are placed in a column to the right
  // of that grid so they never overlap it, however many rows the servers take.
  const performLayout = useCallback((currentNodes: Node[]) => {
    const servers = currentNodes.filter(n => n.type === "topologyServerNode");
    const externals = currentNodes.filter(n => n.type === "topologyExternalServiceNode");

    const GRID_GAP = 60;
    // Three columns while the map is short; a larger inventory gets a wider grid so the whole
    // picture keeps roughly the shape of the canvas instead of one tall column.
    const COLUMNS = Math.max(3, Math.ceil(Math.sqrt(servers.length * 1.6)));
    let currentRowHeight = 0;
    let currentX = 0;
    let currentY = 0;
    let gridRightEdge = 0;

    const layoutedServers = servers.map((srv, index) => {
      const data = srv.data as any;
      const appCount = Array.isArray(data.apps)
        ? data.apps.length
        : typeof data.appCount === "number"
          ? data.appCount
          : 0;
      const box = serverNodeBox(appCount, Boolean(data.isExpanded));
      const width = box.width;
      const height = box.height;

      if (index > 0 && index % COLUMNS === 0) {
        currentX = 0;
        currentY += currentRowHeight + GRID_GAP;
        currentRowHeight = 0;
      }

      const position = { x: currentX, y: currentY };

      currentX += width + GRID_GAP;
      currentRowHeight = Math.max(currentRowHeight, height);
      gridRightEdge = Math.max(gridRightEdge, position.x + width);

      return {
        ...srv,
        position,
        data: { ...data, width, height }
      };
    });

    const EXTERNAL_COLUMN_GAP = 80;
    const EXTERNAL_ROW_GAP = 20;
    const EXTERNAL_WIDTH = 280;
    const EXTERNAL_HEIGHT = 80;

    const externalStartX = gridRightEdge > 0 ? gridRightEdge + EXTERNAL_COLUMN_GAP : 0;

    const layoutedExternals = externals.map((svc, index) => ({
      ...svc,
      position: {
        x: externalStartX,
        y: index * (EXTERNAL_HEIGHT + EXTERNAL_ROW_GAP),
      },
    }));

    return [...layoutedServers, ...layoutedExternals];
  }, []);

  // Re-layout when nodes change (expansion toggle)
  useEffect(() => {
    if (nodes.length === 0) return;

    const layouted = performLayout(nodes);
    const needsUpdate = layouted.some((node, i) =>
      node.position.x !== nodes[i]?.position.x ||
      node.position.y !== nodes[i]?.position.y ||
      node.hidden !== nodes[i]?.hidden
    );

    if (needsUpdate) {
      setNodes(layouted);
    }
  }, [nodes, performLayout, setNodes]);

  // ── Fetch graph data ──────────────────────────────────────────────────────
  const { isLoading: isGraphLoading, isFetching, refetch } = useQuery({
    queryKey: ["catalog-graph", "topology-inventory-map", view, filters.ownerUserId ?? "all", selectedEnv, selectedDatacenter, selectedLabels],
    staleTime: 0, // Ensure data is considered stale immediately for fresh fetches
    enabled: view === "mine" || sharedEnabled,
    queryFn: async ({ queryKey, signal }) => {
      const [, , requestView, ownerUserId, environment, datacenterId, labels] = queryKey as [string, string, string, string, string, string, string[]];
      try {
        // A cached answer may still be shown while this load runs; claim nothing until it lands.
        setEmptyState(null);
        const response = await apiClient.get<DependencyMapResponse>(
          "/api/v1/topology/map",
          {
            params: {
              environment: environment === "All" ? undefined : environment,
              datacenterId: datacenterId === "All" ? undefined : datacenterId,
              ownerUserId: ownerUserId === "all" ? undefined : ownerUserId,
              labelIds: labels.length > 0 ? labels : undefined,
            },
            signal,
            paramsSerializer: serializeCatalogParams,
            catalogRequest: true,
            catalogView: requestView as "mine" | "shared",
          }
        );
        const data = response.data;

        const mappedNodes: Node[] = [];
        const mappedEdges: Edge[] = []; // No edges for Topology view

        data.servers?.forEach((srv) => {
          const serverNodeId = srv.serverId;

          // Map apps data to embed directly in server node
          const apps = (srv.applications || []).map((app) => ({
            id: app.portMappingId,
            appId: app.appId,
            serverId: app.serverId,
            portMappingId: app.portMappingId,
            appName: app.name,
            portNumber: app.port,
            protocol: app.protocol,
            risk: app.riskLevel,
            icon: app.icon,
          }));

          const appCount = apps.length;
          // A server with applications opens on arrival; one without stays a compact card. A
          // choice the user made on this server wins over that default on every later load.
          const isExpanded = foldChoicesRef.current.get(serverNodeId) ?? appCount > 0;
          const box = serverNodeBox(appCount, isExpanded);

          mappedNodes.push({
            id: serverNodeId,
            type: "topologyServerNode",
            position: { x: 0, y: 0 },
            data: {
              server: {
                serverId: srv.serverId,
                hostname: srv.hostname,
                ipAddress: srv.ipAddress,
                osType: srv.osType,
                environment: srv.environment || "PROD"
              },
              apps,        // Embed apps data directly
              appCount,
              isExpanded,
              width: box.width,
              height: box.height
            },
          });
        });

        // External services the owner depends on. Rendered as their own node type so a
        // third-party system never looks like infrastructure this team operates. No edges:
        // this page is an inventory, and connections are drawn on the Dependency page.
        data.externalServices?.forEach((svc) => {
          mappedNodes.push({
            id: `topology-external-${svc.id}`,
            type: "topologyExternalServiceNode",
            position: { x: 0, y: 0 },
            data: {
              service: {
                id: svc.id,
                name: svc.name,
                kind: svc.kind,
                provider: svc.provider,
                endpoint: svc.endpoint,
                protocol: svc.protocol,
                port: svc.port,
                environment: svc.environment,
                dependentApplicationCount: svc.dependentApplicationCount,
              },
            },
          });
        });

        const layoutedNodes = performLayout(mappedNodes);
        if (signal.aborted || activeScopeRef.current !== `${requestView}:${ownerUserId}`) {
          return { nodes: layoutedNodes, edges: mappedEdges };
        }
        const holdsNoServer = !mappedNodes.some((node) => node.type === "topologyServerNode");
        const filtersNarrowTheMap =
          environment !== "All" || datacenterId !== "All" || labels.length > 0;
        setEmptyState(
          holdsNoServer ? (filtersNarrowTheMap ? "no-matches" : "no-servers") : null,
        );
        pendingFitKeyRef.current = `${requestView}|${ownerUserId}|${environment}|${datacenterId}|${labels.join(",")}`;
        setNodes(layoutedNodes);
        setEdges(mappedEdges);
        return { nodes: layoutedNodes, edges: mappedEdges };
      } catch (err) {
        // A failed load says nothing about the catalog; it must not leave an old claim behind.
        setEmptyState(null);
        console.error("Failed to fetch topology inventory", err);
        throw err;
      }
    },
  });

  // Fit the view once per filter combination, as soon as that map is on screen. A refetch, a fold
  // or a search leaves the view where the user put it; a new environment, datacenter or label set
  // frames its own map.
  useEffect(() => {
    if (nodes.length === 0) return;
    const key = pendingFitKeyRef.current;
    if (!key || fittedKeyRef.current === key) return;
    const timer = window.setTimeout(() => {
      fittedKeyRef.current = key;
      pendingFitKeyRef.current = null;
      reactFlowInstance.fitView({ padding: FIT_VIEW_PADDING, duration: 0 });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [nodes, reactFlowInstance]);

  const onNodeDoubleClick = useCallback((event: React.MouseEvent, node: Node) => {
    if (node.type === "topologyServerNode") {
      setSelectedItem({ type: "server", id: node.id });
      setRightPanelData({ server: (node.data as any).server });
    }
  }, []);

  const onSelectionChange = useCallback(({ nodes: selNodes }: { nodes: Node[] }) => {
    if (selNodes.length === 0) {
      setSelectedItem({ type: null, id: null });
      setRightPanelData(null);
    }
  }, []);

  return {
    nodes,
    edges,
    onNodesChange,
    onEdgesChange,
    onSelectionChange,
    onNodeDoubleClick,
    refetch,
    isLoading: nodes.length === 0 && (isGraphLoading || isFetching),
    emptyState,
    selectedItem,
    setSelectedItem,
    rightPanelData,
    setRightPanelData,
    selectedEnv,
    setSelectedEnv,
    selectedDatacenter,
    setSelectedDatacenter,
    appSearchQuery,
    setAppSearchQuery,
    selectedLabels,
    setSelectedLabels,
  };
}
