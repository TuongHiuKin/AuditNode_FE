import { expect, test, type APIRequestContext } from "@playwright/test";
import { actor, loginAs } from "../../fixtures/actors";

const backend = process.env.E2E_BACKEND_URL ?? "http://localhost:15000";

async function token(request: APIRequestContext, who: "systemAdmin" | "owner" | "viewer") {
  const response = await request.post(`${backend}/api/v1/auth/login`, { data: actor(who) });
  expect(response.status()).toBe(200);
  const body = await response.json() as { accessToken: string };
  return { Authorization: `Bearer ${body.accessToken}` };
}

test.describe("Administration console", () => {
  test("a SystemAdmin starts on the administration page and sees both navigation groups", async ({ page }) => {
    await loginAs(page, "systemAdmin");
    await expect(page).toHaveURL(/\/admin\/users$/);

    await expect(page.getByRole("link", { name: /^users$/i })).toBeVisible({ timeout: 15_000 });

    // An administrator reaches the administration pages and the work pages.
    await expect(page.getByText("Administration", { exact: true })).toBeVisible();
    await expect(page.getByText("Infrastructure", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: /^inventory$/i })).toBeVisible();
    await expect(page.getByRole("link", { name: /topology map/i })).toBeVisible();
    await expect(page.getByRole("link", { name: /^dependencies$/i })).toBeVisible();
    // External services is the third tab of Inventory now, not a sidebar entry.
    await expect(page.getByRole("link", { name: /external services/i })).toHaveCount(0);
  });

  test("an ordinary user starts on the inventory page and does not see the administration section", async ({ page }) => {
    await loginAs(page, "owner");
    await expect(page).toHaveURL(/\/inventory\/servers$/);

    await expect(page.getByRole("link", { name: /^inventory$/i })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("link", { name: /^users$/i })).toHaveCount(0);
    await expect(page.getByText("Administration", { exact: true })).toHaveCount(0);
  });

  test("the admin user page shows the catalog read-only and a sharing tab", async ({ page, request }) => {
    const adminHeaders = await token(request, "systemAdmin");
    const ownerHeaders = await token(request, "owner");
    const me = await request.get(`${backend}/api/v1/auth/me`, { headers: ownerHeaders });
    const ownerId = (await me.json() as { id: string }).id;

    // The API must serve the owner catalog to an admin and refuse a write verb.
    const catalog = await request.get(`${backend}/api/v1/admin/users/${ownerId}/catalog`, { headers: adminHeaders });
    expect(catalog.status()).toBe(200);
    const write = await request.post(`${backend}/api/v1/admin/users/${ownerId}/catalog`, {
      headers: adminHeaders,
      data: { hostname: "should-not-exist" },
    });
    expect([403, 404, 405]).toContain(write.status());

    await loginAs(page, "systemAdmin");
    await page.goto(`/admin/users/${ownerId}`);

    await expect(page.getByRole("heading", { name: actor("owner").username })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/read-only catalog/i)).toBeVisible();

    // The catalog tab lists what the owner recorded and offers no edit control.
    await expect(page.getByRole("button", { name: /^catalog$/i })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: /^(edit|save|delete)$/i })).toHaveCount(0);

    await page.getByRole("button", { name: /^sharing$/i }).click();
    await expect(page.getByRole("button", { name: /^sharing$/i })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("Grantee user id")).toBeVisible();
    await expect(page.getByRole("button", { name: /add grant/i })).toBeVisible();
  });

  test("an administrator grants, changes and revokes access on a user's behalf", async ({ request }) => {
    const adminHeaders = await token(request, "systemAdmin");
    const ownerHeaders = await token(request, "owner");
    const viewerHeaders = await token(request, "viewer");

    const me = await request.get(`${backend}/api/v1/auth/me`, { headers: ownerHeaders });
    const ownerId = (await me.json() as { id: string }).id;
    const viewer = await request.get(`${backend}/api/v1/auth/me`, { headers: viewerHeaders });
    const viewerId = (await viewer.json() as { id: string }).id;

    const catalog = await request.get(`${backend}/api/v1/admin/users/${ownerId}/catalog`, { headers: adminHeaders });
    expect(catalog.status()).toBe(200);
    const labels = (await catalog.json() as { labels: { id: string; key: string; value: string; kind: string }[] }).labels;
    // A scoped business label keeps this spec from touching the owner label, whose grant the
    // rbac specs assert on. `scope=shared` covers the two shared servers and not the private one.
    const label = labels.find((item) => item.kind === "business" && item.value === "shared")
      ?? labels.find((item) => item.kind === "business")
      ?? labels[0];
    expect(label).toBeTruthy();

    // Use a throwaway identity. Granting to the shared `viewer` fixture and then revoking it
    // would strip access that rbac.spec.ts asserts on, coupling this spec to test order.
    const granteeName = `e2e-grantee-${Date.now()}`;
    const created = await request.post(`${backend}/api/v1/admin/users`, {
      headers: adminHeaders,
      data: { username: granteeName, email: `${granteeName}@example.test`, password: "Grantee!Pass1" },
    });
    expect([200, 201]).toContain(created.status());

    const grantee = await request.get(`${backend}/api/v1/admin/users?search=${granteeName}`, { headers: adminHeaders });
    const granteeId = (await grantee.json() as { id: string; username: string }[])
      .find((user) => user.username === granteeName)?.id;
    expect(granteeId).toBeTruthy();

    const granteeHeaders = await (async () => {
      const response = await request.post(`${backend}/api/v1/auth/login`, {
        data: { username: granteeName, password: "Grantee!Pass1" },
      });
      expect(response.status()).toBe(200);
      return { Authorization: `Bearer ${(await response.json() as { accessToken: string }).accessToken}` };
    })();

    const grantsUrl = `${backend}/api/v1/admin/users/${ownerId}/grants?labelId=${label.id}`;

    const beforeGrant = await request.get(`${backend}/api/v1/Servers?view=shared`, { headers: granteeHeaders });
    expect((await beforeGrant.json() as { items?: unknown[] }).items?.length ?? 0).toBe(0);

    const createdGrant = await request.post(grantsUrl, {
      headers: adminHeaders,
      data: { granteeUserId: granteeId, permission: "viewer", expiresAt: null },
    });
    expect([200, 201]).toContain(createdGrant.status());
    const grant = await createdGrant.json() as { id: string; version: number; permission: string };
    expect(grant.permission).toBe("viewer");

    // The grant is real: the new account can now read what the label covers.
    const afterGrant = await request.get(`${backend}/api/v1/Servers?view=shared`, { headers: granteeHeaders });
    expect((await afterGrant.json() as { items?: unknown[] }).items?.length ?? 0).toBeGreaterThan(0);

    const updated = await request.put(`${backend}/api/v1/admin/users/${ownerId}/grants/${grant.id}?labelId=${label.id}`, {
      headers: adminHeaders,
      data: { permission: "editor", expiresAt: null, version: grant.version },
    });
    expect([200, 204]).toContain(updated.status());

    const revoked = await request.delete(
      `${backend}/api/v1/admin/users/${ownerId}/grants/${grant.id}?labelId=${label.id}&version=${grant.version + 1}`,
      { headers: adminHeaders },
    );
    expect([200, 204]).toContain(revoked.status());

    const afterRevoke = await request.get(`${backend}/api/v1/Servers?view=shared`, { headers: granteeHeaders });
    expect((await afterRevoke.json() as { items?: unknown[] }).items?.length ?? 0).toBe(0);

    // Clean up the throwaway identity so repeated runs stay idempotent.
    await request.delete(`${backend}/api/v1/admin/users/${granteeId}`, { headers: adminHeaders });
  });

  test("an ordinary user cannot reach any administration route", async ({ request }) => {
    const ownerHeaders = await token(request, "owner");
    const me = await request.get(`${backend}/api/v1/auth/me`, { headers: ownerHeaders });
    const ownerId = (await me.json() as { id: string }).id;

    for (const path of ["/api/v1/admin/users", `/api/v1/admin/users/${ownerId}/catalog`]) {
      const response = await request.get(`${backend}${path}`, { headers: ownerHeaders });
      expect(response.status(), `${path} should be forbidden`).toBe(403);
    }
  });
});
