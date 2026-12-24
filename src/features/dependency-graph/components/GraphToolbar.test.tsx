import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ReactFlow, ReactFlowProvider, type Node, type Viewport } from "@xyflow/react";
import { GraphToolbar } from "@/features/dependency-graph/components/GraphToolbar";

// The encoder is mocked: the colour handed to it, the toast on failure and the
// download of the produced image are the only things under test here.
vi.mock("html-to-image", () => ({ toPng: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toPng } from "html-to-image";
import { toast } from "sonner";

const PNG_DATA_URL = "data:image/png;base64,AAAA";
const EMPTY_GRAPH_TOAST = "Export failed: the graph is empty.";

interface ToPngOptions {
  backgroundColor?: string;
  width?: number;
  height?: number;
  style?: Record<string, string>;
}

// jsdom measures no node, so every node carries the size a laid-out node would.
function sized(id: string, x: number, y: number, width: number, height: number, hidden = false): Node {
  return { id, position: { x, y }, width, height, data: {}, hidden };
}

const ONE_NODE: Node[] = [sized("node", 0, 0, 160, 80)];

// One node left of the origin and one far beyond the window: a crop of the
// viewport transform would cut both off.
const SPREAD_NODES: Node[] = [sized("corner", -200, -150, 160, 80), sized("far", 2000, 1500, 200, 100)];

// A real <ReactFlow> supplies the viewport the toolbar exports, and the
// provider supplies the store its <Controls> reads.
function renderToolbar(nodes: Node[] = ONE_NODE, viewport?: Viewport) {
  return render(
    <ReactFlowProvider>
      <div style={{ width: 1200, height: 800 }}>
        <ReactFlow nodes={nodes} edges={[]} defaultViewport={viewport} />
        <GraphToolbar canEditStructure={false} />
      </div>
    </ReactFlowProvider>,
  );
}

// No <ReactFlow> is rendered, so the page has no .react-flow__viewport to export.
function renderToolbarWithoutCanvas() {
  return render(
    <ReactFlowProvider>
      <GraphToolbar canEditStructure={false} />
    </ReactFlowProvider>,
  );
}

function clickExport() {
  fireEvent.click(screen.getByRole("button", { name: /export canvas to png/i }));
}

async function exportCall() {
  await waitFor(() => expect(toPng).toHaveBeenCalledTimes(1));
  const [element, options] = vi.mocked(toPng).mock.calls[0] as [HTMLElement, ToPngOptions];
  return { element, options };
}

// The crop is handed to the encoder as the transform of the cloned viewport.
function crop(options: ToPngOptions) {
  const transform = options.style?.transform ?? "";
  const match = /translate\(\s*(-?[\d.]+)(?:px)?\s*,\s*(-?[\d.]+)(?:px)?\s*\)\s*scale\(\s*(-?[\d.]+)\s*\)/.exec(
    transform,
  );
  if (!match) {
    throw new Error(`expected a translate(...) scale(...) transform, got ${JSON.stringify(transform)}`);
  }
  return { x: Number(match[1]), y: Number(match[2]), zoom: Number(match[3]) };
}

describe("GraphToolbar export", () => {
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
    const root = document.documentElement;
    root.style.removeProperty("--color-background");
    root.style.removeProperty("--background");
  });

  it("passes the theme background colour to the encoder", async () => {
    document.documentElement.style.setProperty("--color-background", "rgb(11, 14, 26)");
    const { container } = renderToolbar();

    clickExport();

    const { element, options } = await exportCall();
    expect(element).toBe(container.querySelector(".react-flow__viewport"));
    // A canvas does not resolve var(), so the encoder has to get a real colour.
    expect(options.backgroundColor).toBe("rgb(11, 14, 26)");
  });

  it("resolves a token that points at another token", async () => {
    // `src/styles/theme.css` keeps `--color-background: var(--background)`.
    document.documentElement.style.setProperty("--color-background", "var(--background)");
    document.documentElement.style.setProperty("--background", "oklch(0.13 0.02 260)");
    renderToolbar();

    clickExport();

    const { options } = await exportCall();

    expect(options.backgroundColor).toBe("oklch(0.13 0.02 260)");
  });

  it("never hands the encoder a var() string", async () => {
    document.documentElement.style.setProperty("--color-background", "var(--background)");
    renderToolbar();

    clickExport();

    const { options } = await exportCall();

    expect(String(options.backgroundColor ?? "")).not.toContain("var(");
  });

  it("downloads the exported image", async () => {
    renderToolbar();

    clickExport();

    await waitFor(() => expect(anchors).toHaveLength(1));
    expect(anchors[0].download).toBe("topology-dependency-graph.png");
    expect(anchors[0].href).toContain(PNG_DATA_URL);
  });

  it("shows an error toast when the export fails", async () => {
    vi.mocked(toPng).mockRejectedValue(new Error("canvas is tainted"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    restorers.push(() => consoleError.mockRestore());
    renderToolbar();

    clickExport();

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith("Export failed. Try again.");
    expect(anchors).toHaveLength(0);
  });

  it("shows a toast when there is no canvas to export", async () => {
    const { container } = renderToolbarWithoutCanvas();
    expect(container.querySelector(".react-flow__viewport")).toBeNull();

    clickExport();

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1));
    // Same wording as the frame export: an "Export failed: ..." sentence naming the canvas.
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(expect.stringMatching(/^Export failed: .*canvas/i));
    expect(toPng).not.toHaveBeenCalled();
  });

  it("crops the image to every visible node plus a 40 px margin", async () => {
    // Nodes span x -200..2200 and y -150..1600; with the margin the image is
    // 2480 x 1830 starting at (-240, -190), so a small graph stays at zoom 1.
    renderToolbar(SPREAD_NODES);

    clickExport();

    const { options } = await exportCall();
    expect({ width: options.width, height: options.height }).toEqual({ width: 2480, height: 1830 });
    const { x, y, zoom } = crop(options);
    expect({ x, y, zoom }).toEqual({ x: 240, y: 190, zoom: 1 });
  });

  it("exports the same crop after the canvas is panned and zoomed", async () => {
    renderToolbar(SPREAD_NODES, { x: 640, y: -320, zoom: 0.5 });

    clickExport();

    const { options } = await exportCall();
    expect({ width: options.width, height: options.height }).toEqual({ width: 2480, height: 1830 });
    const { x, y, zoom } = crop(options);
    expect({ x, y, zoom }).toEqual({ x: 240, y: 190, zoom: 1 });
  });

  it("leaves a hidden node out of the crop", async () => {
    // The visible node alone gives 180 x 130 at (40, 40); counting the hidden
    // node at x 5000 would stretch the image past 5000 px.
    renderToolbar([sized("visible", 0, 0, 100, 50), sized("hidden", 5000, 4000, 300, 300, true)]);

    clickExport();

    const { options } = await exportCall();
    expect({ width: options.width, height: options.height }).toEqual({ width: 180, height: 130 });
    const { x, y, zoom } = crop(options);
    expect({ x, y, zoom }).toEqual({ x: 40, y: 40, zoom: 1 });
  });

  it("scales a large graph down so the longest side is 8192 px", async () => {
    // Nodes span x -200..20200 and y -100..10060; with the margin the crop is
    // 20480 x 10240, four times the 8192 px limit on its longest side.
    renderToolbar([sized("start", -200, -100, 100, 100), sized("end", 20100, 9960, 100, 100)]);

    clickExport();

    const { options } = await exportCall();
    expect({ width: options.width, height: options.height }).toEqual({ width: 8192, height: 4096 });
    const { x, y, zoom } = crop(options);
    expect(x).toBeCloseTo(96, 1);
    expect(y).toBeCloseTo(56, 1);
    expect(zoom).toBeCloseTo(0.4, 4);
  });

  it("reports an empty graph and does not call the encoder", async () => {
    renderToolbar([]);

    clickExport();

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith(EMPTY_GRAPH_TOAST));
    expect(toPng).not.toHaveBeenCalled();
    expect(anchors).toHaveLength(0);
  });

  it("treats a graph whose nodes are all hidden as empty", async () => {
    renderToolbar([sized("hidden", 0, 0, 100, 50, true)]);

    clickExport();

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith(EMPTY_GRAPH_TOAST));
    expect(toPng).not.toHaveBeenCalled();
  });

  // FE-224: the graph toolbar carries a Rearrange button that hands the layout work to the canvas.
  // The prop is optional today, so the component is read through a cast that names it.
  it("offers a Rearrange button that asks the canvas to lay the graph out again", () => {
    const onRearrange = vi.fn();
    const RearrangeToolbar = GraphToolbar as unknown as (
      props: { canEditStructure?: boolean; onRearrange?: () => void },
    ) => null;
    render(
      <ReactFlowProvider>
        <div style={{ width: 1200, height: 800 }}>
          <ReactFlow nodes={ONE_NODE} edges={[]} />
          <RearrangeToolbar canEditStructure={false} onRearrange={onRearrange} />
        </div>
      </ReactFlowProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /rearrange/i }));

    expect(onRearrange).toHaveBeenCalledTimes(1);
  });
});
