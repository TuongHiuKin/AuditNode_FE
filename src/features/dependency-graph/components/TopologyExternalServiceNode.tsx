import { Globe, ArrowDownToLine } from "lucide-react";
import { Handle, Position, NodeProps } from "@xyflow/react";
import type { TopologyExternalServiceNodeData } from "@/features/dependency-graph/topology-types";

/**
 * A third-party service the owner depends on but does not operate.
 *
 * Deliberately dashed and muted so it never reads as infrastructure this team runs, and it
 * carries no edges: the Topology page is an inventory of what exists where, not the
 * dependency graph. Connections between apps and their external targets are drawn on the
 * Dependency page, which is the surface built for that question.
 */
export function TopologyExternalServiceNode({ data: rawData }: NodeProps) {
  const { service } = rawData as unknown as TopologyExternalServiceNodeData;
  const dependencyCount = service.dependentApplicationCount ?? 0;
  const address = [service.endpoint, service.port ? `:${service.port}` : null]
    .filter(Boolean)
    .join("");

  return (
    <div
      className="bg-surface/80 border border-dashed border-muted-foreground/50 rounded-xl px-4 py-3 flex items-center gap-3 shadow-md w-[280px] min-h-[80px] transition-all duration-300 hover:border-primary/50"
      data-testid="external-service-node"
    >
      <div className="p-2 rounded-lg shrink-0 bg-background border border-muted-foreground/30">
        <Globe size={18} className="text-muted-foreground" />
      </div>

      <div className="flex flex-col overflow-hidden flex-1 min-w-0">
        <span className="font-bold text-foreground truncate text-sm tracking-tight leading-tight">
          {service.name}
        </span>
        <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
          <span className="text-[10px] font-label text-muted-foreground bg-background px-1.5 py-0.5 rounded shrink-0">
            {service.kind}
          </span>
          {address && (
            <span className="text-[10px] font-label text-muted-foreground/80 truncate">
              {address}
            </span>
          )}
        </div>
      </div>

      <div
        className="flex items-center gap-1 bg-background border border-border rounded-md px-2 py-1 shrink-0"
        title={`${dependencyCount} application${dependencyCount === 1 ? "" : "s"} depend on this service`}
      >
        <ArrowDownToLine size={12} className="text-muted-foreground" />
        <span className="text-[10px] font-bold text-muted-foreground font-label">
          {dependencyCount}
        </span>
      </div>

      {/* Handles exist so a future edge layer can attach without re-touching this component. */}
      <Handle type="target" position={Position.Left} className="opacity-0" />
      <Handle type="source" position={Position.Right} className="opacity-0" />
    </div>
  );
}
