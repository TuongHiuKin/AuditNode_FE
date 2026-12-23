/** The canvas ignores `var(...)`, and a tinted token must reach it resolved. */
const BACKGROUND_TOKEN = "--color-background";
const TRANSPARENT = "rgba(0, 0, 0, 0)";

/**
 * A canvas cannot resolve `var(...)`, so the background has to arrive as a colour.
 * The token resolves through `getComputedStyle`; when it is still a reference,
 * the element's own computed background is the next best real colour.
 */
export function resolveBackgroundColor(element: HTMLElement): string | undefined {
  const token = getComputedStyle(element).getPropertyValue(BACKGROUND_TOKEN).trim();
  if (token && !token.includes("var(")) return token;
  const rendered = getComputedStyle(element).backgroundColor;
  return rendered && rendered !== TRANSPARENT ? rendered : undefined;
}
