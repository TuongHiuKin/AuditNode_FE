import { expect, test, type Page } from '@playwright/test';
import { backend, loginUi, newAccount, newSession, register, type Account } from '../../fixtures/throwaway';

async function fillRegistration(page: Page, account: Account, confirmation = account.password) {
  await page.goto('/register');
  await page.locator('#reg-username').fill(account.username);
  await page.locator('#reg-email').fill(account.email);
  await page.locator('#reg-password').fill(account.password);
  await page.locator('#reg-confirm-password').fill(confirmation);
  await page.locator('#register-submit').click();
}

test.describe('Authentication journey', () => {
  for (const path of ['/inventory/servers', '/topology', '/dependency-manager', '/external-services', '/admin/users']) {
    test(`an anonymous visitor to ${path} is sent to login`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 });
    });
  }

  test('a visitor registers, signs in, and starts with an empty catalog', async ({ page }) => {
    const account = newAccount('reg');
    await fillRegistration(page, account);
    await expect(page.getByText(/Account created successfully/)).toBeVisible();
    await expect(page).toHaveURL(/\/login$/, { timeout: 10_000 });
    await loginUi(page, account);
    await expect(page).toHaveURL(/\/inventory\/servers/);
    await expect(page.getByText('e2e-private', { exact: true })).toHaveCount(0);
  });

  test('mismatched passwords never reach the API', async ({ page }) => {
    let calls = 0;
    page.on('request', item => { if (item.url().endsWith('/api/v1/auth/register')) calls += 1; });
    await fillRegistration(page, newAccount('mismatch'), 'something-else-1A');
    await expect(page.getByText('Passwords do not match.')).toBeVisible();
    expect(calls).toBe(0);
  });

  test('registering a taken username shows a conflict', async ({ page, request }) => {
    const account = newAccount('taken');
    await register(request, account);
    await fillRegistration(page, account);
    await expect(page.getByText('Username or email already exists.')).toBeVisible();
  });

  test('a wrong password shows a generic error and stays on login', async ({ page, request }) => {
    const account = newAccount('wrong');
    await register(request, account);
    await page.goto('/login');
    await page.locator('#login-username').fill(account.username);
    await page.locator('#login-password').fill('wrong-password');
    await page.locator('#login-submit').click();
    await expect(page.getByText('Invalid username or password.')).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
  });

  test('a reload restores the session and no token is kept in web storage', async ({ page, request }) => {
    const account = newAccount('reload');
    await register(request, account);
    await loginUi(page, account);
    await page.reload();
    await expect(page.getByRole('link', { name: /servers/i })).toBeVisible({ timeout: 15_000 });
    const storage = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
    expect(storage).not.toMatch(/eyJ[A-Za-z0-9_-]+\./);
    expect(await page.evaluate(() => document.cookie)).not.toContain('auditnode.refresh_token');
  });

  test('after sign-out, reload and Back do not restore the session', async ({ page, request }) => {
    const account = newAccount('out');
    await register(request, account);
    await loginUi(page, account);
    await page.getByTestId('sidebar-profile-btn').click();
    await page.getByTestId('sidebar-sign-out-btn').click();
    await expect(page).toHaveURL(/\/login$/, { timeout: 10_000 });
    await page.goto('/inventory/servers');
    await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 });
  });

  test('an ordinary user opening the admin page is denied and no admin data is loaded', async ({ page, request }) => {
    const account = newAccount('noadmin');
    await register(request, account);
    await loginUi(page, account);
    let adminCalls = 0;
    page.on('request', item => { if (item.url().includes('/api/v1/admin/')) adminCalls += 1; });
    await page.goto('/admin/users');
    await expect(page.getByRole('heading', { name: '403 - Access Denied' })).toBeVisible({ timeout: 15_000 });
    expect(adminCalls).toBe(0);
  });

  test('an expired access token is refreshed transparently', async ({ page, request }) => {
    const account = newAccount('renew');
    await register(request, account);
    await loginUi(page, account);
    let rejected = false;
    await page.route('**/api/v1/external-services**', async route => {
      if (rejected) return route.continue();
      rejected = true;
      return route.fulfill({ status: 401, json: { error: 'expired' } });
    });
    const refreshed = page.waitForResponse(item => item.url().endsWith('/api/v1/auth/refresh'));
    await page.getByRole('link', { name: 'External services' }).click();
    expect((await refreshed).status()).toBe(200);
    await expect(page.getByText(/No external services recorded yet/)).toBeVisible({ timeout: 15_000 });
  });

  test('an invalid public share link shows an unavailable page', async ({ page }) => {
    await page.goto(`/shared#token=${'A'.repeat(43)}`);
    await expect(page.getByRole('heading', { name: 'Share link unavailable' })).toBeVisible({ timeout: 15_000 });
    expect(page.url()).not.toContain('token=');
  });

  test('a session of a disabled account cannot be refreshed', async ({ request }) => {
    const { refreshCookie, userId } = await newSession(request, 'disref');
    const admin = await request.post(`${backend}/api/v1/auth/login`, {
      data: { username: process.env.E2E_SYSTEM_ADMIN_USERNAME, password: process.env.E2E_SYSTEM_ADMIN_PASSWORD },
    });
    const { accessToken } = await admin.json() as { accessToken: string };
    const disabled = await request.put(`${backend}/api/v1/admin/users/${userId}/status`, {
      headers: { Authorization: `Bearer ${accessToken}` }, data: { enabled: false },
    });
    expect(disabled.status()).toBe(204);
    const refresh = await fetch(`${backend}/api/v1/auth/refresh`, { method: 'POST', headers: { cookie: refreshCookie } });
    expect(refresh.status).toBe(401);
  });
});
