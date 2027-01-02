import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import apiClient from "@/shared/api/client";
import {
  createFakeApi,
  deferred,
  installFakeApi,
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
 * A record request that keeps running while the view switches to Shared with me and back. The
 * switch closes the dialog and retires the request, and a new dialog opened since owns its own
 * state: a late success from the old request must not close or empty that dialog, and its
 * success is still reported as a toast.
 */

const SETTLE = { timeout: 4000 };
const SHARED_NOTE = /External services are not shared\.\s*Switch to My catalog to manage yours\./;

let api: FakeApi;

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

describe("a record request that succeeds after the view switched away and back", () => {
  it("keeps the re-opened dialog open with the typed name and shows the success toast", async () => {
    const user = userEvent.setup();
    renderApp("/inventory/external-services");
    await waitForServices();

    const gate = deferred();
    vi.mocked(apiClient.post).mockImplementation(async (url: string, body?: unknown) => {
      api.calls.push({ method: "POST", url, body });
      await gate.promise;
      return { data: { id: "svc-recorded-1", ...(body as object) } };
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

    // Back in My catalog a new dialog opens clean while the old request still runs.
    fireEvent.click(screen.getByRole("button", { name: "My catalog" }));
    await waitForServices();
    await user.click(screen.getByRole("button", { name: "Record service" }));
    const dialog = await screen.findByRole("dialog", { name: "Record external service" }, SETTLE);
    const nameField = within(dialog).getByLabelText(/^Name\b/);
    expect(nameField, "the old typed name came back").toHaveValue("");
    await user.type(nameField, "Payments gateway EU");

    await act(async () => {
      gate.resolve();
      await gate.promise;
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("External service recorded."), SETTLE);

    const stillOpen = screen.getByRole("dialog", { name: "Record external service" });
    expect(
      within(stillOpen).getByLabelText(/^Name\b/),
      "the late success emptied the new dialog",
    ).toHaveValue("Payments gateway EU");
    expect(within(stillOpen).getByRole("button", { name: "Record service" })).toBeEnabled();
    expect(
      within(stillOpen).queryByRole("alert"),
      "the late success put a message in the new dialog",
    ).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });
});
