import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ReactFlow, type NodeTypes } from "@xyflow/react";
import { BoundaryFrameNode } from "@/features/dependency-graph/components/BoundaryFrameNode";

// The encoder is mocked: the only thing under test here is the colour handed to it.
vi.mock("html-to-image", () => ({ toPng: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toPng } from "html-to-image";

const FRAME_ID = "frame-1";
const PNG_DATA_URL = "data:image/png;base64,AAAA";

interface ToPngOptions {
  backgroundColor?: string;
  width?: number;
  height?: number;
  style?: Record<string, string>;
}

function InsideServer() {
  return <div>server</div>;
}

const nodeTypes = {
  boundaryFrame: BoundaryFrameNode,
  serverNode: InsideServer,
} as unknown as NodeTypes;

// A frame away from the origin: the crop transform moves the cloned viewport,
// so a colour set as CSS on that element would not cover the whole image.
const FRAME = { x: 640, y: 420, width: 600, height: 400 };

function renderFrame() {
  const nodes = [
    {
      id: FRAME_ID,
      type: "boundaryFrame",
      position: { x: FRAME.x, y: FRAME.y },
      width: FRAME.width,
      height: FRAME.height,
      initialWidth: FRAME.width,
      initialHeight: FRAME.height,
      style: { width: FRAME.width, height: FRAME.height },
      data: { name: "Server Room", canEditStructure: true },
      selected: true,
    },
    {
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

  return render(
    <div style={{ width: 1200, height: 800 }}>
      <ReactFlow
        nodes={nodes as never}
        edges={[]}
        nodeTypes={nodeTypes}
        defaultViewport={{ x: -500, y: -300, zoom: 2 }}
      />
    </div>
  );
}

async function exportFrame() {
  fireEvent.click(screen.getByRole("button", { name: /export/i }));
  await waitFor(() => expect(toPng).toHaveBeenCalledTimes(1));
  const [, options] = vi.mocked(toPng).mock.calls[0] as [HTMLElement, ToPngOptions];
  return options;
}

describe("BoundaryFrameNode export background", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(toPng).mockResolvedValue(PNG_DATA_URL);
  });

  afterEach(() => {
    const root = document.documentElement;
    root.style.removeProperty("--color-background");
    root.style.removeProperty("--background");
  });

  it("passes the theme background colour to the encoder", async () => {
    document.documentElement.style.setProperty("--color-background", "rgb(11, 14, 26)");
    renderFrame();

    const options = await exportFrame();

    // A canvas does not resolve var(), so the encoder has to get a real colour.
    expect(options.backgroundColor).toBe("rgb(11, 14, 26)");
  });

  it("resolves a token that points at another token", async () => {
    // `src/styles/theme.css:99` is `--color-background: var(--background)`.
    document.documentElement.style.setProperty("--color-background", "var(--background)");
    document.documentElement.style.setProperty("--background", "oklch(0.13 0.02 260)");
    renderFrame();

    const options = await exportFrame();

    expect(options.backgroundColor).toBe("oklch(0.13 0.02 260)");
  });

  it("never hands the encoder a var() string", async () => {
    document.documentElement.style.setProperty("--color-background", "var(--background)");
    renderFrame();

    const options = await exportFrame();

    expect(String(options.backgroundColor ?? "")).not.toContain("var(");
  });
});
