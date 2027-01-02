import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  login,
  loginActor,
  newSession,
  setEnabled,
  setSystemAdmin,
} from '../../fixtures/throwaway';

/**
 * The Overview page against the real backend: a fresh administrator opens it from the sidebar,
 * reads the figures of the overview response the page itself received, and finds a change the
 * spec just made under Recent changes.
 */

type Overview = {
  users: { total: number; administrators: number; locked: number };
  catalog: {
    datacenters: number;
    servers: number;
    applications: number;
    externalServices: number;
    dependencies: number;
  };
  ports: { total: number; monitored: number; up: number; down: number; unknown: number };
};

type Entry = {
  id: string;
  action: string;
  actorUsername: string | null;
  targetUsername: string | null;
};

/** Signs in as an administrator; the start page of the role is /admin/users. */
async function signInAsAdministrator(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.locator('#login-username').fill(username);
  await page.locator('#login-password').fill(password);
  await page.locator('#login-submit').click();
  await expect(page).toHaveURL(/\/admin\/users$/, { timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'User management' })).toBeVisible({ timeout: 15_000 });
}

/**
 * One figure row of the page: the label and its number sit in the same element, so the row's
 * text reads "<label> <value>".
 */
async function figureText(main: Locator, label: string): Promise<string> {
  const labelSpan = main.locator('span', { hasText: new RegExp(`^${label}$`) }).first();
  await expect(labelSpan, `the page does not show the figure ${label}`).toBeVisible({ timeout: 15_000 });
  return (await labelSpan.locator('..').innerText()).replace(/\s+/g, ' ').trim();
}

test('an administrator sees the overview figures of the response and a recent change the spec made', async ({
  page,
  request,
}) => {
  const systemAdmin = await loginActor(request, 'systemAdmin');
  const admin = await newSession(request, 'overview');
  await setSystemAdmin(request, systemAdmin, admin.userId, true);
  const adminSession = await login(request, admin.account);

  // A change this spec makes just before opening the page, so Recent changes must list it.
  const locked = await newSession(request, 'ovlock');
  await setEnabled(request, adminSession, locked.userId, false);

  await signInAsAdministrator(page, admin.account.username, admin.account.password);

  const overviewResponse = page.waitForResponse((response) =>
    response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/v1/admin/overview');
  const changesResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return response.request().method() === 'GET'
      && url.pathname === '/api/v1/admin/audit-log'
      && url.searchParams.get('max') === '5';
  });

  await page.locator('#app-sidebar').getByRole('link', { name: 'Overview', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/overview$/, { timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible({ timeout: 15_000 });

  const figures = await (await overviewResponse).json() as Overview;
  const recent = await (await changesResponse).json() as Entry[];

  const main = page.locator('main');
  await expect(main.getByRole('heading', { name: 'Recent changes' })).toBeVisible({ timeout: 15_000 });

  // Every figure on the page is the one the overview response carried for this request.
  expect(await figureText(main, 'Total')).toBe(`Total ${figures.users.total}`);
  expect(await figureText(main, 'Administrators')).toBe(`Administrators ${figures.users.administrators}`);
  expect(await figureText(main, 'Locked')).toBe(`Locked ${figures.users.locked}`);

  expect(await figureText(main, 'Datacenters')).toBe(`Datacenters ${figures.catalog.datacenters}`);
  expect(await figureText(main, 'Servers')).toBe(`Servers ${figures.catalog.servers}`);
  expect(await figureText(main, 'Applications')).toBe(`Applications ${figures.catalog.applications}`);
  expect(await figureText(main, 'External services')).toBe(`External services ${figures.catalog.externalServices}`);
  expect(await figureText(main, 'Dependencies')).toBe(`Dependencies ${figures.catalog.dependencies}`);

  expect(await figureText(main, 'Monitored')).toBe(`Monitored ${figures.ports.monitored} of ${figures.ports.total}`);
  expect(await figureText(main, 'Up')).toBe(`Up ${figures.ports.up}`);
  expect(await figureText(main, 'Down')).toBe(`Down ${figures.ports.down}`);
  expect(await figureText(main, 'Unknown')).toBe(`Unknown ${figures.ports.unknown}`);

  // The change made by this spec is the newest entry and its target is listed on the page.
  expect(recent.length, 'the recent changes response is empty').toBeGreaterThan(0);
  expect(recent[0]).toMatchObject({
    action: 'user_locked',
    actorUsername: admin.account.username,
    targetUsername: locked.account.username,
  });
  await expect(main.getByText(locked.account.username, { exact: true })).toBeVisible({ timeout: 15_000 });
});
