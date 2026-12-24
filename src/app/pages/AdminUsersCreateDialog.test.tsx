import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { toast } from "sonner";
import { AdminUsers } from "@/app/pages/AdminUsers";
import type { AdminUser } from "@/features/admin-users/api/adminUsers";
import { ROW_SWITCH_NOTICE } from "@/shared/hooks/useRowEdit";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

/**
 * The Create user dialog of the User management page: it opens from the bar above the table,
 * takes the focus on Username, closes on Escape, Cancel and the close button, empties the form on
 * closing, keeps the values with an alert when the create is refused, sends nothing on a second
 * click while the request runs and stays closed while an open row holds changes.
 */

const calls = vi.hoisted(() => ({
  users: [] as AdminUser[],
  create: vi.fn(),
}));

vi.mock("@/features/admin-users/api/useAdminUsers", () => ({
  useAdminUsers: () => ({
    users: { data: calls.users, isPending: false, isError: false },
    status: { isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() },
    create: { isPending: false, mutateAsync: calls.create },
    role: { isPending: false, mutateAsync: vi.fn() },
    remove: { isPending: false, mutateAsync: vi.fn() },
    update: { isPending: false, mutateAsync: vi.fn() },
    size: 25,
  }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const IDENTITY_EXISTS = "The username or email already exists.";

function refused(status: number, code?: string) {
  return Object.assign(new Error("Request failed"), {
    isAxiosError: true,
    response: { status, data: code ? { error: "Server sentence", code } : { error: "Server sentence" } },
  });
}

function fixtureUsers(): AdminUser[] {
  return [
    { id: "u-enabled", username: "bob", email: "bob@example.test", enabled: true, isSystemAdmin: false },
    { id: "u-locked", username: "cleo", email: "cleo@example.test", enabled: false, isSystemAdmin: true },
    { id: "u-self", username: "ada", email: "ada@example.test", enabled: true, isSystemAdmin: true },
  ];
}

function renderPage() {
  return render(
    <MemoryRouter>
      <AdminUsers />
    </MemoryRouter>,
  );
}

function rowAt(index: number): HTMLElement {
  return screen.getAllByRole("row")[index + 1] as HTMLElement;
}

/** The bar button that opens the dialog; unique while the dialog is closed. */
function openButton(): HTMLElement {
  return screen.getByRole("button", { name: "Create user" });
}

function dialog(): HTMLElement {
  return screen.getByRole("dialog", { name: "Create user" });
}

async function openCreate(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(openButton());
  return dialog();
}

async function fillCreate(
  user: ReturnType<typeof userEvent.setup>,
  values: { username?: string; email?: string; password?: string; role?: "User" | "Admin" },
) {
  const box = dialog();
  if (values.username !== undefined) await user.type(within(box).getByLabelText("Username"), values.username);
  if (values.email !== undefined) await user.type(within(box).getByLabelText("Email"), values.email);
  if (values.password !== undefined) await user.type(within(box).getByLabelText("Password"), values.password);
  if (values.role !== undefined) {
    const role = within(box).getByLabelText("Role") as HTMLSelectElement;
    await user.selectOptions(role, within(role).getByRole("option", { name: values.role }));
  }
}

beforeEach(() => {
  setAuthenticatedSession("test-memory-token", {
    id: "u-self",
    username: "ada",
    email: "ada@example.test",
    roles: ["SystemAdmin"],
  });
  calls.users = fixtureUsers();
  calls.create.mockReset().mockResolvedValue(undefined);
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the page title", () => {
  it("keeps the heading for screen readers only and shows no subtitle above the bar", () => {
    renderPage();

    const heading = screen.getByRole("heading", { level: 1, name: "User management" });
    expect(heading.className, "the page title is visible").toContain("sr-only");
    expect(screen.queryByText(/Manage identities and system administrators/)).toBeNull();
  });
});

describe("the create dialog", () => {
  it("opens from the Create user button with the focus on Username and every field labelled", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(screen.queryByRole("dialog")).toBeNull();

    await openCreate(user);

    const box = dialog();
    expect(within(box).getByRole("heading", { name: "Create user" })).toBeVisible();
    for (const name of ["Username", "Email", "Password", "Role"]) {
      const field = within(box).getByLabelText(name);
      expect(field, `the ${name} field is missing from the dialog`).toBeVisible();
    }
    expect(within(box).getByLabelText("Username")).toHaveFocus();
    const role = within(box).getByLabelText("Role") as HTMLSelectElement;
    expect(role.value).toBe("user");
  });

  it("closes on Escape, Cancel and the close button, empties the form and returns the focus to the button", async () => {
    const user = userEvent.setup();
    renderPage();

    for (const route of ["Escape", "Cancel", "Close"] as const) {
      await openCreate(user);
      await fillCreate(user, { username: "dave", email: "dave@example.test", password: "Secret123!", role: "Admin" });

      if (route === "Escape") await user.keyboard("{Escape}");
      else await user.click(within(dialog()).getByRole("button", { name: route }));

      expect(screen.queryByRole("dialog"), `the dialog is still open after ${route}`).toBeNull();
      expect(openButton(), `the focus did not return to the button after ${route}`).toHaveFocus();

      await openCreate(user);
      const box = dialog();
      expect(within(box).getByLabelText("Username"), `Username kept its value after ${route}`).toHaveValue("");
      expect(within(box).getByLabelText("Email")).toHaveValue("");
      expect(within(box).getByLabelText("Password")).toHaveValue("");
      expect((within(box).getByLabelText("Role") as HTMLSelectElement).value).toBe("user");
      await user.click(within(box).getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog"), "the dialog is still open after Cancel").toBeNull();
    }
  });

  it("closes the dialog and shows User created. after a successful create", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCreate(user);
    await fillCreate(user, { username: "dave", email: "dave@example.test", password: "Secret123!" });

    await user.click(within(dialog()).getByRole("button", { name: /^create user$/i }));

    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(1));
    expect(calls.create).toHaveBeenCalledWith({
      username: "dave",
      email: "dave@example.test",
      password: "Secret123!",
      systemAdmin: false,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith("User created.");
  });

  it("stays open with the values and an alert inside the dialog when the create is refused", async () => {
    calls.create.mockRejectedValueOnce(refused(409, "identity_exists"));
    const user = userEvent.setup();
    renderPage();
    await openCreate(user);
    await fillCreate(user, { username: "dave", email: "dave@example.test", password: "Secret123!" });

    await user.click(within(dialog()).getByRole("button", { name: /^create user$/i }));

    const alert = await within(dialog()).findByRole("alert");
    expect(alert).toHaveTextContent(IDENTITY_EXISTS);
    expect(dialog()).toBeVisible();
    expect(within(dialog()).getByLabelText("Username")).toHaveValue("dave");
    expect(within(dialog()).getByLabelText("Email")).toHaveValue("dave@example.test");
    expect(within(dialog()).getByLabelText("Password")).toHaveValue("Secret123!");
  });

  it("sends nothing on a second click and cannot be closed while the create is running", async () => {
    let release!: () => void;
    calls.create.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const user = userEvent.setup();
    renderPage();
    await openCreate(user);
    await fillCreate(user, { username: "dave", email: "dave@example.test", password: "Secret123!" });

    const submit = within(dialog()).getByRole("button", { name: /^create user$/i });
    await user.click(submit);

    await waitFor(() => expect(submit).toBeDisabled());
    expect(within(dialog()).getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(within(dialog()).getByRole("button", { name: "Close" })).toBeDisabled();

    await user.click(submit);
    await user.keyboard("{Escape}");
    expect(calls.create, "a second click or Escape sent another request").toHaveBeenCalledTimes(1);
    expect(dialog(), "the dialog closed while the create was running").toBeVisible();

    release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("stays closed and shows the notice while an open row holds changes", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(within(rowAt(0)).getByRole("button", { name: "Edit" }));
    await user.type(within(rowAt(0)).getByLabelText("Username of bob"), "x");

    await user.click(openButton());

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(ROW_SWITCH_NOTICE)).toBeVisible();
    expect(within(rowAt(0)).getByDisplayValue("bobx")).toBeVisible();
  });
});
