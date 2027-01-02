import { expect, test } from "@playwright/test";

const RESOLVE_SHARE_LINK = "/api/v1/share-links/resolve";

/**
 * The anonymous share-link resolver allows 30 requests a minute per caller address. The API must
 * keep the address the proxy forwarded for this client, not one the client puts in its own
 * X-Forwarded-For header: spending that budget under one claimed address must keep it spent under
 * a different claim.
 */
test("a client-sent X-Forwarded-For does not change the address the API sees", async ({ request }) => {
  const attempt = async (claimedFor: string) => (
    await request.post(RESOLVE_SHARE_LINK, {
      headers: { "X-Forwarded-For": claimedFor },
      data: { token: "not-a-share-token" },
    })
  ).status();

  let probe = 0;
  // A second round covers a rate-limit window that happens to roll over between the burst and
  // the probe; a spoofed header fails both rounds the same way.
  for (let round = 0; round < 2 && probe !== 429; round += 1) {
    let exhausted = false;
    for (let count = 0; count < 40 && !exhausted; count += 1) {
      exhausted = (await attempt("203.0.113.10")) === 429;
    }
    expect(exhausted, "the API rate limiter counted the burst against one address").toBe(true);
    probe = await attempt("198.51.100.77");
  }

  expect(probe, "a second claimed address shares the spent budget instead of opening a new one").toBe(429);
});
