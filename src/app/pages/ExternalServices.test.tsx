import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ExternalServices } from "@/app/pages/ExternalServices";
import { InventoryLayout } from "@/app/pages/InventoryLayout";
import { EXTERNAL_SERVICE_KINDS, type ExternalService } from "@/features/external-services/api/externalServicesApi";

/**
 * The External services tab of the Inventory page: the create form in a dialog opened from the
 * Record service button, and a service edited in its own row. jsdom has no layout, so the
 * widths are measured in `e2e/mocked/inventory-external-services.spec.ts`; here the dialog's
 * fields, their names and the row-edit contract are pinned.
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

const FIELDS = ["Name", "Type", "Environment", "Provider", "Endpoint", "Protocol", "Port"];
const REQUIRED = ["Name", "Type", "Environment"];
const OPTIONAL = ["Provider", "Endpoint", "Protocol", "Port"];

/** The page as the app mounts it: inside the Inventory page, on its own third tab. */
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

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The visible label element carrying this field's name (it may also carry the required mark). */
function fieldLabel(container: HTMLElement, name: string): HTMLLabelElement {
  return within(container).getByText(new RegExp(`^${name}\\b`), { selector: "label" }) as HTMLLabelElement;
}

/** Clicks the bar's Record service button and returns the dialog it opened. */
async function openCreateDialog(): Promise<HTMLElement> {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Record service" }));
  return screen.getByRole("dialog", { name: "Record external service" });
}

/** Closest ancestor of a node (inclusive) that holds the other node as well. */
function commonAncestor(a: HTMLElement, b: HTMLElement): HTMLElement | null {
  for (let element: HTMLElement | null = a; element; element = element.parentElement) {
    if (element.contains(b)) return element;
  }
  return null;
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

describe("External services tab header", () => {
  it("sets the breadcrumb header to INVENTORY / EXTERNAL SERVICES", () => {
    renderPage();
    const calls = pageApi.setHeader.mock.calls;
    expect(calls.length, "the page never calls setHeader").toBeGreaterThan(0);
    const crumbs = calls[calls.length - 1][0] as string[];
    expect(crumbs).toEqual(["INVENTORY", "EXTERNAL SERVICES"]);
  });

  it("keeps one screen-reader title and drops the visible title and description", () => {
    renderPage();
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1).toHaveTextContent(/external services/i);
    expect(h1.className, "the h1 is still the visible page title").toMatch(/\bsr-only\b/);
    expect(screen.queryByText(/Third-party APIs, payment providers/)).toBeNull();
  });
});

describe("the create dialog", () => {
  it("gives every field a visible label above a control it names", async () => {
    renderPage();
    const box = await openCreateDialog();
    for (const name of FIELDS) {
      const label = fieldLabel(box, name);
      expect(label, `no visible label for ${name}`).toBeVisible();
      const control = within(box).getByLabelText(new RegExp(`^${name}\\b`));
      expect(control, `no control named by the ${name} label`).toBeVisible();
    }
  });

  it("marks the required fields and leaves the optional ones unmarked", async () => {
    renderPage();
    const box = await openCreateDialog();
    for (const name of REQUIRED) {
      expect(fieldLabel(box, name).textContent ?? "", `${name} must be marked as required`).toMatch(
        /(\*|\brequired\b)/i,
      );
    }
    for (const name of OPTIONAL) {
      expect(fieldLabel(box, name).textContent ?? "", `${name} is optional`).not.toMatch(/(\*|\brequired\b)/i);
    }
  });

  it("explains each type option while keeping the stored value", async () => {
    renderPage();
    const box = await openCreateDialog();
    const type = within(box).getByLabelText(/^Type\b/) as HTMLSelectElement;
    const options = Array.from(type.querySelectorAll("option"));
    expect(options.map((option) => option.value)).toEqual([...EXTERNAL_SERVICE_KINDS]);
    for (const option of options) {
      const text = (option.textContent ?? "").trim();
      expect(text, `the ${option.value} option repeats its stored value with no explanation`).toMatch(
        new RegExp(`^${escapeRegExp(option.value)} \\(.+\\)$`),
      );
    }
  });

  it("offers Production, Staging and Development as the environment choices", async () => {
    renderPage();
    const box = await openCreateDialog();
    const environment = within(box).getByLabelText(/^Environment\b/) as HTMLSelectElement;
    expect(environment.tagName, "Environment is still a free-text input").toBe("SELECT");
    const values = Array.from(environment.querySelectorAll("option"))
      .map((option) => option.value)
      .filter((value) => value !== "");
    expect(values).toEqual(["Production", "Staging", "Development"]);
  });

  it("keeps the search box in the card's filter bar above the table, not in the same block as the table", () => {
    const { container } = renderPage();
    const search = screen.getByPlaceholderText("Search name, kind or provider");
    const table = container.querySelector("table") as HTMLTableElement | null;
    expect(table, "the services table is not rendered").not.toBeNull();

    // The card is the closest common ancestor of the search box and the table; the search box
    // and the table sit in different direct children of it (filter bar vs table area).
    const card = commonAncestor(search, table as HTMLElement);
    expect(card, "the search box and the table share no card").not.toBeNull();
    const childOfCard = (node: HTMLElement) => {
      let element: HTMLElement = node;
      while (element.parentElement && element.parentElement !== card) element = element.parentElement;
      return element;
    };
    expect(
      childOfCard(search),
      "the search box is still in the same block as the table instead of the filter bar",
    ).not.toBe(childOfCard(table as HTMLElement));
    expect(childOfCard(table as HTMLElement).contains(search)).toBe(false);
    expect(childOfCard(search).contains(table as HTMLElement)).toBe(false);

    expect((table as HTMLTableElement).className, "the table still caps its width").not.toMatch(/\bmax-w-/);
  });
});

describe("search box", () => {
  it("keeps the search placeholder on a search input that is on the page", () => {
    renderPage();
    const search = screen.getByPlaceholderText("Search name, kind or provider");
    expect(search).toBeVisible();
  });
});

describe("editing a service in its row", () => {
  it("turns the row into fields in place without opening the create dialog", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(screen.queryByRole("dialog")).toBeNull();

    await openEdit(user, 0);

    const row = serviceRow(0);
    expect(within(row).getByDisplayValue("Stripe payments"), "the row shows no field for its name").toBeVisible();
    expect(within(row).getByRole("button", { name: /^save/i })).toBeVisible();
    expect(within(row).getByRole("button", { name: /^cancel/i })).toBeVisible();

    expect(screen.queryByRole("dialog"), "editing a row opened the create dialog").toBeNull();
    expect(screen.getByRole("button", { name: "Record service" })).toBeVisible();
  });

  it("puts focus in the first field when the row opens for editing", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);
    expect(within(serviceRow(0)).getByDisplayValue("Stripe payments")).toHaveFocus();
  });

  it("saves the row from its Save button and returns focus to the Edit button", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    await user.click(within(serviceRow(0)).getByRole("button", { name: /^save/i }));

    await waitFor(() => expect(pageApi.update.mutateAsync).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(serviceRow(0)).getByRole("button", { name: /^edit/i })).toHaveFocus());
    expect(within(serviceRow(0)).queryByRole("button", { name: /^save/i })).toBeNull();
  });

  it("saves the row with Enter and sends the stored notes unchanged", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const nameField = within(serviceRow(0)).getByDisplayValue("Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU{Enter}");

    await waitFor(() => expect(pageApi.update.mutateAsync).toHaveBeenCalledTimes(1));
    expect(pageApi.update.mutateAsync).toHaveBeenCalledWith({
      id: "svc-stripe",
      input: expect.objectContaining({
        name: "Stripe payments EU",
        kind: "SaaS",
        environment: "Production",
        endpoint: "https://api.stripe.com",
        provider: "Stripe, Inc.",
        protocol: "HTTPS",
        port: 443,
        notes: "Renewal handled by finance",
      }),
    });
  });

  it("cancels the row edit with Escape and puts focus back on the Edit button", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const nameField = within(serviceRow(0)).getByDisplayValue("Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Discarded name");
    await user.keyboard("{Escape}");

    await waitFor(() => expect(within(serviceRow(0)).queryByRole("button", { name: /^save/i })).toBeNull());
    expect(within(serviceRow(0)).getByText("Stripe payments")).toBeVisible();
    expect(pageApi.update.mutateAsync).not.toHaveBeenCalled();
    await waitFor(() => expect(within(serviceRow(0)).getByRole("button", { name: /^edit/i })).toHaveFocus());
  });

  it("discards the typed change when the row's Cancel button is clicked", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const nameField = within(serviceRow(0)).getByDisplayValue("Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Discarded name");
    await user.click(within(serviceRow(0)).getByRole("button", { name: /^cancel/i }));

    await waitFor(() => expect(within(serviceRow(0)).queryByRole("button", { name: /^save/i })).toBeNull());
    expect(within(serviceRow(0)).getByText("Stripe payments")).toBeVisible();
    expect(pageApi.update.mutateAsync).not.toHaveBeenCalled();
  });

  it("keeps one row open at a time", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);
    await openEdit(user, 1);

    const openRows = screen
      .getAllByRole("row")
      .filter((row) => within(row).queryByRole("button", { name: /^save/i }) !== null);
    expect(openRows).toHaveLength(1);
    expect(within(serviceRow(1)).getByDisplayValue("Legacy mail relay")).toBeVisible();
    expect(within(serviceRow(0)).queryByRole("button", { name: /^save/i })).toBeNull();
  });

  it("keeps the stored environment value selectable while its row is edited", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 1);

    const environment = within(serviceRow(1)).getByDisplayValue("UAT") as HTMLSelectElement;
    expect(environment.tagName).toBe("SELECT");
    const values = Array.from(environment.querySelectorAll("option")).map((option) => option.value);
    expect(values).toEqual(expect.arrayContaining(["Production", "Staging", "Development", "UAT"]));
    expect(environment.value).toBe("UAT");
  });

  it("keeps the row open with what was typed and shows the reason when saving fails", async () => {
    pageApi.update.mutateAsync.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409 } });
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const nameField = within(serviceRow(0)).getByDisplayValue("Stripe payments");
    await user.clear(nameField);
    await user.type(nameField, "Stripe payments EU");
    await user.click(within(serviceRow(0)).getByRole("button", { name: /^save/i }));

    await waitFor(() => expect(pageApi.update.mutateAsync).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/already recorded a service with this name/i)).toBeVisible();
    expect(within(serviceRow(0)).getByRole("button", { name: /^save/i })).toBeVisible();
    expect(within(serviceRow(0)).getByDisplayValue("Stripe payments EU")).toBeVisible();
  });
});
