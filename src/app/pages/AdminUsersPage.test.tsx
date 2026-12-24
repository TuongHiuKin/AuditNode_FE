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
 * The User management page: a create form whose fields carry visible labels and a role, the role
 * sent with the new user, a row edited in place with Save and Cancel, the own row's disabled
 * actions and the sentence each refusal code is shown as.
 */

const calls = vi.hoisted(() => ({
  users: [] as AdminUser[],
  create: vi.fn(),
  lock: vi.fn(),
  role: vi.fn(),
  remove: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@/features/admin-users/api/useAdminUsers", () => ({
  useAdminUsers: () => ({
    users: { data: calls.users, isPending: false, isError: false },
    status: { isPending: false, mutate: calls.lock, mutateAsync: calls.lock },
    create: { isPending: false, mutateAsync: calls.create },
    role: { isPending: false, mutateAsync: calls.role },
    remove: { isPending: false, mutateAsync: calls.remove },
    update: { isPending: false, mutateAsync: calls.update },
    size: 25,
  }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const SELF_ACTION = "You cannot do this to your own account.";
const LAST_ADMIN = "The last SystemAdmin cannot be locked, demoted or deleted.";
const OWNS_CATALOG =
  "This user still owns catalog data. Delete or transfer it first, or lock the account instead.";
const IDENTITY_EXISTS = "The username or email already exists.";
const PROTECTED = "The emergency SystemAdmin cannot be modified through AuditNode.";
const GENERAL = "Unable to update the user.";

/** A refusal as the API sends it: a status and, for 409, a `code` beside the sentence. */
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

/** User rows in table order; the header row is index 0. */
function rowAt(index: number): HTMLElement {
  return screen.getAllByRole("row")[index + 1] as HTMLElement;
}

function buttonNames(row: HTMLElement): string[] {
  return within(row)
    .getAllByRole("button")
    .map((button) => (button.textContent ?? "").trim());
}

async function openEdit(user: ReturnType<typeof userEvent.setup>, index: number) {
  await user.click(within(rowAt(index)).getByRole("button", { name: "Edit" }));
}

beforeEach(() => {
  setAuthenticatedSession("test-memory-token", {
    id: "u-self",
    username: "ada",
    email: "ada@example.test",
    roles: ["SystemAdmin"],
  });
  calls.users = fixtureUsers();
  for (const call of [calls.create, calls.lock, calls.role, calls.remove, calls.update]) {
    call.mockReset().mockResolvedValue(undefined);
  }
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Opens the Create user dialog from the bar above the table and returns it. */
async function openCreate(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: "Create user" }));
  return screen.getByRole("dialog", { name: "Create user" });
}

describe("the create form", () => {
  it("names every field with a visible label: Username, Email, Password and Role", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCreate(user);

    for (const name of ["Username", "Email", "Password", "Role"]) {
      const field = screen.getByLabelText(name) as HTMLInputElement | HTMLSelectElement;
      expect(field, `the ${name} field is not rendered`).toBeVisible();
      expect(field.id, `the ${name} field has no id for its label`).not.toBe("");
      const label = field.labels?.[0];
      expect(label, `the ${name} field is not named by a <label>`).toBeTruthy();
      expect(label, `the ${name} label is not visible`).toBeVisible();
      expect(label!.textContent?.trim() ?? "").toMatch(new RegExp(`^${name}\\b`));
    }
  });

  it("offers Role as a choice of User and Admin with User chosen by default", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCreate(user);

    const role = screen.getByLabelText("Role") as HTMLSelectElement;
    expect(role.tagName).toBe("SELECT");
    const options = within(role).getAllByRole("option");
    expect(options.map((option) => (option.textContent ?? "").trim())).toEqual(["User", "Admin"]);
    expect(options.filter((option) => (option as HTMLOptionElement).selected).map((o) => (o.textContent ?? "").trim())).toEqual([
      "User",
    ]);
  });

  it("sends the chosen role with the new user and clears the fields only after success", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCreate(user);

    await user.type(screen.getByLabelText("Username"), "dave");
    await user.type(screen.getByLabelText("Email"), "dave@example.test");
    await user.type(screen.getByLabelText("Password"), "Secret123!");
    const role = screen.getByLabelText("Role") as HTMLSelectElement;
    await user.selectOptions(role, within(role).getByRole("option", { name: "Admin" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^create user$/i }));

    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(1));
    expect(calls.create).toHaveBeenCalledWith({
      username: "dave",
      email: "dave@example.test",
      password: "Secret123!",
      systemAdmin: true,
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await openCreate(user);
    expect(screen.getByLabelText("Username")).toHaveValue("");
    expect(screen.getByLabelText("Email")).toHaveValue("");
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("sends systemAdmin false when Role is left at User", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCreate(user);

    await user.type(screen.getByLabelText("Username"), "dave");
    await user.type(screen.getByLabelText("Email"), "dave@example.test");
    await user.type(screen.getByLabelText("Password"), "Secret123!");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^create user$/i }));

    await waitFor(() => expect(calls.create).toHaveBeenCalledTimes(1));
    expect(calls.create).toHaveBeenCalledWith({
      username: "dave",
      email: "dave@example.test",
      password: "Secret123!",
      systemAdmin: false,
    });
  });

  it("keeps what was typed when the create is refused", async () => {
    calls.create.mockRejectedValueOnce(refused(409, "identity_exists"));
    const user = userEvent.setup();
    renderPage();
    await openCreate(user);

    await user.type(screen.getByLabelText("Username"), "dave");
    await user.type(screen.getByLabelText("Email"), "dave@example.test");
    await user.type(screen.getByLabelText("Password"), "Secret123!");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^create user$/i }));

    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(IDENTITY_EXISTS);
    expect(screen.getByLabelText("Username")).toHaveValue("dave");
    expect(screen.getByLabelText("Email")).toHaveValue("dave@example.test");
    expect(screen.getByLabelText("Password")).toHaveValue("Secret123!");
  });
});

describe("a row edited in place", () => {
  it("turns a row into username and email fields with Save and Cancel in the row", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const row = rowAt(0);
    expect(within(row).getByLabelText("Username of bob")).toHaveValue("bob");
    expect(within(row).getByLabelText("Email of bob")).toHaveValue("bob@example.test");
    expect(within(row).getByRole("button", { name: "Save" })).toBeVisible();
    expect(within(row).getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
  });

  it("saves the row on Enter with the edited username and email", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const username = within(rowAt(0)).getByLabelText("Username of bob");
    await user.clear(username);
    await user.type(username, "bobby");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(calls.update).toHaveBeenCalledTimes(1));
    expect(calls.update).toHaveBeenCalledWith({
      id: "u-enabled",
      input: { username: "bobby", email: "bob@example.test" },
    });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
  });

  it("cancels the row on Escape and sends nothing", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const username = within(rowAt(0)).getByLabelText("Username of bob");
    await user.clear(username);
    await user.type(username, "bobby");
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(calls.update).not.toHaveBeenCalled();
    expect(within(rowAt(0)).getByText("bob")).toBeVisible();
  });

  it("keeps the row open with what was typed when the save is refused", async () => {
    calls.update.mockRejectedValueOnce(refused(409, "identity_exists"));
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const username = within(rowAt(0)).getByLabelText("Username of bob");
    await user.clear(username);
    await user.type(username, "bobby");
    await user.click(within(rowAt(0)).getByRole("button", { name: "Save" }));

    expect(await within(rowAt(0)).findByRole("alert")).toHaveTextContent(IDENTITY_EXISTS);
    expect(within(rowAt(0)).getByLabelText("Username of bob")).toHaveValue("bobby");
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
  });

  it("opens one row at a time and keeps a changed row when another row's Edit is clicked", async () => {
    const user = userEvent.setup();
    renderPage();
    await openEdit(user, 0);

    const username = within(rowAt(0)).getByLabelText("Username of bob");
    await user.clear(username);
    await user.type(username, "bobby");
    await user.click(within(rowAt(1)).getByRole("button", { name: "Edit" }));

    expect(within(rowAt(0)).getByDisplayValue("bobby")).toBeVisible();
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
    expect(within(rowAt(1)).queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
    expect(screen.getByText(ROW_SWITCH_NOTICE)).toBeVisible();
  });
});

describe("the own row", () => {
  it("disables Lock, Remove admin and Delete and names the reason for each", () => {
    renderPage();
    const own = rowAt(2);

    expect(within(own).getByRole("button", { name: "Edit" })).toBeEnabled();
    for (const name of ["Lock", "Remove admin", "Delete"]) {
      const button = within(own).getByRole("button", { name });
      expect(button, `the own row's ${name} button is enabled`).toBeDisabled();
      expect(button, `the own row's ${name} button does not describe why`).toHaveAccessibleDescription(
        SELF_ACTION,
      );
      const describedBy = button.getAttribute("aria-describedby");
      expect(describedBy, `the own row's ${name} reason is not read from the page`).toBeTruthy();
      const reason = describedBy ? document.getElementById(describedBy) : null;
      expect(reason?.textContent?.trim(), `the own row's ${name} reason is missing`).toBe(SELF_ACTION);
      expect(reason, `the own row's ${name} reason is not visible`).toBeVisible();
    }
    expect(within(rowAt(0)).getByRole("button", { name: "Lock" })).toBeEnabled();
  });
});

describe("the Actions column", () => {
  it("gives every row the same actions in the same order under an Actions header", () => {
    renderPage();

    expect(screen.getByRole("columnheader", { name: "Actions" })).toBeVisible();
    expect(buttonNames(rowAt(0))).toEqual(["Edit", "Lock", "Make admin", "Delete"]);
    expect(buttonNames(rowAt(1))).toEqual(["Edit", "Unlock", "Remove admin", "Delete"]);
    expect(buttonNames(rowAt(2))).toEqual(["Edit", "Lock", "Remove admin", "Delete"]);
  });
});

describe("refusals", () => {
  it("says self_action in the words that fit it", async () => {
    calls.lock.mockRejectedValueOnce(refused(409, "self_action"));
    const user = userEvent.setup();
    renderPage();

    await user.click(within(rowAt(0)).getByRole("button", { name: "Lock" }));

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith(SELF_ACTION));
  });

  it("says last_admin in the words that fit it", async () => {
    calls.role.mockRejectedValueOnce(refused(409, "last_admin"));
    const user = userEvent.setup();
    renderPage();

    await user.click(within(rowAt(1)).getByRole("button", { name: "Remove admin" }));

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith(LAST_ADMIN));
  });

  it("shows the sentence that fits the code of a refused delete", async () => {
    const cases: [string, string][] = [
      ["self_action", SELF_ACTION],
      ["last_admin", LAST_ADMIN],
      ["owns_catalog", OWNS_CATALOG],
      ["protected", PROTECTED],
    ];
    const user = userEvent.setup();
    renderPage();

    for (const [code, sentence] of cases) {
      vi.mocked(toast.error).mockReset();
      calls.remove.mockReset().mockRejectedValueOnce(refused(409, code));
      await user.click(within(rowAt(0)).getByRole("button", { name: "Delete" }));
      await waitFor(() =>
        expect(vi.mocked(toast.error), `a delete refused with ${code} did not show its sentence`).toHaveBeenCalledWith(
          sentence,
        ),
      );
    }
  });

  it("shows a general message for a refusal that is not one of the five codes", async () => {
    calls.remove.mockRejectedValueOnce(refused(409, "something_else"));
    const user = userEvent.setup();
    renderPage();

    await user.click(within(rowAt(0)).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith(GENERAL));
  });

  it("shows a message when Lock is refused", async () => {
    calls.lock.mockRejectedValueOnce(refused(500));
    const user = userEvent.setup();
    renderPage();

    await user.click(within(rowAt(0)).getByRole("button", { name: "Lock" }));

    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith(GENERAL));
  });
});
