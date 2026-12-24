import { useCallback, useMemo, type ComponentType } from "react";
import {
  ReactFlow,
  Background,
  MiniMap,
  DefaultEdgeOptions,
  type NodeTypes,
  BackgroundVariant,
  MarkerType,
  EdgeChangeset,
} from "@xyflow/react";
import "@xyflow/react/style.css";

import { AppNode } from "@/features/dependency-graph/components/AppNode";
import { ServerGroupNode } from "@/features/dependency-graph/components/ServerGroupNode";
import GroupNode from "@/features/dependency-graph/components/GroupNode";
import ZoneNode from "@/features/dependency-graph/components/ZoneNode";
import { BoundaryFrameNode } from "@/features/dependency-graph/components/BoundaryFrameNode";
import { DependencyLabelGroupNode } from "@/features/dependency-graph/components/DependencyLabelGroupNode";
import { GraphToolbar } from "@/features/dependency-graph/components/GraphToolbar";
import { Button } from "@/shared/ui/Button";
import { RemovableEdge } from "@/features/dependency-graph/components/RemovableEdge";
import { FloatingSmoothStepEdge } from "@/features/dependency-graph/components/FloatingSmoothStepEdge";
import { RestrictedNode } from "@/features/dependency-graph/components/RestrictedNode";
import { ExternalServiceNode } from "@/features/dependency-graph/components/ExternalServiceNode";
import { LiveStatusLegend } from "@/features/dependency-graph/status/LiveStatusLegend";
import { useProbeStatusView } from "@/features/dependency-graph/status/useProbeStatusView";

const defaultEdgeOptions: DefaultEdgeOptions = {
  type: 'floatingSmooth',
  animated: true,
  style: { strokeWidth: 2, stroke: "var(--color-primary)", strokeDasharray: '5,5' },
  markerEnd: {
    type: MarkerType.ArrowClosed,
    width: 20,
    height: 20,
    color: "var(--color-primary)",
  },
};

interface FlowCanvasProps {
  nodes: any[];
  edges: any[];
  onNodesChange: any;
  onEdgesChange: any;
  onConnect: any;
  onConnectStart?: any;
  onConnectEnd?: any;
  onReconnect?: any;
  onRearrange?: () => void;
  onDrop: any;
  onDragOver: any;
  onSelectionChange: any;
  isLoading: boolean;
  onQuickAdd?: () => void;
  onAddGroup?: () => void;
  onAddBoundaryFrame?: () => void;
  onNodeDragStop?: (event: MouseEvent | TouchEvent, node: any) => void;
  drawingMode?: 'server' | 'groupBox' | 'boundaryFrame' | null;
  drawBox?: { 
    screenStartX: number; screenStartY: number; screenCurrentX: number; screenCurrentY: number;
    flowStartX: number; flowStartY: number; flowCurrentX: number; flowCurrentY: number;
  } | null;
  onPaneMouseDown?: (event: React.MouseEvent) => void;
  onPaneMouseMove?: (event: React.MouseEvent) => void;
  onPaneMouseUp?: () => void;
  readOnly?: boolean;
  canEditStructure?: boolean;
  graphLoadError?: string | null;
  onRetryGraphLoad?: () => void;
}

export function FlowCanvas({
  nodes,
  edges,
  onNodesChange,
  onEdgesChange,
  onConnect,
  onConnectStart,
  onConnectEnd,
  onReconnect,
  onRearrange,
  onDrop,
  onDragOver,
  onSelectionChange,
  isLoading,
  onQuickAdd,
  onAddGroup,
  onAddBoundaryFrame,
  onNodeDragStop,
  drawingMode,
  drawBox,
  onPaneMouseDown,
  onPaneMouseMove,
  onPaneMouseUp,
  readOnly = false,
  canEditStructure = false,
  graphLoadError = null,
  onRetryGraphLoad,
}: FlowCanvasProps) {
  const { rows: probeRows, stale: probeStale } = useProbeStatusView();
  const handleDeleteEdge = useCallback((edgeId: string) => {
    onEdgesChange?.(new EdgeChangeset([{ id: edgeId, type: "remove" }]));
  }, [onEdgesChange]);
  const effectiveNodes = useMemo(() => nodes.map((node: any) => {
    const restricted = node.type === "restricted" || node.data?.isRestricted;
    const isStructure = node.type === "boundaryFrame" || node.type === "groupNode";
    const protectedStructure = !canEditStructure && isStructure;
    const protectedResource = node.data?.canEdit === false;
    const effectiveNode = isStructure
      ? { ...node, data: { ...node.data, canEditStructure } }
      : node;
    return restricted || protectedStructure || protectedResource
      ? { ...effectiveNode, draggable: false, connectable: false, deletable: false }
      : effectiveNode;
  }), [canEditStructure, nodes]);
  const nodeTypes: NodeTypes = useMemo(() => ({
    appNode: AppNode,
    serverNode: ServerGroupNode,
    groupNode: GroupNode as ComponentType<any>,
    zoneNode: ZoneNode as ComponentType<any>,
    boundaryFrame: BoundaryFrameNode as ComponentType<any>,
    dependencyLabelGroupNode: DependencyLabelGroupNode as ComponentType<any>,
    restricted: RestrictedNode as ComponentType<any>,
    externalServiceNode: ExternalServiceNode as ComponentType<any>,
  }), []);

  const edgeTypes = useMemo(() => ({
    removable: RemovableEdge,
    floatingSmooth: FloatingSmoothStepEdge,
  }), []);

  return (
    <div className={`relative w-full h-full bg-background ${drawingMode ? "cursor-crosshair" : ""}`}>
      {drawingMode && (
        <div 
          className="absolute inset-0 z-40 cursor-crosshair"
          onMouseDown={onPaneMouseDown}
          onMouseMove={onPaneMouseMove}
          onMouseUp={onPaneMouseUp}
        />
      )}
      {isLoading && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/70 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-3 text-muted-foreground">
            <div className="w-8 h-8 border-2 border-border border-t-primary rounded-full animate-spin" />
            <span className="text-sm font-label uppercase">Building dependency graph...</span>
          </div>
        </div>
      )}

      {graphLoadError && (
        <div className="pointer-events-none absolute inset-x-0 top-4 z-30 flex justify-center px-4">
          <div
            role="alert"
            className="pointer-events-auto flex max-w-xl items-center gap-3 rounded-lg border border-destructive/40 bg-surface px-4 py-2 text-sm text-foreground shadow-lg"
          >
            <span>{graphLoadError}</span>
            {onRetryGraphLoad && (
              <Button variant="outline" onClick={onRetryGraphLoad}>Retry</Button>
            )}
          </div>
        </div>
      )}

      {/* Drawing Box Overlay */}
      {drawBox && (
        <div
          className="absolute z-50 border-2 border-primary bg-primary/10 pointer-events-none rounded-lg"
          style={{
            left: Math.min(drawBox.screenStartX, drawBox.screenCurrentX),
            top: Math.min(drawBox.screenStartY, drawBox.screenCurrentY),
            width: Math.abs(drawBox.screenCurrentX - drawBox.screenStartX),
            height: Math.abs(drawBox.screenCurrentY - drawBox.screenStartY),
            transform: 'none',
          }}
        />
      )}

      <div className="absolute top-3 left-3 z-10">
        <LiveStatusLegend rows={probeRows} stale={probeStale} />
      </div>

      <ReactFlow
        nodes={effectiveNodes}
        edges={edges.map((edge) => ({ ...edge, data: { ...edge.data, readOnly: readOnly || edge.data?.canEdit === false, onDeleteEdge: handleDeleteEdge } }))}
        onNodesChange={readOnly ? undefined : onNodesChange}
        onEdgesChange={readOnly ? undefined : onEdgesChange}
        onConnect={readOnly ? undefined : onConnect}
        onConnectStart={readOnly ? undefined : onConnectStart}
        onConnectEnd={readOnly ? undefined : onConnectEnd}
        onReconnect={readOnly ? undefined : onReconnect}
        isValidConnection={(connection) => connection.source !== connection.target}
        onSelectionChange={onSelectionChange}
        onDrop={!canEditStructure ? undefined : onDrop}
        onDragOver={!canEditStructure ? undefined : onDragOver}
        onNodeDragStop={readOnly ? undefined : onNodeDragStop}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        edgesReconnectable={!readOnly}
        elementsSelectable
        deleteKeyCode={readOnly ? null : ["Backspace", "Delete"]}

        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        defaultEdgeOptions={defaultEdgeOptions}
        connectionRadius={30}
        fitView
        className="bg-background"
        forceColorMode="dark"
        minZoom={0.2}
        maxZoom={2}
        panOnDrag={!drawingMode}
        selectionOnDrag={false}
      >
        <Background color="#1e293b" gap={20} size={1} variant={BackgroundVariant.Dots} />
        <GraphToolbar onQuickAdd={onQuickAdd} onAddGroup={onAddGroup} onAddBoundaryFrame={onAddBoundaryFrame} canEditStructure={canEditStructure} onRearrange={canEditStructure ? onRearrange : undefined} />
        <MiniMap
          nodeColor={(n) => (n.type === "serverNode" ? "var(--color-surface)" : "var(--color-primary)")}
          maskColor="var(--color-background)"
          className="bg-surface border border-border rounded-lg overflow-hidden"
        />
      </ReactFlow>
    </div>
  );
}

