import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ReactFlow, type NodeTypes } from "@xyflow/react";
import { BoundaryFrameNode } from "@/features/dependency-graph/components/BoundaryFrameNode";

// The Export button has two side effects worth watching: the PNG encoder and the
// toast that reports a failed export. Both are mocked so a click is observable.
vi.mock("html-to-image", () => ({ toPng: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toPng } from "html-to-image";
import { toast } from "sonner";

const FRAME = { x: 100, y: 50, width: 600, height: 400 };
const FRAME_ID = "frame-1";
const PNG_DATA_URL = "data:image/png;base64,AAAA";

interface ToPngOptions {
  width?: number;
  height?: number;
  style?: Record<string, string>;
}

// The node is rendered by a real <ReactFlow>: NodeToolbar draws into the
// renderer, so the Export button only exists once the frame is a node of a flow.
function InsideServer() {
  return <div>server</div>;
}

const nodeTypes = {
  boundaryFrame: BoundaryFrameNode,
  serverNode: InsideServer,
} as unknown as NodeTypes;

function frameNodes(data: Record<string, unknown>) {
  return [
    {
      id: FRAME_ID,
      type: "boundaryFrame",
      position: { x: FRAME.x, y: FRAME.y },
      width: FRAME.width,
      height: FRAME.height,
      initialWidth: FRAME.width,
      initialHeight: FRAME.height,
      style: { width: FRAME.width, height: FRAME.height },
      data,
      selected: true,
    },
    {
      // A server inside the frame: relative position, inside the frame's box.
      id: "server-1",
      type: "serverNode",
      parentId: FRAME_ID,
      position: { x: 150, y: 100 },
      width: 200,
      height: 100,
      initialWidth: 200,
      initialHeight: 100,
      style: { width: 200, height: 100 },
      data: {},
    },
  ];
}

function renderFrame(data: Record<string, unknown>, viewport = { x: -500, y: -300, zoom: 2 }) {
  return render(
    <div style={{ width: 1200, height: 800 }}>
      <ReactFlow
        nodes={frameNodes(data) as never}
        edges={[]}
        nodeTypes={nodeTypes}
        defaultViewport={viewport}
      />
    </div>
  );
}

function clickExport() {
  fireEvent.click(screen.getByRole("button", { name: /export/i }));
}

function exportCall() {
  const [element, options] = vi.mocked(toPng).mock.calls[0] as [HTMLElement, ToPngOptions];
  return { element, options };
}

describe("BoundaryFrameNode export", () => {
  let anchors: HTMLAnchorElement[];
  let restorers: Array<() => void>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(toPng).mockResolvedValue(PNG_DATA_URL);
    anchors = [];
    restorers = [];
    // jsdom performs no download; the clicked anchor is the download a user gets.
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        anchors.push(this);
      });
    restorers.push(() => anchorClick.mockRestore());
  });

  afterEach(() => {
    restorers.forEach((restore) => restore());
  });

  it("exports the frame at the frame's own size", async () => {
    const { container } = renderFrame({ name: "Server Room", canEditStructure: true });

    clickExport();

    await waitFor(() => expect(toPng).toHaveBeenCalledTimes(1));
    const { element, options } = exportCall();
    expect(element).toBe(container.querySelector(".react-flow__viewport"));
    expect({
      width: options.width ?? Number.parseFloat(options.style?.width ?? ""),
      height: options.height ?? Number.parseFloat(options.style?.height ?? ""),
    }).toEqual({ width: FRAME.width, height: FRAME.height });
  });

  it("crops the image to the frame instead of the current pan and zoom", async () => {
    renderFrame({ name: "Server Room", canEditStructure: true });

    clickExport();

    await waitFor(() => expect(toPng).toHaveBeenCalledTimes(1));
    const transform = String(exportCall().options.style?.transform ?? "");
    const match = /translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)\s*scale\(\s*([\d.]+)\s*\)/.exec(transform);
    expect(match, `style.transform was ${JSON.stringify(transform)}`).not.toBeNull();

    const translateX = Number(match?.[1]);
    const translateY = Number(match?.[2]);
    const zoom = Number(match?.[3]);
    // The frame must fit inside the image, so the crop never zooms past 1.
    expect(zoom).toBeGreaterThan(0);
    expect(zoom).toBeLessThanOrEqual(1);
    // getViewportForBounds centres the frame's bounds in the image.
    expect(translateX).toBeCloseTo(FRAME.width / 2 - (FRAME.x + FRAME.width / 2) * zoom, 1);
    expect(translateY).toBeCloseTo(FRAME.height / 2 - (FRAME.y + FRAME.height / 2) * zoom, 1);
  });

  it("triggers a download named after the frame", async () => {
    renderFrame({ name: "Server Room", canEditStructure: true });

    clickExport();

    await waitFor(() => expect(anchors).toHaveLength(1));
    expect(anchors[0].download).toBe("Server Room.png");
    expect(anchors[0].href).toContain(PNG_DATA_URL);
  });

  it("replaces characters that are illegal in a file name", async () => {
    renderFrame({ name: "Prod: Blue/Green?", canEditStructure: true });

    clickExport();

    await waitFor(() => expect(anchors).toHaveLength(1));
    const fileName = anchors[0].download;
    expect(fileName.endsWith(".png")).toBe(true);
    expect(fileName).not.toMatch(/[<>:"/\\|?*]/);
    expect(fileName.startsWith("Prod")).toBe(true);
  });

  it("falls back to boundary-frame.png when the frame has no name", async () => {
    renderFrame({ canEditStructure: true });

    clickExport();

    await waitFor(() => expect(anchors).toHaveLength(1));
    expect(anchors[0].download).toBe("boundary-frame.png");
  });

  it("shows an error toast when the export fails", async () => {
    vi.mocked(toPng).mockRejectedValue(new Error("canvas is tainted"));
    renderFrame({ name: "Server Room", canEditStructure: true });

    clickExport();

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
    expect(anchors).toHaveLength(0);
  });

  it("keeps Export for a viewer, hides Delete, and a viewer can still export", async () => {
    renderFrame({ name: "Server Room", canEditStructure: false });

    expect(screen.getByRole("button", { name: /export/i })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /delete/i })).toBeNull();

    clickExport();

    await waitFor(() => expect(toPng).toHaveBeenCalledTimes(1));
  });

  it("labels the delete button Delete", () => {
    renderFrame({ name: "Server Room", canEditStructure: true });

    expect(screen.getByRole("button", { name: /^delete$/i })).toBeInTheDocument();
  });

  it("writes nothing to the console when exporting", async () => {
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
    restorers.push(() => consoleLog.mockRestore());
    renderFrame({ name: "Server Room", canEditStructure: true });

    clickExport();

    // The click handler itself must not log.
    expect(consoleLog).not.toHaveBeenCalled();
    await waitFor(() => expect(toPng).toHaveBeenCalledTimes(1));
    expect(consoleLog).not.toHaveBeenCalled();
  });
});
