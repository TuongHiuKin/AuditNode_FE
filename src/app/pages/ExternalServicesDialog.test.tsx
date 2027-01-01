import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { ExternalServices } from "@/app/pages/ExternalServices";
import { InventoryLayout } from "@/app/pages/InventoryLayout";
import type { ExternalService } from "@/features/external-services/api/externalServicesApi";

/**
 * The Record external service dialog of the External services tab: it opens from the Record
 * service button, keeps the same fields, labels, required marks, order and placeholders, takes
 * the focus on Name, closes on Escape, Cancel and the close button, empties the form on closing,
 * keeps the values with an alert inside the dialog for a wrong value or a refused request,
 * sends nothing on a second click while the request runs, and leaves an open row with what was
 * typed while the dialog opens and after the list refreshed.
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

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const DIALOG_TITLE = "Record external service";
const FIELD_ORDER = ["Name", "Type", "Environment", "Provider", "Endpoint", "Protocol", "Port"];
const REQUIRED_FIELDS = ["Name", "Type", "Environment"];
const OPTIONAL_FIELDS = ["Provider", "Endpoint", "Protocol", "Port"];
const PLACEHOLDERS: Record<string, string> = {
  Name: "Stripe payments",
  Provider: "Stripe, Inc.",
  Endpoint: "https://api.example.com",
  Protocol: "HTTPS",
  Port: "443",
};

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

const payments: ExternalService = {
  id: "svc-payments",
  name: "Payments gateway",
  kind: "Database",
  endpoint: "https://api.adyen.test",
  provider: "Adyen",
  protocol: "TCP",
  port: 8443,
  environment: "Staging",
  notes: null,
  ownerUserId: "u1",
  dependentApplicationCount: 0,
};

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/inventory/external-services"]}>
        <Routes>
          <Route path="/inventory" element={<InventoryLayout />}>
            <Route path="external-services" element={<ExternalServices />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Service rows in table order; the first row (index 0) is the header row. */
function serviceRow(index: number): HTMLElement {
  return screen.getAllByRole("row")[index + 1] as HTMLElement;
}

/** The bar button that opens the dialog; unique while the dialog is closed. */
function barButton(): HTMLElement {
  return screen.getByRole("button", { name: "Record service" });
}

function dialog(): HTMLElement {
  return screen.getByRole("dialog", { name: DIALOG_TITLE });
}

async function openDialog(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(barButton());
  return dialog();
}

function field(container: HTMLElement, name: string): HTMLElement {
  return within(container).getByLabelText(new RegExp(`^${name}\\b`));
}

async function fillDialog(
  user: ReturnType<typeof userEvent.setup>,
  values: {
    name?: string;
    type?: string;
    environment?: string;
    provider?: string;
    endpoint?: string;
    protocol?: string;
    port?: string;
  },
) {
  const box = dialog();
  if (values.name !== undefined) await user.type(field(box, "Name"), values.name);
  if (values.type !== undefined) await user.selectOptions(field(box, "Type"), values.type);
  if (values.environment !== undefined) {
    await user.selectOptions(field(box, "Environment"), values.environment);
  }
  if (values.provider !== undefined) await user.type(field(box, "Provider"), values.provider);
  if (values.endpoint !== undefined) await user.type(field(box, "Endpoint"), values.endpoint);
  if (values.protocol !== undefined) {
    await user.clear(field(box, "Protocol"));
    await user.type(field(box, "Protocol"), values.protocol);
  }
  if (values.port !== undefined) await user.type(field(box, "Port"), values.port);
}

beforeEach(() => {
  pageApi.services = [{ ...stripe }, { ...mailRelay }];
  pageApi.status = "success";
  pageApi.create.mutateAsync.mockReset().mockResolvedValue(undefined);
  pageApi.update.mutateAsync.mockReset().mockResolvedValue(undefined);
  pageApi.remove.mutateAsync.mockReset().mockResolvedValue(undefined);
  pageApi.setHeader.mockClear();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
});

describe("the Record service button and the filter bar", () => {
  it("holds the search box and the Record service button with no create form on the page", () => {
    renderPage();

    expect(screen.getByPlaceholderText("Search name, kind or provider")).toBeVisible();
    expect(barButton()).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("form"), "the create form is still on the page").toBeNull();
  });
});

describe("the Record external service dialog", () => {
  it("opens from the Record service button with the focus on Name and the same fields, labels, marks, order and placeholders", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(screen.queryByRole("dialog")).toBeNull();

    const box = await openDialog(user);

    expect(within(box).getByRole("heading", { name: DIALOG_TITLE })).toBeVisible();

    const controls = FIELD_ORDER.map((name) => field(box, name));
    for (const [index, name] of FIELD_ORDER.entries()) {
      expect(controls[index], `the ${name} field is missing from the dialog`).toBeVisible();
    }
    // The fields appear in the same order as before.
    const ordered = [...controls].sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
    expect(ordered, "the dialog lists the fields in another order").toEqual(controls);

    expect(field(box, "Name")).toHaveFocus();
    expect(field(box, "Name")).toHaveValue("");
    expect((field(box, "Type") as HTMLSelectElement).value).toBe("SaaS");
    expect((field(box, "Environment") as HTMLSelectElement).value).toBe("Production");
    expect(field(box, "Protocol")).toHaveValue("HTTPS");

    for (const name of REQUIRED_FIELDS) {
      const label = within(box).getByText(new RegExp(`^${name}\\b`), { selector: "label" });
      expect(label.textContent ?? "", `${name} must be marked as required`).toMatch(/(\*|\brequired\b)/i);
    }
    for (const name of OPTIONAL_FIELDS) {
      const label = within(box).getByText(new RegExp(`^${name}\\b`), { selector: "label" });
      expect(label.textContent ?? "", `${name} is optional`).not.toMatch(/(\*|\brequired\b)/i);
    }
    for (const [name, placeholder] of Object.entries(PLACEHOLDERS)) {
      expect(field(box, name), `the ${name} placeholder changed`).toHaveAttribute("placeholder", placeholder);
    }
  });

  it("closes on Escape, Cancel and the close button, resets the form to its defaults and returns the focus to the button", async () => {
    const user = userEvent.setup();
    renderPage();

    for (const route of ["Escape", "Cancel", "Close"] as const) {
      await openDialog(user);
      await fillDialog(user, {
        name: "Draft name",
        type: "Database",
        environment: "Staging",
        provider: "Adyen",
        endpoint: "https://api.adyen.test",
        protocol: "TCP",
        port: "8443",
      });

      if (route === "Escape") await user.keyboard("{Escape}");
      else await user.click(within(dialog()).getByRole("button", { name: route }));

      expect(screen.queryByRole("dialog"), `the dialog is still open after ${route}`).toBeNull();
      expect(barButton(), `the focus did not return to the button after ${route}`).toHaveFocus();

      const box = await openDialog(user);
      expect(field(box, "Name"), `Name kept its value after ${route}`).toHaveValue("");
      expect(field(box, "Provider"), `Provider kept its value after ${route}`).toHaveValue("");
      expect(field(box, "Endpoint"), `Endpoint kept its value after ${route}`).toHaveValue("");
      expect((field(box, "Port") as HTMLInputElement).value, `Port kept its value after ${route}`).toBe("");
      expect((field(box, "Type") as HTMLSelectElement).value, `Type kept its value after ${route}`).toBe("SaaS");
      expect((field(box, "Environment") as HTMLSelectElement).value, `Environment kept its value after ${route}`).toBe(
        "Production",
      );
      expect(field(box, "Protocol"), `Protocol kept its value after ${route}`).toHaveValue("HTTPS");
      await user.click(within(box).getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog"), "the dialog is still open after Cancel").toBeNull();
    }
  });

  it("closes the dialog, shows External service recorded. and sends the typed values after a successful create", async () => {
    const user = userEvent.setup();
    renderPage();
    const box = await openDialog(user);
    await fillDialog(user, {
      name: "Payments gateway",
      type: "Database",
      environment: "Staging",
      provider: "Adyen",
      endpoint: "https://api.adyen.test",
      protocol: "TCP",
      port: "8443",
    });

    await user.click(within(box).getByRole("button", { name: /^record service$/i }));

    await waitFor(() => expect(pageApi.create.mutateAsync).toHaveBeenCalledTimes(1));
    expect(pageApi.create.mutateAsync).toHaveBeenCalledWith({
      name: "Payments gateway",
      kind: "Database",
      environment: "Staging",
      endpoint: "https://api.adyen.test",
      provider: "Adyen",
      protocol: "TCP",
      port: 8443,
      notes: null,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith("External service recorded.");
    expect(barButton(), "the focus did not return to the button after the dialog closed").toHaveFocus();
  });

  it("stays open with the typed values and an alert inside the dialog for a wrong value", async () => {
    const user = userEvent.setup();
    renderPage();

    const cases = [
      { name: "", port: "", message: "A name is required." },
      { name: "Payments gateway", port: "70000", message: "Port must be between 1 and 65535." },
    ];
    for (const scenario of cases) {
      const box = await openDialog(user);
      if (scenario.name) await fillDialog(user, { name: scenario.name });
      if (scenario.port) await fillDialog(user, { port: scenario.port });

      await user.click(within(box).getByRole("button", { name: /^record service$/i }));

      const alert = await within(dialog()).findByRole("alert");
      expect(alert).toHaveTextContent(scenario.message);
      expect(dialog(), "the dialog closed on a wrong value").toBeVisible();
      expect(field(dialog(), "Name"), "the typed name was lost").toHaveValue(scenario.name);
      expect((field(dialog(), "Port") as HTMLInputElement).value, "the typed port was lost").toBe(scenario.port);
      expect(pageApi.create.mutateAsync, "a wrong value still sent the request").not.toHaveBeenCalled();

      await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  });

  it("stays open with the values and an alert inside the dialog when the request is refused", async () => {
    const user = userEvent.setup();
    renderPage();

    const refusals = [
      { status: 409, message: "You already recorded a service with this name." },
      { status: 400, message: "Check the required fields and the port range (1-65535)." },
      { status: 500, message: "Unable to save the external service." },
    ];
    for (const refusal of refusals) {
      pageApi.create.mutateAsync.mockRejectedValueOnce({ isAxiosError: true, response: { status: refusal.status } });
      const box = await openDialog(user);
      await fillDialog(user, { name: "Payments gateway", provider: "Adyen", port: "8443" });

      await user.click(within(box).getByRole("button", { name: /^record service$/i }));

      const alert = await within(dialog()).findByRole("alert");
      expect(alert, `the refusal ${refusal.status} shows the wrong sentence`).toHaveTextContent(refusal.message);
      expect(dialog(), "the dialog closed on a refused request").toBeVisible();
      expect(field(dialog(), "Name"), "the typed name was lost on a refusal").toHaveValue("Payments gateway");
      expect(field(dialog(), "Provider")).toHaveValue("Adyen");
      expect((field(dialog(), "Port") as HTMLInputElement).value).toBe("8443");

      await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  });

  it("sends nothing on a second click and cannot be closed while the request runs", async () => {
    let release!: () => void;
    pageApi.create.mutateAsync.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    renderPage();
    await openDialog(user);
    await fillDialog(user, { name: "Payments gateway" });

    const submit = within(dialog()).getByRole("button", { name: /^record service$/i });
    await user.click(submit);

    await waitFor(() => expect(submit).toBeDisabled());
    expect(within(dialog()).getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(within(dialog()).getByRole("button", { name: "Close" })).toBeDisabled();

    await user.click(submit);
    await user.keyboard("{Escape}");
    expect(pageApi.create.mutateAsync, "a second click or Escape sent another request").toHaveBeenCalledTimes(1);
    expect(dialog(), "the dialog closed while the request was running").toBeVisible();

    release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps an open row with what was typed while the dialog opens and after a service is recorded", async () => {
    let release!: () => void;
    pageApi.create.mutateAsync.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    renderPage();

    await user.click(within(serviceRow(0)).getByRole("button", { name: /^Edit / }));
    const nameField = within(serviceRow(0)).getByDisplayValue("Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU");

    const box = await openDialog(user);
    expect(within(serviceRow(0)).getByDisplayValue("Stripe payments EU"), "the open row lost what was typed when the dialog opened").toBeVisible();
    expect(within(serviceRow(0)).getByRole("button", { name: /^save/i })).toBeVisible();

    await fillDialog(user, { name: "Payments gateway" });
    await user.click(within(box).getByRole("button", { name: /^record service$/i }));
    await waitFor(() => expect(pageApi.create.mutateAsync).toHaveBeenCalledTimes(1));

    // The list reloads with the recorded service while the row is still open.
    pageApi.services = [...pageApi.services, { ...payments }];
    release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    expect(within(serviceRow(0)).getByDisplayValue("Stripe payments EU"), "the open row lost what was typed when the list refreshed").toBeVisible();
    expect(within(serviceRow(0)).getByRole("button", { name: /^save/i })).toBeVisible();
    expect(within(serviceRow(2)).getByText("Payments gateway"), "the refreshed list is missing the recorded service").toBeVisible();
  });
});
