import { expect, test, type Page, type Response } from '@playwright/test';
import {
  login,
  loginActor,
  newSession,
  setEnabled,
  setSystemAdmin,
} from '../../fixtures/throwaway';

/**
 * The Audit log page against the real backend: a fresh administrator promotes a throwaway
 * account, sees that role change as the newest entry for that user, and narrows the rows with
 * the action filter and the username search, both of which travel to the API.
 */

type Entry = {
  id: string;
  at: string;
  actorUsername: string | null;
  action: string;
  targetUsername: string | null;
};

function isAuditLog(response: Response) {
  return response.request().method() === 'GET'
    && new URL(response.url()).pathname === '/api/v1/admin/audit-log';
}

/** Signs in as an administrator; the start page of the role is /admin/users. */
async function signInAsAdministrator(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.locator('#login-username').fill(username);
  await page.locator('#login-password').fill(password);
  await page.locator('#login-submit').click();
  await expect(page).toHaveURL(/\/admin\/users$/, { timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'User management' })).toBeVisible({ timeout: 15_000 });
}

test('a role change is the newest entry for that user and the filters reach the server', async ({
  page,
  request,
}) => {
  const systemAdmin = await loginActor(request, 'systemAdmin');
  const admin = await newSession(request, 'auditlog');
  await setSystemAdmin(request, systemAdmin, admin.userId, true);
  const adminSession = await login(request, admin.account);

  // Another action first, so the action filter has rows of each kind to choose between.
  const locked = await newSession(request, 'auditlock');
  await setEnabled(request, adminSession, locked.userId, false);

  // The role change this spec makes last; it must be the newest entry for the target user.
  const target = await newSession(request, 'audittarget');
  await setSystemAdmin(request, adminSession, target.userId, true);

  await signInAsAdministrator(page, admin.account.username, admin.account.password);

  const firstLog = page.waitForResponse(isAuditLog);
  await page.locator('#app-sidebar').getByRole('link', { name: 'Audit log', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/audit-log$/, { timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible({ timeout: 15_000 });

  const firstResponse = await firstLog;
  expect(new URL(firstResponse.url()).searchParams.get('first')).toBe('0');
  expect(new URL(firstResponse.url()).searchParams.get('max')).toBe('25');
  const allEntries = await firstResponse.json() as Entry[];

  await expect(page.locator('main table tbody tr')).toHaveCount(allEntries.length, { timeout: 15_000 });
  expect(allEntries.length, 'the first page has no entries').toBeGreaterThan(0);
  expect(allEntries[0]).toMatchObject({
    action: 'admin_granted',
    actorUsername: admin.account.username,
    targetUsername: target.account.username,
  });

  const firstRow = page.locator('main table tbody tr').first();
  await expect(firstRow.locator('td').nth(1)).toHaveText(admin.account.username);
  await expect(firstRow.locator('td').nth(2)).toHaveText('Granted admin');
  await expect(firstRow.locator('td').nth(3)).toHaveText(target.account.username);

  // The action filter sends `action` to the API and narrows the rows to that action.
  const select = page.getByLabel('Action');
  const actionResponsePromise = page.waitForResponse(isAuditLog);
  await select.selectOption({ label: 'Locked user' });
  const actionResponse = await actionResponsePromise;
  expect(new URL(actionResponse.url()).searchParams.get('action'), 'the action filter travels to the API')
    .toBe('user_locked');
  const actionEntries = await actionResponse.json() as Entry[];

  expect(actionEntries.length, 'the action filter returned no rows').toBeGreaterThan(0);
  expect(actionEntries.length, 'the action filter did not narrow the rows').toBeLessThan(allEntries.length);
  expect(actionEntries.every((entry) => entry.action === 'user_locked')).toBe(true);
  await expect(page.locator('main table tbody tr')).toHaveCount(actionEntries.length);
  await expect(page.locator('main table tbody tr td:nth-child(3)'))
    .toHaveText(Array(actionEntries.length).fill('Locked user'));
  await expect(page.locator('main table tbody tr').filter({ hasText: locked.account.username })).toHaveCount(1);
  await expect(page.locator('main table tbody tr').filter({ hasText: target.account.username })).toHaveCount(0);

  // Back to every action, then the username search sends `user` and narrows the rows to that user.
  const allResponsePromise = page.waitForResponse(isAuditLog);
  await select.selectOption({ label: 'All actions' });
  const allEntriesAgain = await (await allResponsePromise).json() as Entry[];
  await expect(page.locator('main table tbody tr')).toHaveCount(allEntriesAgain.length);

  const search = page.getByLabel('Search by username');
  const searchResponsePromise = page.waitForResponse(isAuditLog);
  await search.fill(target.account.username);
  await search.press('Enter');
  const searchResponse = await searchResponsePromise;
  expect(new URL(searchResponse.url()).searchParams.get('user'), 'the username search travels to the API')
    .toBe(target.account.username);
  const userEntries = await searchResponse.json() as Entry[];

  expect(userEntries.length, 'the username search returned no rows').toBeGreaterThan(0);
  expect(userEntries.length, 'the username search did not narrow the rows').toBeLessThan(allEntriesAgain.length);
  expect(userEntries[0]).toMatchObject({
    action: 'admin_granted',
    targetUsername: target.account.username,
  });
  expect(userEntries.every((entry) => (entry.targetUsername ?? '') === target.account.username
    || (entry.actorUsername ?? '') === target.account.username)).toBe(true);
  await expect(page.locator('main table tbody tr')).toHaveCount(userEntries.length);
  await expect(page.locator('main table tbody tr').first().locator('td').nth(2)).toHaveText('Granted admin');
  await expect(page.locator('main table tbody tr').first().locator('td').nth(3)).toHaveText(target.account.username);
});
