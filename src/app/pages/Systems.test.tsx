import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  businessLabel,
  catalogApp,
  checkedAtAgo,
  installSystemsApi,
  mapConnection,
  probeFor,
  projectLabel,
  renderAppAt,
  renderSystemsPage,
  serving,
  systemsApi,
  systemToggles,
  type FakeSystemsApi,
} from "@/__tests__/support/systemHealth";
import { resetProbeStatuses } from "@/services/probeStatusStore";

vi.mock("@/shared/api/client", () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

/**
 * The Systems page: one row per project label of the catalog, worst first, and the ports of a
 * row when it is opened. The page does not exist yet, so it is resolved at run time: a static
 * import would stop this file from loading at all and the run would name no behaviour. Each
 * test then fails on its own subject, and the file needs no edit when the page appears.
 */

type SystemsComponent = () => ReactNode;
const pagePath = "./Systems.tsx";
const loaded = (await import(/* @vite-ignore */ pagePath).catch(() => ({}))) as {
  Systems?: SystemsComponent;
};

function notImplemented(): never {
  throw new Error("src/app/pages/Systems.tsx does not export Systems yet");
}

const Systems = loaded.Systems ?? notImplemented;

const SETTLE = { timeout: 4000 };
const RECENT = 60_000;
const OLD = 60 * 60 * 1000;

let api: FakeSystemsApi;

function setup(overrides: Partial<FakeSystemsApi> = {}): FakeSystemsApi {
  api = systemsApi(overrides);
  installSystemsApi(api);
  return api;
}

beforeEach(() => {
  resetProbeStatuses();
});

function orderOf(text: string, names: string[]): number[] {
  return names.map((name) => text.indexOf(name));
}

function expectInOrder(text: string, names: string[]) {
  const positions = orderOf(text, names);
  expect(positions.every((position) => position >= 0), `one of ${names.join(", ")} is not on the page`).toBe(true);
  expect(positions).toEqual([...positions].sort((left, right) => left - right));
}

/** One project with one application and one port, for the tests that are not about grouping. */
function singleProject(options: {
  project: string;
  port?: Partial<Parameters<typeof probeFor>[1]>;
}) {
  const label = projectLabel(`label-${options.project}`, options.project);
  const app = catalogApp(`app-${options.project}`, `${options.project} API`, {
    labels: [{ key: "project", value: options.project }],
  });
  const port = probeFor(app, {
    portMappingId: `port-${options.project}`,
    ...(options.port ?? {}),
  });
  return { label, app: serving(app, [port]), port };
}

describe("Systems page", () => {
  it("lists one row per project label, most broken first, then by name, from the Mine view", async () => {
    const zeta = singleProject({ project: "Zeta", port: { status: "DOWN", latencyMs: null, changedAt: checkedAtAgo(RECENT) } });

    const mikeLabel = projectLabel("label-Mike", "Mike");
    const mikeApp = catalogApp("app-Mike", "Mike API", { labels: [{ key: "project", value: "Mike" }] });
    const mikeUp = probeFor(mikeApp, { portMappingId: "port-mike-up", status: "UP", portNumber: 8080 });
    const mikeDown = probeFor(mikeApp, {
      portMappingId: "port-mike-down",
      status: "DOWN",
      portNumber: 8081,
      latencyMs: null,
      changedAt: checkedAtAgo(RECENT),
    });

    const echo = singleProject({
      project: "Echo",
      port: { status: "UNKNOWN", checkedAt: null },
    });
    const alpha = singleProject({ project: "Alpha" });
    const bravo = singleProject({ project: "Bravo" });

    setup({
      labels: [zeta.label, mikeLabel, echo.label, alpha.label, bravo.label],
      applications: [
        zeta.app,
        serving(mikeApp, [mikeUp, mikeDown]),
        echo.app,
        alpha.app,
        bravo.app,
      ],
      probeStatuses: [zeta.port, mikeUp, mikeDown, echo.port, alpha.port, bravo.port],
    });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Zeta/)).toHaveLength(1), SETTLE);

    expect(systemToggles(/Zeta/)[0]).toHaveTextContent("Down");
    expect(systemToggles(/Mike/)[0]).toHaveTextContent("Partly down");
    expect(systemToggles(/Echo/)[0]).toHaveTextContent("Not enough data");
    expect(systemToggles(/Alpha/)[0]).toHaveTextContent("Working");
    expect(systemToggles(/Bravo/)[0]).toHaveTextContent("Working");

    expectInOrder(document.body.textContent ?? "", ["Zeta", "Mike", "Echo", "Alpha", "Bravo"]);
    expect(api.applicationViews).toEqual(["mine"]);
  });

  it("keeps two owners' systems apart when their project labels share a name", async () => {
    const labelA = projectLabel("label-a-apollo", "Apollo", "owner-a");
    const labelB = projectLabel("label-b-apollo", "Apollo", "owner-b");

    const appA = catalogApp("app-a", "Shop API", {
      ownerUserId: "owner-a",
      labels: [{ key: "project", value: "Apollo" }],
      sharedLabelIds: ["label-a-apollo"],
    });
    const appB = catalogApp("app-b", "Shop Web", {
      ownerUserId: "owner-b",
      labels: [{ key: "project", value: "Apollo" }],
      sharedLabelIds: ["label-b-apollo"],
    });
    const portA = probeFor(appA, { portMappingId: "port-a" });
    const portB = probeFor(appB, {
      portMappingId: "port-b",
      status: "DOWN",
      latencyMs: null,
      changedAt: checkedAtAgo(RECENT),
    });

    setup({
      labels: [labelA, labelB],
      applications: [serving(appA, [portA]), serving(appB, [portB])],
      probeStatuses: [portA, portB],
    });

    renderSystemsPage(Systems, { view: "shared" });
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(2), SETTLE);

    const toggles = systemToggles(/Apollo/);
    const down = toggles.find((toggle) => /Down/.test(toggle.textContent ?? ""));
    const working = toggles.find((toggle) => /Working/.test(toggle.textContent ?? ""));
    expect(down, "no Apollo row read Down").toBeTruthy();
    expect(working, "no Apollo row read Working").toBeTruthy();

    const user = userEvent.setup();
    await user.click(down as HTMLElement);
    await waitFor(() => expect(document.body.textContent ?? "").toMatch(/Shop Web/), SETTLE);
    expect(document.body.textContent ?? "").not.toMatch(/Shop API/);

    await user.click(working as HTMLElement);
    await waitFor(() => expect(document.body.textContent ?? "").toMatch(/Shop API/), SETTLE);

    expect(api.applicationViews).toEqual(["shared"]);
  });

  it("reads every page of the applications route", async () => {
    const alphaOne = catalogApp("app-alpha-1", "Alpha One", { labels: [{ key: "project", value: "Alpha" }] });
    const alphaTwo = catalogApp("app-alpha-2", "Alpha Two", { labels: [{ key: "project", value: "Alpha" }] });
    const omega = catalogApp("app-omega", "Omega API", { labels: [{ key: "project", value: "Omega" }] });

    const portOne = probeFor(alphaOne, { portMappingId: "port-alpha-1", portNumber: 8080 });
    const portTwo = probeFor(alphaTwo, { portMappingId: "port-alpha-2", portNumber: 8081 });
    const portOmega = probeFor(omega, { portMappingId: "port-omega", portNumber: 8082 });

    setup({
      labels: [projectLabel("label-Alpha", "Alpha"), projectLabel("label-Omega", "Omega")],
      applications: [serving(alphaOne, [portOne]), serving(alphaTwo, [portTwo]), serving(omega, [portOmega])],
      probeStatuses: [portOne, portTwo, portOmega],
      applicationPageSize: 2,
    });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Omega/)).toHaveLength(1), SETTLE);

    expect(systemToggles(/Alpha/)[0]).toHaveTextContent("Working");
    expect(systemToggles(/Omega/)[0]).toHaveTextContent("Working");
    expect(api.calls.filter((call) => call.url === "/api/v1/applications")).toHaveLength(2);
  });

  it("puts an application with two project labels into both systems", async () => {
    const gateway = catalogApp("app-gateway", "Gateway", {
      labels: [
        { key: "project", value: "Apollo" },
        { key: "project", value: "Zeus" },
      ],
    });
    const port = probeFor(gateway, { portMappingId: "port-gateway" });

    setup({
      labels: [projectLabel("label-Apollo", "Apollo"), projectLabel("label-Zeus", "Zeus")],
      applications: [serving(gateway, [port])],
      probeStatuses: [port],
    });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Apollo|Zeus/)).toHaveLength(2), SETTLE);

    const user = userEvent.setup();
    await user.click(systemToggles(/Apollo/)[0]);
    await waitFor(
      () => expect((document.body.textContent ?? "").match(/Gateway/g) ?? []).toHaveLength(1),
      SETTLE,
    );

    await user.click(systemToggles(/Zeus/)[0]);
    await waitFor(
      () => expect((document.body.textContent ?? "").match(/Gateway/g) ?? []).toHaveLength(2),
      SETTLE,
    );
  });

  it("says how many ports answer and how many are not monitored on the system row", async () => {
    const project = projectLabel("label-Apollo", "Apollo");
    const app = catalogApp("app-apollo", "Apollo API", { labels: [{ key: "project", value: "Apollo" }] });
    const upOne = probeFor(app, { portMappingId: "port-up-1", portNumber: 8080 });
    const upTwo = probeFor(app, { portMappingId: "port-up-2", portNumber: 8081 });
    const upThree = probeFor(app, { portMappingId: "port-up-3", portNumber: 8082 });
    const down = probeFor(app, {
      portMappingId: "port-down",
      portNumber: 8083,
      status: "DOWN",
      latencyMs: null,
      changedAt: checkedAtAgo(RECENT),
    });
    const off = probeFor(app, {
      portMappingId: "port-off",
      portNumber: 8084,
      probeEnabled: false,
      status: "DOWN",
      latencyMs: null,
      checkedAt: checkedAtAgo(OLD),
      changedAt: checkedAtAgo(OLD),
    });

    setup({
      labels: [project],
      applications: [serving(app, [upOne, upTwo, upThree, down, off])],
      probeStatuses: [upOne, upTwo, upThree, down, off],
    });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);

    const toggle = systemToggles(/Apollo/)[0];
    expect(toggle).toHaveTextContent("Partly down");
    expect(toggle).toHaveTextContent("3 of 4 ports answer");
    expect(toggle).toHaveTextContent("1 not monitored");
  });

  it("takes a project label in any letter case and ignores other business labels", async () => {
    const project: ReturnType<typeof projectLabel> = { ...projectLabel("label-upper", "Apollo"), key: "Project" };
    const team = businessLabel("label-team", "team", "platform");
    const app = catalogApp("app-apollo", "Apollo API", {
      labels: [
        { key: "project", value: "Apollo" },
        { key: "team", value: "platform" },
      ],
    });
    const port = probeFor(app, { portMappingId: "port-apollo" });

    setup({
      labels: [project, team],
      applications: [serving(app, [port])],
      probeStatuses: [port],
    });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);

    expect(systemToggles(/platform/)).toHaveLength(0);
  });

  it("opens a system from its aria-expanded button and lists its ports worst first", async () => {
    const project = projectLabel("label-Apollo", "Apollo");
    const projectLabelValue = [{ key: "project", value: "Apollo" }];

    const failingApp = catalogApp("app-failing", "Failing API", { labels: projectLabelValue });
    const failingPort = probeFor(failingApp, {
      portMappingId: "port-failing",
      portNumber: 8081,
      serverHostname: "api-host",
      serverIpAddress: "10.0.0.10",
      status: "DOWN",
      latencyMs: 25,
      changedAt: checkedAtAgo(15 * 60 * 1000),
    });

    const unknownSinceApp = catalogApp("app-failing-worker", "Failing Worker", { labels: projectLabelValue });
    const unknownSincePort = probeFor(unknownSinceApp, {
      portMappingId: "port-failing-worker",
      portNumber: 8082,
      serverHostname: "worker-host",
      serverIpAddress: "10.0.0.11",
      status: "DOWN",
      latencyMs: null,
      changedAt: null,
    });

    const staleApp = catalogApp("app-stale", "Stale Worker", { labels: projectLabelValue });
    const stalePort = probeFor(staleApp, {
      portMappingId: "port-stale",
      portNumber: 8083,
      serverHostname: "stale-host",
      serverIpAddress: "10.0.0.12",
      status: "UP",
      latencyMs: 40,
      checkedAt: checkedAtAgo(OLD),
    });

    const workingApp = catalogApp("app-working", "Answering Web", { labels: projectLabelValue });
    const workingPort = probeFor(workingApp, {
      portMappingId: "port-working",
      portNumber: 8084,
      serverHostname: "web-host",
      serverIpAddress: "10.0.0.13",
      status: "UP",
      latencyMs: 12,
    });

    const idleApp = catalogApp("app-idle", "Idle Queue", { labels: projectLabelValue });
    const idlePort = probeFor(idleApp, {
      portMappingId: "port-idle",
      portNumber: 8085,
      serverHostname: "queue-host",
      serverIpAddress: "10.0.0.14",
      probeEnabled: false,
      status: "DOWN",
      latencyMs: null,
      checkedAt: checkedAtAgo(OLD),
      changedAt: checkedAtAgo(OLD),
    });

    const docsApp = catalogApp("app-docs", "Docs", { labels: projectLabelValue });

    setup({
      labels: [project],
      applications: [
        serving(staleApp, [stalePort]),
        serving(idleApp, [idlePort]),
        serving(failingApp, [failingPort]),
        docsApp,
        serving(unknownSinceApp, [unknownSincePort]),
        serving(workingApp, [workingPort]),
      ],
      probeStatuses: [stalePort, idlePort, failingPort, unknownSincePort, workingPort],
    });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);

    const toggle = systemToggles(/Apollo/)[0];
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(document.body.textContent ?? "").not.toMatch(/Failing API/);

    const user = userEvent.setup();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(document.body.textContent ?? "").toMatch(/Failing API/), SETTLE);

    const text = document.body.textContent ?? "";
    expectInOrder(text, ["Failing API", "Failing Worker", "Stale Worker", "Answering Web", "Idle Queue"]);

    // A failing port: application, server, IP, port, state in words, latency, and since when.
    const failingText = text.slice(text.indexOf("Failing API"), text.indexOf("Failing Worker"));
    expect(failingText).toContain("api-host");
    expect(failingText).toContain("10.0.0.10");
    expect(failingText).toContain("8081");
    expect(failingText).toContain("Down");
    expect(failingText).toContain("25 ms");
    expect(failingText).toMatch(/down since\s+\S/i);

    // A failing port without a recorded change time.
    const unknownSinceText = text.slice(text.indexOf("Failing Worker"), text.indexOf("Stale Worker"));
    expect(unknownSinceText).toMatch(/since unknown/i);

    // A working port says its state in words and its latency.
    const workingText = text.slice(text.indexOf("Answering Web"), text.indexOf("Idle Queue"));
    expect(workingText).toContain("Up");
    expect(workingText).toContain("12 ms");

    // A port with probing off is still listed.
    expect(text).toMatch(/not monitored/i);
    expect(text).toContain("queue-host");

    // An application without a port is listed as not checked.
    expect(text).toContain("not checked: no port");
  });

  it("lists the readable applications that depend on a failing port and never names a restricted one", async () => {
    const project = projectLabel("label-Billing", "Billing");
    const billingApi = catalogApp("app-billing-api", "Billing API", {
      labels: [{ key: "project", value: "Billing" }],
    });
    const failingPort = probeFor(billingApi, {
      portMappingId: "port-billing-api",
      status: "DOWN",
      latencyMs: null,
      changedAt: checkedAtAgo(10 * 60 * 1000),
    });
    const billingWeb = catalogApp("app-billing-web", "Billing Web", {
      labels: [{ key: "project", value: "Billing" }],
    });
    const workingPort = probeFor(billingWeb, { portMappingId: "port-billing-web" });

    // Readable applications outside every project: one depends on the failing port, one only on
    // the working port, and one is the source of a connection the map marks as restricted.
    const checkout = catalogApp("app-checkout", "Checkout Web");
    const docsPortal = catalogApp("app-docs-portal", "Docs Portal");
    const secret = catalogApp("app-secret", "Secret Vault");

    setup({
      labels: [project],
      applications: [
        serving(billingApi, [failingPort]),
        serving(billingWeb, [workingPort]),
        checkout,
        docsPortal,
        secret,
      ],
      probeStatuses: [failingPort, workingPort],
      connections: [
        mapConnection("app-checkout", "port-billing-api"),
        mapConnection("app-billing-web", "port-billing-api"),
        mapConnection("app-docs-portal", "port-billing-web"),
        mapConnection("app-secret", "port-billing-api", { isRestricted: true, connectionType: "Restricted" }),
      ],
    });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Billing/)).toHaveLength(1), SETTLE);

    const user = userEvent.setup();
    await user.click(systemToggles(/Billing/)[0]);

    await waitFor(() => expect(document.body.textContent ?? "").toMatch(/Checkout Web/), SETTLE);
    expect(document.body.textContent ?? "").not.toMatch(/Docs Portal/);
    expect(document.body.textContent ?? "").not.toMatch(/Secret Vault/);
  });

  it("offers the status history of a port and asks for it only when it is opened", async () => {
    const project = projectLabel("label-History", "History");
    const app = catalogApp("app-history", "History API", { labels: [{ key: "project", value: "History" }] });
    const port = probeFor(app, {
      portMappingId: "port-history",
      status: "DOWN",
      latencyMs: null,
      changedAt: checkedAtAgo(RECENT),
    });

    setup({
      labels: [project],
      applications: [serving(app, [port])],
      probeStatuses: [port],
      history: { "port-history": [{ oldStatus: "UP", newStatus: "DOWN", at: checkedAtAgo(RECENT) }] },
    });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/History/)).toHaveLength(1), SETTLE);

    const user = userEvent.setup();
    await user.click(systemToggles(/History/)[0]);

    const historyButton = await screen.findByRole("button", { name: /status history/i }, SETTLE);
    const historyUrl = "/api/v1/probe-status/port-history/history";
    expect(api.calls.some((call) => call.url === historyUrl)).toBe(false);

    await user.click(historyButton);
    await waitFor(() => expect(api.calls.some((call) => call.url === historyUrl)).toBe(true), SETTLE);
  });

  it("prints the plain-language note that a TCP check is not proof the program works", async () => {
    const { label, app, port } = singleProject({ project: "Apollo" });
    setup({ labels: [label], applications: [app], probeStatuses: [port] });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);

    expect(
      screen.getByText(
        /A TCP check shows that the port answers, not that the program works correctly\.\s*Any HTTP answer below 500 counts as up\./,
      ),
    ).toBeInTheDocument();
  });

  it("offers no start, stop, restart or settings control and no link to the map", async () => {
    const { label, app, port } = singleProject({
      project: "Apollo",
      port: { status: "DOWN", latencyMs: null, changedAt: checkedAtAgo(RECENT) },
    });
    setup({ labels: [label], applications: [app], probeStatuses: [port] });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);

    const user = userEvent.setup();
    await user.click(systemToggles(/Apollo/)[0]);
    await waitFor(() => expect(document.body.textContent ?? "").toMatch(/Apollo API/), SETTLE);

    const buttonNames = screen
      .getAllByRole("button")
      .map((button) => `${button.textContent ?? ""} ${button.getAttribute("aria-label") ?? ""}`);
    for (const name of buttonNames) {
      expect(name).not.toMatch(/\b(start|stop|restart|settings|probe settings)\b/i);
    }

    const hrefs = screen.queryAllByRole("link").map((link) => link.getAttribute("href") ?? "");
    expect(hrefs.filter((href) => /topolog|inventory|dependency/i.test(href))).toEqual([]);
  });

  it("adds Systems after Inventory in the sidebar and opens the page at /systems", async () => {
    const { label, app, port } = singleProject({ project: "Apollo" });
    setup({ labels: [label], applications: [app], probeStatuses: [port] });

    const rendered = renderAppAt("/systems");

    const systemsLink = await screen.findByRole("link", { name: "Systems" }, SETTLE);
    expect(systemsLink).toHaveAttribute("href", "/systems");

    const inventory = screen.getByRole("link", { name: "Inventory" });
    const topology = screen.getByRole("link", { name: "Topology Map" });
    expect(inventory.compareDocumentPosition(systemsLink) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(systemsLink.compareDocumentPosition(topology) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(systemsLink.className).toContain("bg-primary/10");

    expect(rendered.memoryRouter.state.location.pathname).toBe("/systems");
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);
  });
});
