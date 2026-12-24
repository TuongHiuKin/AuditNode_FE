import { test, expect, type Page } from "@playwright/test";

/**
 * One label filter, above the table, covers all data: the chosen label travels to the API as
 * `labelIds` (repeated, one per id) and the server answers with the matching rows, including
 * rows that only a later page would have shown. Two labels that share a value ("prod") stay
 * apart because the filter carries ids, not values. The "Share label" dialog has its own label
 * choice, limited to labels the user may share, and reaches labels beyond the first page.
 *
 * The API is mocked in the browser so the suite claims nothing about the backend.
 */

const DESKTOP = { width: 1440, height: 900 };

const ENV_PROD = {
  id: "11111111-1111-4111-8111-111111111111",
  key: "env",
  value: "prod",
  ownerUserId: "mock-owner",
  kind: "business",
  isProtected: false,
  effectivePermission: "owner",
  sharedLabelIds: [],
  capabilities: {
    canRead: true,
    canEditProperties: true,
    canCreate: true,
    canDelete: true,
    canChangeLabels: true,
    canChangeOwner: false,
    canManageGrants: true,
  },
};

const TIER_PROD = {
  ...ENV_PROD,
  id: "22222222-2222-4222-8222-222222222222",
  key: "tier",
};

const OWNER_LABEL = {
  ...ENV_PROD,
  id: "33333333-3333-4333-8333-333333333333",
  key: "OWNER",
  value: "mock-owner",
  kind: "owner",
  isProtected: true,
  capabilities: { ...ENV_PROD.capabilities, canManageGrants: false },
};

function server(id: string, hostname: string, labels: { key: string; value: string }[]) {
  return {
    id,
    ipAddress: "10.0.0.1",
    hostname,
    osType: "Ubuntu 24.04",
    environment: "Production",
    status: "Active",
    datacenterId: "dc-1",
    labels,
    ownerUserId: "mock-owner",
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities: ENV_PROD.capabilities,
  };
}

const WEB_01 = server("srv-web-01", "web-01", [{ key: "env", value: "prod" }]);
const STAGING_03 = server("srv-staging-03", "staging-03", [{ key: "env", value: "staging" }]);
const DB_02 = server("srv-db-02", "db-02", [{ key: "tier", value: "prod" }]);

const DATACENTER = { id: "dc-1", name: "Mock Region 1", location: "Hanoi" };

function page(items: unknown[], nextCursor: string | null = null) {
  return { items, nextCursor, hasNextPage: nextCursor !== null };
}

function optionButton(page_: Page, label: { key: string; value: string }) {
  return page_.getByRole("button").filter({ hasText: new RegExp(`\\b${label.key}\\s*:?\\s*${label.value}\\b`, "i") }).first();
}

/** The label ids a recorded list request carried on the wire. */
function sentLabelIds(url: URL): string[] {
  return url.searchParams.getAll("labelIds");
}

type ApiOptions = {
  labels?: { items: unknown[]; nextCursor: string | null };
  secondLabelsPage?: unknown[];
  servers: (url: URL) => { items: unknown[]; nextCursor: string | null };
};

async function mockApi(page_: Page, options: ApiOptions) {
  const serverRequests: URL[] = [];
  const labelRequests: URL[] = [];

  await page_.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page_.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({ json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] } }),
  );
  await page_.route(/\/api\/v1\/labels\/[^/]+\/grants$/, (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({
        status: 201,
        json: {
          id: "grant-1",
          labelId: TIER_PROD.id,
          granteeUserId: "user-2",
          permission: "viewer",
          expiresAt: null,
          revokedAt: null,
          version: 1,
        },
      });
    }
    return route.fulfill({ json: [] });
  });
  await page_.route(/\/api\/v1\/labels\/[^/]+\/share-links/, (route) => route.fulfill({ json: [] }));
  await page_.route(/\/api\/v1\/labels\/[^/]+\/share-options/, (route) =>
    route.fulfill({ json: { users: [{ id: "user-2", username: "reviewer" }], sharesAllOwnerResources: false } }),
  );
  await page_.route(/\/api\/v1\/labels(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    labelRequests.push(url);
    const items = options.labels?.items ?? [ENV_PROD, TIER_PROD];
    if (url.searchParams.get("cursor") && options.secondLabelsPage) {
      return route.fulfill({ json: page(options.secondLabelsPage) });
    }
    return route.fulfill({ json: page(items, options.labels?.nextCursor ?? null) });
  });
  await page_.route(/\/api\/v1\/servers(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    serverRequests.push(url);
    const answer = options.servers(url);
    return route.fulfill({ json: page(answer.items, answer.nextCursor) });
  });
  await page_.route(/\/api\/v1\/datacenters(?:\?|$)/, (route) => route.fulfill({ json: page([DATACENTER]) }));
  await page_.route(/\/api\/v1\/applications(?:\?|$)/, (route) => route.fulfill({ json: page([]) }));
  await page_.route(/\/api\/v1\/external-services(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page_.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));

  return { serverRequests, labelRequests };
}

async function signIn(page_: Page) {
  await page_.setViewportSize(DESKTOP);
  await page_.goto("/inventory");
  await page_.locator("#login-username").fill("mock-owner");
  await page_.locator("#login-password").fill("mock-password");
  await page_.locator("#login-submit").click();
  await expect(page_.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });
  await expect(page_.getByPlaceholder("Filter results...")).toBeVisible({ timeout: 15000 });
}

async function openLabelFilter(page_: Page) {
  await page_.getByRole("button", { name: "Labels", exact: true }).click();
  await expect(page_.getByPlaceholder("Search labels...")).toBeVisible();
}

test.describe("One label filter that covers all data", () => {
  test("finds a match that only the second page has", async ({ page: browserPage }) => {
    const { serverRequests } = await mockApi(browserPage, {
      servers: (url) => {
        const labelIds = sentLabelIds(url);
        if (labelIds.includes(TIER_PROD.id)) return { items: [DB_02], nextCursor: null };
        if (labelIds.includes(ENV_PROD.id)) return { items: [WEB_01], nextCursor: null };
        if (url.searchParams.get("cursor") === "servers-page-2") return { items: [DB_02], nextCursor: null };
        return { items: [WEB_01, STAGING_03], nextCursor: "servers-page-2" };
      },
    });
    await signIn(browserPage);

    await expect(browserPage.getByText("web-01", { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(browserPage.getByText("db-02", { exact: true })).toHaveCount(0);

    await openLabelFilter(browserPage);
    await optionButton(browserPage, TIER_PROD).click();

    await expect
      .poll(
        () => serverRequests.filter((url) => sentLabelIds(url).includes(TIER_PROD.id)).length,
        { message: "choosing a label must ask the API for the rows carrying its id", timeout: 10000 },
      )
      .toBeGreaterThan(0);

    const filtered = serverRequests.find((url) => sentLabelIds(url).includes(TIER_PROD.id))!;
    expect(sentLabelIds(filtered), `labelIds sent as ${filtered.search}`).toEqual([TIER_PROD.id]);
    expect(filtered.searchParams.has("labelKey"), `the request still carries labelKey: ${filtered.search}`).toBe(false);
    expect(filtered.searchParams.has("labelValue"), `the request still carries labelValue: ${filtered.search}`).toBe(false);

    await expect(browserPage.getByText("db-02", { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(browserPage.getByText("web-01", { exact: true })).toHaveCount(0);
  });

  test("does not treat another label with the same value as the same label", async ({ page: browserPage }) => {
    const { serverRequests } = await mockApi(browserPage, {
      servers: (url) => {
        const labelIds = sentLabelIds(url);
        if (labelIds.includes(ENV_PROD.id)) return { items: [WEB_01], nextCursor: null };
        if (labelIds.includes(TIER_PROD.id)) return { items: [DB_02], nextCursor: null };
        return { items: [WEB_01, DB_02], nextCursor: null };
      },
    });
    await signIn(browserPage);

    await expect(browserPage.getByText("web-01", { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(browserPage.getByText("db-02", { exact: true })).toBeVisible();

    await openLabelFilter(browserPage);
    await optionButton(browserPage, ENV_PROD).click();

    await expect
      .poll(
        () => serverRequests.filter((url) => sentLabelIds(url).includes(ENV_PROD.id)).length,
        { message: "env: prod must ask the API for the env label id", timeout: 10000 },
      )
      .toBeGreaterThan(0);
    const filtered = serverRequests.find((url) => sentLabelIds(url).includes(ENV_PROD.id))!;
    expect(sentLabelIds(filtered), `labelIds sent as ${filtered.search}`).toEqual([ENV_PROD.id]);
    expect(sentLabelIds(filtered)).not.toContain(TIER_PROD.id);

    await expect(browserPage.getByText("db-02", { exact: true })).toHaveCount(0);
    await expect(browserPage.getByText("web-01", { exact: true })).toBeVisible();
  });

  test("shares a label chosen in the dialog, including one beyond the first page", async ({ page: browserPage }) => {
    const { serverRequests } = await mockApi(browserPage, {
      labels: { items: [OWNER_LABEL, ENV_PROD], nextCursor: "labels-page-2" },
      secondLabelsPage: [TIER_PROD],
      servers: () => ({ items: [WEB_01], nextCursor: null }),
    });
    await signIn(browserPage);
    await expect(browserPage.getByText("web-01", { exact: true })).toBeVisible({ timeout: 15000 });
    expect(serverRequests.length).toBeGreaterThan(0);

    await browserPage.getByRole("button", { name: "Share label" }).click();
    const dialog = browserPage.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: 10000 });

    const labelChoice = dialog.getByLabel("Label to share");
    await expect(labelChoice).toBeVisible();
    const offered = await labelChoice.locator("option").allTextContents();
    expect(offered.join(" | "), "a label without grant permission must not be offered").not.toMatch(/OWNER/i);
    expect(offered.join(" | ")).toMatch(/env:\s*prod/i);

    await dialog.getByRole("button", { name: /load more/i }).click();
    await expect(labelChoice.locator("option").filter({ hasText: /tier:\s*prod/i })).toHaveCount(1, { timeout: 10000 });

    const grantsRead = browserPage.waitForRequest(
      (request) => request.method() === "GET" && request.url().endsWith(`/api/v1/labels/${TIER_PROD.id}/grants`),
    );
    await labelChoice.selectOption(TIER_PROD.id);
    await grantsRead;

    const grantRequest = browserPage.waitForRequest(
      (request) => request.method() === "POST" && request.url().endsWith(`/api/v1/labels/${TIER_PROD.id}/grants`),
    );

    await dialog.getByLabel("Search system users").fill("reviewer");
    await expect(dialog.getByRole("option", { name: "reviewer" })).toHaveCount(1, { timeout: 10000 });
    await dialog.getByLabel("Grant user").selectOption("user-2");
    await dialog.getByRole("button", { name: "Grant", exact: true }).click();

    expect((await grantRequest).postDataJSON()).toEqual({
      granteeUserId: "user-2",
      permission: "viewer",
      expiresAt: null,
    });
  });
});
