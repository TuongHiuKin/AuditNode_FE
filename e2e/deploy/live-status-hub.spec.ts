import { expect, test } from "@playwright/test";
import { proxyLog, signIn } from "./stack";

/** A log line for the hub itself, not for its `/hub/negotiate` request. */
const HUB_REQUEST_LINE = /\/api\/v1\/probe-status\/hub(?=[\s?"])/;

test("the live status channel opens as a WebSocket and the proxy log keeps the token out", async ({ page }) => {
  const sockets: string[] = [];
  page.on("websocket", (socket) => sockets.push(socket.url()));

  await signIn(page);

  await expect.poll(
    () => sockets.find((url) => url.includes("/api/v1/probe-status/hub")),
    { timeout: 20_000, message: "the live status hub opened a socket" },
  ).toBeTruthy();
  const hubUrl = new URL(sockets.find((url) => url.includes("/api/v1/probe-status/hub"))!);
  expect(hubUrl.protocol, "the hub used WebSocket, not long polling").toBe("wss:");
  expect(hubUrl.searchParams.get("access_token"), "the handshake carries the token in its query string").toBeTruthy();

  // The proxy writes the access line when the request ends, so end the channel before reading it.
  await page.close();

  await expect.poll(
    () => proxyLog().split(/\r?\n/).some((line) => HUB_REQUEST_LINE.test(line)),
    { timeout: 20_000, message: "the proxy logged the hub request" },
  ).toBe(true);

  const log = proxyLog();
  const hubLines = log.split(/\r?\n/).filter((line) => line.includes("/api/v1/probe-status/hub"));
  expect(hubLines.length, "the proxy log holds the hub path").toBeGreaterThan(0);
  for (const line of hubLines) {
    expect(line, "the hub log line carries no query string").not.toContain("?");
    expect(line, "the hub log line carries no access token").not.toContain("access_token");
  }
  expect(log, "the access token is absent from the whole proxy log").not.toContain("access_token");
});
