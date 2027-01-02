import { expect, test } from "@playwright/test";
import { containerNetworks, containerPortFor, dockerOrThrow } from "./stack";

const RESOLVE_SHARE_LINK = "/api/v1/share-links/resolve";
const INVALID_BODY = JSON.stringify({ token: "not-a-share-token" });

/**
 * The anonymous share-link resolver allows 30 requests a minute per caller address. The API must
 * keep the address the proxy forwarded for this client, not one the client put in an
 * X-Forwarded-For or CF-Connecting-IP header: spending that budget under those claims must keep
 * it spent, while another container of the stack, arriving through the same proxy, has its own.
 */
test("a client-sent X-Forwarded-For or CF-Connecting-IP does not change the address the API sees", async ({ request, baseURL }) => {
  expect(baseURL, "the deploy project runs against a base URL").toBeTruthy();
  const site = new URL(baseURL!);
  const sitePort = site.port || (site.protocol === "https:" ? "443" : "80");

  const attempt = async (headers: Record<string, string>) => (
    await request.post(RESOLVE_SHARE_LINK, { headers, data: { token: "not-a-share-token" } })
  ).status();

  // The same request from another container of the stack, through the proxy: the connection goes
  // to the proxy's address on the shared network while the HTTP Host stays the one of the origin,
  // so routing and host filtering see a normal request from a second client address.
  const fromAnotherContainer = () => {
    const backendNetworks = containerNetworks("backend");
    const shared = containerNetworks("proxy").find((proxy) =>
      backendNetworks.some((backend) => backend.network === proxy.network),
    );
    if (!shared) throw new Error("the proxy and the backend share no network");
    const internalPort = containerPortFor("proxy", sitePort) ?? "443";
    const output = dockerOrThrow([
      "run", "--rm", "--network", shared.network, "curlimages/curl:8.12.1",
      "--silent", "--output", "/dev/null", "--write-out", "%{http_code}",
      "--insecure", "--request", "POST",
      "--header", "Content-Type: application/json",
      "--data", INVALID_BODY,
      "--connect-to", `${site.hostname}:${sitePort}:${shared.address}:${internalPort}`,
      `${site.origin}${RESOLVE_SHARE_LINK}`,
    ]);
    return Number(output.trim());
  };

  let probe = { xff: 0, cfConnectingIp: 0, anotherContainer: 0 };
  // A second round covers a rate-limit window that happens to roll over mid-test; a spoofed
  // header fails both rounds the same way.
  for (let round = 0; round < 2; round += 1) {
    let exhausted = false;
    for (let count = 0; count < 40 && !exhausted; count += 1) {
      exhausted = (await attempt({ "X-Forwarded-For": "203.0.113.10" })) === 429;
    }
    expect(exhausted, "the API rate limiter counted the burst against one address").toBe(true);

    probe = {
      xff: await attempt({ "X-Forwarded-For": "198.51.100.77" }),
      cfConnectingIp: await attempt({ "CF-Connecting-IP": "198.51.100.78" }),
      anotherContainer: fromAnotherContainer(),
    };
    if (probe.xff === 429 && probe.cfConnectingIp === 429 && probe.anotherContainer === 404) break;
  }

  expect(probe.xff, "a second claimed X-Forwarded-For shares the spent budget").toBe(429);
  expect(probe.cfConnectingIp, "a client-sent CF-Connecting-IP is ignored in the local variant").toBe(429);
  expect(probe.anotherContainer, "another container through the same proxy has its own budget").toBe(404);
});
