import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { AdminUsers } from "@/app/pages/AdminUsers";
import type { AdminUser } from "@/features/admin-users/api/adminUsers";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

/**
 * The User management page links each row to the page of that user and keeps the reason on the
 * own row inside the row it belongs to.
 */

const calls = vi.hoisted(() => ({ users: [] as AdminUser[] }));

vi.mock("@/features/admin-users/api/useAdminUsers", () => ({
  useAdminUsers: () => ({
    users: { data: calls.users, isPending: false, isError: false },
    status: { isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() },
    create: { isPending: false, mutateAsync: vi.fn() },
    role: { isPending: false, mutateAsync: vi.fn() },
    remove: { isPending: false, mutateAsync: vi.fn() },
    update: { isPending: false, mutateAsync: vi.fn() },
    size: 25,
  }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const SELF_ACTION = "You cannot do this to your own account.";
const OWN_REASON_ID = "own-account-reason";

/** The first row's id contains a slash, so the link has to encode it. */
function fixtureUsers(): AdminUser[] {
  return [
    { id: "u/1", username: "bob", email: "bob@example.test", enabled: true, isSystemAdmin: false },
    { id: "u-locked", username: "cleo", email: "cleo@example.test", enabled: false, isSystemAdmin: true },
    { id: "u-self", username: "ada", email: "ada@example.test", enabled: true, isSystemAdmin: true },
  ];
}

function rowAt(index: number): HTMLElement {
  return screen.getAllByRole("row")[index + 1] as HTMLElement;
}

function renderPage() {
  return render(
    <MemoryRouter>
      <AdminUsers />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  setAuthenticatedSession("test-memory-token", {
    id: "u-self",
    username: "ada",
    email: "ada@example.test",
    roles: ["SystemAdmin"],
  });
  calls.users = fixtureUsers();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

describe("the link to one user", () => {
  it("links every row, the own row included, to that user's page with an encoded id", () => {
    renderPage();

    fixtureUsers().forEach((user, index) => {
      const row = rowAt(index);
      const link = within(row).getByRole("link", { name: user.username });
      expect(link, `row ${index} has no link named ${user.username}`).toBeVisible();
      expect(link.getAttribute("href")).toBe(`/admin/users/${encodeURIComponent(user.id)}`);
      expect(link.className, `the link of ${user.username} is not shown as a link on hover`).toContain("hover:underline");
      expect(link.className, `the link of ${user.username} is not shown as a link on focus`).toContain(
        "focus-visible:underline",
      );
      expect(link.className, `the link of ${user.username} does not truncate a long name`).toContain("truncate");
      expect(link.className, `the link of ${user.username} is not a block that can truncate`).toContain("block");
      expect(link.getAttribute("title"), `the link of ${user.username} does not carry the full name`).toBe(
        user.username,
      );
      expect(within(row).getAllByRole("button")).toHaveLength(4);
    });
  });

  it("leaves the link out of a row that is being edited and keeps the other rows' links", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(within(rowAt(0)).getByRole("button", { name: "Edit" }));

    expect(within(rowAt(0)).queryByRole("link")).toBeNull();
    expect(within(rowAt(1)).getByRole("link", { name: "cleo" })).toBeVisible();
    expect(within(rowAt(2)).getByRole("link", { name: "ada" })).toBeVisible();
  });
});

describe("the reason on the own row", () => {
  it("sits inside the own row, under the username, with the id the buttons describe", () => {
    renderPage();
    const own = rowAt(2);

    const reason = within(own).getByText(SELF_ACTION);
    expect(reason).toBeVisible();
    expect(reason.id).toBe(OWN_REASON_ID);
    expect(within(rowAt(0)).queryByText(SELF_ACTION)).toBeNull();

    for (const name of ["Lock", "Remove admin", "Delete"]) {
      const button = within(own).getByRole("button", { name });
      expect(button.getAttribute("aria-describedby"), `${name} does not describe the reason`).toBe(OWN_REASON_ID);
    }
  });
});
