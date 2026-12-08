import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { loginAs } from "../../fixtures/actors";

/**
 * Only these levels fail the run. Everything else is reported through the test annotation so it
 * can be triaged without turning the suite red for a colour-contrast hint.
 */
const BLOCKING = new Set(["serious", "critical"]);

const PAGES = [
  { name: "sign-in", path: "/login", signIn: false },
  { name: "register", path: "/register", signIn: false },
  { name: "inventory", path: "/inventory/servers", signIn: true },
  { name: "topology", path: "/topology", signIn: true },
  { name: "dependency manager", path: "/dependency-manager", signIn: true },
] as const;

async function audit(page: Page, name: string) {
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter((violation) => BLOCKING.has(violation.impact ?? ""));
  const rest = results.violations.filter((violation) => !BLOCKING.has(violation.impact ?? ""));

  const describe = (violations: typeof results.violations) => violations
    .map((violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length} node(s)`);

  test.info().annotations.push({
    type: "a11y",
    description: `${name}: ${describe(rest).join("; ") || "no non-blocking violations"}`,
  });

  return describe(blocking);
}

test.describe("Accessibility scan", () => {
  for (const entry of PAGES) {
    test(`${entry.name} has no serious or critical violations`, async ({ page }) => {
      await loginAs(page, "owner", entry.signIn ? entry.path : "/inventory/servers");
      if (!entry.signIn) {
        await page.goto(entry.path);
      }
      await expect(page.locator("body")).toBeVisible();
      await page.waitForTimeout(500);

      const blocking = await audit(page, entry.name);
      expect(blocking, `${entry.name}: ${blocking.join("; ")}`).toEqual([]);
    });
  }

  test("admin users has no serious or critical violations", async ({ page }) => {
    await loginAs(page, "systemAdmin", "/inventory/servers");
    await page.goto("/admin/users");
    await expect(page.locator("body")).toBeVisible();
    await page.waitForTimeout(800);

    const blocking = await audit(page, "admin users");
    expect(blocking, `admin users: ${blocking.join("; ")}`).toEqual([]);
  });
});
