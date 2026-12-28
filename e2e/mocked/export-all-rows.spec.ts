import { test, expect, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFile } from "node:fs/promises";

/**
 * "Export all matching rows" in a real browser with the API mocked: the Servers and the
 * Applications tab each list two pages, the table loads only the first one, and the export
 * button of the export selection mode writes a CSV that holds every row of both pages in list
 * order. The case runs at 1440x900 and at 390x844: the downloaded CSV content, no sideways
 * scroll of the page and an axe scan of the export selection mode.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const BLOCKING = new Set(["serious", "critical"]);

type Capabilities = {
  canRead: boolean;
  canEditProperties: boolean;
  canCreate: boolean;
  canDelete: boolean;
  canChangeLabels: boolean;
  canChangeOwner: boolean;
  canManageGrants: boolean;
};

const OWNER: Capabilities = {
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: false,
  canManageGrants: true,
};

type Label = { key: string; value: string };

function serverRow(
  id: string,
  hostname: string,
  ipAddress: string,
  osType: string,
  environment: string,
  datacenter: { id: string; name: string },
  labels: Label[],
) {
  return {
    id,
    datacenterId: datacenter.id,
    datacenterName: datacenter.name,
    ipAddress,
    hostname,
    osType,
    environment,
    status: "Active",
    applications: [],
    labels,
    ownerUserId: "mock-owner",
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities: OWNER,
  };
}

const REGION_1 = { id: "dc-1", name: "Mock Region 1" };
const REGION_2 = { id: "dc-2", name: "Mock Region 2" };

const WEB_01 = serverRow("srv-web-01", "web-01", "10.30.0.1", "Ubuntu 24.04", "Production", REGION_1, [{ key: "env", value: "prod" }]);
const DB_02 = serverRow("srv-db-02", "db-02", "10.30.0.2", "Debian 12", "Staging", REGION_2, []);
const CACHE_03 = serverRow("srv-cache-03", "cache-03", "10.30.0.3", "Ubuntu 22.04", "Production", REGION_1, [{ key: "tier", value: "cache" }]);

function deployment(portMappingId: string, on: ReturnType<typeof serverRow>, portNumber: number, protocol: string) {
  return {
    portMappingId,
    id: on.id,
    hostname: on.hostname,
    ipAddress: on.ipAddress,
    portNumber,
    protocol,
  };
}

function appRow(
  id: string,
  appCode: string,
  appName: string,
  ownerTeam: string,
  risk: string,
  techStack: string,
  servers: ReturnType<typeof deployment>[],
  labels: Label[],
) {
  return {
    id,
    appCode,
    appName,
    ownerTeam,
    risk,
    icon: "box",
    techStack,
    servers,
    labels,
    ownerUserId: "mock-owner",
    effectivePermission: "owner",
    sharedLabelIds: [],
    capabilities: OWNER,
  };
}

const CHECKOUT = appRow("app-checkout", "APP-001", "Checkout web", "Payments", "High", "React 19", [
  deployment("dm-1", WEB_01, 8080, "HTTP"),
  deployment("dm-2", DB_02, 5432, "TCP"),
], [{ key: "tier", value: "core" }]);
const REPORTING = appRow("app-reporting", "APP-002", "Reporting", "Insights", "Medium", "Vue 3", [
  deployment("dm-3", WEB_01, 8081, "HTTP"),
], []);
const SHARED_AUDIT = appRow("app-audit", "APP-003", "Shared audit", "Compliance", "Low", "Go 1.24", [], []);

const SERVER_HEADER = ["IP Address", "Hostname", "OS Type", "Environment", "Status", "Datacenter", "Labels"];
const SERVER_ROWS = [
  ["10.30.0.1", "web-01", "Ubuntu 24.04", "Production", "Active", "Mock Region 1", "env=prod"],
  ["10.30.0.2", "db-02", "Debian 12", "Staging", "Active", "Mock Region 2", "N/A"],
  ["10.30.0.3", "cache-03", "Ubuntu 22.04", "Production", "Active", "Mock Region 1", "tier=cache"],
];

const APP_HEADER = [
  "App Code",
  "Application Name",
  "Owner Team",
  "Risk Level",
  "Port",
  "Protocol",
  "Port Mapping ID",
  "Deployment Server",
  "Tech Stack",
  "Labels",
];
const APP_ROWS = [
  ["APP-001", "Checkout web", "Payments", "High", "8080", "HTTP", "dm-1", "web-01", "React 19", "tier=core"],
  ["APP-001", "Checkout web", "Payments", "High", "5432", "TCP", "dm-2", "db-02", "React 19", "tier=core"],
  ["APP-002", "Reporting", "Insights", "Medium", "8081", "HTTP", "dm-3", "web-01", "Vue 3", "N/A"],
  ["APP-003", "Shared audit", "Compliance", "Low", "N/A", "N/A", "N/A", "N/A", "Go 1.24", "N/A"],
];

type CatalogPage = { items: unknown[]; nextCursor: string | null; hasNextPage: boolean };

function pageOf(items: unknown[], nextCursor: string | null = null): CatalogPage {
  return { items, nextCursor, hasNextPage: nextCursor !== null };
}

/** Reads a CSV the way a spreadsheet does: quoted fields may hold commas and doubled quotes. */
function csvRows(raw: string): string[][] {
  const content = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < content.length; index += 1) {
    const character = content[index];
    if (quoted) {
      if (character === String.fromCharCode(34)) {
        if (content[index + 1] === String.fromCharCode(34)) { field += character; index += 1; }
        else quoted = false;
      } else field += character;
      continue;
    }
    if (character === String.fromCharCode(34)) { quoted = true; continue; }
    if (character === ",") { row.push(field); field = ""; continue; }
    if (character === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
    if (character === "\r") continue;
    field += character;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

async function mockApi(page: Page) {
  await page.route(/\/api\/v1\/auth\/login$/, (route) =>
    route.fulfill({ json: { accessToken: "mock-owner-token", expiresIn: 300 } }),
  );
  await page.route(/\/api\/v1\/auth\/me$/, (route) =>
    route.fulfill({
      json: { id: "mock-owner", username: "mock-owner", email: "owner@example.test", roles: [] },
    }),
  );
  await page.route(/\/api\/v1\/labels(?:\?|$)/, (route) =>
    route.fulfill({ json: pageOf([]) }),
  );
  await page.route(/\/api\/v1\/datacenters(?:\?|$)/, (route) =>
    route.fulfill({ json: pageOf([REGION_1, REGION_2]) }),
  );
  await page.route(/\/api\/v1\/servers(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    const second = url.searchParams.get("cursor") === "servers-page-2";
    return route.fulfill({
      json: second ? pageOf([CACHE_03]) : pageOf([WEB_01, DB_02], "servers-page-2"),
    });
  });
  await page.route(/\/api\/v1\/applications(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    const second = url.searchParams.get("cursor") === "apps-page-2";
    return route.fulfill({
      json: second ? pageOf([SHARED_AUDIT]) : pageOf([CHECKOUT, REPORTING], "apps-page-2"),
    });
  });
  await page.route(/\/api\/v1\/external-services(?:\?|$)/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/probe-status$/, (route) => route.fulfill({ json: [] }));
}

async function signIn(page: Page) {
  await page.setViewportSize(DESKTOP);
  await page.goto("/inventory");
  await page.locator("#login-username").fill("mock-owner");
  await page.locator("#login-password").fill("mock-password");
  await page.locator("#login-submit").click();
  await expect(page.getByRole("link", { name: /servers/i })).toBeVisible({ timeout: 15000 });
  await expect(page).toHaveURL(/\/inventory\/servers$/);
  await expect(page.locator("main").getByPlaceholder("Filter results...")).toBeVisible({ timeout: 15000 });
}

async function waitForPhoneLayout(page: Page) {
  await expect
    .poll(
      () =>
        page
          .locator("#app-sidebar")
          .evaluate((element) => element.getBoundingClientRect().right),
      { timeout: 5000 },
    )
    .toBeLessThanOrEqual(0);
  await expect(page.locator("header").getByRole("button", { name: "Open navigation" })).toBeVisible();
}

async function waitForDockedSidebar(page: Page) {
  await expect
    .poll(
      () =>
        page
          .locator("#app-sidebar")
          .evaluate((element) => element.getBoundingClientRect().width),
      { timeout: 5000 },
    )
    .toBeGreaterThan(200);
}

/** A DOM click: Playwright's own click scrolls the nearest scroll container first. */
async function activateThroughDom(locator: Locator) {
  await locator.evaluate((element) => (element as HTMLElement).click());
}

type TabCase = {
  name: string;
  tab: string | null;
  url: RegExp;
  firstPageRows: string[];
  /** A row that only the second page holds and the table never loads. */
  secondPageRow: string;
  header: string[];
  rows: string[][];
};

const SERVERS_TAB: TabCase = {
  name: "servers",
  tab: null,
  url: /\/inventory\/servers$/,
  firstPageRows: ["web-01", "db-02"],
  secondPageRow: "cache-03",
  header: SERVER_HEADER,
  rows: SERVER_ROWS,
};

const APPLICATIONS_TAB: TabCase = {
  name: "applications",
  tab: "Applications",
  url: /\/inventory\/applications$/,
  firstPageRows: ["APP-001", "APP-002"],
  secondPageRow: "APP-003",
  header: APP_HEADER,
  rows: APP_ROWS,
};

async function openTab(page: Page, target: TabCase, viewport: { width: number; height: number }) {
  await signIn(page);
  const main = page.locator("main");
  if (target.tab !== null) {
    await main.getByRole("link", { name: target.tab, exact: true }).click();
    await expect(page).toHaveURL(target.url);
    await expect(main.getByPlaceholder("Filter results...")).toBeVisible({ timeout: 15000 });
  }
  for (const marker of target.firstPageRows) {
    await expect(main.getByText(marker, { exact: true })).toBeVisible({ timeout: 15000 });
  }
  await expect(
    main.getByText(target.secondPageRow, { exact: true }),
    "the table loaded the first page only",
  ).toHaveCount(0);

  await page.setViewportSize(viewport);
  if (viewport.width < 768) {
    await waitForPhoneLayout(page);
  } else {
    await waitForDockedSidebar(page);
  }
}

for (const viewport of [DESKTOP, PHONE]) {
  for (const target of [SERVERS_TAB, APPLICATIONS_TAB]) {
    test(`${target.name}: export all matching rows writes both pages to a CSV at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await mockApi(page);
      await openTab(page, target, viewport);
      const main = page.locator("main");

      await activateThroughDom(main.getByRole("button", { name: "Export", exact: true }));
      await activateThroughDom(main.getByRole("button", { name: /^Selective Raw Data/ }));
      await expect(main.getByText("Export Selection Mode")).toBeVisible();

      const exportAll = main.getByRole("button", { name: "Export all matching rows", exact: true });
      await expect(exportAll).toBeVisible();

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, "the page does not scroll sideways in export selection mode").toBeLessThanOrEqual(1);

      const results = await new AxeBuilder({ page }).analyze();
      const blocking = results.violations.filter((violation) => BLOCKING.has(violation.impact ?? ""));
      const rest = results.violations.filter((violation) => !BLOCKING.has(violation.impact ?? ""));
      test.info().annotations.push({
        type: "axe",
        description: `${target.name} export selection mode at ${viewport.width}x${viewport.height}: ${rest.map((violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length}`).join("; ") || "no non-blocking violations"}`,
      });
      expect(
        blocking.map((violation) => `${violation.id} (${violation.impact}): ${violation.nodes.length}`),
        `serious or critical axe violations in export selection mode on ${target.name}`,
      ).toEqual([]);

      const pending = page.waitForEvent("download");
      await activateThroughDom(exportAll);
      const download = await pending;
      expect(download.suggestedFilename()).toMatch(/\.csv$/i);

      const table = csvRows(await readFile(await download.path(), "utf8"));
      expect(table[0], "the CSV header").toEqual(target.header);
      const dataRows = table.slice(1).filter((row) => row.some((cell) => cell.length > 0));
      expect(dataRows, "every row of both pages, in list order").toEqual(target.rows);

      const scrollAfter = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(scrollAfter, "the page does not scroll sideways after the export").toBeLessThanOrEqual(1);
    });
  }
}
