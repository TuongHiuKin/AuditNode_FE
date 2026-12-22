import { memo } from "react";
import { NodeProps, NodeResizer, NodeToolbar, Position, getViewportForBounds, useReactFlow } from "@xyflow/react";
import { Trash2 } from "lucide-react";
import { toPng } from "html-to-image";
import { toast } from "sonner";

/** Characters Windows, macOS and Linux refuse in a file name. */
const ILLEGAL_FILE_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001F]/g;
const FILE_NAME_FALLBACK = "boundary-frame";
/** Resize handles are drawn inside the viewport, so the export has to drop them. */
const RESIZE_CONTROL_CLASS = "react-flow__resize-control";
/** The canvas ignores `var(...)`, and a tinted token must reach it resolved. */
const BACKGROUND_TOKEN = "--color-background";
const TRANSPARENT = "rgba(0, 0, 0, 0)";

/**
 * A canvas cannot resolve `var(...)`, so the background has to arrive as a colour.
 * The token resolves through `getComputedStyle`; when it is still a reference,
 * the element's own computed background is the next best real colour.
 */
function resolveBackgroundColor(element: HTMLElement): string | undefined {
  const token = getComputedStyle(element).getPropertyValue(BACKGROUND_TOKEN).trim();
  if (token && !token.includes("var(")) return token;
  const rendered = getComputedStyle(element).backgroundColor;
  return rendered && rendered !== TRANSPARENT ? rendered : undefined;
}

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
    const bounds = getNodesBounds([frameNode]);
    const width = Math.round(bounds.width);
    const height = Math.round(bounds.height);
    if (width <= 0 || height <= 0) {
      toast.error("Export failed: the frame has no size.");
      return;
    }
    const { x, y, zoom } = getViewportForBounds(bounds, width, height, 0.1, 1, 0);

    try {
      const dataUrl = await toPng(viewportElement, {
        backgroundColor: resolveBackgroundColor(viewportElement),
        width,
        height,
        style: {
          width: `${width}px`,
          height: `${height}px`,
          transform: `translate(${x}px, ${y}px) scale(${zoom})`,
        },
        filter: (node) => !(node as HTMLElement).classList?.contains(RESIZE_CONTROL_CLASS),
      });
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
