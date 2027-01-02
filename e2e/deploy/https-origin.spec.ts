import { expect, test } from "@playwright/test";
import { actor } from "../fixtures/actors";

test.describe("production Compose over HTTPS", () => {
  test("signs in and stays signed in across a reload, and the page calls no other origin", async ({ page, baseURL }) => {
    expect(baseURL, "the deploy project runs against a base URL").toBeTruthy();
    const origin = new URL(baseURL!).origin;
    expect(origin, "the deploy origin is HTTPS").toMatch(/^https:\/\//);

    const foreign: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if ((url.protocol === "http:" || url.protocol === "https:") && url.origin !== origin) {
        foreign.push(request.url());
      }
    });

    const credentials = actor("systemAdmin");
    await page.goto("/login");
    await expect(page, "sign-in is served over HTTPS").toHaveURL(/^https:\/\//);
    expect(
      await page.evaluate(() => window.isSecureContext),
      "the browser treats the origin as a secure context",
    ).toBe(true);

    await page.locator("#login-username").fill(credentials.username);
    await page.locator("#login-password").fill(credentials.password);
    await page.locator("#login-submit").click();
    await expect(page.getByRole("link", { name: /^users$/i })).toBeVisible({ timeout: 15_000 });

    await page.reload();
    await expect(page.getByRole("link", { name: /^users$/i })).toBeVisible({ timeout: 15_000 });
    await expect(page, "the reload stayed signed in").not.toHaveURL(/\/login$/);

    expect(foreign, "the page called no origin other than its own").toEqual([]);
  });
});
