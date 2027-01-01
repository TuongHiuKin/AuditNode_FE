import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import apiClient from "@/shared/api/client";
import { ROW_SWITCH_NOTICE } from "@/shared/hooks/useRowEdit";
import {
  createFakeApi,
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
 * A request that keeps running while the view switches to Shared with me: the switch closes the
 * row or the dialog that would show a refusal, so the reason becomes an error toast and the
 * return to My catalog starts from the closed state.
 */

const SETTLE = { timeout: 4000 };
const SHARED_NOTE = /External services are not shared\.\s*Switch to My catalog to manage yours\./;

type Held = { promise: Promise<void>; reject: (error: Error) => void };

function heldRejection(): Held {
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((_, rejectPromise) => {
    reject = rejectPromise;
  });
  // A rejection before the mock awaits it must not count as an unhandled rejection.
  promise.catch(() => undefined);
  return { promise, reject };
}

let api: FakeApi;

function serviceRow(index: number): HTMLElement {
  return within(screen.getByRole("table")).getAllByRole("row")[index + 1] as HTMLElement;
}

async function waitForServices() {
  await screen.findByText("Stripe payments", {}, SETTLE);
  await screen.findByText("Legacy mail relay", {}, SETTLE);
}

async function waitForSharedNote() {
  await waitFor(() => {
    const main = document.querySelector("main");
    expect(main, "the Layout rendered no main").not.toBeNull();
    expect(main).toHaveTextContent(SHARED_NOTE);
  }, SETTLE);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api = createFakeApi();
  installFakeApi(api);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a request in flight while the view switches to Shared with me", () => {
  it("closes a row whose save is refused after the switch and shows the refusal as an error toast", async () => {
    const user = userEvent.setup();
    const app = renderApp("/inventory/external-services");
    await waitForServices();

    const held = heldRejection();
    vi.mocked(apiClient.put).mockImplementation(async (url: string, body?: unknown) => {
      api.calls.push({ method: "PUT", url, body });
      await held.promise;
      return { data: undefined };
    });

    await user.click(screen.getByRole("button", { name: "Edit Stripe payments" }));
    const row = serviceRow(0);
    const nameField = within(row).getByLabelText("Name of Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU");
    await user.click(within(row).getByRole("button", { name: "Save" }));

    await waitFor(
      () =>
        expect(
          api.calls.some(
            (call) => call.method === "PUT" && call.url === "/api/v1/external-services/svc-stripe",
          ),
        ).toBe(true),
      SETTLE,
    );

    fireEvent.click(screen.getByRole("button", { name: "Shared with me" }));
    await waitForSharedNote();

    await act(async () => {
      held.reject(new Error("Save refused by the server"));
      await held.promise.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Save refused by the server"), SETTLE);

    fireEvent.click(screen.getByRole("button", { name: "My catalog" }));
    await waitForServices();

    expect(
      screen.queryByRole("button", { name: "Save" }),
      "the refused row came back open in My catalog",
    ).toBeNull();
    expect(screen.queryByDisplayValue("Stripe payments EU")).toBeNull();
    expect(screen.getByRole("button", { name: "Edit Stripe payments" })).toBeVisible();

    // The closed row no longer holds the tab click back.
    fireEvent.click(screen.getByRole("link", { name: "Servers" }));
    await waitFor(() => expect(pathOf(app)).toBe("/inventory/servers"));
    await screen.findByText("web-01", {}, SETTLE);
    expect(screen.queryByText(ROW_SWITCH_NOTICE)).toBeNull();
  });

  it("toasts a refused record after the switch closed its dialog and opens the dialog clean again", async () => {
    const user = userEvent.setup();
    renderApp("/inventory/external-services");
    await waitForServices();

    const held = heldRejection();
    vi.mocked(apiClient.post).mockImplementation(async (url: string, body?: unknown) => {
      api.calls.push({ method: "POST", url, body });
      await held.promise;
      return { data: {} };
    });

    await user.click(screen.getByRole("button", { name: "Record service" }));
    const firstDialog = await screen.findByRole("dialog", { name: "Record external service" }, SETTLE);
    await user.type(within(firstDialog).getByLabelText(/^Name\b/), "Payments gateway");
    await user.click(within(firstDialog).getByRole("button", { name: "Record service" }));

    await waitFor(
      () =>
        expect(
          api.calls.some(
            (call) => call.method === "POST" && call.url === "/api/v1/external-services",
          ),
        ).toBe(true),
      SETTLE,
    );

    fireEvent.click(screen.getByRole("button", { name: "Shared with me" }));
    await waitForSharedNote();
    expect(screen.queryByRole("dialog"), "the dialog stayed open after the switch").toBeNull();

    // Back in My catalog the dialog opens clean while the old request still runs.
    fireEvent.click(screen.getByRole("button", { name: "My catalog" }));
    await waitForServices();
    await user.click(screen.getByRole("button", { name: "Record service" }));
    const dialog = await screen.findByRole("dialog", { name: "Record external service" }, SETTLE);
    const nameField = within(dialog).getByLabelText(/^Name\b/);
    expect(nameField, "the old typed name came back").toHaveValue("");
    expect(nameField).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "Record service" })).toBeEnabled();

    await act(async () => {
      held.reject(new Error("Record refused by the server"));
      await held.promise.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Record refused by the server"), SETTLE);
    expect(
      within(dialog).queryByRole("alert"),
      "the refused request put its error in the new dialog",
    ).toBeNull();
    expect(within(dialog).getByLabelText(/^Name\b/)).toHaveValue("");
    expect(within(dialog).getByRole("button", { name: "Record service" })).toBeEnabled();
  });
});
