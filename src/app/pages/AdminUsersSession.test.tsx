import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { AdminUsers } from "@/app/pages/AdminUsers";
import { Sidebar } from "@/app/components/Sidebar";
import apiClient from "@/shared/api/client";
import type { AdminUser } from "@/features/admin-users/api/adminUsers";
import { ROW_SWITCH_NOTICE } from "@/shared/hooks/useRowEdit";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

/**
 * What the page does with an open row over time: the sidebar name after the own account is
 * renamed, the notice the list actions raise while the row holds changes, and a refetch of the
 * list while the row is open.
 */

const calls = vi.hoisted(() => ({
  users: [] as AdminUser[],
  update: vi.fn(),
  pages: [] as { search: string; page: number }[],
}));

vi.mock("@/shared/api/client", () => ({
  default: { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));

vi.mock("@/features/admin-users/api/useAdminUsers", () => ({
  useAdminUsers: (search: string, page: number) => {
    calls.pages.push({ search, page });
    return {
      users: { data: calls.users, isPending: false, isError: false },
      status: { isPending: false, mutate: vi.fn(), mutateAsync: vi.fn().mockResolvedValue(undefined) },
      create: { isPending: false, mutateAsync: vi.fn() },
      role: { isPending: false, mutateAsync: vi.fn() },
      remove: { isPending: false, mutateAsync: vi.fn() },
      update: { isPending: false, mutateAsync: calls.update },
      size: 2,
    };
  },
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function fixtureUsers(): AdminUser[] {
  return [
    { id: "u-enabled", username: "bob", email: "bob@example.test", enabled: true, isSystemAdmin: false },
    { id: "u-locked", username: "cleo", email: "cleo@example.test", enabled: false, isSystemAdmin: true },
    { id: "u-self", username: "ada", email: "ada@example.test", enabled: true, isSystemAdmin: true },
  ];
}

function rowAt(index: number): HTMLElement {
  return screen.getAllByRole("row")[index + 1] as HTMLElement;
}

beforeEach(() => {
  setAuthenticatedSession("test-memory-token", {
    id: "u-self",
    username: "ada",
    email: "ada@example.test",
    roles: ["SystemAdmin"],
  });
  calls.users = fixtureUsers();
  calls.update.mockReset().mockResolvedValue(undefined);
  calls.pages = [];
  vi.mocked(apiClient.get).mockReset();
  vi.mocked(apiClient.put).mockReset();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

describe("the sidebar name after the own account is renamed", () => {
  it("shows the new name without a sign-out", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { id: "u-self", username: "ada-renamed", email: "ada@example.test", roles: ["SystemAdmin"] },
    });
    vi.mocked(apiClient.put).mockResolvedValue({ data: undefined });
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <Sidebar />
        <AdminUsers />
      </MemoryRouter>,
    );
    const sidebar = document.getElementById("app-sidebar") as HTMLElement;
    expect(within(sidebar).getByText("ada")).toBeVisible();

    await user.click(within(rowAt(2)).getByRole("button", { name: "Edit" }));
    const username = within(rowAt(2)).getByLabelText("Username of ada");
    await user.clear(username);
    await user.type(username, "ada-renamed");
    await user.click(within(rowAt(2)).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(calls.update).toHaveBeenCalledWith({
        id: "u-self",
        input: { username: "ada-renamed", email: "ada@example.test" },
      }),
    );
    await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith("/api/v1/auth/me"));
    await waitFor(() => expect(within(sidebar).getByText("ada-renamed")).toBeVisible());
  });
});

describe("the list actions while a row holds changes", () => {
  it("shows the notice on Search and on a page button, keeps the row and sends nothing", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>,
    );

    await user.click(within(rowAt(0)).getByRole("button", { name: "Edit" }));
    const username = within(rowAt(0)).getByLabelText("Username of bob");
    await user.clear(username);
    await user.type(username, "bobby");

    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(screen.getByText(ROW_SWITCH_NOTICE)).toBeVisible();
    expect(within(rowAt(0)).getByLabelText("Username of bob")).toHaveValue("bobby");
    expect(calls.pages[calls.pages.length - 1]).toEqual({ search: "", page: 0 });

    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText(ROW_SWITCH_NOTICE)).toBeVisible();
    expect(within(rowAt(0)).getByLabelText("Username of bob")).toHaveValue("bobby");
    expect(calls.pages[calls.pages.length - 1]).toEqual({ search: "", page: 0 });

    // With the row cancelled the same button moves the page.
    await user.click(within(rowAt(0)).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(calls.pages[calls.pages.length - 1]).toEqual({ search: "", page: 1 }));
  });
});

describe("a refetch of the list while a row is open", () => {
  it("keeps what was typed and saves the draft", async () => {
    const user = userEvent.setup();
    const view = render(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>,
    );

    await user.click(within(rowAt(0)).getByRole("button", { name: "Edit" }));
    const username = within(rowAt(0)).getByLabelText("Username of bob");
    await user.clear(username);
    await user.type(username, "bobby");

    // The server answers with new objects, its own username for the row and an extra row.
    calls.users = [
      { id: "u-enabled", username: "bob-from-server", email: "bob@example.test", enabled: true, isSystemAdmin: false },
      ...fixtureUsers().slice(1),
      { id: "u-new", username: "dave", email: "dave@example.test", enabled: true, isSystemAdmin: false },
    ];
    view.rerender(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>,
    );

    expect(within(rowAt(0)).getByLabelText("Username of bob")).toHaveValue("bobby");
    expect(within(rowAt(0)).getByRole("button", { name: "Save" })).toBeVisible();
    expect(within(rowAt(3)).getByRole("link", { name: "dave" })).toBeVisible();

    await user.click(within(rowAt(0)).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.update).toHaveBeenCalledWith({
        id: "u-enabled",
        input: { username: "bobby", email: "bob@example.test" },
      }),
    );
  });
});
