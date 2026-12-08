import { expect, test } from '@playwright/test';
import {
  backend, createDatacenter, createServer, loginActor, newAccount, newSession, refreshWith, register, serverBody,
} from '../../fixtures/throwaway';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

const protectedRoutes = [
  ['GET', '/auth/me'], ['GET', '/servers'], ['GET', '/applications'], ['GET', '/datacenters'], ['GET', '/labels'],
  ['GET', '/search?q=e2e'], ['GET', '/external-services'], ['GET', '/topology/state'], ['GET', '/topology/map'],
  ['GET', '/topology/tree'], ['GET', '/topology/status'], ['GET', '/analytics/topology'], ['GET', '/analytics/dependencies'],
  ['GET', '/inventory/import-template'], ['GET', '/admin/users'], ['POST', '/servers'], ['POST', '/applications'],
  ['POST', '/datacenters'], ['POST', '/external-services'], ['PUT', '/topology/state'], ['POST', '/topology/commands'],
  ['PUT', '/dependencies/sync'], ['POST', '/admin/users'],
] as const;

test.describe('Authentication boundary', () => {
  for (const [method, path] of protectedRoutes) {
    test(`anonymous ${method} ${path} is refused`, async ({ request }) => {
      const response = await request.fetch(`${backend}/api/v1${path}`, { method, ...(method === 'GET' ? {} : { data: {} }) });
      expect(response.status()).toBe(401);
    });
  }

  test('unsigned, re-signed and tampered access tokens are refused', async ({ request }) => {
    const user = await newSession(request, 'jwt');
    const [header, payload, signature] = user.accessToken.split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<string, unknown>;
    const elevated = base64url({
      ...claims, 'http://schemas.microsoft.com/ws/2008/06/identity/claims/role': 'SystemAdmin',
    });
    for (const forged of [
      `${base64url({ alg: 'none', typ: 'JWT' })}.${elevated}.`,
      `${header}.${elevated}.${signature}`,
      `${header}.${payload}.${'A'.repeat(signature.length)}`,
      'not-a-token',
    ]) {
      const response = await request.get(`${backend}/api/v1/admin/users`, { headers: { Authorization: `Bearer ${forged}` } });
      expect(response.status()).toBe(401);
    }
  });

  test('wrong password and unknown user return the same response body', async ({ request }) => {
    const account = newAccount('enum');
    await register(request, account);
    const wrong = await request.post(`${backend}/api/v1/auth/login`, { data: { username: account.username, password: 'nope-nope' } });
    const unknown = await request.post(`${backend}/api/v1/auth/login`, { data: { username: `${account.username}-x`, password: 'nope-nope' } });
    expect([wrong.status(), unknown.status()]).toEqual([401, 401]);
    expect(await wrong.text()).toBe(await unknown.text());
  });

  test('refresh cookie is HttpOnly, Secure and path-scoped', async ({ request }) => {
    const account = newAccount('cookie');
    await register(request, account);
    const response = await request.post(`${backend}/api/v1/auth/login`, { data: account });
    const cookie = response.headersArray().find(item => item.name.toLowerCase() === 'set-cookie')!.value.toLowerCase();
    expect(cookie).toContain('httponly');
    expect(cookie).toContain('secure');
    expect(cookie).toContain('path=/api/v1/auth');
    expect(await response.text()).not.toContain('refreshToken');
  });

  test('refresh without a cookie, and with a logged-out cookie, is refused', async ({ request }) => {
    const user = await newSession(request, 'refresh');
    expect((await refreshWith('')).status).toBe(401);
    await fetch(`${backend}/api/v1/auth/logout`, { method: 'POST', headers: { cookie: user.refreshCookie } });
    expect((await refreshWith(user.refreshCookie)).status).toBe(401);
  });

  test('registration cannot mass-assign a role', async ({ request }) => {
    const account = newAccount('massassign');
    const response = await request.post(`${backend}/api/v1/auth/register`, {
      data: { ...account, roles: ['SystemAdmin'], isSystemAdmin: true, systemAdmin: true },
    });
    expect(response.status()).toBe(201);
    const login = await request.post(`${backend}/api/v1/auth/login`, { data: account });
    const { accessToken } = await login.json() as { accessToken: string };
    const list = await request.get(`${backend}/api/v1/admin/users`, { headers: { Authorization: `Bearer ${accessToken}` } });
    expect(list.status()).toBe(403);
  });

  test('CORS does not trust an unknown origin', async ({ request }) => {
    const response = await request.fetch(`${backend}/api/v1/servers`, {
      method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET' },
    });
    expect(response.headers()['access-control-allow-origin']).toBeUndefined();
  });
});

test.describe('Object-level authorization', () => {
  test('a stranger cannot read, update or delete another owner\'s server', async ({ request }) => {
    const [owner, stranger] = [await newSession(request, 'idor'), await newSession(request, 'idorx')];
    const datacenter = await createDatacenter(request, owner);
    const server = await createServer(request, owner, datacenter.id);
    const url = `${backend}/api/v1/servers/${server.id}`;
    expect((await request.get(url, { headers: stranger.headers })).status()).toBe(404);
    expect((await request.put(url, { headers: stranger.headers, data: serverBody(datacenter.id, { hostname: 'pwned' }) })).status()).toBe(404);
    expect((await request.delete(url, { headers: stranger.headers })).status()).toBe(404);
    const exported = await request.get(`${backend}/api/v1/servers/export?ids=${server.id}&view=shared`, { headers: stranger.headers });
    expect(await exported.json()).toEqual([]);
    const still = await request.get(url, { headers: owner.headers });
    expect((await still.json() as { hostname: string }).hostname).toBe(server.hostname);
  });

  test('a server cannot be created inside another owner\'s datacenter', async ({ request }) => {
    const [owner, stranger] = [await newSession(request, 'dc'), await newSession(request, 'dcx')];
    const datacenter = await createDatacenter(request, owner);
    const response = await request.post(`${backend}/api/v1/servers`, {
      headers: stranger.headers, data: serverBody(datacenter.id),
    });
    expect(response.status()).toBe(400);
  });

  test('external services are isolated per owner', async ({ request }) => {
    const [owner, stranger] = [await newSession(request, 'ext'), await newSession(request, 'extx')];
    const created = await request.post(`${backend}/api/v1/external-services`, {
      headers: owner.headers, data: { name: 'private', kind: 'API', environment: 'E2E' },
    });
    expect(created.status()).toBe(201);
    const { id } = await created.json() as { id: string };
    const url = `${backend}/api/v1/external-services/${id}`;
    expect((await request.get(url, { headers: stranger.headers })).status()).toBe(404);
    expect((await request.put(url, { headers: stranger.headers, data: { name: 'pwned' } })).status()).toBe(404);
    expect((await request.delete(url, { headers: stranger.headers })).status()).toBe(404);
  });

  test('a stranger cannot manage grants, share links or the directory of a foreign label', async ({ request }) => {
    const [owner, stranger] = [await newSession(request, 'lbl'), await newSession(request, 'lblx')];
    await createDatacenter(request, owner);
    const labels = await request.get(`${backend}/api/v1/labels?view=mine`, { headers: owner.headers });
    const { id } = (await labels.json() as { items: Array<{ id: string }> }).items[0];
    const root = `${backend}/api/v1/labels/${id}`;
    const headers = stranger.headers;
    expect((await request.get(`${root}/grants`, { headers })).status()).toBe(404);
    expect((await request.post(`${root}/grants`, {
      headers, data: { granteeUserId: stranger.userId, permission: 'editor', expiresAt: null },
    })).status()).toBe(404);
    expect((await request.post(`${root}/share-links`, {
      headers, data: { expiresAt: new Date(Date.now() + 60_000).toISOString() },
    })).status()).toBe(404);
    expect((await request.get(`${root}/share-options?search=auditnode`, { headers })).status()).toBe(404);
  });

  test('a pagination cursor cannot be replayed by another user or after tampering', async ({ request }) => {
    const [first, second] = [await newSession(request, 'cur'), await newSession(request, 'curx')];
    const datacenter = await createDatacenter(request, first);
    for (const index of [1, 2])
      await createServer(request, first, datacenter.id, { ipAddress: `10.61.0.${index}`, hostname: `cur-${index}` });
    const page = await request.get(`${backend}/api/v1/servers?limit=1`, { headers: first.headers });
    const { nextCursor } = await page.json() as { nextCursor: string };
    expect(nextCursor).toBeTruthy();
    const read = (cursor: string, headers = first.headers) =>
      request.get(`${backend}/api/v1/servers?limit=1&cursor=${encodeURIComponent(cursor)}`, { headers });
    expect((await read(nextCursor)).status()).toBe(200);
    expect((await read(nextCursor, second.headers)).status()).toBe(400);
    expect((await read(`${nextCursor.slice(0, -6)}AAAAAA`)).status()).toBe(400);
  });

  test('a stale topology version is rejected', async ({ request }) => {
    const owner = await newSession(request, 'topo');
    const state = await request.get(`${backend}/api/v1/topology/state`, { headers: owner.headers });
    const { version } = await state.json() as { version: number };
    const save = () => request.put(`${backend}/api/v1/topology/state`, {
      headers: owner.headers, data: { version, nodes: [], edges: [], dependencies: [] },
    });
    expect((await save()).status()).toBe(204);
    expect((await save()).status()).toBe(409);
  });
});

test.describe('Input handling', () => {
  test('SQL metacharacters in search are treated as data', async ({ request }) => {
    const owner = await loginActor(request, 'owner');
    for (const probe of ["' OR '1'='1", "'; DROP TABLE servers;--"]) {
      const response = await request.get(`${backend}/api/v1/search?q=${encodeURIComponent(probe)}`, { headers: owner.headers });
      expect(response.status()).toBe(200);
      expect((await response.json() as { items: unknown[] }).items).toEqual([]);
    }
    const fixture = await request.get(`${backend}/api/v1/search?q=e2e-private`, { headers: owner.headers });
    expect((await fixture.json() as { items: unknown[] }).items).toHaveLength(1);
  });

  for (const ip of ['999.1.1.1', '10.0.0', '010.0.0.1', 'abc']) {
    test(`invalid IP ${ip} is rejected`, async ({ request }) => {
      const owner = await newSession(request, 'ip');
      const datacenter = await createDatacenter(request, owner);
      const response = await request.post(`${backend}/api/v1/servers`, {
        headers: owner.headers, data: serverBody(datacenter.id, { ipAddress: ip }),
      });
      expect(response.status()).toBe(400);
    });
  }

  test('a duplicate IP in the same catalog conflicts', async ({ request }) => {
    const owner = await newSession(request, 'dup');
    const datacenter = await createDatacenter(request, owner);
    await createServer(request, owner, datacenter.id);
    const again = await request.post(`${backend}/api/v1/servers`, { headers: owner.headers, data: serverBody(datacenter.id) });
    expect(again.status()).toBe(409);
  });

  test('catalog limits outside 1..100 and unknown views are rejected', async ({ request }) => {
    const owner = await loginActor(request, 'owner');
    for (const query of ['limit=0', 'limit=101', 'view=everyone'])
      expect((await request.get(`${backend}/api/v1/servers?${query}`, { headers: owner.headers })).status()).toBe(400);
  });

  test('import refuses a wrong extension, a wrong content type and a corrupt workbook', async ({ request }) => {
    const owner = await newSession(request, 'imp');
    const upload = (name: string, mimeType: string, buffer: Buffer) =>
      request.post(`${backend}/api/v1/inventory/import`, { headers: owner.headers, multipart: { file: { name, mimeType, buffer } } });
    expect((await upload('a.exe', XLSX, Buffer.from('MZ'))).status()).toBe(400);
    expect((await upload('a.xlsx', 'text/html', Buffer.from('<script>'))).status()).toBe(400);
    expect((await upload('a.xlsx', XLSX, Buffer.from('not a zip'))).status()).toBe(400);
  });

  test('malformed share tokens are refused without detail', async ({ request }) => {
    for (const token of ['', 'x', 'A'.repeat(43), 'A'.repeat(5000)]) {
      const response = await request.post(`${backend}/api/v1/share-links/resolve`, { data: { token } });
      expect([400, 404]).toContain(response.status());
    }
  });
});
