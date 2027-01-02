import { expect, test, type Request } from "@playwright/test";
import { actor } from "../fixtures/actors";

test.describe("production Compose over HTTPS", () => {
  test("signs in and stays signed in across a reload, and the page calls no other origin", async ({ page, baseURL }) => {
    expect(baseURL, "the deploy project runs against a base URL").toBeTruthy();
    const originUrl = new URL(baseURL!);
    expect(originUrl.origin, "the deploy origin is HTTPS").toMatch(/^https:\/\//);

    // A request the page's own Content-Security-Policy refused still reaches Playwright as a
    // request with a "csp" failure; every other request to another origin counts, and so does a
    // WebSocket to another host.
    const foreign = new Map<string, Request[]>();
    const foreignSockets: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin === originUrl.origin) return;
      const requests = foreign.get(request.url()) ?? [];
      requests.push(request);
      foreign.set(request.url(), requests);
    });
    page.on("websocket", (socket) => {
      if (new URL(socket.url()).host !== originUrl.host) foreignSockets.push(socket.url());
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

    const otherOrigins = [...foreign.entries()]
      .filter(([, requests]) => requests.some((request) => request.failure()?.errorText !== "csp"))
      .map(([url]) => url);
    expect(otherOrigins, "the page called no origin other than its own").toEqual([]);
    expect(foreignSockets, "the page opened no WebSocket to another origin").toEqual([]);
  });
});
