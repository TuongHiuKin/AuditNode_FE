import { expect, test } from "@playwright/test";
import { loginAs } from "../../fixtures/actors";
import { crossBrowserGaps } from "../../fixtures/cross-browser";

/**
 * Two tabs reloading at once used to race on the same refresh cookie. Only one exchange can
 * succeed — a refresh token is single-use — and the loser looks exactly like a replay, so the
 * API revoked the whole family and both tabs were signed out. The fix queues refreshes through
 * a Web Lock; this test is the browser-level proof that queuing works.
 */
test.describe("Concurrent session restore", () => {
  test("two tabs reloading together both stay signed in", async ({ page, context, browserName }) => {
    test.skip(browserName === "webkit", crossBrowserGaps.concurrentSessionRestore);
    await loginAs(page, "owner");

    const second = await context.newPage();
    await second.goto("/inventory/servers");
    // Same cookies, same origin: the second tab is already authenticated without a new login.
    await expect(second.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15_000 });

    // Reload both at the same instant. Without the lock the two restoreSession calls hit
    // /auth/refresh concurrently with one cookie.
    await Promise.all([page.reload(), second.reload()]);

    // Signed in means the app shell rendered past the login form, not merely that the page
    // responded: a revoked session shows the login screen.
    await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 20_000 });
    await expect(second.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 20_000 });

    // Still usable, not merely rendered: the authenticated shell loads the inventory table.
    await page.goto("/inventory/servers");
    await expect(page.locator("tbody tr").first()).toBeVisible({ timeout: 20_000 });
    await second.close();
  });
});
