import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Systems } from "./Systems";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";
import type { CatalogView } from "@/shared/catalog/types";
import {
  catalogApp,
  checkedAtAgo,
  deferred,
  installSystemsApi,
  mapConnection,
  probeFor,
  projectLabel,
  renderSystemsPage,
  restoreDocumentVisibility,
  serving,
  setDocumentHidden,
  settleUi,
  systemsApi,
  systemToggles,
  type FakeSystemsApi,
} from "@/__tests__/support/systemHealth";
import { resetProbeStatuses } from "@/services/probeStatusStore";

vi.mock("@/shared/api/client", () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

/**
 * The five points of the review on the Systems page: the colour tokens of a verdict and a port
 * state, loading the catalog and the map again when the page is opened or the tab becomes
 * visible, keeping the shown data when a later catalog or map load fails, leaving out a project
 * label without applications, and the small latency and "down since" fixes.
 */

const SETTLE = { timeout: 4000 };
const RECENT = 60_000;
const OLD = 60 * 60 * 1000;

let api: FakeSystemsApi;

function setup(overrides: Partial<FakeSystemsApi> = {}): FakeSystemsApi {
  api = systemsApi(overrides);
  installSystemsApi(api);
  return api;
}

/** The QueryClient defaults of App.tsx: a five-minute staleTime and no refetch on focus. */
function appDefaultsClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 5 * 60 * 1000, refetchOnWindowFocus: false, retry: false },
    },
  });
}

function renderWithClient(client: QueryClient, view: CatalogView = "mine") {
  return render(
    <QueryClientProvider client={client}>
      <CatalogAccessProvider principalId="principal-1" initialView={view}>
        <MemoryRouter initialEntries={["/systems"]}>
          <Routes>
            <Route path="/systems" element={<Systems />} />
          </Routes>
        </MemoryRouter>
      </CatalogAccessProvider>
    </QueryClientProvider>,
  );
}

function callsTo(url: string): number {
  return api.calls.filter((call) => call.url === url).length;
}

function projectWithPort(
  project: string,
  portOverrides: Partial<Parameters<typeof probeFor>[1]> = {},
) {
  const label = projectLabel(`label-${project}`, project);
  const app = catalogApp(`app-${project}`, `${project} API`, {
    labels: [{ key: "project", value: project }],
  });
  const port = probeFor(app, { portMappingId: `port-${project}`, ...portOverrides });
  return { label, app, port, served: serving(app, [port]) };
}

beforeEach(() => {
  resetProbeStatuses();
});

afterEach(() => {
  restoreDocumentVisibility();
  resetProbeStatuses();
});

describe("Systems page review fixes", () => {
  it("shades each verdict and each port state with a dot and the existing colour tokens", async () => {
    const billing = projectLabel("label-Billing", "Billing");
    const billingApi = catalogApp("app-billing", "Billing API", {
      labels: [{ key: "project", value: "Billing" }],
    });
    const failing = probeFor(billingApi, {
      portMappingId: "port-failing",
      portNumber: 8080,
      status: "DOWN",
      latencyMs: 25,
      changedAt: checkedAtAgo(RECENT),
    });
    const up = probeFor(billingApi, {
      portMappingId: "port-up",
      portNumber: 8081,
      status: "UP",
      latencyMs: 12,
    });
    const stale = probeFor(billingApi, {
      portMappingId: "port-stale",
      portNumber: 8082,
      status: "UP",
      latencyMs: 40,
      checkedAt: checkedAtAgo(OLD),
    });
    const off = probeFor(billingApi, {
      portMappingId: "port-off",
      portNumber: 8083,
      probeEnabled: false,
      status: "DOWN",
      latencyMs: null,
      checkedAt: checkedAtAgo(OLD),
      changedAt: checkedAtAgo(OLD),
    });

    const zeta = projectWithPort("Zeta", {
      status: "DOWN",
      latencyMs: null,
      changedAt: checkedAtAgo(RECENT),
    });
    const echo = projectWithPort("Echo", { status: "UNKNOWN", checkedAt: null });
    const alpha = projectWithPort("Alpha");

    setup({
      labels: [billing, zeta.label, echo.label, alpha.label],
      applications: [serving(billingApi, [failing, up, stale, off]), zeta.served, echo.served, alpha.served],
      probeStatuses: [failing, up, stale, off, zeta.port, echo.port, alpha.port],
    });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Billing/)).toHaveLength(1), SETTLE);

    const verdictPill = (verdict: string) => {
      const pill = document.querySelector<HTMLElement>(`[data-verdict="${verdict}"]`);
      expect(pill, `no pill for ${verdict}`).toBeTruthy();
      return pill as HTMLElement;
    };
    const dotClassOf = (element: HTMLElement) => {
      const dot = element.querySelector<HTMLElement>("[data-tone-dot]");
      expect(dot, "the word has no dot").toBeTruthy();
      return (dot as HTMLElement).className;
    };

    expect(verdictPill("Down").className).toContain("text-danger");
    expect(verdictPill("Down").className).toContain("bg-danger/10");
    expect(dotClassOf(verdictPill("Down"))).toContain("bg-danger");
    expect(verdictPill("Partly down").className).toContain("text-warning");
    expect(verdictPill("Partly down").className).toContain("bg-warning/10");
    expect(dotClassOf(verdictPill("Partly down"))).toContain("bg-warning");
    expect(verdictPill("Working").className).toContain("text-success");
    expect(verdictPill("Working").className).toContain("bg-success/10");
    expect(dotClassOf(verdictPill("Working"))).toContain("bg-success");
    expect(verdictPill("Not enough data").className).toContain("text-muted-foreground");
    expect(dotClassOf(verdictPill("Not enough data"))).toContain("bg-muted-foreground/50");

    const user = userEvent.setup();
    await user.click(systemToggles(/Billing/)[0]);
    await waitFor(() => expect(document.body.textContent ?? "").toMatch(/Billing API/), SETTLE);

    const portState = (word: string) => {
      const state = document.querySelector<HTMLElement>(`[data-port-state="${word}"]`);
      expect(state, `no port state word ${word}`).toBeTruthy();
      return state as HTMLElement;
    };
    expect(portState("Down").className).toContain("text-danger");
    expect(dotClassOf(portState("Down"))).toContain("bg-danger");
    expect(portState("Up").className).toContain("text-success");
    expect(dotClassOf(portState("Up"))).toContain("bg-success");
    expect(portState("No recent result").className).toContain("text-muted-foreground");
    expect(dotClassOf(portState("No recent result"))).toContain("bg-muted-foreground/50");
    expect(portState("Not monitored").className).toContain("text-muted-foreground");

    // The words stay.
    expect(systemToggles(/Billing/)[0]).toHaveTextContent("Partly down");
    expect(portState("Down")).toHaveTextContent("Down");
    expect(portState("Up")).toHaveTextContent("Up");
  });

  it("reads the catalog and the map again when the page is opened with cached data, keeping the systems shown", async () => {
    const apollo = projectWithPort("Apollo");
    setup({ labels: [apollo.label], applications: [apollo.served], probeStatuses: [apollo.port] });

    const client = appDefaultsClient();
    const first = renderWithClient(client);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);
    expect(callsTo("/api/v1/applications")).toBe(1);
    expect(callsTo("/api/v1/topology/map")).toBe(1);

    first.unmount();

    api.holdCatalog = deferred();
    renderWithClient(client);
    await waitFor(() => expect(callsTo("/api/v1/applications")).toBe(2), SETTLE);
    expect(callsTo("/api/v1/topology/map")).toBe(2);

    // The cached systems stay on the page while the catalog and the map load again.
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);
    expect(systemToggles(/Apollo/)[0]).toHaveTextContent("Working");

    await act(async () => {
      api.holdCatalog?.resolve();
    });
    await settleUi();
    expect(systemToggles(/Apollo/)).toHaveLength(1);
  });

  it("reloads the catalog and the map when the tab becomes visible again, keeping the systems shown", async () => {
    const apollo = projectWithPort("Apollo");
    setup({ labels: [apollo.label], applications: [apollo.served], probeStatuses: [apollo.port] });

    const client = appDefaultsClient();
    renderWithClient(client);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);
    expect(callsTo("/api/v1/applications")).toBe(1);
    expect(callsTo("/api/v1/topology/map")).toBe(1);

    setDocumentHidden(true);
    await settleUi();
    expect(callsTo("/api/v1/applications")).toBe(1);
    expect(callsTo("/api/v1/topology/map")).toBe(1);

    api.holdCatalog = deferred();
    setDocumentHidden(false);
    await settleUi();
    await waitFor(() => expect(callsTo("/api/v1/applications")).toBe(2), SETTLE);
    expect(callsTo("/api/v1/topology/map")).toBe(2);

    // The shown systems stay while the new requests run.
    expect(systemToggles(/Apollo/)).toHaveLength(1);
    expect(systemToggles(/Apollo/)[0]).toHaveTextContent("Working");

    await act(async () => {
      api.holdCatalog?.resolve();
    });
    await settleUi();
    expect(systemToggles(/Apollo/)).toHaveLength(1);
  });

  it("refetches the catalog and the map after a catalog invalidation from a scan or a deletion", async () => {
    const apollo = projectWithPort("Apollo");
    const omegaLabel = projectLabel("label-Omega", "Omega");
    const omegaApp = catalogApp("app-omega", "Omega API", {
      labels: [{ key: "project", value: "Omega" }],
    });
    const omegaPort = probeFor(omegaApp, { portMappingId: "port-omega" });
    setup({ labels: [apollo.label], applications: [apollo.served], probeStatuses: [apollo.port] });

    const client = appDefaultsClient();
    renderWithClient(client);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);

    // A scan elsewhere added another project; the app invalidates ["catalog"] for such changes.
    api.labels = [apollo.label, omegaLabel];
    api.applications = [apollo.served, serving(omegaApp, [omegaPort])];
    api.probeStatuses = [apollo.port, omegaPort];
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["catalog"] });
    });
    await waitFor(() => expect(systemToggles(/Omega/)).toHaveLength(1), SETTLE);
    expect(callsTo("/api/v1/topology/map")).toBeGreaterThan(1);
  });

  it("keeps the systems and notes an out-of-date catalog when a later catalog load fails", async () => {
    const apollo = projectWithPort("Apollo");
    setup({ labels: [apollo.label], applications: [apollo.served], probeStatuses: [apollo.port] });

    const client = appDefaultsClient();
    renderWithClient(client);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);
    expect(systemToggles(/Apollo/)[0]).toHaveTextContent("Working");

    api.failCatalog = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["catalog"] });
    });
    await waitFor(() => expect(document.body.textContent ?? "").toMatch(/catalog is out of date/i), SETTLE);

    expect(systemToggles(/Apollo/)).toHaveLength(1);
    expect(systemToggles(/Apollo/)[0]).toHaveTextContent("Working");
    expect(document.body.textContent ?? "").not.toMatch(/catalog could not be loaded/i);

    const reloadsBefore = callsTo("/api/v1/applications");
    api.failCatalog = false;
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(
      () => expect(document.body.textContent ?? "").not.toMatch(/catalog is out of date/i),
      SETTLE,
    );
    expect(callsTo("/api/v1/applications")).toBeGreaterThan(reloadsBefore);
  });

  it("keeps the known dependents when a later map load fails", async () => {
    const label = projectLabel("label-Billing", "Billing");
    const billingApi = catalogApp("app-billing-api", "Billing API", {
      labels: [{ key: "project", value: "Billing" }],
    });
    const failingPort = probeFor(billingApi, {
      portMappingId: "port-billing-api",
      status: "DOWN",
      latencyMs: null,
      changedAt: checkedAtAgo(RECENT),
    });
    const checkout = catalogApp("app-checkout", "Checkout Web");
    setup({
      labels: [label],
      applications: [serving(billingApi, [failingPort]), checkout],
      probeStatuses: [failingPort],
      connections: [mapConnection("app-checkout", "port-billing-api")],
    });

    const client = appDefaultsClient();
    renderWithClient(client);
    await waitFor(() => expect(systemToggles(/Billing/)).toHaveLength(1), SETTLE);

    const user = userEvent.setup();
    await user.click(systemToggles(/Billing/)[0]);
    await waitFor(() => expect(document.body.textContent ?? "").toMatch(/Checkout Web/), SETTLE);
    expect(callsTo("/api/v1/topology/map")).toBe(1);

    api.failMap = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["catalog"] });
    });
    await waitFor(() => expect(callsTo("/api/v1/topology/map")).toBe(2), SETTLE);
    await settleUi();

    expect(document.body.textContent ?? "").toMatch(/Checkout Web/);
    expect(document.body.textContent ?? "").not.toMatch(/dependents could not be loaded/i);
  });

  it("leaves out a project label that no application carries any more", async () => {
    const apollo = projectWithPort("Apollo");
    const ghost = projectLabel("label-Ghost", "Ghost");
    setup({
      labels: [ghost, apollo.label],
      applications: [apollo.served],
      probeStatuses: [apollo.port],
    });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);

    expect(systemToggles(/Ghost/)).toHaveLength(0);
    expect(document.body.textContent ?? "").not.toMatch(/0 of 0 ports answer/);
  });

  it("shows the no-project-label text when every project label has lost its applications", async () => {
    const ghost = projectLabel("label-Ghost", "Ghost");
    const plain = catalogApp("app-plain", "Plain App");
    setup({ labels: [ghost], applications: [plain], probeStatuses: [] });

    renderSystemsPage(Systems);
    await waitFor(() => {
      const text = document.body.textContent ?? "";
      expect(text).toMatch(/No project label yet/i);
      expect(text).toMatch(/scripts\/project-scan\/index\.mjs/);
    }, SETTLE);
    const toggles = screen
      .queryAllByRole("button")
      .filter((button) => button.hasAttribute("aria-expanded"));
    expect(toggles).toHaveLength(0);
  });

  it("hides latency where there is no result to show and prints down since in ordinary case", async () => {
    const project = projectLabel("label-Apollo", "Apollo");
    const labels = [{ key: "project", value: "Apollo" }];

    const downNoLatencyApp = catalogApp("app-down-nl", "Down NoLatency API", { labels });
    const downNoLatency = probeFor(downNoLatencyApp, {
      portMappingId: "port-down-nl",
      portNumber: 8081,
      status: "DOWN",
      latencyMs: null,
      changedAt: checkedAtAgo(15 * 60 * 1000),
    });
    const downLatencyApp = catalogApp("app-down-lat", "Down Latency API", { labels });
    const downLatency = probeFor(downLatencyApp, {
      portMappingId: "port-down-lat",
      portNumber: 8082,
      status: "DOWN",
      latencyMs: 25,
      changedAt: checkedAtAgo(15 * 60 * 1000),
    });
    const upApp = catalogApp("app-up", "Up API", { labels });
    const up = probeFor(upApp, {
      portMappingId: "port-up",
      portNumber: 8083,
      status: "UP",
      latencyMs: 12,
    });
    const staleApp = catalogApp("app-stale", "Stale API", { labels });
    const stale = probeFor(staleApp, {
      portMappingId: "port-stale",
      portNumber: 8084,
      status: "UP",
      latencyMs: 40,
      checkedAt: checkedAtAgo(OLD),
    });
    const offApp = catalogApp("app-off", "Off API", { labels });
    const off = probeFor(offApp, {
      portMappingId: "port-off",
      portNumber: 8085,
      probeEnabled: false,
      status: "DOWN",
      latencyMs: null,
      checkedAt: checkedAtAgo(OLD),
      changedAt: checkedAtAgo(OLD),
    });

    setup({
      labels: [project],
      applications: [
        serving(downNoLatencyApp, [downNoLatency]),
        serving(downLatencyApp, [downLatency]),
        serving(upApp, [up]),
        serving(staleApp, [stale]),
        serving(offApp, [off]),
      ],
      probeStatuses: [downNoLatency, downLatency, up, stale, off],
    });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);
    const user = userEvent.setup();
    await user.click(systemToggles(/Apollo/)[0]);
    await waitFor(() => expect(document.body.textContent ?? "").toMatch(/Down NoLatency API/), SETTLE);

    const row = (name: string) => {
      const item = screen.getByText(name).closest("li");
      expect(item, `no row for ${name}`).toBeTruthy();
      return item as HTMLElement;
    };

    const downNoLatencyRow = row("Down NoLatency API");
    expect(downNoLatencyRow.textContent ?? "").not.toMatch(/latency unknown/i);
    expect(downNoLatencyRow.textContent ?? "").not.toMatch(/\d+ ms/);

    const downLatencyRow = row("Down Latency API");
    expect(downLatencyRow.textContent ?? "").toMatch(/25 ms/);
    expect(downLatencyRow.textContent ?? "").not.toMatch(/latency unknown/i);

    const upRow = row("Up API");
    expect(upRow.textContent ?? "").toMatch(/12 ms/);

    const staleRow = row("Stale API");
    expect(staleRow.textContent ?? "").not.toMatch(/latency unknown/i);
    expect(staleRow.textContent ?? "").not.toMatch(/\d+ ms/);

    const offRow = row("Off API");
    expect(offRow.textContent ?? "").not.toMatch(/latency unknown/i);

    // The "down since" time is ordinary body text, not the uppercase label face.
    const downSince = within(downLatencyRow).getByText(/down since/i);
    expect(downSince.className).not.toContain("font-label");
    expect(downSince.textContent ?? "").toMatch(/^down since /);
  });
});
