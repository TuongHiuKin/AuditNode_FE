import type { Ref } from "react";
import { Database, CloudUpload, Loader2 } from "lucide-react";
import { Button } from "@/shared/ui/Button";

interface SubToolbarProps {
  onAutoMap: () => void;
  onSync?: () => void;
  isSyncing?: boolean;
  onTogglePalette?: () => void;
  isPaletteOpen?: boolean;
  canEditGraph: boolean;
  canAddNodes: boolean;
  toggleRef?: Ref<HTMLButtonElement>;
  /** False while the graph of the scope is loading or could not be read: a save has no base yet. */
  canSaveGraph?: boolean;
}

export function SubToolbar({ 
  onAutoMap, 
  onSync,
  isSyncing = false,
  onTogglePalette,
  isPaletteOpen = false,
  canEditGraph,
  canAddNodes,
  toggleRef,
  canSaveGraph = true,
}: SubToolbarProps) {

  return (
    <div className="flex flex-wrap items-center gap-3">
      {onTogglePalette && (
        <Button
          ref={toggleRef}
          onClick={onTogglePalette}
          disabled={!canAddNodes}
          title={!canAddNodes ? "Auditors cannot add graph nodes" : undefined}
          variant={isPaletteOpen ? "active" : "outline"}
        >
          <Database size={14} className={isPaletteOpen ? "text-primary-strong" : "text-muted-foreground"} />
          + App Palette
        </Button>
      )}

      <Button 
        onClick={onAutoMap} 
        disabled={!canEditGraph}
        variant="outline"
        title={!canEditGraph ? "You do not have permission to do this." : undefined}
      >
        <Database size={14} className="group-hover:animate-pulse text-muted-foreground" />
        Auto-Map from DB
      </Button>

      <Button 
        onClick={onSync} 
        disabled={isSyncing || !canEditGraph || !canSaveGraph}
        variant="primary"
        title={!canEditGraph
          ? "You do not have permission to do this."
          : !canSaveGraph ? "The graph of this scope is still loading." : undefined}
      >
        {isSyncing ? (
          <Loader2 size={16} className="animate-spin" />
        ) : (
          <CloudUpload size={16} className="group-hover:scale-110 transition-transform" />
        )}
        {isSyncing ? "Syncing..." : "Save Network State"}
      </Button>
    </div>
  );
}
