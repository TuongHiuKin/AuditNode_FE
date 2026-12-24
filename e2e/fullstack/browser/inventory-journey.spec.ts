import { expect, test, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import {
  backend, createDatacenter, createServer, loginUi, newAccount, newSession, register,
} from '../../fixtures/throwaway';

const modal = (page: Page) => page.locator('#register-modal-wrapper');

async function openRegister(page: Page, tab: 'New Server' | 'New Application' | 'New Datacenter') {
  await page.getByRole('button', { name: /register entity/i }).click();
  await modal(page).getByRole('button', { name: tab, exact: true }).click();
}

function workbook(rows: string[][]) {
  const header = ['Server Name', 'IP', 'Environment', 'App Code', 'App Name', 'Owner Team', 'Port', 'Protocol'];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([header, ...rows]), 'Inventory');
  return XLSX.write(book, { bookType: 'xlsx', type: 'buffer' }) as Buffer;
}

async function upload(page: Page, rows: string[][]) {
  await page.getByRole('button', { name: /import/i }).first().click();
  await page.locator('input[type="file"]').setInputFiles({
    name: 'inventory.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: workbook(rows),
  });
}

test.describe('Inventory journey', () => {
  test('datacenter, server and application are created, searched, and the server deleted through the UI', async ({ page, request }) => {
    test.setTimeout(90_000);
    const account = newAccount('crud');
    await register(request, account);
    await loginUi(page, account);

    await openRegister(page, 'New Datacenter');
    await modal(page).locator('#dcName').fill('Journey DC');
    await modal(page).locator('#dcLocation').fill('Hanoi');
    await modal(page).getByRole('button', { name: 'Create Datacenter' }).click();
    await expect(modal(page)).toBeHidden();

    await openRegister(page, 'New Server');
    await modal(page).locator('#datacenterId').selectOption({ label: 'Journey DC (Hanoi)' });
    await modal(page).locator('#ipAddress').fill('10.62.0.1');
    await modal(page).locator('#hostname').fill('journey-web-01');
    await modal(page).locator('#osType').fill('Ubuntu 24.04');
    await modal(page).locator('#environment').selectOption('Development');
    await modal(page).getByRole('button', { name: 'Submit Server' }).click();
    await expect(modal(page)).toBeHidden();
    const row = page.locator('tbody tr').filter({ hasText: 'journey-web-01' });
    await expect(row).toBeVisible({ timeout: 15_000 });

    await page.getByRole('link', { name: /applications/i }).first().click();
    await openRegister(page, 'New Application');
    // No server selected on purpose: see UI-02.
    await modal(page).locator('#ownerTeam').fill('QA');
    await modal(page).locator('#appCode').fill('JRN-01');
    await modal(page).locator('#appName').fill('Journey App');
    await modal(page).getByRole('button', { name: 'Deploy App' }).click();
    await expect(modal(page)).toBeHidden();
    await expect(page.locator('tbody tr').filter({ hasText: 'Journey App' })).toBeVisible({ timeout: 15_000 });

    await page.reload();
    await expect(page.locator('tbody tr').filter({ hasText: 'Journey App' })).toBeVisible({ timeout: 15_000 });

    await page.getByRole('link', { name: /servers/i }).first().click();
    await expect(row).toBeVisible({ timeout: 15_000 });
    await row.getByTitle('Delete').click();
    await expect(page.getByText(/currently empty/)).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Confirm Delete' }).click();
    await expect(row).toHaveCount(0, { timeout: 15_000 });
  });

  test('registering a server with missing fields shows an error and calls no API', async ({ page, request }) => {
    const account = newAccount('missing');
    await register(request, account);
    await loginUi(page, account);
    let posts = 0;
    page.on('request', item => { if (item.method() === 'POST' && item.url().endsWith('/api/v1/servers')) posts += 1; });
    await openRegister(page, 'New Server');
    await modal(page).getByRole('button', { name: 'Submit Server' }).click();
    await expect(modal(page).getByText(/are required/)).toBeVisible();
    expect(posts).toBe(0);
  });

  test('stored HTML in a hostname renders as text and does not execute', async ({ page, request }) => {
    const owner = await newSession(request, 'xss');
    const datacenter = await createDatacenter(request, owner);
    const payload = '<img src=x onerror="window.__xss=1">';
    await createServer(request, owner, datacenter.id, { hostname: payload });
    await loginUi(page, owner.account);
    await expect(page.locator('tbody').getByText(payload, { exact: true })).toBeVisible({ timeout: 15_000 });
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  });

  test('bulk import saves valid rows and keeps invalid rows for correction', async ({ page, request }) => {
    const owner = await newSession(request, 'bulk');
    await createDatacenter(request, owner);
    await loginUi(page, owner.account);
    await upload(page, [
      ['bulk-01', '10.63.0.1', 'Development', 'BLK-1', 'Bulk One', 'QA', '443', 'HTTPS'],
      ['bulk-02', '999.63.0.2', 'Development', 'BLK-2', 'Bulk Two', 'QA', '443', 'HTTPS'],
    ]);
    const importRequest = page.waitForResponse(item => item.url().endsWith('/api/v1/inventory/import'));
    await page.getByRole('button', { name: 'Fast Import 1 Valid Rows' }).click();
    expect((await importRequest).status()).toBe(200);
    await expect(page.getByText('Successfully imported 1 rows')).toBeVisible();
    await page.goto('/inventory/servers');
    await expect(page.locator('tbody tr').filter({ hasText: 'bulk-01' })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('tbody tr').filter({ hasText: 'bulk-02' })).toHaveCount(0);
  });

  test('bulk import into a catalog without a datacenter reports the reason', async ({ page, request }) => {
    const account = newAccount('nodc');
    await register(request, account);
    await loginUi(page, account);
    await upload(page, [['nodc-01', '10.64.0.1', 'Production', 'NDC-1', 'No DC', 'QA', '443', 'HTTPS']]);
    await page.getByRole('button', { name: 'Fast Import 1 Valid Rows' }).click();
    await expect(page.getByText(/does not have a datacenter/).first()).toBeVisible({ timeout: 10_000 });
  });

  test('a corrupt workbook does not crash the import dialog', async ({ page, request }) => {
    const account = newAccount('corrupt');
    await register(request, account);
    await loginUi(page, account);
    await page.getByRole('button', { name: /import/i }).first().click();
    await page.locator('input[type="file"]').setInputFiles({
      name: 'broken.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from('PK\u0003\u0004 not really a workbook'),
    });
    await expect(page.getByText('Failed to parse the Excel file.')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Import Your Inventory')).toBeVisible();
  });

  test('search in the server table finds a server by hostname', async ({ page, request }) => {
    const owner = await newSession(request, 'find');
    const datacenter = await createDatacenter(request, owner);
    await createServer(request, owner, datacenter.id, { hostname: 'find-alpha', ipAddress: '10.65.0.1' });
    await createServer(request, owner, datacenter.id, { hostname: 'find-beta', ipAddress: '10.65.0.2' });
    await loginUi(page, owner.account);
    const search = page.waitForResponse(item => new URL(item.url()).pathname === '/api/v1/search');
    await page.getByPlaceholder('Filter results...').fill('find-alpha');
    expect((await search).status()).toBe(200);
    const option = page.locator('li').filter({ hasText: 'find-alpha' });
    await expect(option).toBeVisible();
    await expect(page.locator('li').filter({ hasText: 'find-beta' })).toHaveCount(0);
  });

  test('a server API failure shows no stale rows and does not blank the page', async ({ page, request }) => {
    const account = newAccount('fail');
    await register(request, account);
    await page.route(item => item.pathname === '/api/v1/servers',
      route => route.fulfill({ status: 500, json: { title: 'boom' } }));
    await loginUi(page, account);
    await expect(page.getByRole('button', { name: /register entity/i })).toBeVisible();
    await expect(page.locator('tbody tr').filter({ hasText: 'e2e-' })).toHaveCount(0);
  });

  test('UI-01 a server registered with the form defaults is visible right after it is created', async ({ page, request }) => {
    // The form defaults to Production while the table silently filters on Development.
    const owner = await newSession(request, 'ui01');
    const datacenter = await createDatacenter(request, owner);
    await loginUi(page, owner.account);
    await openRegister(page, 'New Server');
    await modal(page).locator('#datacenterId').selectOption(datacenter.id);
    await modal(page).locator('#ipAddress').fill('10.66.0.1');
    await modal(page).locator('#hostname').fill('ui01-default');
    await modal(page).locator('#osType').fill('Linux');
    const created = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/api/v1/servers'));
    await modal(page).getByRole('button', { name: 'Submit Server' }).click();
    expect((await created).status(), 'precondition: created').toBe(201);
    await expect(page.locator('tbody tr').filter({ hasText: 'ui01-default' })).toBeVisible();
  });

  test('UI-02 the application form offers own servers as deployment targets', async ({ page, request }) => {
    // serverService.unwrapList ignores the cursor page shape ({ items }), so the list is always empty.
    const owner = await newSession(request, 'ui02');
    const datacenter = await createDatacenter(request, owner);
    await createServer(request, owner, datacenter.id, { hostname: 'ui02-target' });
    await loginUi(page, owner.account);
    await openRegister(page, 'New Application');
    const serverField = modal(page).getByRole('combobox', { name: 'Select Server' });
    await expect(serverField).toHaveAttribute('role', 'combobox');
    await serverField.fill('ui02-target');
    await expect(modal(page).getByRole('option', { name: /ui02-target/ })).toBeVisible();
  });

  test('deleting a server that hosts an application warns about the cascade first', async ({ page, request }) => {
    const owner = await newSession(request, 'cascade');
    const datacenter = await createDatacenter(request, owner);
    const server = await createServer(request, owner, datacenter.id, { hostname: 'cascade-host' });
    const app = await request.post(`${backend}/api/v1/applications`, {
      headers: owner.headers,
      data: {
        appCode: 'CSC-01', appName: 'Cascade App', ownerTeam: 'QA', labels: [],
        deployment: { serverId: server.id, portNumber: 443, protocol: 'HTTPS' },
      },
    });
    expect(app.status()).toBe(201);
    await loginUi(page, owner.account);
    const row = page.locator('tbody tr').filter({ hasText: 'cascade-host' });
    await row.getByTitle('Delete').click();
    await expect(page.getByText(/actively hosting/)).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Cancel' }).last().click();
    await expect(row).toBeVisible();
    await row.getByTitle('Delete').click();
    await page.getByRole('button', { name: 'Confirm Delete' }).click();
    await expect(row).toHaveCount(0, { timeout: 15_000 });
  });
});
