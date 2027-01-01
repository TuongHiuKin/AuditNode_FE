import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Sidebar } from "@/app/components/Sidebar";
import { setAuthenticatedSession } from "@/shared/auth/authStore";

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

const groupTitles = () =>
  screen.getAllByText(/^(Administration|Infrastructure)$/).map((element) => element.textContent);

describe("Sidebar navigation groups", () => {
  beforeEach(() => signInAs(["Admin"]));
  afterEach(() => signInAs(["Admin"]));

  it("shows Administration above Infrastructure for a system administrator", () => {
    signInAs(["SystemAdmin"]);
    renderSidebar("/admin/users");

    expect(groupTitles()).toEqual(["Administration", "Infrastructure"]);
    expect(screen.getByRole("link", { name: "Users" })).toHaveAttribute("href", "/admin/users");
    expect(screen.getByRole("link", { name: "Inventory" })).toHaveAttribute("href", "/inventory");
    expect(screen.getByRole("link", { name: "Topology Map" })).toHaveAttribute("href", "/topology");
    expect(screen.getByRole("link", { name: "Dependencies" })).toHaveAttribute("href", "/dependency-manager");
    // External services is a tab inside the Inventory page now, so it has no sidebar entry.
    expect(screen.queryByRole("link", { name: "External services" })).not.toBeInTheDocument();
  });

  it("shows Infrastructure only for every other user", () => {
    signInAs(["Viewer"]);
    renderSidebar("/inventory/servers");

    expect(groupTitles()).toEqual(["Infrastructure"]);
    expect(screen.queryByRole("link", { name: "Users" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Inventory" })).toHaveAttribute("href", "/inventory");
    expect(screen.queryByRole("link", { name: "External services" })).not.toBeInTheDocument();
  });

  it("keeps Inventory highlighted on the External services tab inside the Inventory page", () => {
    signInAs(["Viewer"]);
    renderSidebar("/inventory/external-services");

    const inventory = screen.getByRole("link", { name: "Inventory" });
    expect(inventory.className).toContain("bg-primary/10");
    expect(inventory.className).toContain("text-primary-strong");
  });
});

describe("Sidebar logo link", () => {
  afterEach(() => signInAs(["Admin"]));

  it("sends a system administrator to /admin/users", () => {
    signInAs(["SystemAdmin"]);
    renderSidebar("/admin/users");

    const logo = screen.getByRole("link", { name: /auditnode/i });
    expect(logo).toHaveAccessibleName(/auditnode/i);
    expect(logo).toHaveAttribute("href", "/admin/users");
  });

  it("sends every other user to /inventory/servers", () => {
    signInAs(["Viewer"]);
    renderSidebar("/topology");

    const logo = screen.getByRole("link", { name: /auditnode/i });
    expect(logo).toHaveAttribute("href", "/inventory/servers");
  });

  it("keeps the link, its target and an accessible name when the sidebar is collapsed", async () => {
    signInAs(["SystemAdmin"]);
    renderSidebar("/topology");

    await userEvent.click(screen.getByRole("button", { name: /collapse sidebar/i }));

    const logo = screen.getByRole("link", { name: /auditnode/i });
    expect(logo).toHaveAccessibleName(/auditnode/i);
    expect(logo).toHaveAttribute("href", "/admin/users");
  });
});
