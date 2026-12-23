import { memo } from "react";
import { NodeProps, NodeResizer, NodeToolbar, Position, useReactFlow } from "@xyflow/react";
import { Trash2 } from "lucide-react";
import { toPng } from "html-to-image";
import { toast } from "sonner";
import { cropForBounds, cropToPngOptions } from "@/features/dependency-graph/exportCrop";

/** Characters Windows, macOS and Linux refuse in a file name. */
const ILLEGAL_FILE_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001F]/g;
const FILE_NAME_FALLBACK = "boundary-frame";

function exportFileName(name: unknown): string {
  const cleaned = typeof name === "string" ? name.replace(ILLEGAL_FILE_NAME_CHARS, "").trim() : "";
  return `${cleaned || FILE_NAME_FALLBACK}.png`;
}

export const BoundaryFrameNode = memo(({ id, data, selected }: NodeProps) => {
  const { setNodes, getNodes, getNodesBounds } = useReactFlow();
  const canMutateFrame = data?.canEditStructure === true;

  const handleDelete = () => {
    setNodes((nodes) => {
      const remaining = nodes.filter((node) => node.id !== id);
      return remaining.map((node) => node.parentId === id
        ? { ...node, parentId: undefined, extent: undefined }
        : node);
    });
    toast.success("Boundary Frame removed. Save network state to persist it.");
  };

  const handleExport = async () => {
    const viewportElement = document.querySelector<HTMLElement>(".react-flow__viewport");
    const frameNode = getNodes().find((node) => node.id === id);
    if (!viewportElement || !frameNode) {
      toast.error("Export failed: the frame is not on the canvas.");
      return;
    }

    // Crop to this frame's own box, so the image ignores the current pan and zoom.
    const crop = cropForBounds(getNodesBounds([frameNode]));
    if (crop.width <= 0 || crop.height <= 0) {
      toast.error("Export failed: the frame has no size.");
      return;
    }

    try {
      const dataUrl = await toPng(viewportElement, cropToPngOptions(viewportElement, crop));
      const link = document.createElement("a");
      link.download = exportFileName(data?.name);
      link.href = dataUrl;
      link.click();
    } catch {
      toast.error("Export failed. Try again.");
    }
  };

  return (
    <>
      <NodeToolbar
        isVisible={selected}
        position={Position.Top}
        className="flex gap-2 bg-panel border border-border p-1.5 rounded-lg shadow-xl"
      >
        <button
          className="px-3 py-1 text-[10px] font-bold uppercase tracking-widest bg-primary/10 text-primary-strong hover:bg-primary/20 rounded transition-colors"
          onClick={handleExport}
        >
          Export
        </button>
        {canMutateFrame && <button
          className="px-3 py-1 text-[10px] font-bold uppercase tracking-widest bg-destructive/10 text-destructive hover:bg-destructive/20 rounded transition-colors flex items-center gap-1"
          onClick={handleDelete}
        >
          <Trash2 size={12} />
          Delete
        </button>}
      </NodeToolbar>

      <NodeResizer minWidth={300} minHeight={250} isVisible={selected && canMutateFrame} lineClassName="border-primary" />
      <div className="w-full h-full min-w-[300px] min-h-[250px] bg-primary/5 border-2 border-dashed border-primary/40 rounded-xl shadow-[0_0_15px_rgba(0,0,0,0.1)] flex flex-col overflow-hidden backdrop-blur-sm pointer-events-none">
        <div className="custom-drag-handle bg-primary/10 border-b border-primary/20 px-4 py-2 flex items-center justify-between pointer-events-auto cursor-grab active:cursor-grabbing">
          <span className="text-[11px] font-bold text-primary-strong tracking-widest uppercase">
            {(data?.name as string) || "Boundary Frame"}
          </span>
        </div>
        <div className="flex-1" />
      </div>
    </>
  );
});
