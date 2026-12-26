import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { Sidebar } from "@/app/components/Sidebar";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

/**
 * The Overview entry of the sidebar: a system administrator sees it at the top of the
 * Administration group, then Users, then Audit log; every other signed-in user sees neither the
 * entry nor that group.
 */

function signInAs(roles: string[]) {
  setAuthenticatedSession("memory-token", { id: "user-1", username: "worker", roles });
}

function renderSidebar(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Sidebar />
    </MemoryRouter>,
  );
}

function comesBefore(first: HTMLElement, second: HTMLElement): boolean {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

afterEach(() => signInAs(["Admin"]));

describe("the Overview entry of the sidebar", () => {
  it("sits at the top of the Administration group, above Users and Audit log, for a system administrator", () => {
    signInAs(["SystemAdmin"]);
    renderSidebar("/admin/users");

    const overview = screen.getByRole("link", { name: "Overview" });
    const users = screen.getByRole("link", { name: "Users" });
    const auditLog = screen.getByRole("link", { name: "Audit log" });
    const administration = screen.getByText("Administration");

    expect(overview).toHaveAttribute("href", "/admin/overview");
    expect(users).toHaveAttribute("href", "/admin/users");
    expect(auditLog).toHaveAttribute("href", "/admin/audit-log");

    expect(
      comesBefore(administration, overview),
      "Overview is not inside the Administration group",
    ).toBe(true);
    expect(comesBefore(overview, users), "Overview does not come above Users in the sidebar").toBe(true);
    expect(comesBefore(users, auditLog), "Users does not come above Audit log in the sidebar").toBe(true);
  });

  it("is hidden from every other user, together with the Administration group", () => {
    signInAs(["Admin"]);
    renderSidebar("/inventory/servers");

    expect(screen.queryByRole("link", { name: "Overview" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Users" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Audit log" })).not.toBeInTheDocument();
    expect(screen.queryByText("Administration")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Inventory" })).toBeVisible();
  });
});
