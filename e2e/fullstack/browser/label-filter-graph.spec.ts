import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import {
  backend,
  createDatacenter,
  createServer,
  loginUi,
  newSession,
} from "../../fixtures/throwaway";

/**
 * The label filter has to reach the real server on every surface it appears on: the inventory
 * table narrows by `labelIds` on the list endpoint, and the Dependencies graph and the Topology
 * Map narrow by `labelIds` on `/api/v1/topology/map`. A fresh throwaway account holds two servers,
 * one labelled `env: x` and one without, each with one application, so "only the labelled server
 * is there" is visible and nothing else can explain which row or node is missing.
 */

type ThrowawaySession = Awaited<ReturnType<typeof newSession>>;

async function createApplication(request: APIRequestContext, session: ThrowawaySession, serverId: string, stamp: string) {
  const response = await request.post(`${backend}/api/v1/Applications`, {
    headers: session.headers,
    data: {
      appCode: `LFG${stamp}`,
      appName: `lfg-app-${stamp}`,
      ownerTeam: "Platform",
      risk: "LOW",
      deployment: { serverId, portNumber: 8443, protocol: "HTTPS" },
      labels: [],
    },
  });
  expect(response.status(), `precondition: application on ${serverId}`).toBe(201);
}

async function openLabelFilter(page: Page) {
  await page.getByRole("button", { name: "Labels", exact: true }).first().click();
  await expect(page.getByPlaceholder("Search labels...")).toBeVisible({ timeout: 15_000 });
}

function labelOption(page: Page) {
  return page.getByRole("button").filter({ hasText: /env\s*:?\s*x/i }).first();
}

async function chooseAndClearLabel(page: Page, labelledHost: string, plainHost: string) {
  await expect(page.getByText(plainHost, { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(labelledHost, { exact: true })).toBeVisible({ timeout: 20_000 });

  await openLabelFilter(page);
  await labelOption(page).click();

  await expect(page.getByText(plainHost, { exact: true })).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByText(labelledHost, { exact: true })).toBeVisible({ timeout: 20_000 });

  // The dropdown stays open after a choice, so clearing is one click away.
  await page.getByRole("button", { name: "Clear labels" }).click();

  await expect(page.getByText(plainHost, { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(labelledHost, { exact: true })).toBeVisible({ timeout: 20_000 });
}

test.describe("Label filter on inventory, dependencies and topology", () => {
  test("a chosen label narrows each surface to the labelled server and clearing brings both back", async ({ page, request }) => {
    const session = await newSession(request, "labelfilter");
    const datacenter = await createDatacenter(request, session);
    const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
    const labelledHost = `lfg-labelled-${stamp.toLowerCase()}`;
    const plainHost = `lfg-plain-${stamp.toLowerCase()}`;

    const labelled = await createServer(request, session, datacenter.id, {
      hostname: labelledHost,
      ipAddress: "10.60.0.11",
      labels: [{ key: "env", value: "x" }],
    });
    const plain = await createServer(request, session, datacenter.id, {
      hostname: plainHost,
      ipAddress: "10.60.0.12",
      labels: [],
    });
    await createApplication(request, session, labelled.id, `${stamp}1`);
    await createApplication(request, session, plain.id, `${stamp}2`);

    await loginUi(page, session.account);

    // Inventory: the list endpoint filters by the chosen label id.
    await expect(page.getByPlaceholder("Filter results...")).toBeVisible({ timeout: 15_000 });
    await chooseAndClearLabel(page, labelledHost, plainHost);

    // Dependencies: the map endpoint filters by the chosen label id and lays the labelled server out.
    await page.getByRole("link", { name: "Dependencies" }).click();
    await expect(page).toHaveURL(/\/dependency-manager$/);
    await expect(page.getByRole("button", { name: "Auto-Map from DB" })).toBeVisible({ timeout: 15_000 });
    await chooseAndClearLabel(page, labelledHost, plainHost);

    // Topology Map: the same map endpoint and the same label filter.
    await page.getByRole("link", { name: "Topology Map" }).click();
    await expect(page).toHaveURL(/\/topology$/);
    await expect(page.getByText(/Total Assets:/)).toBeVisible({ timeout: 15_000 });
    await chooseAndClearLabel(page, labelledHost, plainHost);
  });
});
