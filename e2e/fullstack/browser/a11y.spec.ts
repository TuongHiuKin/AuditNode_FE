import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { actor, loginAs, type E2EActorName } from "../../fixtures/actors";

/**
 * Only these levels are gated. Everything else is reported through the test annotation so it can
 * be triaged without turning the suite red for a colour-contrast hint.
 */
const BLOCKING = new Set(["serious", "critical"]);

const backend = process.env.E2E_BACKEND_URL ?? "http://localhost:15000";

type Session = { headers: Record<string, string>; user: { id: string } };

/** Sign in over the API, so a fixture can be made before the page under test is opened. */
async function loginApi(api: APIRequestContext, name: E2EActorName): Promise<Session> {
  const response = await api.post(`${backend}/api/v1/auth/login`, { data: actor(name) });
  expect(response.ok(), `${name} login`).toBeTruthy();
  const { accessToken } = await response.json() as { accessToken: string };
  const headers = { authorization: `Bearer ${accessToken}` };
  const me = await api.get(`${backend}/api/v1/auth/me`, { headers });
  expect(me.ok(), `${name} identity`).toBeTruthy();
  return { headers, user: await me.json() as { id: string } };
}

/**
 * The blocking rules each page is known to have today, so a new one fails the run and a fixed one
 * fails it too (its entry has to be deleted). Every entry needs an issue.
 */
const KNOWN: Record<string, string[]> = {
  // Empty: the axe scan gates every serious/critical rule on all nine pages. Add an entry only
  // together with an issue and a question, as FE#95 did while Q-013 was open.
};

/** A page is ready when the thing the spec is about has rendered, not after a fixed delay. */
async function waitForReady(page: Page, name: string, fixture = ""): Promise<void> {
  if (name === "sign-in") await expect(page.locator("#login-password")).toBeVisible({ timeout: 20_000 });
  if (name === "register") await expect(page.locator("input[type=password]").first()).toBeVisible({ timeout: 20_000 });
  if (name === "inventory") await expect(page.locator("table")).toBeVisible({ timeout: 20_000 });
  if (name === "topology") await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
  if (name === "dependency manager") await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });
  if (name === "admin users") await expect(page.locator("table")).toBeVisible({ timeout: 20_000 });
  // The row this scan recorded, not the page heading: the heading also renders while the list loads.
  if (name === "external services") await expect(page.getByRole("row", { name: new RegExp(fixture) })).toBeVisible({ timeout: 20_000 });
  // The user's name replaces the loading placeholder only once that user's catalog has arrived.
  if (name === "admin user detail") await expect(page.getByRole("heading", { name: fixture, exact: true })).toBeVisible({ timeout: 20_000 });
  // The first shared resource: present only after the link resolves and the browse returns rows.
  if (name === "shared catalog") await expect(page.getByText(fixture, { exact: true })).toBeVisible({ timeout: 20_000 });
}

/** The one serious/critical gate every page uses: no new rule, and no fixed rule left in KNOWN. */
function expectGate(name: string, seen: string[]) {
  const known = KNOWN[name] ?? [];
  expect(seen.filter((rule) => !known.includes(rule)), "new blocking rules").toEqual([]);
  expect(known.filter((rule) => !seen.includes(rule)), "rules fixed - drop them from KNOWN").toEqual([]);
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

  test("external services has no new serious or critical violations", async ({ page, request }) => {
    const owner = await loginApi(request, "owner");
    const name = `a11y service ${Date.now()}`;
    const created = await request.post(`${backend}/api/v1/external-services`, {
      headers: owner.headers,
      data: { name, kind: "API", environment: "E2E" },
    });
    expect(created.status(), "service fixture").toBe(201);
    const { id } = await created.json() as { id: string };

    try {
      await loginAs(page, "owner");
      await page.goto("/external-services");
      await waitForReady(page, "external services", name);

      expectGate("external services", await blockingRules(page, "external services"));
    } finally {
      const removed = await request.delete(`${backend}/api/v1/external-services/${id}`, { headers: owner.headers });
      expect([204, 404]).toContain(removed.status());
    }
  });

  test("admin user detail has no new serious or critical violations", async ({ page, request }) => {
    // A real user id, whose catalog the stack's own fixtures fill, so every section renders data.
    const owner = await loginApi(request, "owner");
    const username = actor("owner").username;

    await loginAs(page, "systemAdmin");
    await page.goto(`/admin/users/${owner.user.id}`);
    await waitForReady(page, "admin user detail", username);

    expectGate("admin user detail", await blockingRules(page, "admin user detail"));
  });

  test("shared catalog has no new serious or critical violations", async ({ browser, request }) => {
    test.setTimeout(90_000);
    const owner = await loginApi(request, "owner");

    // The seeded label the owner shares, and one resource it contains: the scan needs real rows.
    const labelsResponse = await request.get(
      `${backend}/api/v1/labels?view=mine&limit=100&labelKey=scope&labelValue=shared`, { headers: owner.headers });
    expect(labelsResponse.status()).toBe(200);
    const label = (await labelsResponse.json() as { items: { id: string; ownerUserId: string; key: string; value: string }[] }).items
      .find((item) => item.ownerUserId === owner.user.id && item.key === "scope" && item.value === "shared");
    expect(label, "shared label fixture").toBeDefined();

    const serversResponse = await request.get(`${backend}/api/v1/servers?view=mine&limit=100`, { headers: owner.headers });
    expect(serversResponse.status()).toBe(200);
    const server = (await serversResponse.json() as { items: { hostname: string }[] }).items
      .find((item) => item.hostname === "e2e-shared-primary");
    expect(server, "shared server fixture").toBeDefined();

    const links = `/api/v1/labels/${label!.id}/share-links`;
    const create = await request.post(`${backend}${links}`, {
      headers: owner.headers,
      data: { expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() },
    });
    expect(create.status()).toBe(201);
    const link = await create.json() as { grantId: string; token: string; version: number };

    try {
      // A fresh context, so the share page is scanned with no session and no cached catalog.
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        await page.goto(`/shared#token=${encodeURIComponent(link.token)}`);
        await waitForReady(page, "shared catalog", server!.hostname);

        expectGate("shared catalog", await blockingRules(page, "shared catalog"));
      } finally {
        await context.close();
      }
    } finally {
      const revoke = await request.delete(`${backend}${links}/${link.grantId}?version=${link.version}`, {
        headers: owner.headers,
      });
      expect([204, 404]).toContain(revoke.status());
    }
  });
});
