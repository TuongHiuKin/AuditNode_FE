import { readFileSync } from "node:fs";
import path from "node:path";
import { compile } from "@tailwindcss/node";

/**
 * Measures the application's own stylesheet instead of a copy of it.
 *
 * `src/styles/index.css` is compiled with the same Tailwind compiler the Vite plugin uses, the
 * output is mounted into the jsdom document, and a value the browser would compute for a class
 * is then read back with `getComputedStyle`. A theme token that shadows a width utility or a
 * disabled control that loses its contrast therefore shows up in the unit suite.
 */
const stylesDir = path.resolve(process.cwd(), "src/styles");
const entry = path.join(stylesDir, "index.css");

/** The stylesheet the app imports in `src/main.tsx`, built for the classes a test asks about. */
export async function compiledStylesheet(candidates: string[]): Promise<string> {
  const css = readFileSync(entry, "utf8");
  const compiler = await compile(css, {
    base: stylesDir,
    from: entry,
    onDependency: () => {},
  });
  return compiler.build(candidates);
}

/** Mounts compiled CSS for one test and returns the function that unmounts it again. */
export function mountStylesheet(css: string): () => void {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);
  return () => style.remove();
}

/** The class names one element carries, as Tailwind candidates. */
export function classCandidates(element: Element): string[] {
  return Array.from(element.classList);
}

/** Every class an element and its ancestors carry, so the stylesheet covers what it inherits. */
export function classCandidatesWithAncestors(element: Element): string[] {
  const found = new Set<string>();
  for (let node: Element | null = element; node; node = node.parentElement) {
    for (const name of Array.from(node.classList)) found.add(name);
  }
  return Array.from(found);
}

/** Reads a computed length such as `448px` or `28rem` as pixels. */
export function px(value: string): number {
  const match = /^(-?[0-9.]+)(px|rem)?$/.exec(value.trim());
  if (!match) return Number.NaN;
  const amount = Number(match[1]);
  return match[2] === "rem" ? amount * 16 : amount;
}

export type Rgb = { r: number; g: number; b: number };

function clamp(value: number): number {
  return Math.min(255, Math.max(0, value));
}

function linearToSrgb(channel: number): number {
  const c = Math.min(1, Math.max(0, channel));
  return clamp((c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055) * 255);
}

/** oklch(L C H) in the sRGB space a browser paints. */
function oklchToRgb(lightness: number, chroma: number, hueDegrees: number): Rgb {
  const hue = (hueDegrees * Math.PI) / 180;
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);
  const l_ = lightness + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = lightness - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = lightness - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  return {
    r: linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  };
}

/** Reads a computed colour: `rgb()`, `rgba()`, `#rrggbb` or `oklch()`. */
export function toRgb(value: string): Rgb {
  const text = value.trim();

  const oklch = /^oklch\(\s*([0-9.]+%?)\s+([0-9.]+)\s+([0-9.]+)(?:deg)?\s*(?:\/\s*[0-9.]+)?\s*\)$/i.exec(text);
  if (oklch) {
    const lightness = oklch[1].endsWith("%") ? Number(oklch[1].slice(0, -1)) / 100 : Number(oklch[1]);
    return oklchToRgb(lightness, Number(oklch[2]), Number(oklch[3]));
  }

  const rgb = /^rgba?\(\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)/i.exec(text);
  if (rgb) return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]) };

  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
  if (hex) {
    const digits = hex[1].length === 3
      ? hex[1].split("").map((d) => d + d).join("")
      : hex[1];
    return {
      r: parseInt(digits.slice(0, 2), 16),
      g: parseInt(digits.slice(2, 4), 16),
      b: parseInt(digits.slice(4, 6), 16),
    };
  }

  throw new Error(`unsupported colour value: ${value}`);
}

/** WCAG relative luminance of an sRGB colour. */
export function relativeLuminance({ r, g, b }: Rgb): number {
  const [rl, gl, bl] = [r, g, b].map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
}

/** WCAG contrast ratio between two opaque colours. */
export function contrastRatio(foreground: Rgb, background: Rgb): number {
  const light = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const dark = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (light + 0.05) / (dark + 0.05);
}

/** `colour` painted at `alpha` over `backdrop`, the way an element opacity composites it. */
export function blend(colour: Rgb, backdrop: Rgb, alpha: number): Rgb {
  return {
    r: colour.r * alpha + backdrop.r * (1 - alpha),
    g: colour.g * alpha + backdrop.g * (1 - alpha),
    b: colour.b * alpha + backdrop.b * (1 - alpha),
  };
}

/** Reads a custom property from the `:root` block of the application's own theme. */
export function themeToken(name: string): string {
  const css = readFileSync(path.join(stylesDir, "theme.css"), "utf8");
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(css);
  if (!match) throw new Error(`${name} is not defined in src/styles/theme.css`);
  return match[1].trim();
}
