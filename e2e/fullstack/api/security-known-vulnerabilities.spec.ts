import { expect, test } from '@playwright/test';
import {
  backend, createDatacenter, createServer, frontendImage, login, loginActor, newAccount, newSession,
  refreshWith, register, serverBody, setEnabled, setSystemAdmin, type Session,
} from '../../fixtures/throwaway';

/**
 * Every test asserts the secure behaviour. IDs map to plan/security_remediation_plan_20261201.md.
 * Only throwaway accounts are mutated, so the shared fixture actors stay untouched.
 */
test.describe('Known vulnerabilities', () => {
  let admin: Session;
  test.beforeAll(async ({ request }) => { admin = await loginActor(request, 'systemAdmin'); });

  test('SEC-01a a demoted SystemAdmin cannot promote itself with its old access token', async ({ request }) => {
    const victim = await newSession(request, 'sec01a');
    await setSystemAdmin(request, admin, victim.userId, true);
    const elevated = await login(request, victim.account);
    await setSystemAdmin(request, admin, victim.userId, false);
    try {
      const attack = await request.put(`${backend}/api/v1/admin/users/${victim.userId}/roles`, {
        headers: elevated.headers, data: { systemAdmin: true },
      });
      expect([401, 403]).toContain(attack.status());
    } finally {
      await setSystemAdmin(request, admin, victim.userId, false);
    }
  });

  test('SEC-01b a disabled SystemAdmin cannot re-enable itself with its old access token', async ({ request }) => {
    const victim = await newSession(request, 'sec01b');
    await setSystemAdmin(request, admin, victim.userId, true);
    const elevated = await login(request, victim.account);
    await setEnabled(request, admin, victim.userId, false);
    try {
      const attack = await request.put(`${backend}/api/v1/admin/users/${victim.userId}/status`, {
        headers: elevated.headers, data: { enabled: true },
      });
      expect([401, 403]).toContain(attack.status());
    } finally {
      await setSystemAdmin(request, admin, victim.userId, false);
      await setEnabled(request, admin, victim.userId, false);
    }
  });

  test('SEC-02a a disabled user loses API access immediately', async ({ request }) => {
    const victim = await newSession(request, 'sec02a');
    await setEnabled(request, admin, victim.userId, false);
    const write = await request.post(`${backend}/api/v1/datacenters`, {
      headers: victim.headers, data: { name: 'ghost', location: 'ghost' },
    });
    expect(write.status()).toBe(401);
  });

  test('SEC-02b a deleted user loses API access immediately', async ({ request }) => {
    const victim = await newSession(request, 'sec02b');
    const removed = await request.delete(`${backend}/api/v1/admin/users/${victim.userId}`, { headers: admin.headers });
    expect(removed.status(), 'precondition: delete').toBe(204);
    const write = await request.post(`${backend}/api/v1/datacenters`, {
      headers: victim.headers, data: { name: 'orphan', location: 'orphan' },
    });
    expect(write.status()).toBe(401);
  });

  test('SEC-02c disabling a user permanently revokes refresh tokens issued before it', async ({ request }) => {
    const victim = await newSession(request, 'sec02c');
    await setEnabled(request, admin, victim.userId, false);
    await setEnabled(request, admin, victim.userId, true);
    expect((await refreshWith(victim.refreshCookie)).status).toBe(401);
  });

  test('SEC-02d logout invalidates the access token', async ({ request }) => {
    const victim = await newSession(request, 'sec02d');
    const logout = await fetch(`${backend}/api/v1/auth/logout`, {
      method: 'POST', headers: { cookie: victim.refreshCookie },
    });
    expect(logout.status, 'precondition: logout').toBe(204);
    const read = await request.get(`${backend}/api/v1/servers`, { headers: victim.headers });
    expect(read.status()).toBe(401);
  });

  test('SEC-04a one refresh token can be exchanged only once under concurrency', async ({ request }) => {
    const account = newAccount('sec04a');
    await register(request, account);
    let worst = 0;
    for (let round = 0; round < 4; round += 1) {
      const session = await login(request, account);
      const results = await Promise.all(Array.from({ length: 8 }, () => refreshWith(session.refreshCookie)));
      worst = Math.max(worst, results.filter(item => item.status === 200).length);
    }
    expect(worst).toBe(1);
  });

  test('SEC-04b replaying a rotated refresh token revokes the whole token family', async ({ request }) => {
    const victim = await newSession(request, 'sec04b');
    const rotated = await refreshWith(victim.refreshCookie);
    expect(rotated.status, 'precondition: rotate').toBe(200);
    const child = rotated.headers.get('set-cookie')!.split(';')[0];
    expect((await refreshWith(victim.refreshCookie)).status, 'precondition: replay refused').toBe(401);
    expect((await refreshWith(child)).status).toBe(401);
  });

  test('SEC-05 a self-registered account cannot harvest other users\' email addresses', async ({ request }) => {
    const attacker = await newSession(request, 'sec05');
    await createDatacenter(request, attacker);
    const labels = await request.get(`${backend}/api/v1/labels?view=mine`, { headers: attacker.headers });
    const label = (await labels.json() as { items: Array<{ id: string }> }).items[0];
    expect(label, 'precondition: own label').toBeDefined();
    const options = await request.get(`${backend}/api/v1/labels/${label.id}/share-options?search=auditnode`, {
      headers: attacker.headers,
    });
    expect(options.status(), 'precondition: share-options').toBe(200);
    const { users } = await options.json() as { users: Array<{ email?: string | null }> };
    expect(users.filter(user => user.email)).toEqual([]);
  });

  // The victim is already signed in when the guessing starts, and that existing session is the
  // part that used to break: a run of wrong passwords from anywhere was enough to invalidate the
  // token the victim was holding.
  //
  // The guesses and the recovery happen from different addresses. A refusal deliberately applies to
  // the address that earned it, so signing in again from the same place would be refused for a
  // reason that has nothing to do with the account — the question here is whether the account
  // itself survived, and that is only observable from somewhere the guessing did not happen.
  test('SEC-06 an attacker cannot lock a victim out by guessing wrong passwords', async ({ request }) => {
    const victim = await newSession(request, 'sec06');
    const guessing = { 'X-Forwarded-For': '203.0.113.10' };
    const elsewhere = { 'X-Forwarded-For': '198.51.100.20' };

    for (let attempt = 0; attempt < 11; attempt += 1) {
      const guess = await request.post(`${backend}/api/v1/auth/login`, {
        headers: guessing,
        data: { username: victim.account.username, password: 'definitely-wrong' },
      });
      expect([401, 429], 'precondition: guess refused').toContain(guess.status());
    }

    const stillSignedIn = await request.get(`${backend}/api/v1/auth/me`, { headers: victim.headers });
    expect(stillSignedIn.status(), 'the session held before the guessing').toBe(200);

    const legitimate = await request.post(`${backend}/api/v1/auth/login`, {
      headers: elsewhere,
      data: victim.account,
    });
    expect(legitimate.status(), 'a sign-in from an uninvolved address').toBe(200);
  });

  test('SEC-07 login timing does not reveal whether a username exists', async ({ request }) => {
    const existing = newAccount('sec07');
    await register(request, existing);
    const median = async (username: string) => {
      const samples: number[] = [];
      for (let round = 0; round < 7; round += 1) {
        const started = performance.now();
        await request.post(`${backend}/api/v1/auth/login`, { data: { username, password: 'wrong-password' } });
        samples.push(performance.now() - started);
      }
      return samples.sort((a, b) => a - b)[3];
    };
    const known = await median(existing.username);
    const unknown = await median(`${existing.username}-missing`);
    expect(known / unknown).toBeLessThan(3);
  });

  test('SEC-08a a Viewer sees only the label that was shared, not the server\'s other labels', async ({ request }) => {
    const owner = await newSession(request, 'sec08');
    const viewer = await newSession(request, 'sec08v');
    const datacenter = await createDatacenter(request, owner);
    const server = await createServer(request, owner, datacenter.id, {
      labels: [{ key: 'scope', value: 'public' }, { key: 'project', value: 'confidential' }],
    });
    const labels = await request.get(`${backend}/api/v1/labels?view=mine&labelKey=scope&labelValue=public`, { headers: owner.headers });
    const label = (await labels.json() as { items: Array<{ id: string }> }).items[0];
    const grant = await request.post(`${backend}/api/v1/labels/${label.id}/grants`, {
      headers: owner.headers, data: { granteeUserId: viewer.userId, permission: 'viewer', expiresAt: null },
    });
    expect(grant.status(), 'precondition: grant').toBe(201);
    const detail = await request.get(`${backend}/api/v1/servers/${server.id}`, { headers: viewer.headers });
    expect(detail.status(), 'precondition: shared read').toBe(200);
    const body = await detail.json() as { labels: Array<{ key: string }> };
    expect(body.labels.map(item => item.key)).toEqual(['scope']);
  });

  test('SEC-09 an anonymous share link has a maximum lifetime', async ({ request }) => {
    const owner = await newSession(request, 'sec09');
    await createDatacenter(request, owner);
    const labels = await request.get(`${backend}/api/v1/labels?view=mine`, { headers: owner.headers });
    const label = (await labels.json() as { items: Array<{ id: string }> }).items[0];
    const link = await request.post(`${backend}/api/v1/labels/${label.id}/share-links`, {
      headers: owner.headers, data: { expiresAt: '9998-12-31T00:00:00Z' },
    });
    expect(link.status()).toBe(400);
  });

  test('SEC-11a a weak password at registration is a 400, not a server error', async ({ request }) => {
    const response = await request.post(`${backend}/api/v1/auth/register`, {
      data: { ...newAccount('sec11a'), password: 'abc' },
    });
    expect(response.status()).toBe(400);
  });

  test('SEC-11b an unknown user in an admin mutation is a 404, not a server error', async ({ request }) => {
    const response = await request.put(`${backend}/api/v1/admin/users/${crypto.randomUUID()}/status`, {
      headers: admin.headers, data: { enabled: true },
    });
    expect(response.status()).toBe(404);
  });

  test('SEC-11c an oversized external service name is a 400, not a server error', async ({ request }) => {
    const owner = await newSession(request, 'sec11c');
    const response = await request.post(`${backend}/api/v1/external-services`, {
      headers: owner.headers, data: { name: 'x'.repeat(5000), kind: 'API', environment: 'E2E' },
    });
    expect(response.status()).toBe(400);
  });

  test('SEC-11d free-text server fields have a length limit', async ({ request }) => {
    const owner = await newSession(request, 'sec11d');
    const datacenter = await createDatacenter(request, owner);
    const response = await request.post(`${backend}/api/v1/servers`, {
      headers: owner.headers, data: serverBody(datacenter.id, { osType: 'x'.repeat(5000) }),
    });
    expect(response.status()).toBe(400);
  });

  test('SEC-12 an external endpoint rejects the javascript: scheme', async ({ request }) => {
    const owner = await newSession(request, 'sec12');
    const response = await request.post(`${backend}/api/v1/external-services`, {
      headers: owner.headers,
      data: { name: 'evil', kind: 'API', environment: 'E2E', endpoint: 'javascript:alert(document.domain)' },
    });
    expect(response.status()).toBe(400);
  });

  test('SEC-13 API responses carry baseline security headers', async ({ request }) => {
    const response = await request.get(`${backend}/api/v1/servers`, { headers: admin.headers });
    expect(response.status(), 'precondition: read').toBe(200);
    expect(response.headers()['x-content-type-options']).toBe('nosniff');
    expect(response.headers()['cache-control']).toContain('no-store');
  });

  // The API being clean says nothing about the pages. The policy that protects the app is added by
  // nginx, and nginx only exists in the production image — the dev server the rest of the suite
  // uses sends no such headers at all. These routes all fall back to index.html, and a location
  // that declares one header of its own drops the inherited set, so each one is checked.
  test('SEC-13b the served pages carry a content policy', async ({ request }) => {
    const expected = [
      ['content-security-policy', /default-src 'self'/, /frame-ancestors 'none'/],
      ['x-frame-options', /^DENY$/i],
      ['x-content-type-options', /^nosniff$/i],
    ] as const;

    for (const path of ['/', '/inventory', '/index.html']) {
      const response = await request.get(`${frontendImage}${path}`);
      expect(response.status(), `precondition: ${path} is served`).toBe(200);
      const headers = response.headers();
      for (const [name, ...patterns] of expected) {
        const value = headers[name];
        expect(value, `${path} is missing ${name}`).toBeDefined();
        for (const pattern of patterns) {
          expect(value, `${path} has an unsuitable ${name}`).toMatch(pattern);
        }
      }
    }
  });
});
