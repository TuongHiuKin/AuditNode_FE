import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import {
  backend,
  createDatacenter,
  createServer,
  loginUi,
  newSession,
  type Session,
} from "../../fixtures/throwaway";

/**
 * Moving several applications to another server on the real stack: two applications leave their
 * servers for the target and the inventory shows them there, a move the server refuses changes
 * nothing, and the dependency graph can still be saved after a move.
 */

type Fixture = {
  owner: Awaited<ReturnType<typeof newSession>>;
  hanoi: { id: string; hostname: string };
  saigon: { id: string; hostname: string };
  target: { id: string; hostname: string };
  checkout: { id: string; name: string; port: number };
  reporting: { id: string; name: string; port: number };
  gateway: { id: string; name: string; port: number };
  ports: { base: number };
};

async function createApplication(
  request: APIRequestContext,
  session: Session,
  serverId: string,
  name: string,
  port: number,
) {
  const response = await request.post(`${backend}/api/v1/Applications`, {
    headers: session.headers,
    data: {
      appCode: name.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 40),
      appName: name,
      ownerTeam: "Platform",
      risk: "LOW",
      deployment: { serverId, portNumber: port, protocol: "HTTP" },
      labels: [],
    },
  });
  expect(response.status(), `precondition: create application ${name}`).toBe(201);
  const body = await response.json() as { id: string };
  return { id: body.id, name, port };
}

/** Three servers, two applications on different servers and one already on the target server. */
async function seeded(request: APIRequestContext, tag: string): Promise<Fixture> {
  const owner = await newSession(request, tag);
  const datacenter = await createDatacenter(request, owner);
  const octet = 20 + Math.floor(Math.random() * 200);
  const hanoi = await createServer(request, owner, datacenter.id, { hostname: `${tag}-hanoi`, ipAddress: `10.71.${octet}.11` });
  const saigon = await createServer(request, owner, datacenter.id, { hostname: `${tag}-saigon`, ipAddress: `10.71.${octet}.12` });
  const target = await createServer(request, owner, datacenter.id, { hostname: `${tag}-target`, ipAddress: `10.71.${octet}.13` });

  const base = 20000 + Math.floor(Math.random() * 25000);
  const checkout = await createApplication(request, owner, hanoi.id, `${tag} Checkout`, base);
  const reporting = await createApplication(request, owner, saigon.id, `${tag} Reporting`, base + 1);
  const gateway = await createApplication(request, owner, target.id, `${tag} Gateway`, base + 2);

  return { owner, hanoi, saigon, target, checkout, reporting, gateway, ports: { base } };
}

/** The servers one application is deployed on, read from the API. */
async function serversOf(request: APIRequestContext, session: Session, appId: string) {
  const response = await request.get(`${backend}/api/v1/applications/${appId}`, { headers: session.headers });
  expect(response.status(), "read the application").toBe(200);
  const body = await response.json() as { servers?: { id: string; hostname: string; portNumber: number | string }[] };
  return body.servers ?? [];
}

async function openApplications(page: Page, owner: Fixture["owner"]): Promise<void> {
  await loginUi(page, owner.account);
  await page.goto("/inventory/applications");
  await expect(page.locator("main tbody tr").first()).toBeVisible({ timeout: 20_000 });
}

function appRow(page: Page, name: string): Locator {
  return page.locator("main tbody tr", { hasText: name }).first();
}

async function startMoveSelection(page: Page): Promise<void> {
  await page.locator("main").getByRole("button", { name: "Move to server" }).click();
  await expect(page.getByText("Move Selection Mode")).toBeVisible();
}

async function openMoveDialog(page: Page): Promise<Locator> {
  await page.locator("main").getByRole("button", { name: "Move to server" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(dialog.getByRole("combobox")).toBeVisible();
  return dialog;
}

async function chooseServer(dialog: Locator, hostname: string): Promise<void> {
  const combo = dialog.getByRole("combobox");
  await combo.click();
  await dialog.getByRole("option", { name: new RegExp(hostname) }).click();
  await expect(combo).toHaveValue(hostname);
}

/** Moves the applications named in `names` from the Applications tab to `target.hostname`. */
async function moveApplications(page: Page, names: string[], target: { hostname: string }): Promise<void> {
  await startMoveSelection(page);
  for (const name of names) await appRow(page, name).click();
  const dialog = await openMoveDialog(page);
  await chooseServer(dialog, target.hostname);
  const move = dialog.getByRole("button", { name: "Move", exact: true });
  await expect(move).toBeEnabled({ timeout: 20_000 });
  await move.click();
}

test.describe("Move applications to another server", () => {
  test.setTimeout(120_000);

  test("moves two applications and the inventory shows them on the new server", async ({ page, request }) => {
    const data = await seeded(request, "move");
    await openApplications(page, data.owner);

    await moveApplications(page, [data.checkout.name, data.reporting.name], data.target);

    const toast = page.locator("[data-sonner-toast]").first();
    await expect(toast).toContainText(data.target.hostname, { timeout: 20_000 });
    await expect(toast).toContainText("2");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.getByText("Move Selection Mode")).toHaveCount(0);

    // The reloaded inventory shows the new server on the expanded row.
    await expect(appRow(page, data.checkout.name)).toBeVisible({ timeout: 20_000 });
    await appRow(page, data.checkout.name).click();
    await expect(
      page.locator("main tbody tr").filter({ hasText: data.target.hostname }).first(),
    ).toBeVisible({ timeout: 20_000 });

    for (const moved of [data.checkout, data.reporting]) {
      const servers = await serversOf(request, data.owner, moved.id);
      expect(servers.map((server) => server.id), `${moved.name} is deployed on the target server`).toEqual([
        data.target.id,
      ]);
      expect(Number(servers[0].portNumber), `${moved.name} keeps its port`).toBe(moved.port);
    }
    expect((await serversOf(request, data.owner, data.gateway.id)).map((server) => server.id)).toEqual([
      data.target.id,
    ]);
  });

  test("a move that is refused changes nothing", async ({ page, request }) => {
    const data = await seeded(request, "refuse");
    await openApplications(page, data.owner);

    await startMoveSelection(page);
    await appRow(page, data.checkout.name).click();
    const dialog = await openMoveDialog(page);
    await chooseServer(dialog, data.target.hostname);
    const move = dialog.getByRole("button", { name: "Move", exact: true });
    await expect(move).toBeEnabled({ timeout: 20_000 });

    // Another application takes the port on the target server after the preview said it was free.
    const taker = `${data.checkout.name} blocker`;
    await createApplication(request, data.owner, data.target.id, taker, data.checkout.port);

    const refused = page.waitForResponse(
      (response) => response.request().method() === "POST"
        && /\/api\/v1\/applications\/deployments\/move$/i.test(new URL(response.url()).pathname),
      { timeout: 20_000 },
    );
    await move.click();
    expect((await refused).status(), "the move is refused with 409").toBe(409);

    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(/nothing (was|has been) moved|no deployments? (was|were) moved/i, {
      timeout: 20_000,
    });
    await expect(
      dialog.locator("tr", { hasText: data.checkout.name }).first(),
      "the refusal names the application holding the port",
    ).toContainText(`Port ${data.checkout.port} is used by ${taker} on this server`, { timeout: 20_000 });

    // Nothing changed: the application still listens where it did.
    const servers = await serversOf(request, data.owner, data.checkout.id);
    expect(servers.map((server) => server.id), "the refused move kept the deployment").toEqual([data.hanoi.id]);
    expect(Number(servers[0].portNumber)).toBe(data.checkout.port);
  });

  test("saving the dependency graph works after a move", async ({ page, request }) => {
    const data = await seeded(request, "graph");
    await openApplications(page, data.owner);

    await moveApplications(page, [data.checkout.name], data.target);
    await expect(page.locator("[data-sonner-toast]").first()).toContainText(data.target.hostname, {
      timeout: 20_000,
    });
    await expect(page.getByRole("dialog")).toBeHidden({ timeout: 20_000 });

    await page.getByRole("link", { name: "Dependencies" }).first().click();
    await expect(page.locator(".react-flow__pane").first()).toBeVisible({ timeout: 20_000 });

    const saveButton = page.getByRole("button", { name: /Save Network State/ });
    await expect(saveButton, "the graph of this visit is loaded").toBeEnabled({ timeout: 20_000 });

    const saved = page.waitForResponse(
      (response) => response.url().includes("/api/v1/topology/state")
        && response.request().method() === "PUT",
      { timeout: 20_000 },
    );
    await saveButton.click();
    expect((await saved).status(), "the save after a move is accepted").toBeLessThan(300);
    await expect(page.getByText(/Network state saved/).first()).toBeVisible({ timeout: 20_000 });
  });
});
