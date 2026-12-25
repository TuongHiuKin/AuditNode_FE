import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { EditEntityDrawer } from "@/features/inventory/components/EditEntityDrawer";
import { MigrationDrawer } from "@/features/inventory/components/MigrationDrawer";
import apiClient from "@/shared/api/client";

/**
 * A drawer that is closed stays in the DOM so that it can slide in, so its controls would
 * otherwise remain in the tab order and the accessibility tree while they sit off the screen.
 * `inert` on the drawer's root takes them out until the drawer opens. jsdom does not apply the
 * attribute to focus, so the Tab order itself is proven in `e2e/mocked/drawer-focus.spec.ts`.
 */

vi.mock("@/shared/api/client", () => ({
  default: {
    get: vi.fn(),
    put: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const OWNER = {
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: false,
  canManageGrants: true,
};

const servers = [
  { id: "srv-1", hostname: "server-01", ipAddress: "10.0.0.1", capabilities: OWNER },
  { id: "srv-2", hostname: "server-02", ipAddress: "10.0.0.2", capabilities: OWNER },
];

const app = {
  id: "app-1",
  appCode: "APP-001",
  appName: "Checkout web",
  ownerTeam: "Payments",
  risk: "High",
  icon: "box",
  techStack: "React 19",
  labels: [],
  capabilities: OWNER,
  servers: [
    { portMappingId: "dm-1", id: "srv-1", hostname: "server-01", ipAddress: "10.0.0.1", portNumber: 8080, protocol: "HTTP" },
  ],
};

/** The root element of the drawer that carries `title`, found through its heading. */
function drawerRoot(title: string): HTMLElement {
  const root = screen.getByText(title).closest(".fixed.inset-0");
  expect(root, `the root of the ${title} drawer`).toBeTruthy();
  return root as HTMLElement;
}

function mockApi() {
  vi.mocked(apiClient.get).mockImplementation((url: string) => {
    if (url === "/api/v1/servers") return Promise.resolve({ data: servers });
    if (url === "/api/v1/applications/app-1") return Promise.resolve({ data: app });
    return Promise.resolve({ data: [] });
  });
}

describe("closed drawers are inert", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi();
  });

  it("EditEntityDrawer closed: its root is inert, keeps the slide class and holds its controls", () => {
    render(
      <EditEntityDrawer
        entityId={null}
        entityType={null}
        onClose={vi.fn()}
        onApplicationsUpdated={vi.fn()}
        onServersUpdated={vi.fn()}
      />,
    );

    const root = drawerRoot("Edit Resource");
    expect(root.hasAttribute("inert")).toBe(true);
    // The drawer still slides: the closed panel sits off screen and the overlay is transparent.
    expect(root.querySelector(".translate-x-full")).toBeTruthy();
    expect(root.className).toContain("pointer-events-none");
    // The controls are still rendered; inert is what keeps them out of the tab order.
    const save = screen.getByRole("button", { name: "Save Changes" });
    expect(root.contains(save)).toBe(true);
    expect(save.closest("[inert]")).toBe(root);
  });

  it("EditEntityDrawer open: the root is not inert and the first field takes input", async () => {
    render(
      <EditEntityDrawer
        entityId="app-1"
        entityType="APP"
        onClose={vi.fn()}
        onApplicationsUpdated={vi.fn()}
        onServersUpdated={vi.fn()}
      />,
    );

    const root = drawerRoot("Edit Resource");
    await waitFor(() => expect(root.hasAttribute("inert")).toBe(false));
    expect(root.className).toContain("pointer-events-auto");
    expect(root.querySelector(".translate-x-0")).toBeTruthy();

    const first = root.querySelector<HTMLInputElement>("#appName");
    expect(first, "the application name field").toBeTruthy();
    expect(first!.closest("[inert]")).toBeNull();
    await waitFor(() => expect(first!.value).toBe("Checkout web"));
    fireEvent.change(first!, { target: { value: "Checkout web 2" } });
    expect(first!.value).toBe("Checkout web 2");
  });

  it("MigrationDrawer closed: its root is inert and holds its controls", () => {
    render(
      <MigrationDrawer
        applicationId={null}
        onClose={vi.fn()}
        onApplicationsUpdated={vi.fn()}
        onServersUpdated={vi.fn()}
      />,
    );

    const root = drawerRoot("Edit Deployment");
    expect(root.hasAttribute("inert")).toBe(true);
    expect(root.querySelector(".translate-x-full")).toBeTruthy();
    expect(root.className).toContain("pointer-events-none");
    const update = screen.getByRole("button", { name: "Update Configuration" });
    expect(root.contains(update)).toBe(true);
    expect(update.closest("[inert]")).toBe(root);
  });

  it("MigrationDrawer open: the root is not inert and its fields take input", async () => {
    render(
      <MigrationDrawer
        applicationId="app-1"
        onClose={vi.fn()}
        onApplicationsUpdated={vi.fn()}
        onServersUpdated={vi.fn()}
      />,
    );

    const root = drawerRoot("Edit Deployment");
    await waitFor(() => expect(root.hasAttribute("inert")).toBe(false));
    expect(root.className).toContain("pointer-events-auto");
    expect(root.querySelector(".translate-x-0")).toBeTruthy();

    const server = root.querySelector<HTMLSelectElement>("#migration-serverId");
    expect(server, "the target server field").toBeTruthy();
    expect(server!.closest("[inert]")).toBeNull();
    await waitFor(() => expect(root.textContent).toContain("server-01 (10.0.0.1)"));
    fireEvent.change(server!, { target: { value: "srv-2" } });
    expect(server!.value).toBe("srv-2");
  });
});
