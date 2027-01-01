import { act, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ExternalServices } from "@/app/pages/ExternalServices";
import { InventoryLayout } from "@/app/pages/InventoryLayout";
import { type ExternalService } from "@/features/external-services/api/externalServicesApi";

/**
 * The row editor's behaviour beyond the approved page contract: what happens when the list
 * reloads under an open row, when a save is still running, when a second row is clicked while
 * the open row has unsaved changes, when a required field is empty, and which notes value an
 * edit sends back.
 */

const pageApi = vi.hoisted(() => ({
  services: [] as ExternalService[],
  status: "success" as "pending" | "error" | "success",
  create: { isPending: false, mutateAsync: vi.fn() },
  update: { isPending: false, mutateAsync: vi.fn() },
  remove: { isPending: false, mutateAsync: vi.fn() },
  setHeader: vi.fn(),
}));

vi.mock("@/features/external-services/api/useExternalServices", () => ({
  useExternalServices: () => ({
    services: pageApi.services,
    status: pageApi.status,
    create: pageApi.create,
    update: pageApi.update,
    remove: pageApi.remove,
  }),
}));

vi.mock("@/app/hooks/useHeader", () => ({
  useHeader: () => ({ setHeader: pageApi.setHeader }),
}));

const stripe: ExternalService = {
  id: "svc-stripe",
  name: "Stripe payments",
  kind: "SaaS",
  endpoint: "https://api.stripe.com",
  provider: "Stripe, Inc.",
  protocol: "HTTPS",
  port: 443,
  environment: "Production",
  notes: "Renewal handled by finance",
  ownerUserId: "u1",
  dependentApplicationCount: 2,
};

const mailRelay: ExternalService = {
  id: "svc-relay",
  name: "Legacy mail relay",
  kind: "SMTP",
  endpoint: "smtp.internal.example.test",
  provider: null,
  protocol: "SMTP",
  port: 587,
  environment: "UAT",
  notes: null,
  ownerUserId: "u1",
  dependentApplicationCount: 0,
};

const ROW_FIELDS = ["Name", "Type", "Environment", "Provider", "Endpoint", "Protocol", "Port"];

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // A fresh element per call: rerender with the same element object bails out and never reads
  // pageApi.services again. The page is mounted inside the Inventory page, on its own tab.
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/inventory/external-services"]}>
        <Routes>
          <Route path="/inventory" element={<InventoryLayout />}>
            <Route path="external-services" element={<ExternalServices />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const result = render(tree());
  return { ...result, reloadPage: () => result.rerender(tree()) };
}

/** Service rows in table order; the first row (index 0) is the header row. */
function serviceRow(index: number): HTMLElement {
  return screen.getAllByRole("row")[index + 1] as HTMLElement;
}

async function openEdit(user: ReturnType<typeof userEvent.setup>, index: number) {
  await user.click(within(serviceRow(index)).getByRole("button", { name: /^Edit / }));
}

beforeEach(() => {
  pageApi.services = [{ ...stripe }, { ...mailRelay }];
  pageApi.status = "success";
  pageApi.create.mutateAsync.mockReset().mockResolvedValue(undefined);
  pageApi.update.mutateAsync.mockReset().mockResolvedValue(undefined);
  pageApi.remove.mutateAsync.mockReset().mockResolvedValue(undefined);
  pageApi.setHeader.mockClear();
});

describe("switching rows while one is open", () => {
  it("keeps the open row with what was typed when another row's Edit is clicked", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const nameField = within(serviceRow(0)).getByDisplayValue("Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU");

    await user.click(within(serviceRow(1)).getByRole("button", { name: /^edit/i }));

    expect(within(serviceRow(0)).getByDisplayValue("Stripe payments EU")).toBeVisible();
    expect(within(serviceRow(0)).getByRole("button", { name: /^save/i })).toBeVisible();
    expect(within(serviceRow(1)).queryByRole("button", { name: /^save/i })).toBeNull();
    expect(screen.getByText("Save or cancel this row first")).toBeVisible();
  });
});

describe("a save in flight", () => {
  it("disables the row's fields and both buttons and sends nothing on a second Enter", async () => {
    let release: () => void = () => {};
    pageApi.update.mutateAsync.mockImplementationOnce(
      () => new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const row = serviceRow(0);
    await user.click(within(row).getByRole("button", { name: /^save/i }));

    expect(within(row).getByLabelText("Name of Stripe payments")).toBeDisabled();
    expect(within(row).getByLabelText("Type of Stripe payments")).toBeDisabled();
    expect(within(row).getByLabelText("Environment of Stripe payments")).toBeDisabled();
    expect(within(row).getByRole("button", { name: /^save/i })).toBeDisabled();
    expect(within(row).getByRole("button", { name: /^cancel/i })).toBeDisabled();

    fireEvent.keyDown(row, { key: "Enter" });
    expect(pageApi.update.mutateAsync).toHaveBeenCalledTimes(1);

    release();
    await waitFor(() => expect(within(serviceRow(0)).queryByRole("button", { name: /^save/i })).toBeNull());
  });
});

describe("the row's fields", () => {
  it("names every field with the field and the service it belongs to", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const row = serviceRow(0);
    for (const field of ROW_FIELDS) {
      const control = within(row).getByLabelText(`${field} of Stripe payments`);
      expect(control, `the row's ${field} field has no accessible name`).toBeVisible();
    }
  });

  it("keeps an empty name in the row with a message and sends nothing", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const row = serviceRow(0);
    const nameField = within(row).getByLabelText("Name of Stripe payments");
    await user.clear(nameField);
    await user.click(within(row).getByRole("button", { name: /^save/i }));

    expect(pageApi.update.mutateAsync).not.toHaveBeenCalled();
    expect(within(row).getByRole("button", { name: /^save/i })).toBeVisible();
    expect(within(row).getByText(/a name is required/i)).toBeVisible();
  });
});

describe("the list reloading under an open row", () => {
  it("keeps what was typed", async () => {
    const user = userEvent.setup();
    const { reloadPage } = renderPage();
    await openEdit(user, 0);

    const nameField = within(serviceRow(0)).getByDisplayValue("Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU");

    pageApi.services = [{ ...stripe, name: "Stripe payments (server)" }, { ...mailRelay }];
    reloadPage();

    const row = serviceRow(0);
    expect(within(row).getByDisplayValue("Stripe payments EU")).toBeVisible();
    expect(within(row).getByRole("button", { name: /^save/i })).toBeVisible();
  });

  it("sends the notes the row had when it opened", async () => {
    const user = userEvent.setup();
    const { reloadPage } = renderPage();
    await openEdit(user, 0);

    const nameField = within(serviceRow(0)).getByDisplayValue("Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU");

    pageApi.services = [{ ...stripe, notes: "Changed elsewhere" }, { ...mailRelay }];
    reloadPage();

    await user.click(within(serviceRow(0)).getByRole("button", { name: /^save/i }));
    await waitFor(() => expect(pageApi.update.mutateAsync).toHaveBeenCalledTimes(1));
    expect(pageApi.update.mutateAsync).toHaveBeenCalledWith({
      id: "svc-stripe",
      input: expect.objectContaining({
        name: "Stripe payments EU",
        notes: "Renewal handled by finance",
      }),
    });
  });

  it("sends null notes for a row that has none", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 1);

    const row = serviceRow(1);
    const nameField = within(row).getByDisplayValue("Legacy mail relay");
    await user.clear(nameField);
    await user.type(nameField, "Legacy mail relay EU");
    await user.click(within(row).getByRole("button", { name: /^save/i }));

    await waitFor(() => expect(pageApi.update.mutateAsync).toHaveBeenCalledTimes(1));
    expect(pageApi.update.mutateAsync).toHaveBeenCalledWith({
      id: "svc-relay",
      input: expect.objectContaining({ name: "Legacy mail relay EU", notes: null }),
    });
  });
});

describe("an open row that leaves the list", () => {
  it("keeps the editor as the first row when the search hides it, Cancel closes it and another row opens", async () => {
    const user = userEvent.setup();
    const { reloadPage } = renderPage();
    await openEdit(user, 0);

    const nameField = within(serviceRow(0)).getByDisplayValue("Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU");

    pageApi.services = [{ ...mailRelay }];
    reloadPage();

    expect(within(serviceRow(0)).getByDisplayValue("Stripe payments EU")).toBeVisible();
    expect(within(serviceRow(0)).getByRole("button", { name: /^save/i })).toBeVisible();
    expect(within(serviceRow(0)).getByRole("button", { name: /^cancel/i })).toBeVisible();
    expect(within(serviceRow(1)).getByText("Legacy mail relay")).toBeVisible();

    await user.click(within(serviceRow(0)).getByRole("button", { name: /^cancel/i }));
    expect(screen.queryByRole("button", { name: /^save/i })).toBeNull();
    expect(screen.queryByDisplayValue("Stripe payments EU")).toBeNull();

    await user.click(within(serviceRow(0)).getByRole("button", { name: /^edit/i }));
    expect(within(serviceRow(0)).getByDisplayValue("Legacy mail relay")).toBeVisible();
  });

  it("keeps the editor when the list is empty and drops the table once it is cancelled", async () => {
    const user = userEvent.setup();
    const { reloadPage } = renderPage();
    await openEdit(user, 0);

    const nameField = within(serviceRow(0)).getByDisplayValue("Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU");

    pageApi.services = [];
    reloadPage();

    expect(within(serviceRow(0)).getByDisplayValue("Stripe payments EU")).toBeVisible();
    expect(within(serviceRow(0)).getByRole("button", { name: /^save/i })).toBeVisible();

    await user.click(within(serviceRow(0)).getByRole("button", { name: /^cancel/i }));
    expect(screen.queryByRole("button", { name: /^save/i })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("a refused save", () => {
  it("puts focus back on the field that had it and Escape then cancels the row", async () => {
    let refuse: (reason: unknown) => void = () => {};
    pageApi.update.mutateAsync.mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          refuse = reject;
        }),
    );
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const nameField = within(serviceRow(0)).getByDisplayValue("Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(pageApi.update.mutateAsync).toHaveBeenCalledTimes(1));

    // The fields are disabled while saving, so the browser drops the focus to the page.
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => {
      refuse(new Error("Disk full"));
    });

    expect(await screen.findByText("Disk full")).toBeVisible();
    await waitFor(() =>
      expect(within(serviceRow(0)).getByLabelText("Name of Stripe payments")).toHaveFocus(),
    );

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("button", { name: /^save/i })).toBeNull());
    expect(pageApi.update.mutateAsync).toHaveBeenCalledTimes(1);
  });

  it("puts focus on the first field when the Save button was focused before it was disabled", async () => {
    pageApi.update.mutateAsync.mockRejectedValueOnce(new Error("Disk full"));
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    await user.click(within(serviceRow(0)).getByRole("button", { name: /^save/i }));

    expect(await screen.findByText("Disk full")).toBeVisible();
    await waitFor(() =>
      expect(within(serviceRow(0)).getByLabelText("Name of Stripe payments")).toHaveFocus(),
    );
  });
});

describe("Enter while an input method is composing", () => {
  it("neither saves nor cancels the row", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const row = serviceRow(0);
    const nameField = within(row).getByDisplayValue("Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU");

    fireEvent.keyDown(row, { key: "Enter", isComposing: true });
    fireEvent.keyDown(row, { key: "Escape", isComposing: true });

    expect(pageApi.update.mutateAsync).not.toHaveBeenCalled();
    expect(within(serviceRow(0)).getByDisplayValue("Stripe payments EU")).toBeVisible();
    expect(within(serviceRow(0)).getByRole("button", { name: /^save/i })).toBeVisible();
  });
});

describe("the Used by column", () => {
  it("keeps the header and the app count on one line", async () => {
    const user = userEvent.setup();
    renderPage();
    const header = screen.getByRole("columnheader", { name: "Used by" });
    expect(header.className, "the Used by header can wrap").toMatch(/\bwhitespace-nowrap\b/);
    expect(
      within(serviceRow(0)).getByText("2 app(s)").className,
      "the app count can wrap",
    ).toMatch(/\bwhitespace-nowrap\b/);

    await openEdit(user, 0);
    expect(
      within(serviceRow(0)).getByText("2 app(s)").className,
      "the app count in the row's editor can wrap",
    ).toMatch(/\bwhitespace-nowrap\b/);
  });
});
