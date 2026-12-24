import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SubToolbar } from "@/features/dependency-graph/components/SubToolbar";
import {
  blend,
  classCandidatesWithAncestors,
  compiledStylesheet,
  contrastRatio,
  mountStylesheet,
  toRgb,
} from "./support/tailwindTheme";

/**
 * While the dependency graph of a scope is still being read, the Save button is disabled
 * (`canSaveGraph === false`). The shared Button renders a disabled primary button at 70% opacity,
 * which blends its label into its fill: the label of the disabled Save button measured 3.89:1 on
 * main, under the 4.5:1 the accessibility scan gates, so the a11y spec failed whenever the scan
 * ran before the graph had loaded and passed when it ran after.
 *
 * The contrast is measured from the stylesheet the app ships, on the button the page renders.
 */
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
  vi.restoreAllMocks();
});

describe("disabled controls while the dependency graph loads", () => {
  it("keeps the label of the disabled Save button at 4.5:1 or more", async () => {
    const { container } = render(
      <div className="bg-background">
        <SubToolbar onAutoMap={vi.fn()} canEditGraph canAddNodes canSaveGraph={false} />
      </div>,
    );

    const save = screen.getByRole("button", { name: /Save Network State/ });
    expect(save).toBeDisabled();

    const page = container.firstElementChild as HTMLElement;
    const css = await compiledStylesheet(classCandidatesWithAncestors(save));
    cleanups.push(mountStylesheet(css));

    const style = getComputedStyle(save);
    const opacity = Number(style.opacity || "1");
    const backdrop = toRgb(getComputedStyle(page).backgroundColor);
    const fill = blend(toRgb(style.backgroundColor), backdrop, opacity);
    const label = blend(toRgb(style.color), backdrop, opacity);
    const ratio = contrastRatio(label, fill);

    expect(
      Number(ratio.toFixed(2)),
      `the disabled Save button measures ${ratio.toFixed(2)}:1 (opacity ${opacity})`,
    ).toBeGreaterThanOrEqual(4.5);
  });
});
