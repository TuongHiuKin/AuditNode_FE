import { getViewportForBounds, type Rect } from "@xyflow/react";
import type { toPng } from "html-to-image";
import { resolveBackgroundColor } from "@/features/dependency-graph/exportBackground";

// The package ships its options type for its own functions only.
type ToPngOptions = NonNullable<Parameters<typeof toPng>[1]>;

/** Longest side of an exported image in pixels: stays under the browser canvas limit. */
export const MAX_EXPORT_SIDE = 8192;
/** Flow pixels kept free on every side of the exported bounds. */
export const EXPORT_MARGIN = 40;
/** Resize handles are drawn inside the viewport, so an export leaves them out. */
const RESIZE_CONTROL_CLASS = "react-flow__resize-control";

/** Image size and viewport transform of a cropped export. */
export interface ExportCrop {
  width: number;
  height: number;
  x: number;
  y: number;
  zoom: number;
}

export interface CropOptions {
  /** Flow pixels added on every side of the bounds. */
  margin?: number;
  /** Longest side of the image; a larger crop is scaled down to fit. */
  maxSide?: number;
  /** Lowest zoom getViewportForBounds may return. */
  minZoom?: number;
}

/**
 * Crops an export to `bounds` grown by `margin` on every side, whatever the
 * current pan and zoom. The crop is never zoomed past 1, a crop with a side
 * longer than `maxSide` is scaled down to fit it, and the image size is rounded
 * up so a fraction of a pixel is kept at the right and bottom edge. A crop with
 * no area comes back as all zeros.
 */
export function cropForBounds(
  bounds: Rect,
  { margin = 0, maxSide = Number.POSITIVE_INFINITY, minZoom = 0.1 }: CropOptions = {},
): ExportCrop {
  const cropWidth = Math.ceil(bounds.width + margin * 2);
  const cropHeight = Math.ceil(bounds.height + margin * 2);
  if (cropWidth <= 0 || cropHeight <= 0) return { width: 0, height: 0, x: 0, y: 0, zoom: 0 };

  const zoom = Math.min(1, maxSide / Math.max(cropWidth, cropHeight));
  const width = Math.ceil(cropWidth * zoom);
  const height = Math.ceil(cropHeight * zoom);
  const cropBounds: Rect = { x: bounds.x - margin, y: bounds.y - margin, width: cropWidth, height: cropHeight };
  // The zoom bounds follow the computed zoom, so the fit never clamps it away.
  const viewport = getViewportForBounds(cropBounds, width, height, Math.min(minZoom, zoom), zoom, 0);
  return { width, height, ...viewport };
}

/** Encoder options that render the viewport element as the cropped image. */
export function cropToPngOptions(viewportElement: HTMLElement, crop: ExportCrop): ToPngOptions {
  return {
    backgroundColor: resolveBackgroundColor(viewportElement),
    width: crop.width,
    height: crop.height,
    style: {
      width: `${crop.width}px`,
      height: `${crop.height}px`,
      transform: `translate(${crop.x}px, ${crop.y}px) scale(${crop.zoom})`,
    },
    filter: (node) => !node.classList?.contains(RESIZE_CONTROL_CLASS),
  };
}
