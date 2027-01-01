import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROW_SWITCH_NOTICE } from "@/shared/hooks/useRowEdit";
import {
  childOf,
  commonAncestor,
  createFakeApi,
  externalServiceCalls,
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
 * External services as the third tab of the Inventory page: the tab and its address, the
 * breadcrumb and the sidebar, the buttons each tab shows, the search box in the card's filter
 * bar, the record / search / edit / delete flows, the row-edit guard over a tab click, and the
 * Shared with me note. The real router, layout and pages are mounted; only the API is mocked.
 */

const SETTLE = { timeout: 4000 };
const SEARCH_PLACEHOLDER = "Search name, kind or provider";
const SHARED_NOTE = /External services are not shared\.\s*Switch to My catalog to manage yours\./;
const TOP_ROW_BUTTONS = ["Import", "Export", "Move to server", "Register Entity", "Record service"] as const;

let api: FakeApi;

async function expectSharedNote() {
  await waitFor(() => {
    const main = document.querySelector("main");
    expect(main, "the Layout rendered no main").not.toBeNull();
    expect(main).toHaveTextContent(SHARED_NOTE);
  }, SETTLE);
}

function renderAppWithFakeApi(path: string, options: { view?: "mine" | "shared" } = {}) {
  return renderApp(path, options);
}

async function openExternalServices() {
  const app = renderAppWithFakeApi("/inventory/external-services");
  // The tabs belong to the Inventory page, so waiting for one waits for the page itself.
  await screen.findByRole("link", { name: "Servers" }, SETTLE);
  return app;
}

async function waitForServices() {
  await screen.findByText("Stripe payments", {}, SETTLE);
  await screen.findByText("Legacy mail relay", {}, SETTLE);
}

function serviceTable(): HTMLElement {
  const table = screen.getByRole("table");
  return table;
}

function serviceRow(index: number): HTMLElement {
  return within(serviceTable()).getAllByRole("row")[index + 1] as HTMLElement;
}

function expectTopRowButtons(expected: Record<(typeof TOP_ROW_BUTTONS)[number], boolean>) {
  for (const name of TOP_ROW_BUTTONS) {
    const button = screen.queryByRole("button", { name });
    if (expected[name]) {
      expect(button, `the ${name} button is missing on this tab`).not.toBeNull();
    } else {
      expect(button, `the ${name} button should not be shown on this tab`).toBeNull();
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api = createFakeApi();
  installFakeApi(api);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("the External services tab and its address", () => {
  it("shows the third tab next to Servers and Applications at /inventory/external-services", async () => {
    const app = await openExternalServices();

    const servers = screen.getByRole("link", { name: "Servers" });
    const applications = screen.getByRole("link", { name: "Applications" });
    const external = screen.getByRole("link", { name: "External services" });
    expect(servers).toHaveAttribute("href", "/inventory/servers");
    expect(applications).toHaveAttribute("href", "/inventory/applications");
    expect(external).toHaveAttribute("href", "/inventory/external-services");
    expect(external.querySelector("svg"), "the tab has no cloud icon").not.toBeNull();

    const order = [servers, applications, external].sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
    expect(order.map((link) => (link.textContent ?? "").trim())).toEqual([
      "Servers",
      "Applications",
      "External services",
    ]);

    expect(pathOf(app)).toBe("/inventory/external-services");
    expect(external.className, "the third tab is not the active one").toContain("bg-primary");
    expect(servers.className, "Servers is still drawn as the active tab").not.toContain("bg-primary");
  });

  it("names the breadcrumb INVENTORY / EXTERNAL SERVICES and keeps the screen-reader h1", async () => {
    await openExternalServices();

    const header = document.querySelector("header");
    expect(header, "the Layout rendered no header").not.toBeNull();
    expect(header).toHaveTextContent("INVENTORY");
    expect(header).toHaveTextContent("EXTERNAL SERVICES");

    const h1 = screen.getByRole("heading", { level: 1, name: /^External services$/i });
    expect(h1).toHaveClass("sr-only");
  });

  it("has no External services entry in the sidebar and keeps Inventory highlighted", async () => {
    await openExternalServices();

    const sidebar = document.querySelector("#app-sidebar") as HTMLElement | null;
    expect(sidebar, "the Layout rendered no sidebar").not.toBeNull();
    expect(within(sidebar as HTMLElement).queryByRole("link", { name: "External services" })).toBeNull();
    const inventory = within(sidebar as HTMLElement).getByRole("link", { name: "Inventory" });
    expect(inventory.className).toContain("bg-primary/10");
  });

  it("shows each of the three tabs with exactly its own top row buttons", async () => {
    const app = await openExternalServices();

    // The third tab: Record service in place of Register Entity; no Import, Export or Move.
    expectTopRowButtons({
      "Record service": true,
      Import: false,
      Export: false,
      "Move to server": false,
      "Register Entity": false,
    });

    fireEvent.click(screen.getByRole("link", { name: "Servers" }));
    await waitFor(() => expect(pathOf(app)).toBe("/inventory/servers"));
    await screen.findByText("web-01", {}, SETTLE);
    expectTopRowButtons({
      "Record service": false,
      Import: true,
      Export: true,
      "Move to server": false,
      "Register Entity": true,
    });

    fireEvent.click(screen.getByRole("link", { name: "Applications" }));
    await waitFor(() => expect(pathOf(app)).toBe("/inventory/applications"));
    await screen.findByText("Checkout web", {}, SETTLE);
    expectTopRowButtons({
      "Record service": false,
      Import: true,
      Export: true,
      "Move to server": true,
      "Register Entity": true,
    });
  });
});

describe("the card, the filter bar and the table", () => {
  it("puts the search box in the card's filter bar, not in the top row, and the table in a scroll box inside the card", async () => {
    await openExternalServices();
    await waitForServices();

    const search = screen.getByPlaceholderText(SEARCH_PLACEHOLDER);
    expect(search).toHaveAttribute("aria-label", "Search external services");
    const table = serviceTable();
    const recordButton = screen.getByRole("button", { name: "Record service" });
    const tabs = screen.getByRole("link", { name: "Servers" });

    const topRow = commonAncestor(tabs, recordButton);
    expect(topRow, "Record service is not in the top row with the tabs").not.toBeNull();
    expect(topRow!.contains(search), "the search box is still in the top row with the tabs").toBe(false);
    expect(topRow!.contains(table), "the table is still in the top row").toBe(false);

    const card = commonAncestor(search, table);
    expect(card, "the search box and the table share no card").not.toBeNull();
    expect(childOf(card!, search), "the search box sits in the table block instead of the filter bar").not.toBe(
      childOf(card!, table),
    );
    expect(childOf(card!, table).contains(search)).toBe(false);
    expect(childOf(card!, search).contains(table)).toBe(false);

    const scrollBox = table.closest('[class*="overflow-auto"], [class*="overflow-x-auto"]');
    expect(scrollBox, "the table has no scroll box of its own").not.toBeNull();
    expect(card!.contains(scrollBox as HTMLElement)).toBe(true);
    expect((scrollBox as HTMLElement).contains(search), "the filter bar scrolls with the table").toBe(false);
  });

  it("keeps the columns and shows Edit and Delete as icon buttons named after the service", async () => {
    await openExternalServices();
    await waitForServices();

    const namedHeaders = screen
      .getAllByRole("columnheader")
      .map((header) => (header.textContent ?? "").trim())
      .filter(Boolean);
    expect(namedHeaders).toEqual(["Name", "Type", "Endpoint", "Provider", "Environment", "Used by"]);
    expect(screen.getByRole("columnheader", { name: "Actions" })).toBeTruthy();

    for (const name of ["Stripe payments", "Legacy mail relay"]) {
      const edit = screen.getByRole("button", { name: `Edit ${name}` });
      expect((edit.textContent ?? "").trim(), "the Edit button shows a text label instead of an icon").toBe("");
      expect(edit.querySelector("svg"), "the Edit button carries no icon").not.toBeNull();

      const remove = screen.getByRole("button", { name: `Delete ${name}` });
      expect((remove.textContent ?? "").trim(), "the Delete button shows a text label instead of an icon").toBe("");
      expect(remove.querySelector("svg"), "the Delete button carries no icon").not.toBeNull();
    }
  });
});

describe("record, search, edit and delete on the tab", () => {
  it("records a service from the top row button and shows the new row", async () => {
    const user = userEvent.setup();
    await openExternalServices();
    await waitForServices();

    await user.click(screen.getByRole("button", { name: "Record service" }));
    const dialog = await screen.findByRole("dialog", { name: "Record external service" }, SETTLE);
    await user.type(within(dialog).getByLabelText(/^Name\b/), "Payments gateway");
    await user.click(within(dialog).getByRole("button", { name: "Record service" }));

    await waitFor(
      () => expect(api.calls.some((call) => call.method === "POST" && call.url === "/api/v1/external-services")).toBe(true),
      SETTLE,
    );
    const post = api.calls.find((call) => call.method === "POST" && call.url === "/api/v1/external-services")!;
    expect(post.body).toEqual(
      expect.objectContaining({ name: "Payments gateway", kind: "SaaS", environment: "Production" }),
    );
    await waitFor(() => expect(screen.getByText("Payments gateway")).toBeVisible(), SETTLE);
  });

  it("searches from the filter bar through the list route and shows only the matching rows", async () => {
    const user = userEvent.setup();
    await openExternalServices();
    await waitForServices();

    const search = screen.getByPlaceholderText(SEARCH_PLACEHOLDER);
    await user.type(search, "Legacy");

    await waitFor(
      () =>
        expect(
          api.calls.some(
            (call) => call.method === "GET" && call.url === "/api/v1/external-services" && call.params?.search === "Legacy",
          ),
        ).toBe(true),
      SETTLE,
    );
    await waitFor(() => expect(screen.queryByText("Stripe payments")).toBeNull(), SETTLE);
    expect(screen.getByText("Legacy mail relay")).toBeVisible();
  });

  it("edits a service in its row and sends the changed fields with the stored notes", async () => {
    const user = userEvent.setup();
    await openExternalServices();
    await waitForServices();

    await user.click(screen.getByRole("button", { name: "Edit Stripe payments" }));
    const row = serviceRow(0);
    const nameField = within(row).getByLabelText("Name of Stripe payments");
    expect(nameField).toBeVisible();
    expect(screen.queryByRole("dialog"), "editing a row opened the create dialog").toBeNull();

    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU");
    await user.click(within(row).getByRole("button", { name: "Save" }));

    await waitFor(
      () => expect(api.calls.some((call) => call.method === "PUT" && call.url === "/api/v1/external-services/svc-stripe")).toBe(true),
      SETTLE,
    );
    const put = api.calls.find((call) => call.method === "PUT" && call.url === "/api/v1/external-services/svc-stripe")!;
    expect(put.body).toEqual(
      expect.objectContaining({
        name: "Stripe payments EU",
        kind: "SaaS",
        environment: "Production",
        notes: "Renewal handled by finance",
      }),
    );
    await waitFor(() => expect(screen.getByText("Stripe payments EU")).toBeVisible(), SETTLE);
  });

  it("asks before deleting and removes the row after the confirm", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await openExternalServices();
    await waitForServices();

    await user.click(screen.getByRole("button", { name: "Delete Stripe payments" }));

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(String(confirm.mock.calls[0][0])).toContain('Delete "Stripe payments"');
    expect(String(confirm.mock.calls[0][0])).toContain("2 application(s) depend on it");
    await waitFor(
      () => expect(api.calls.some((call) => call.method === "DELETE" && call.url === "/api/v1/external-services/svc-stripe")).toBe(true),
      SETTLE,
    );
    await waitFor(() => expect(screen.queryByText("Stripe payments")).toBeNull(), SETTLE);
    expect(screen.getByText("Legacy mail relay")).toBeVisible();
  });

  it("sends nothing when the delete question is dismissed", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    await openExternalServices();
    await waitForServices();

    await user.click(screen.getByRole("button", { name: "Delete Stripe payments" }));

    expect(api.calls.some((call) => call.method === "DELETE")).toBe(false);
    expect(screen.getByText("Stripe payments")).toBeVisible();
  });
});

describe("a changed row over a tab click", () => {
  it("holds the tab click back with the row notice while the row has changes", async () => {
    const user = userEvent.setup();
    const app = await openExternalServices();
    await waitForServices();

    await user.click(screen.getByRole("button", { name: "Edit Stripe payments" }));
    const nameField = within(serviceRow(0)).getByLabelText("Name of Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU");

    fireEvent.click(screen.getByRole("link", { name: "Servers" }));

    expect(await within(serviceRow(0)).findByText(ROW_SWITCH_NOTICE)).toBeVisible();
    expect(pathOf(app), "the tab click left the External services tab over a changed row").toBe(
      "/inventory/external-services",
    );
    expect(within(serviceRow(0)).getByRole("button", { name: "Save" })).toBeVisible();
  });

  it("lets the tab click through when the open row has no changes", async () => {
    const user = userEvent.setup();
    const app = await openExternalServices();
    await waitForServices();

    await user.click(screen.getByRole("button", { name: "Edit Stripe payments" }));
    fireEvent.click(screen.getByRole("link", { name: "Servers" }));

    await waitFor(() => expect(pathOf(app)).toBe("/inventory/servers"));
    await screen.findByText("web-01", {}, SETTLE);
  });
});

describe("the Shared with me view", () => {
  it("shows only the note, disables Record service with the usual title and sends no list request", async () => {
    renderAppWithFakeApi("/inventory/external-services", { view: "shared" });

    await expectSharedNote();
    expect(screen.queryByRole("table"), "the shared view shows rows").toBeNull();
    expect(screen.queryByText(/No external services recorded yet/)).toBeNull();

    const record = screen.getByRole("button", { name: "Record service" });
    expect(record).toBeDisabled();
    expect(record).toHaveAttribute("title", "You do not have permission to do this.");

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(
      externalServiceCalls(api).filter((call) => call.method === "GET"),
      "the shared view requested the external services list",
    ).toEqual([]);
  });

  it("closes an open dialog when the view switches to Shared with me", async () => {
    await openExternalServices();
    await waitForServices();

    fireEvent.click(screen.getByRole("button", { name: "Record service" }));
    expect(await screen.findByRole("dialog", { name: "Record external service" }, SETTLE)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Shared with me" }));

    await expectSharedNote();
    expect(screen.queryByRole("dialog"), "the dialog stayed open after the switch").toBeNull();
    expect(screen.getByRole("button", { name: "Record service" })).toBeDisabled();
  });

  it("closes an unsaved row edit when the view switches to Shared with me", async () => {
    const user = userEvent.setup();
    await openExternalServices();
    await waitForServices();

    await user.click(screen.getByRole("button", { name: "Edit Stripe payments" }));
    const nameField = within(serviceRow(0)).getByLabelText("Name of Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU");

    fireEvent.click(screen.getByRole("button", { name: "Shared with me" }));

    await expectSharedNote();
    expect(screen.queryByRole("button", { name: "Save" }), "the row edit stayed open after the switch").toBeNull();
    expect(screen.queryByDisplayValue("Stripe payments EU")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
