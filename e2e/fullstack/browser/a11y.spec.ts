import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { loginAs } from "../../fixtures/actors";

/**
 * Only these levels are gated. Everything else is reported through the test annotation so it can
 * be triaged without turning the suite red for a colour-contrast hint.
 */
const BLOCKING = new Set(["serious", "critical"]);

/**
 * The blocking rules each page is known to have today, so a new one fails the run and a fixed one
 * fails it too (its entry has to be deleted). Every entry needs an issue.
 */
const KNOWN: Record<string, string[]> = {
  "sign-in": ["color-contrast"], // FE#95
  register: ["color-contrast"], // FE#95
  inventory: ["button-name", "color-contrast", "label-content-name-mismatch", "select-name"], // FE#95
  topology: ["button-name", "color-contrast", "label-content-name-mismatch"], // FE#95
  "dependency manager": ["button-name", "color-contrast", "label-content-name-mismatch", "scrollable-region-focusable"], // FE#95
  "admin users": ["color-contrast", "label-content-name-mismatch"], // FE#95
};

/** A page is ready when the thing the spec is about has rendered, not after a fixed delay. */
async function waitForReady(page: Page, name: string): Promise<void> {
  if (name === "sign-in") await expect(page.locator("#login-password")).toBeVisible({ timeout: 20_000 });
  if (name === "register") await expect(page.locator("input[type=password]").first()).toBeVisible({ timeout: 20_000 });
  if (name === "inventory") await expect(page.locator("table")).toBeVisible({ timeout: 20_000 });
  if (name === "topology") await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
  if (name === "dependency manager") await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
  if (name === "admin users") await expect(page.locator("table")).toBeVisible({ timeout: 20_000 });
}

async function blockingRules(page: Page, name: string) {
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter((violation) => BLOCKING.has(violation.impact ?? ""));
  const rest = results.violations.filter((violation) => !BLOCKING.has(violation.impact ?? ""));

  const describe = (violations: typeof results.violations) => violations
    .map((violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s)`);

  test.info().annotations.push({
    type: "a11y",
    description: `${name}: ${describe(rest).join("; ") || "no non-blocking violations"}`,
  });

  return blocking.map((violation) => violation.id).sort();
}

test.describe("Accessibility scan", () => {
  /** Signed-out pages get a fresh context, because a signed-in user is redirected away. */
  test("sign-in has no new serious or critical violations", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto("/login");
    await waitForReady(page, "sign-in");

    const seen = await blockingRules(page, "sign-in");
    await context.close();

    const known = KNOWN["sign-in"] ?? [];
    expect(seen.filter((rule) => !known.includes(rule)), "new blocking rules").toEqual([]);
    expect(known.filter((rule) => !seen.includes(rule)), "rules fixed - drop them from KNOWN").toEqual([]);
  });

  test("register has no new serious or critical violations", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto("/register");
    await waitForReady(page, "register");

    const seen = await blockingRules(page, "register");
    await context.close();

    const known = KNOWN.register ?? [];
    expect(seen.filter((rule) => !known.includes(rule)), "new blocking rules").toEqual([]);
    expect(known.filter((rule) => !seen.includes(rule)), "rules fixed - drop them from KNOWN").toEqual([]);
  });

  for (const entry of [
    { name: "inventory", path: "/inventory/servers" },
    { name: "topology", path: "/topology" },
    { name: "dependency manager", path: "/dependency-manager" },
    { name: "admin users", path: "/admin/users", as: "systemAdmin" },
  ] as const) {
    test(`${entry.name} has no new serious or critical violations`, async ({ page }) => {
      // `loginAs` lands on the inventory page, so the target route is a second navigation.
      await loginAs(page, entry.as ?? "owner", "/inventory/servers");
      await page.goto(entry.path);
      await waitForReady(page, entry.name);

      const seen = await blockingRules(page, entry.name);
      const known = KNOWN[entry.name] ?? [];
      expect(seen.filter((rule) => !known.includes(rule)), "new blocking rules").toEqual([]);
      expect(known.filter((rule) => !seen.includes(rule)), "rules fixed - drop them from KNOWN").toEqual([]);
    });
  }
});
