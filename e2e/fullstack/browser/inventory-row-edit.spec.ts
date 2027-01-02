import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  backend,
  createDatacenter,
  createServer,
  loginUi,
  newSession,
  type Session,
} from '../../fixtures/throwaway';

/**
 * Editing a server and an application in their inventory rows against the real backend: after a
 * reload the new value is on screen, and a field the user did not edit is unchanged when the
 * record is read back from the API.
 */

type ServerRecord = {
  id: string;
  datacenterId: string;
  ipAddress: string;
  hostname: string;
  osType: string;
  environment: string;
  status: string;
};

type ApplicationRecord = {
  id: string;
  appCode: string;
  appName: string;
  ownerTeam: string;
  risk: string;
  techStack: string;
};

async function readRecord<T>(request: APIRequestContext, session: Session, path: string): Promise<T> {
  const response = await request.get(`${backend}${path}`, { headers: session.headers });
  expect(response.status(), `precondition: GET ${path}`).toBe(200);
  return await response.json() as T;
}

async function createApplication(request: APIRequestContext, session: Session, serverId: string) {
  const response = await request.post(`${backend}/api/v1/applications`, {
    headers: session.headers,
    data: {
      appCode: 'ROW-01',
      appName: 'Row Edit App',
      ownerTeam: 'Payments',
      risk: 'High',
      icon: 'shopping-cart',
      techStack: 'React 18',
      labels: [],
      deployment: { serverId, portNumber: 8443, protocol: 'HTTP' },
    },
  });
  expect(response.status(), 'precondition: create application').toBe(201);
  return await response.json() as { id: string };
}

async function openApplicationsTab(page: Page, main: Locator) {
  await main.getByRole('link', { name: 'Applications', exact: true }).click();
  await expect(page).toHaveURL(/\/inventory\/applications$/);
}

test('a server and an application are edited in the row and the new values survive a reload', async ({
  page,
  request,
}) => {
  const owner = await newSession(request, 'rowedit');
  const datacenter = await createDatacenter(request, owner, 'Row Edit DC');
  const server = await createServer(request, owner, datacenter.id, {
    hostname: 'rowedit-web-01',
    ipAddress: '10.91.0.1',
    osType: 'Ubuntu 24.04',
    environment: 'Staging',
    status: 'Active',
  });
  const application = await createApplication(request, owner, server.id);

  const serverBefore = await readRecord<ServerRecord>(request, owner, `/api/v1/servers/${server.id}`);
  const applicationBefore = await readRecord<ApplicationRecord>(request, owner, `/api/v1/applications/${application.id}`);

  await loginUi(page, owner.account);
  const main = page.locator('main');

  // ── Server row ────────────────────────────────────────────────────────────
  const serverRow = main.locator('tbody tr', { hasText: '10.91.0.1' }).first();
  await expect(serverRow).toBeVisible({ timeout: 15_000 });
  await serverRow.getByRole('button', { name: 'Edit' }).click();
  const hostname = serverRow.getByLabel(/hostname/i);
  await expect(hostname, 'the row does not turn into fields in place').toHaveValue('rowedit-web-01');
  await hostname.fill('rowedit-web-02');

  const serverUpdate = page.waitForResponse((response) =>
    response.request().method() === 'PUT' && new URL(response.url()).pathname === `/api/v1/servers/${server.id}`);
  await serverRow.getByRole('button', { name: 'Save' }).click();
  expect((await serverUpdate).status(), 'server update response').toBe(204);
  await expect(serverRow.getByRole('button', { name: 'Edit' })).toBeVisible({ timeout: 15_000 });

  await page.reload();
  await expect(main.locator('tbody tr', { hasText: 'rowedit-web-02' }).first()).toBeVisible({ timeout: 15_000 });

  const serverAfter = await readRecord<ServerRecord>(request, owner, `/api/v1/servers/${server.id}`);
  expect(serverAfter.hostname, 'the edited hostname is stored').toBe('rowedit-web-02');
  expect(serverAfter.ipAddress, 'the IP address was not edited').toBe(serverBefore.ipAddress);
  expect(serverAfter.osType, 'the OS type was not edited').toBe(serverBefore.osType);
  expect(serverAfter.environment, 'the environment was not edited').toBe(serverBefore.environment);
  expect(serverAfter.status, 'the status was not edited').toBe(serverBefore.status);
  expect(serverAfter.datacenterId, 'the datacenter was not edited').toBe(serverBefore.datacenterId);

  // ── Application row ───────────────────────────────────────────────────────
  await openApplicationsTab(page, main);
  const applicationRow = main.locator('tbody tr', { hasText: 'ROW-01' }).first();
  await expect(applicationRow).toBeVisible({ timeout: 15_000 });
  await applicationRow.getByRole('button', { name: 'Edit' }).click();
  const name = applicationRow.getByLabel(/name/i);
  await expect(name, 'the row does not turn into fields in place').toHaveValue('Row Edit App');
  await name.fill('Row Edit App EU');

  const applicationUpdate = page.waitForResponse((response) =>
    response.request().method() === 'PUT'
    && new URL(response.url()).pathname === `/api/v1/applications/${application.id}`);
  await applicationRow.getByRole('button', { name: 'Save' }).click();
  expect((await applicationUpdate).status(), 'application update response').toBe(204);
  await expect(applicationRow.getByRole('button', { name: 'Edit' })).toBeVisible({ timeout: 15_000 });

  await page.reload();
  await expect(main.locator('tbody tr', { hasText: 'Row Edit App EU' }).first()).toBeVisible({ timeout: 15_000 });

  const applicationAfter = await readRecord<ApplicationRecord>(
    request, owner, `/api/v1/applications/${application.id}`);
  expect(applicationAfter.appName, 'the edited name is stored').toBe('Row Edit App EU');
  expect(applicationAfter.appCode, 'the app code was not edited').toBe(applicationBefore.appCode);
  expect(applicationAfter.ownerTeam, 'the owner team was not edited').toBe(applicationBefore.ownerTeam);
  expect(applicationAfter.risk, 'the risk level was not edited').toBe(applicationBefore.risk);
  expect(applicationAfter.techStack, 'the tech stack was not edited').toBe(applicationBefore.techStack);
});
