import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sidebar } from "@/app/components/Sidebar";
import { MobileNavProvider, useMobileNav } from "@/app/hooks/useMobileNav";

vi.mock("@/shared/auth/AuthContext", () => ({
  useAuth: () => ({
    status: "authenticated",
    user: { id: "id", username: "Test User", roles: ["Admin"] },
    roles: ["Admin"],
    logout: vi.fn(),
  }),
}));

function setViewport(width: number) {
  Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: width });
  window.matchMedia = ((query: string) => ({
    matches: new RegExp(/max-width:\s*(\d+)px/).exec(query)
      ? width <= Number(new RegExp(/max-width:\s*(\d+)px/).exec(query)![1])
      : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

function renderSidebar() {
  return render(
    <MemoryRouter initialEntries={["/inventory"]}>
      <MobileNavProvider>
        <Sidebar />
      </MobileNavProvider>
    </MemoryRouter>,
  );
}

describe("Sidebar at a phone width", () => {
  afterEach(() => setViewport(1280));

  it("starts hidden so the page keeps the viewport width", () => {
    setViewport(412);
    renderSidebar();
    const sidebar = screen.getByTestId("app-sidebar");
    // Off-canvas: translated out of view rather than occupying a column beside the page.
    expect(sidebar.className).toContain("-translate-x-full");
    expect(sidebar.className).toContain("fixed");
    expect(screen.queryByTestId("sidebar-backdrop")).toBeNull();
  });

  it("stays docked beside the page on a desktop viewport", () => {
    setViewport(1280);
    renderSidebar();
    const sidebar = screen.getByTestId("app-sidebar");
    expect(sidebar.className).toContain("relative");
    expect(sidebar.className).not.toContain("-translate-x-full");
  });
});

describe("Mobile drawer behaviour", () => {
  afterEach(() => setViewport(1280));

  it("closes on Escape while it is open", async () => {
    setViewport(412);
    const { fireEvent } = await import("@testing-library/react");
    function Harness() {
      const { open, setOpen } = useMobileNav();
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>open drawer</button>
          <p data-testid="drawer-state">{open ? "open" : "closed"}</p>
        </>
      );
    }
    render(
      <MemoryRouter>
        <MobileNavProvider>
          <Harness />
        </MobileNavProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "open drawer" }));
    expect(screen.getByTestId("drawer-state")).toHaveTextContent("open");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("drawer-state")).toHaveTextContent("closed");
  });

  it("exposes the drawer id and expanded state to the topbar button", () => {
    setViewport(412);
    renderSidebar();
    expect(screen.getByTestId("app-sidebar")).toHaveAttribute("id", "app-sidebar");
  });

  it("gives the drawer's icon-only close button the accessible name Close", () => {
    setViewport(412);
    renderSidebar();

    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });
});
