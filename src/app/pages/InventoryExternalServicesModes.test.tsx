import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportToCSV, exportToExcel } from "@/shared/utils/exportUtils";
import {
  createFakeApi,
  deferred,
  installFakeApi,
  pathOf,
  renderApp,
  type FakeApi,
} from "@/__tests__/support/inventoryExternalServices";

vi.mock("@/shared/api/client", () => ({
  default: {
    get: vi.fn(),
    put: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    interceptors: {
      request: { use: vi.fn(), eject: vi.fn() },
      response: { use: vi.fn(), eject: vi.fn() },
    },
  },
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() }, Toaster: () => null }));

vi.mock("@/shared/utils/exportUtils", () => ({
  exportToCSV: vi.fn(),
  exportToExcel: vi.fn(),
}));

/**
 * Export mode, move mode and a running "Export all matching rows" end when the External
 * services tab opens; between Servers and Applications they behave as they do today, and the
 * server export still goes through the server route after a visit to the third tab.
 */

const SETTLE = { timeout: 4000 };

let api: FakeApi;

async function enterExportMode(format: "csv" | "excel" = "csv") {
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  const item = await screen.findByRole(
    "button",
    { name: format === "csv" ? /Selective Raw Data/ : /Selective Excel Export/ },
    SETTLE,
  );
  fireEvent.click(item);
  expect(await screen.findByText("Export Selection Mode", {}, SETTLE)).toBeTruthy();
}

async function openTab(path: string, waitForText: string) {
  const app = renderApp(path);
  await screen.findByText(waitForText, {}, SETTLE);
  return app;
}

async function clickTab(app: ReturnType<typeof renderApp>, name: string, path: string) {
  fireEvent.click(screen.getByRole("link", { name }));
  await waitFor(() => expect(pathOf(app)).toBe(path));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api = createFakeApi();
  installFakeApi(api);
  vi.mocked(exportToCSV).mockResolvedValue(undefined);
  vi.mocked(exportToExcel).mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("export and move mode when the External services tab opens", () => {
  it("keeps export mode between Servers and Applications and ends it when External services opens", async () => {
    const app = await openTab("/inventory/servers", "web-01");
    await enterExportMode("excel");

    await clickTab(app, "Applications", "/inventory/applications");
    await screen.findByText("Checkout web", {}, SETTLE);
    expect(screen.getByText("Export Selection Mode"), "export mode ended between Servers and Applications").toBeTruthy();

    await clickTab(app, "External services", "/inventory/external-services");
    await screen.findByText("Stripe payments", {}, SETTLE);
    await waitFor(() => expect(screen.queryByText("Export Selection Mode")).toBeNull(), SETTLE);
  });

  it("keeps export mode opened on Applications when switching to Servers", async () => {
    const app = await openTab("/inventory/applications", "Checkout web");
    await enterExportMode("csv");

    await clickTab(app, "Servers", "/inventory/servers");
    await screen.findByText("web-01", {}, SETTLE);
    expect(screen.getByText("Export Selection Mode"), "export mode ended between Applications and Servers").toBeTruthy();
  });

  it("ends move mode when the External services tab opens", async () => {
    const app = await openTab("/inventory/applications", "Checkout web");

    fireEvent.click(screen.getByRole("button", { name: "Move to server" }));
    expect(await screen.findByText("Move Selection Mode", {}, SETTLE)).toBeTruthy();

    await clickTab(app, "External services", "/inventory/external-services");
    await screen.findByText("Stripe payments", {}, SETTLE);
    await waitFor(() => expect(screen.queryByText("Move Selection Mode")).toBeNull(), SETTLE);
  });

  it("stops a running Export all matching rows when the External services tab opens", async () => {
    const gate = deferred();
    api.holdServerPage = { cursor: "page-2", gate };
    const app = await openTab("/inventory/servers", "web-01");

    await enterExportMode("csv");
    fireEvent.click(screen.getByRole("button", { name: "Export all matching rows" }));
    await waitFor(() => expect(api.serverCursors.includes("page-2")).toBe(true), SETTLE);

    await clickTab(app, "External services", "/inventory/external-services");
    await screen.findByText("Stripe payments", {}, SETTLE);

    await act(async () => {
      gate.resolve();
      await gate.promise;
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    expect(exportToCSV, "the stopped walk wrote a file").not.toHaveBeenCalled();
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(api.serverCursors.filter((cursor) => cursor === "page-2")).toHaveLength(1);
    expect(screen.queryByText("Export Selection Mode")).toBeNull();
  });

  it("keeps the server export on the server route after visiting the External services tab", async () => {
    const app = await openTab("/inventory/external-services", "Stripe payments");

    await clickTab(app, "Servers", "/inventory/servers");
    await screen.findByText("web-01", {}, SETTLE);

    await enterExportMode("csv");
    fireEvent.click(screen.getByText("web-01"));
    await waitFor(() => expect(screen.getByText(/1 entities selected/)).toBeTruthy(), SETTLE);

    fireEvent.click(screen.getByRole("button", { name: "Export Now" }));
    await waitFor(() => expect(api.exportCalls).toHaveLength(1), SETTLE);

    expect(api.exportCalls[0].url).toBe("/api/v1/servers/export");
    expect(api.exportCalls[0].params).toEqual(expect.objectContaining({ view: "mine" }));
    expect([api.exportCalls[0].params?.ids].flat()).toEqual(["srv-web-01"]);
    await waitFor(() => expect(exportToCSV).toHaveBeenCalledTimes(1), SETTLE);
    await waitFor(() => expect(screen.queryByText("Export Selection Mode")).toBeNull(), SETTLE);
  });
});
