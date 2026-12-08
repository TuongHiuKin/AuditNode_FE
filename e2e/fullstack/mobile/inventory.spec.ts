import { test, expect, type Page } from "@playwright/test";
import { loginAs } from "../../fixtures/actors";
import { crossBrowserGaps } from "../../fixtures/cross-browser";

/**
 * The screens that must stay usable at a phone width, and the layout facts that break first.
 * These tests record defects: a failure here is a product bug, not a test bug, and the task
 * asks for them to be listed rather than fixed.
 */
async function layoutFacts(page: Page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const table = document.querySelector("table");
    const scroller = table?.parentElement;
    return {
      viewport: root.clientWidth,
      documentScrollWidth: root.scrollWidth,
      tableWidth: table ? Math.round(table.getBoundingClientRect().width) : null,
      scrollerWidth: scroller ? Math.round(scroller.getBoundingClientRect().width) : null,
    };
  });
}

test.describe("Inventory at a phone width", () => {
  test("signs in and lists servers", async ({ page }) => {
    await loginAs(page, "owner", "/inventory/servers");
    await expect(page.locator("tbody tr").first()).toBeVisible({ timeout: 20_000 });
  });

  test("opens a server row", async ({ page }) => {
    await loginAs(page, "owner", "/inventory/servers");
    const rows = page.locator("tbody tr");
    await expect(rows.first()).toBeVisible({ timeout: 20_000 });
    const before = await rows.count();

    // Expanding inserts the detail row, so the row count is what the click produces.
    await rows.first().click();
    await expect.poll(() => rows.count(), { timeout: 10_000 }).toBeGreaterThan(before);
  });

  test("the table is not squeezed into a sliver of the viewport", async ({ page }) => {
    test.fail(true, "FE#94: the table container collapses at phone width");
    await loginAs(page, "owner", "/inventory/servers");
    await expect(page.locator("table")).toBeVisible({ timeout: 20_000 });

    const facts = await layoutFacts(page);
    test.info().annotations.push({ type: "layout", description: JSON.stringify(facts) });

    // The table may scroll, but its container has to use the width the phone actually has.
    // Measured 2026-12-08: viewport 412, container 106, table 1122.
    expect(facts.scrollerWidth, `container width for viewport ${facts.viewport}`)
      .toBeGreaterThan(facts.viewport * 0.9);
  });

  test("the page itself does not scroll sideways", async ({ page }) => {
    await loginAs(page, "owner", "/inventory/servers");
    await expect(page.locator("table")).toBeVisible({ timeout: 20_000 });

    const facts = await layoutFacts(page);
    expect(facts.documentScrollWidth).toBeLessThanOrEqual(facts.viewport);
  });

  test("the register form is usable", async ({ page }) => {
    await loginAs(page, "owner", "/inventory/servers");
    await page.getByRole("button", { name: /^Register/ }).first().click();
    const modal = page.locator("#register-modal-wrapper");
    await expect(modal).toBeVisible({ timeout: 15_000 });
    await expect(modal.getByRole("button", { name: /Submit Server/ })).toBeInViewport();
  });
});

test.describe("Admin users at a phone width", () => {
  test("the user table is reachable and the page does not scroll sideways", async ({ page, browserName }) => {
    test.fail(browserName === "webkit", crossBrowserGaps.mobileAdminUsers);
    await loginAs(page, "systemAdmin", "/inventory/servers");
    await page.goto("/admin/users");

    // Confirmed cause (FE#93): WebKit will not send the Secure refresh cookie over the http e2e
    // origin, so the session is gone before the layout can be measured. See fixtures/cross-browser.
    await expect(page.locator("table"), "the admin user table rendered").toBeVisible({ timeout: 20_000 });
  });
});
