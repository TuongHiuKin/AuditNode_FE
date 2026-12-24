import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compiledStylesheet, mountStylesheet, px } from "./support/tailwindTheme";

/**
 * `max-w-sm`, `max-w-md` and `max-w-lg` mean the container widths of the Tailwind scale (24rem,
 * 28rem, 32rem). The theme defines spacing tokens with the same names, and while they exist the
 * three width utilities compile to 8px, 16px and 32px instead: the hint of an empty topology map
 * breaks after every word and a modal card collapses to 16px.
 *
 * The measurement is taken from the stylesheet the app imports, compiled by the same compiler the
 * build uses, and read back with `getComputedStyle` on a jsdom element carrying the class.
 */
const CONTAINER_SCALE = [
  { utility: "max-w-sm", container: "sm", minPx: 24 * 16 },
  { utility: "max-w-md", container: "md", minPx: 28 * 16 },
  { utility: "max-w-lg", container: "lg", minPx: 32 * 16 },
];

/** The four places on main that ask for a container width and are still open on this branch. */
const PLACES = [
  { file: "src/app/pages/AdminUserDetail.tsx", utility: "max-w-md", minPx: 28 * 16 },
  { file: "src/shared/auth/ProtectedRoute.tsx", utility: "max-w-md", minPx: 28 * 16 },
  { file: "src/features/dependency-graph/components/TopologyEmptyState.tsx", utility: "max-w-sm", minPx: 24 * 16 },
  { file: "src/features/inventory/components/BulkImportModal.tsx", utility: "max-w-lg", minPx: 32 * 16 },
];

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function measureMaxWidth(utility: string): Promise<number> {
  const css = await compiledStylesheet([utility]);
  cleanups.push(mountStylesheet(css));
  const probe = document.createElement("div");
  probe.className = utility;
  document.body.appendChild(probe);
  return px(getComputedStyle(probe).maxWidth);
}

const widthUtilitiesIn = (source: string): string[] =>
  Array.from(new Set(source.match(/\bmax-w-(sm|md|lg)\b/g) ?? []));

describe("named width utilities", () => {
  it("compile to the container scale, never to the spacing tokens", async () => {
    const report: string[] = [];
    for (const { utility, minPx } of CONTAINER_SCALE) {
      const measured = await measureMaxWidth(utility);
      if (!(measured >= minPx)) report.push(`${utility}: max-width ${measured}px, expected at least ${minPx}px`);
    }

    expect(report).toEqual([]);
  });

  it("give the four places that use them a container width", async () => {
    const sourceOf = (file: string) => readFileSync(path.resolve(process.cwd(), file), "utf8");
    const report: string[] = [];

    for (const place of PLACES) {
      const utilities = widthUtilitiesIn(sourceOf(place.file));
      if (!utilities.includes(place.utility)) {
        report.push(`${place.file}: no ${place.utility} class left (found ${utilities.join(", ") || "none"})`);
        continue;
      }
      const measured = await measureMaxWidth(place.utility);
      if (!(measured >= place.minPx)) {
        report.push(`${place.file}: ${place.utility} is ${measured}px wide, expected at least ${place.minPx}px`);
      }
    }

    expect(report).toEqual([]);
  });
});
