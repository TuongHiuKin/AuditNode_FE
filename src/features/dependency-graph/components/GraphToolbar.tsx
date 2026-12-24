import { Controls, useReactFlow } from "@xyflow/react";
import { Camera, Plus, Briefcase, LayoutGrid } from "lucide-react";
import { toPng } from "html-to-image";
import { toast } from "sonner";
import { Button } from "@/shared/ui/Button";
import { cropForBounds, cropToPngOptions, EXPORT_MARGIN, MAX_EXPORT_SIDE } from "@/features/dependency-graph/exportCrop";

interface GraphToolbarProps {
  onQuickAdd?: () => void;
  onAddGroup?: () => void;
  onAddBoundaryFrame?: () => void;
  canEditStructure?: boolean;
  /** Present only where the graph may be laid out again; the read-only map gets no button. */
  onRearrange?: () => void;
}

export function GraphToolbar({ onQuickAdd, onAddGroup, onAddBoundaryFrame, canEditStructure = false, onRearrange }: GraphToolbarProps) {
  const { getNodes, getNodesBounds } = useReactFlow();

  const handleExport = () => {
    const flowElement = document.querySelector<HTMLElement>(".react-flow__viewport");
    if (!flowElement) {
      toast.error("Export failed: the graph is not on the canvas.");
      return;
    }

    const visibleNodes = getNodes().filter((node) => !node.hidden);
    if (visibleNodes.length === 0) {
      toast.error("Export failed: the graph is empty.");
      return;
    }

    const crop = cropForBounds(getNodesBounds(visibleNodes), { margin: EXPORT_MARGIN, maxSide: MAX_EXPORT_SIDE });
    if (crop.width <= 0 || crop.height <= 0) {
      toast.error("Export failed: the graph is empty.");
      return;
    }

    toPng(flowElement, cropToPngOptions(flowElement, crop))
      .then((dataUrl) => {
        const link = document.createElement("a");
        link.download = "topology-dependency-graph.png";
        link.href = dataUrl;
        link.click();
      })
      .catch((err) => {
        console.error("Export failed:", err);
        toast.error("Export failed. Try again.");
      });
  };

  return (
    <div className="absolute bottom-4 left-4 z-50 flex gap-2">
      <div className="bg-surface border border-border rounded-lg flex flex-col overflow-hidden shadow-xl">
        <Button
          onClick={handleExport}
          title="Export Canvas to PNG"
          variant="ghost"
          size="icon"
          className="border-b border-border rounded-none"
        >
          <Camera size={18} />
        </Button>
        <Button
          onClick={onAddGroup}
          disabled={!canEditStructure}
          title={!canEditStructure ? "You cannot create graph containers in this catalog view" : "Add Group Box"}
          variant="ghost"
          size="icon"
          className="border-b border-border rounded-none"
        >
          <Briefcase size={18} />
        </Button>
        <Button
          onClick={onAddBoundaryFrame}
          disabled={!canEditStructure}
          title={!canEditStructure ? "You cannot create boundary frames in this catalog view" : "Add Boundary Frame"}
          variant="ghost"
          size="icon"
          className="border-b border-border font-bold uppercase rounded-none"
        >
          [ ]
        </Button>
        <Button
          onClick={onQuickAdd}
          disabled={!canEditStructure}
          title={!canEditStructure ? "You cannot add graph nodes in this catalog view" : "Quick Add Infrastructure"}
          variant="ghost"
          size="icon"
          className={`${onRearrange ? "border-b border-border " : ""}rounded-none`}
        >
          <Plus size={18} />
        </Button>
        {onRearrange && (
          <Button
            onClick={onRearrange}
            title="Rearrange the graph"
            aria-label="Rearrange"
            variant="ghost"
            size="icon"
            className="rounded-none"
          >
            <LayoutGrid size={18} />
          </Button>
        )}
      </div>

      <Controls
        className="!m-0 !static !shadow-none !border-none !bg-transparent"
        showInteractive={false}
      />
    </div>
  );
}
