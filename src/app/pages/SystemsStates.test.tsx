import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  advanceTimers,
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
  statusLoads,
  systemsApi,
  systemToggles,
  type FakeSystemsApi,
} from "@/__tests__/support/systemHealth";
import { applyProbeStatusChange, resetProbeStatuses } from "@/services/probeStatusStore";

vi.mock("@/shared/api/client", () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

/**
 * The states and the clock of the Systems page: loading, no project label, a failed catalog,
 * status or map request, a pushed status change, time passing without a check, and the 30 s
 * reload of the status list while the tab is visible.
 *
 * The page does not exist yet, so it is resolved at run time: a static import would stop this
 * file from loading at all and the run would name no behaviour.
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
const POLL_MS = 30_000;

let api: FakeSystemsApi;

function setup(overrides: Partial<FakeSystemsApi> = {}): FakeSystemsApi {
  api = systemsApi(overrides);
  installSystemsApi(api);
  return api;
}

function oneProject(): FakeSystemsApi {
  const label = projectLabel("label-Apollo", "Apollo");
  const app = catalogApp("app-apollo", "Apollo API", { labels: [{ key: "project", value: "Apollo" }] });
  const port = probeFor(app, { portMappingId: "port-apollo" });
  return setup({ labels: [label], applications: [serving(app, [port])], probeStatuses: [port] });
}

beforeEach(() => {
  resetProbeStatuses();
});

afterEach(() => {
  vi.useRealTimers();
  restoreDocumentVisibility();
  resetProbeStatuses();
});

describe("Systems page states", () => {
  it("shows a loading status while the catalog and the status list are still on their way", async () => {
    const label = projectLabel("label-Apollo", "Apollo");
    const app = catalogApp("app-apollo", "Apollo API", { labels: [{ key: "project", value: "Apollo" }] });
    const port = probeFor(app, { portMappingId: "port-apollo" });
    setup({
      labels: [label],
      applications: [serving(app, [port])],
      probeStatuses: [port],
      holdCatalog: deferred(),
      holdStatus: deferred(),
    });

    renderSystemsPage(Systems);
    await settleUi();

    expect(document.body.textContent ?? "").toMatch(/loading/i);

    await act(async () => {
      api.holdCatalog?.resolve();
      api.holdStatus?.resolve();
    });
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);
  });

  it("says the scan command adds a project label when no application has one", async () => {
    const app = catalogApp("app-plain", "Plain app", { labels: [{ key: "team", value: "platform" }] });
    setup({
      labels: [{ ...projectLabel("label-team", "platform"), key: "team" }],
      applications: [app],
      probeStatuses: [],
    });

    renderSystemsPage(Systems);

    await waitFor(() => {
      const text = document.body.textContent ?? "";
      expect(text).toMatch(/scripts\/project-scan\/index\.mjs/);
      expect(text).toMatch(/project label/i);
    }, SETTLE);

    const expanded = screen.queryAllByRole("button").filter((button) => button.hasAttribute("aria-expanded"));
    expect(expanded).toHaveLength(0);
  });

  it("shows Try again when the catalog cannot be read and recovers on retry", async () => {
    const { label, app, port } = (() => {
      const label = projectLabel("label-Apollo", "Apollo");
      const app = catalogApp("app-apollo", "Apollo API", { labels: [{ key: "project", value: "Apollo" }] });
      const port = probeFor(app, { portMappingId: "port-apollo" });
      return { label, app: serving(app, [port]), port };
    })();
    setup({
      labels: [label],
      applications: [app],
      probeStatuses: [port],
      failCatalog: true,
    });

    renderSystemsPage(Systems);

    const retry = await screen.findByRole("button", { name: /try again/i }, SETTLE);
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/project-scan\/index\.mjs/);
    expect(text).not.toMatch(/\bWorking\b/);

    api.failCatalog = false;
    const user = userEvent.setup();
    await user.click(retry);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);
    expect(systemToggles(/Apollo/)[0]).toHaveTextContent("Working");
  });

  it("shows Try again instead of Working when the status list cannot be read, and recovers on retry", async () => {
    const { label, app, port } = (() => {
      const label = projectLabel("label-Apollo", "Apollo");
      const app = catalogApp("app-apollo", "Apollo API", { labels: [{ key: "project", value: "Apollo" }] });
      const port = probeFor(app, { portMappingId: "port-apollo" });
      return { label, app: serving(app, [port]), port };
    })();
    setup({
      labels: [label],
      applications: [app],
      probeStatuses: [port],
      failStatus: true,
    });

    renderSystemsPage(Systems);

    const retry = await screen.findByRole("button", { name: /try again/i }, SETTLE);
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/\bWorking\b/);
    expect(text).not.toMatch(/project-scan\/index\.mjs/);

    api.failStatus = false;
    const user = userEvent.setup();
    await user.click(retry);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);
    expect(systemToggles(/Apollo/)[0]).toHaveTextContent("Working");
  });

  it("shows the out-of-date note and Try again when a later reload fails after data was shown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T12:00:00.000Z"));
    const label = projectLabel("label-Apollo", "Apollo");
    const app = catalogApp("app-apollo", "Apollo API", { labels: [{ key: "project", value: "Apollo" }] });
    const port = probeFor(app, {
      portMappingId: "port-apollo",
      checkedAt: "2026-12-13T11:59:45.000Z",
    });
    setup({ labels: [label], applications: [serving(app, [port])], probeStatuses: [port] });

    renderSystemsPage(Systems);
    await settleUi();
    expect(systemToggles(/Apollo/)[0]).toHaveTextContent("Working");

    api.failStatus = true;
    await advanceTimers(POLL_MS);

    expect(screen.getByRole("button", { name: /try again/i })).toBeInTheDocument();
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/out of date/i);
    expect(systemToggles(/Apollo/)[0]).toHaveTextContent("Working");

    await advanceTimers(5 * 60 * 1000);

    expect(screen.getByRole("button", { name: /try again/i })).toBeInTheDocument();
    expect(document.body.textContent ?? "").toMatch(/out of date/i);
    expect(systemToggles(/Apollo/)[0]).toHaveTextContent("Not enough data");
  });

  it("keeps the systems and hides the dependents with a note when only the map request fails", async () => {
    const label = projectLabel("label-Billing", "Billing");
    const billingApi = catalogApp("app-billing-api", "Billing API", {
      labels: [{ key: "project", value: "Billing" }],
    });
    const failingPort = probeFor(billingApi, {
      portMappingId: "port-billing-api",
      status: "DOWN",
      latencyMs: null,
      changedAt: checkedAtAgo(10 * 60 * 1000),
    });
    const checkout = catalogApp("app-checkout", "Checkout Web");

    setup({
      labels: [label],
      applications: [serving(billingApi, [failingPort]), checkout],
      probeStatuses: [failingPort],
      connections: [mapConnection("app-checkout", "port-billing-api")],
      failMap: true,
    });

    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Billing/)).toHaveLength(1), SETTLE);
    expect(systemToggles(/Billing/)[0]).toHaveTextContent("Down");

    const user = userEvent.setup();
    await user.click(systemToggles(/Billing/)[0]);

    expect(await screen.findByText(/dependents could not be loaded/i, {}, SETTLE)).toBeInTheDocument();
    expect(screen.queryByText("Checkout Web")).not.toBeInTheDocument();
  });

  it("updates the verdict on a pushed status change without asking the API again", async () => {
    oneProject();
    renderSystemsPage(Systems);
    await waitFor(() => expect(systemToggles(/Apollo/)).toHaveLength(1), SETTLE);
    expect(systemToggles(/Apollo/)[0]).toHaveTextContent("Working");
    const callsBefore = api.calls.length;

    const changedAt = new Date().toISOString();
    act(() => {
      applyProbeStatusChange({
        portMappingId: "port-apollo",
        oldStatus: "UP",
        newStatus: "DOWN",
        latencyMs: null,
        checkedAt: changedAt,
        changedAt,
      });
    });

    expect(systemToggles(/Apollo/)[0]).toHaveTextContent("Down");
    expect(api.calls.length).toBe(callsBefore);
  });

  it("turns Working into Not enough data as time passes without a new check", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T12:00:00.000Z"));
    const label = projectLabel("label-Apollo", "Apollo");
    const app = catalogApp("app-apollo", "Apollo API", { labels: [{ key: "project", value: "Apollo" }] });
    const port = probeFor(app, {
      portMappingId: "port-apollo",
      checkedAt: "2026-12-13T12:00:00.000Z",
    });
    setup({ labels: [label], applications: [serving(app, [port])], probeStatuses: [port] });

    renderSystemsPage(Systems);
    await settleUi();
    expect(systemToggles(/Apollo/)[0]).toHaveTextContent("Working");

    await advanceTimers(5 * 60 * 1000 + 1000);

    expect(systemToggles(/Apollo/)[0]).toHaveTextContent("Not enough data");
    expect(api.probeStatuses[0].checkedAt).toBe("2026-12-13T12:00:00.000Z");
  });

  it("reloads the status list every 30 seconds while the page is visible", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T12:00:00.000Z"));
    oneProject();

    renderSystemsPage(Systems);
    await settleUi();
    expect(statusLoads(api)).toBe(1);

    await advanceTimers(POLL_MS - 1000);
    expect(statusLoads(api)).toBe(1);

    await advanceTimers(1000);
    expect(statusLoads(api)).toBe(2);

    await advanceTimers(POLL_MS);
    expect(statusLoads(api)).toBe(3);
  });

  it("stops polling while the tab is hidden and reloads at once when it is visible again", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T12:00:00.000Z"));
    oneProject();

    renderSystemsPage(Systems);
    await settleUi();
    expect(statusLoads(api)).toBe(1);

    setDocumentHidden(true);
    await settleUi();
    await advanceTimers(3 * POLL_MS);
    expect(statusLoads(api)).toBe(1);

    setDocumentHidden(false);
    await settleUi();
    expect(statusLoads(api)).toBe(2);
  });

  it("stops polling when the page is left", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-13T12:00:00.000Z"));
    oneProject();

    const rendered = renderSystemsPage(Systems);
    await settleUi();
    expect(statusLoads(api)).toBe(1);

    rendered.unmount();
    await advanceTimers(3 * POLL_MS);
    expect(statusLoads(api)).toBe(1);
  });
});
