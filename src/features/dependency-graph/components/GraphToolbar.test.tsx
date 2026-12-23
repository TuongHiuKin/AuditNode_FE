import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ReactFlow, ReactFlowProvider } from "@xyflow/react";
import { GraphToolbar } from "@/features/dependency-graph/components/GraphToolbar";

// The encoder is mocked: the colour handed to it, the toast on failure and the
// download of the produced image are the only things under test here.
vi.mock("html-to-image", () => ({ toPng: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toPng } from "html-to-image";
import { toast } from "sonner";

const PNG_DATA_URL = "data:image/png;base64,AAAA";

interface ToPngOptions {
  backgroundColor?: string;
  style?: Record<string, string>;
}

// A real <ReactFlow> supplies the viewport the toolbar exports, and the
// provider supplies the store its <Controls> reads.
function renderToolbar() {
  return render(
    <ReactFlowProvider>
      <div style={{ width: 1200, height: 800 }}>
        <ReactFlow nodes={[]} edges={[]} />
        <GraphToolbar canEditStructure={false} />
      </div>
    </ReactFlowProvider>
  );
}

// No <ReactFlow> is rendered, so the page has no .react-flow__viewport to export.
function renderToolbarWithoutCanvas() {
  return render(
    <ReactFlowProvider>
      <GraphToolbar canEditStructure={false} />
    </ReactFlowProvider>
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
});
