import { expect, test, type Page } from '@playwright/test';
import {
  backend,
  createDatacenter,
  createServer,
  loginUi,
  newSession,
} from '../../fixtures/throwaway';

/**
 * Probe settings on a port mapping against the real backend: an owner opens the details of the
 * deployed application, switches HTTP probing on for its port, saves, and after a reload the
 * setting is still there. The stack runs no prober, so no status is awaited.
 */

type ProbeRow = {
  portMappingId: string;
  probeEnabled: boolean;
  probeKind: string;
  probeHttpPath: string | null;
};

/** Opens the row editor of the application and the details drawer from it. */
async function openDetailsDrawer(page: Page, applicationName: string) {
  const main = page.locator('main');
  await main.getByRole('link', { name: 'Applications', exact: true }).click();
  await expect(page).toHaveURL(/\/inventory\/applications$/);
  const row = main.locator('tbody tr', { hasText: applicationName }).first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.getByRole('button', { name: 'Edit' }).click();
  await row.getByRole('button', { name: 'More details' }).click();
  await expect(page.getByRole('heading', { name: 'Edit Resource' })).toBeVisible({ timeout: 15_000 });
}

test('an owner switches HTTP probing on for a port and the setting is there after a reload', async ({
  page,
  request,
}) => {
  const owner = await newSession(request, 'probe');
  const datacenter = await createDatacenter(request, owner, 'Probe DC');
  const server = await createServer(request, owner, datacenter.id, {
    hostname: 'probe-host-01',
    ipAddress: '10.92.0.1',
  });

  const created = await request.post(`${backend}/api/v1/applications`, {
    headers: owner.headers,
    data: {
      appCode: 'PRB-01',
      appName: 'Probe target',
      ownerTeam: 'core',
      risk: 'Low',
      techStack: '.NET',
      labels: [],
      deployment: { serverId: server.id, portNumber: 8080, protocol: 'TCP' },
    },
  });
  expect(created.status(), 'precondition: create application').toBe(201);
  const application = await created.json() as { id: string; servers: { portMappingId: string }[] };
  const portMappingId = application.servers[0]?.portMappingId;
  expect(portMappingId, 'precondition: the deployment has a port mapping').toBeTruthy();

  await loginUi(page, owner.account);
  await openDetailsDrawer(page, 'Probe target');

  await page.getByRole('radio', { name: /probe-host-01/i }).check();
  const enable = page.getByLabel('Enable probing');
  await expect(enable).toBeVisible({ timeout: 15_000 });
  await expect(enable).not.toBeChecked();
  await enable.check();
  await page.getByLabel('Protocol').selectOption('HTTP');
  await page.getByLabel('HTTP path').fill('/health');

  const saveResponse = page.waitForResponse((response) =>
    response.request().method() === 'PUT'
    && new URL(response.url()).pathname === `/api/v1/probe-status/${portMappingId}/settings`);
  await page.getByRole('button', { name: /save probe settings/i }).click();
  expect((await saveResponse).status(), 'probe settings update response').toBe(200);
  await expect(page.getByText('Probe settings saved')).toBeVisible({ timeout: 15_000 });

  // The API stored the setting.
  const statuses = await request.get(`${backend}/api/v1/probe-status`, { headers: owner.headers });
  expect(statuses.status(), 'precondition: read probe status').toBe(200);
  const stored = (await statuses.json() as ProbeRow[]).find((row) => row.portMappingId === portMappingId);
  expect(stored, 'the port mapping is listed').toBeTruthy();
  expect(stored).toMatchObject({ probeEnabled: true, probeKind: 'HTTP', probeHttpPath: '/health' });

  // After a reload the panel still shows the saved setting.
  await page.reload();
  await openDetailsDrawer(page, 'Probe target');
  await page.getByRole('radio', { name: /probe-host-01/i }).check();

  await expect(page.getByLabel('Enable probing')).toBeChecked({ timeout: 15_000 });
  await expect(page.getByLabel('Protocol')).toHaveValue('HTTP');
  await expect(page.getByLabel('HTTP path')).toHaveValue('/health');
});
