import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { Sidebar } from "@/app/components/Sidebar";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

/**
 * The Audit log entry of the sidebar: a system administrator sees it in the Administration group
 * below Users, and every other signed-in user sees neither the entry nor that group.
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

afterEach(() => signInAs(["Admin"]));

describe("the Audit log entry of the sidebar", () => {
  it("sits below Users in the Administration group for a system administrator", () => {
    signInAs(["SystemAdmin"]);
    renderSidebar("/admin/users");

    const users = screen.getByRole("link", { name: "Users" });
    const auditLog = screen.getByRole("link", { name: "Audit log" });

    expect(auditLog).toHaveAttribute("href", "/admin/audit-log");
    expect(
      users.compareDocumentPosition(auditLog) & Node.DOCUMENT_POSITION_FOLLOWING,
      "Audit log does not come below Users in the sidebar",
    ).toBeTruthy();

    const administration = screen.getByText("Administration");
    expect(
      administration.compareDocumentPosition(auditLog) & Node.DOCUMENT_POSITION_FOLLOWING,
      "Audit log is not inside the Administration group",
    ).toBeTruthy();
  });

  it("is hidden from every other user, together with the Administration group", () => {
    signInAs(["Admin"]);
    renderSidebar("/inventory/servers");

    expect(screen.queryByRole("link", { name: "Audit log" })).not.toBeInTheDocument();
    expect(screen.queryByText("Administration")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Users" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Inventory" })).toBeVisible();
  });
});
