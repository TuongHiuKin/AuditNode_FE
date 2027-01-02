import { expect, test } from "@playwright/test";
import { actor } from "../fixtures/actors";
import { recreateService, waitForPostgres } from "./stack";

test("recreating the containers keeps the data and a list cursor from before the restart", async ({ request }) => {
  // Recreating postgres, waiting for it and recreating the API takes more than the default 30 s.
  test.setTimeout(240_000);

  const login = await request.post("/api/v1/auth/login", { data: actor("systemAdmin") });
  expect(login.status(), "precondition: sign-in").toBe(200);
  const { accessToken } = await login.json() as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };

  const suffix = Date.now().toString(36);
  const datacenter = await request.post("/api/v1/datacenters", {
    headers,
    data: { name: `deploy-restart-${suffix}`, location: "E2E" },
  });
  expect(datacenter.status(), "precondition: datacenter").toBe(200);
  const { id: datacenterId } = await datacenter.json() as { id: string };

  const hostnames = [`restart-${suffix}-a`, `restart-${suffix}-b`];
  for (const [index, hostname] of hostnames.entries()) {
    const server = await request.post("/api/v1/servers", {
      headers,
      data: {
        datacenterId,
        ipAddress: `10.249.${index}.${Math.floor(Math.random() * 200) + 20}`,
        hostname,
        osType: "Linux",
        environment: "Development",
        status: "Active",
        labels: [],
      },
    });
    expect(server.status(), `precondition: server ${hostname}`).toBe(201);
  }

  const firstPage = await request.get("/api/v1/servers?limit=1", { headers });
  expect(firstPage.status(), "precondition: first page").toBe(200);
  const first = await firstPage.json() as { items: Array<{ id: string }>; nextCursor: string | null };
  expect(first.items).toHaveLength(1);
  expect(first.nextCursor, "the first page carries a cursor to the next page").toBeTruthy();

  // New containers from the Compose files, same named volumes; the proxy stays up, so it has to
  // find the backend's new address as well.
  recreateService("postgres");
  await waitForPostgres();
  recreateService("backend");
  await expect.poll(
    async () => (await request.get("/api/v1/auth/me")).status(),
    { timeout: 120_000, message: "the proxy answers again through the recreated backend" },
  ).toBe(401);

  const afterRecreate = await request.get("/api/v1/servers?limit=100", { headers });
  expect(afterRecreate.status(), "the access token still works after the restart").toBe(200);
  const listed = await afterRecreate.json() as { items: Array<{ hostname: string }> };
  const listedHostnames = listed.items.map((item) => item.hostname);
  for (const hostname of hostnames) {
    expect(listedHostnames, `${hostname} survived the restart`).toContain(hostname);
  }

  const secondPage = await request.get(
    `/api/v1/servers?limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`,
    { headers },
  );
  expect(secondPage.status(), "the cursor from before the restart still decrypts").toBe(200);
  const second = await secondPage.json() as { items: Array<{ id: string }> };
  expect(second.items).toHaveLength(1);
  expect(second.items[0].id, "the cursor resumes at the following server").not.toBe(first.items[0].id);
});
