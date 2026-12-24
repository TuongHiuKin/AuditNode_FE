import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { AppPalette } from "@/features/dependency-graph/components/AppPalette";

describe("AppPalette", () => {
  const mockAvailableApps = [
    {
      id: "app-1",
      appId: "application-1",
      serverId: "server-1",
      portMappingId: "app-1",
      appName: "Payment Gateway",
      ownerId: "team-1",
      portNumber: 443,
      protocol: "HTTPS",
      icon: "Shield",
      techStack: "Java",
      isMapped: false,
    },
    {
      id: "app-2",
      appId: "application-2",
      serverId: "server-2",
      portMappingId: "app-2",
      appName: "Auth Service",
      ownerId: "team-2",
      portNumber: 8080,
      protocol: "HTTP",
      icon: "Globe",
      techStack: "Node.js",
      isMapped: false,
    },
  ];

  it("renders the list of available applications", () => {
    render(<AppPalette availableApps={mockAvailableApps} isLoading={false} />);
    expect(screen.getByText("Payment Gateway")).toBeDefined();
    expect(screen.getByText("Auth Service")).toBeDefined();
  });

  it("shows skeleton loaders when isLoading is true", () => {
    const { container } = render(<AppPalette availableApps={[]} isLoading={true} />);
    const skeletons = container.querySelectorAll(".animate-pulse");
    expect(skeletons.length).toBeGreaterThan(0);
  });

  it("shows empty state when no apps are available", () => {
    render(<AppPalette availableApps={[]} isLoading={false} />);
    expect(screen.getByText(/All applications are currently mapped on the canvas/i)).toBeDefined();
  });

  it("calls onClose when the close button is clicked", () => {
    const onClose = vi.fn();
    render(<AppPalette availableApps={mockAvailableApps} isLoading={false} onClose={onClose} />);
    const closeButton = screen.getByRole("button");
    fireEvent.click(closeButton);
    expect(onClose).toHaveBeenCalled();
  });

  it("sets dataTransfer on drag start", () => {
    render(<AppPalette availableApps={mockAvailableApps} isLoading={false} />);
    const appItem = screen.getByText("Payment Gateway").closest("div[draggable]");
    
    const dataTransfer = {
      setData: vi.fn(),
      effectAllowed: "",
    };

    if (appItem) {
      fireEvent.dragStart(appItem, { dataTransfer });
      expect(dataTransfer.setData).toHaveBeenCalledWith("application/reactflow", "app-1");
      expect(dataTransfer.effectAllowed).toBe("move");
    } else {
      throw new Error("App item not found");
    }
  });
});

describe("AppPalette accessibility", () => {
  it("makes the scrolling list reachable with the keyboard", () => {
    render(<AppPalette availableApps={[]} isLoading={false} />);
    const region = screen.getByRole("group", { name: "Palette items" });
    expect(region).toHaveAttribute("tabindex", "0");
  });
});

describe("AppPalette section headings", () => {
  const applications = [
    {
      id: "app-1",
      appId: "application-1",
      serverId: "server-1",
      portMappingId: "app-1",
      appName: "Payment Gateway",
      ownerId: "team-1",
      portNumber: 443,
      protocol: "HTTPS",
      icon: "Shield",
      techStack: "Java",
      isMapped: false,
    },
  ];

  const externalServices = [
    {
      id: "service-1",
      name: "Stripe API",
      kind: "payment",
      provider: "Stripe",
      endpoint: "api.stripe.com",
      port: 443,
      environment: "Production",
      dependentApplicationCount: 1,
    },
  ];

  it("shows an Applications heading above the available applications", () => {
    render(<AppPalette availableApps={applications} isLoading={false} />);
    const heading = screen.getByText("Applications", { exact: true });
    const firstApp = screen.getByText("Payment Gateway");
    expect(heading.compareDocumentPosition(firstApp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps the Applications heading when no application is available", () => {
    render(<AppPalette availableApps={[]} isLoading={false} />);
    expect(screen.getByText("Applications", { exact: true })).toBeDefined();
    expect(screen.getByText(/All applications are currently mapped on the canvas/i)).toBeDefined();
  });

  it("shows the Applications heading above the External services heading", () => {
    render(
      <AppPalette
        availableApps={applications}
        availableExternalServices={externalServices}
        isLoading={false}
      />,
    );
    const applicationsHeading = screen.getByText("Applications", { exact: true });
    const externalHeading = screen.getByText("External services", { exact: true });
    const firstApp = screen.getByText("Payment Gateway");
    const firstService = screen.getByText("Stripe API");

    expect(
      applicationsHeading.compareDocumentPosition(firstApp) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      externalHeading.compareDocumentPosition(firstService) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      applicationsHeading.compareDocumentPosition(externalHeading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("gives its icon-only close button the accessible name Close", () => {
    render(<AppPalette availableApps={[]} isLoading={false} onClose={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });
});
