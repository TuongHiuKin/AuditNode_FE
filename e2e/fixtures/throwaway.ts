import { expect, test, type APIRequestContext, type APIResponse, type Page } from '@playwright/test';
import { actor, type E2EActorName } from './actors';

export const backend = process.env.E2E_BACKEND_URL
  ?? (process.env.E2E_EXTERNAL_STACK === '1' ? 'http://localhost:15000' : 'http://localhost:5000');

/**
 * The production image, which is not the same server as the dev URL above.
 *
 * Headers are added by nginx, and nginx only exists in the image — so a check that used the dev
 * server would be testing Vite's response, not what a deployment sends.
 */
export const frontendImage = process.env.E2E_FRONTEND_IMAGE_URL
  ?? (process.env.E2E_EXTERNAL_STACK === '1' ? 'http://localhost:15174' : 'http://localhost:8080');

export type Auth = { Authorization: string };
export type Account = { username: string; email: string; password: string };
export type Session = { headers: Auth; accessToken: string; refreshCookie: string; userId: string };

let sequence = 0;

/** Synthetic account. The `zz-` prefix keeps it behind the fixture actors in paged admin lists. */
export function newAccount(tag: string): Account {
  sequence += 1;
  const username = `zz-${tag}-${Date.now().toString(36)}${sequence}`;
  return { username, email: `${username}@auditnode.local`, password: `Zz${crypto.randomUUID()}9` };
}

export async function register(request: APIRequestContext, account: Account) {
  const response = await request.post(`${backend}/api/v1/auth/register`, { data: account });
  expect(response.status(), 'precondition: register').toBe(201);
}

function refreshCookieOf(response: APIResponse) {
  const header = response.headersArray()
    .find(item => item.name.toLowerCase() === 'set-cookie' && item.value.startsWith('auditnode.refresh_token='));
  return header ? header.value.split(';')[0] : '';
}

export async function login(request: APIRequestContext, credentials: { username: string; password: string }): Promise<Session> {
  const response = await request.post(`${backend}/api/v1/auth/login`, {
    data: { username: credentials.username, password: credentials.password },
  });
  expect(response.status(), 'precondition: login').toBe(200);
  const { accessToken } = await response.json() as { accessToken: string };
  const headers = { Authorization: `Bearer ${accessToken}` };
  const me = await request.get(`${backend}/api/v1/auth/me`, { headers });
  expect(me.status(), 'precondition: me').toBe(200);
  const { id } = await me.json() as { id: string };
  return { headers, accessToken, refreshCookie: refreshCookieOf(response), userId: id };
}

export const loginActor = (request: APIRequestContext, name: E2EActorName) => login(request, actor(name));

export async function newSession(request: APIRequestContext, tag: string) {
  const account = newAccount(tag);
  await register(request, account);
  return { account, ...(await login(request, account)) };
}

export const refreshWith = (cookie: string) =>
  // Plain fetch: no shared cookie jar, so each call replays exactly the given token.
  fetch(`${backend}/api/v1/auth/refresh`, { method: 'POST', headers: { cookie } });

export async function setEnabled(request: APIRequestContext, admin: Session, userId: string, enabled: boolean) {
  const response = await request.put(`${backend}/api/v1/admin/users/${userId}/status`, {
    headers: admin.headers, data: { enabled },
  });
  expect(response.status(), `precondition: enabled=${enabled}`).toBe(204);
}

export async function setSystemAdmin(request: APIRequestContext, admin: Session, userId: string, systemAdmin: boolean) {
  const response = await request.put(`${backend}/api/v1/admin/users/${userId}/roles`, {
    headers: admin.headers, data: { systemAdmin },
  });
  expect(response.status(), `precondition: systemAdmin=${systemAdmin}`).toBe(204);
}

export async function createDatacenter(request: APIRequestContext, session: Session, name = 'E2E DC') {
  const response = await request.post(`${backend}/api/v1/datacenters`, {
    headers: session.headers, data: { name, location: 'E2E' },
  });
  expect(response.status(), 'precondition: datacenter').toBe(200);
  return await response.json() as { id: string; name: string };
}

export function serverBody(datacenterId: string, overrides: Record<string, unknown> = {}) {
  return {
    datacenterId, ipAddress: '10.60.0.1', hostname: 'throwaway-01', osType: 'Linux',
    environment: 'Development', status: 'Active', labels: [] as Array<{ key: string; value: string }>, ...overrides,
  };
}

export async function createServer(
  request: APIRequestContext, session: Session, datacenterId: string, overrides: Record<string, unknown> = {},
) {
  const response = await request.post(`${backend}/api/v1/servers`, {
    headers: session.headers, data: serverBody(datacenterId, overrides),
  });
  expect(response.status(), 'precondition: server').toBe(201);
  return await response.json() as { id: string; hostname: string };
}

export async function loginUi(page: Page, account: Account) {
  await page.goto('/login');
  await page.locator('#login-username').fill(account.username);
  await page.locator('#login-password').fill(account.password);
  await page.locator('#login-submit').click();
  await expect(page.getByRole('link', { name: /servers/i })).toBeVisible({ timeout: 15_000 });
}

/**
 * Marks a test that asserts the SECURE behaviour while the product still has the hole.
 * Normal runs report it as an expected failure; once the hole is fixed the test turns red
 * ("expected to fail, but passed") and this call must be removed.
 * E2E_STRICT_SECURITY=1 disables the marker so every open hole is shown as a real failure.
 */
export function knownVulnerability(id: string) {
  test.info().annotations.push({ type: 'known-vulnerability', description: id });
  test.fail(process.env.E2E_STRICT_SECURITY !== '1', `${id} is open, see plan/security_remediation_plan_20261201.md`);
}
