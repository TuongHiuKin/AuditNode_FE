import { test, expect, type Page } from '@playwright/test';

/**
 * Both graph canvases (Topology and Dependencies) must show the app's `--background` token.
 * React Flow paints the `.react-flow__background` layer (the dots surface covering the pane)
 * with `--xy-background-color`, whose dark default is its own `#141414`, so the token is read
 * from a probe element instead of being hard-coded here.
 */

const emptyPage = { items: [], nextCursor: null, hasNextPage: false };

async function mockApi(page: Page) {
  await page.route(/\/api\/v1\/auth\/login$/, route => route.fulfill({ json: { accessToken: 'mock-owner-token', expiresIn: 300 } }));
  await page.route(/\/api\/v1\/auth\/me$/, route => route.fulfill({ json: { id: 'mock-owner', username: 'mock-owner', email: 'owner@example.test', roles: [] } }));
  await page.route(/\/api\/v1\/labels(?:\?|$)/, route => route.fulfill({ json: emptyPage }));
  await page.route(/\/api\/v1\/(?:servers|applications|datacenters)(?:\?|$)/, route => route.fulfill({ json: emptyPage }));
  // The palette reads external services as a bare list, not a paged envelope.
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, route => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/topology\/state(?:\?|$)/, route => route.fulfill({ json: { version: 0, nodes: [], edges: [] } }));
  await page.route(/\/api\/v1\/topology\/map/, route => route.fulfill({ json: { servers: [], connections: [] } }));
}

async function signIn(page: Page) {
  await page.goto('/inventory');
  await page.locator('#login-username').fill('mock-owner');
  await page.locator('#login-password').fill('mock-password');
  await page.locator('#login-submit').click();
  await expect(page.getByRole('link', { name: /servers/i })).toBeVisible({ timeout: 15000 });
}

async function readCanvasBackgrounds(page: Page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('.react-flow');
    const layer = document.querySelector('.react-flow__background');
    if (!canvas) throw new Error('no .react-flow canvas in the document');
    if (!layer) throw new Error('no .react-flow__background layer in the document');
    const probe = document.createElement('div');
    probe.style.backgroundColor = 'var(--background)';
    document.body.appendChild(probe);
    const token = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      token,
      canvas: getComputedStyle(canvas).backgroundColor,
      layer: getComputedStyle(layer).backgroundColor,
    };
  });
}

test.describe('Graph canvases use the theme background', () => {
  test('the topology canvas background equals the --background token', async ({ page }) => {
    await mockApi(page);
    await signIn(page);

    await page.getByRole('link', { name: 'Topology Map' }).click();
    await expect(page).toHaveURL(/\/topology$/);
    await expect(page.locator('.react-flow')).toBeVisible();
    await expect(page.locator('.react-flow__background')).toBeVisible();

    const { token, canvas, layer } = await readCanvasBackgrounds(page);
    expect(token).not.toBe('');
    expect(token).not.toBe('rgba(0, 0, 0, 0)');
    expect({ canvas, layer }).toEqual({ canvas: token, layer: token });
  });

  test('the dependency canvas background equals the --background token', async ({ page }) => {
    await mockApi(page);
    await signIn(page);

    await page.getByRole('link', { name: 'Dependencies' }).click();
    await expect(page).toHaveURL(/\/dependency-manager$/);
    await expect(page.locator('.react-flow')).toBeVisible();
    await expect(page.locator('.react-flow__background')).toBeVisible();

    const { token, canvas, layer } = await readCanvasBackgrounds(page);
    expect(token).not.toBe('');
    expect(token).not.toBe('rgba(0, 0, 0, 0)');
    expect({ canvas, layer }).toEqual({ canvas: token, layer: token });
  });
});
