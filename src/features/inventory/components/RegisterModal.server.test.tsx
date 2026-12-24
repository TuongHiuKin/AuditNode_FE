import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { RegisterModal } from "@/features/inventory/components/RegisterModal";
import apiClient from "@/shared/api/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

/**
 * The server combobox inside the Register dialog: what the RED review asked for on top of
 * `RegisterModal.test.tsx` - a choice dropped by further typing, a hostname typed by hand, Escape,
 * Enter with several matches, and the loading / failed messages of the server list.
 */

vi.mock("@/shared/api/client", () => ({
  default: {
    post: vi.fn(),
    get: vi.fn(),
  },
}));

const createTestQueryClient = () => new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
    },
  },
});

describe("RegisterModal server combobox", () => {
  const mockOnClose = vi.fn();
  const mockServers = [
    { id: "1", hostname: "server-1", ipAddress: "10.0.0.1" },
    { id: "2", hostname: "server-2", ipAddress: "10.0.0.2" },
    { id: "3", hostname: "dup-host", ipAddress: "10.0.0.3" },
    { id: "4", hostname: "dup-host", ipAddress: "10.0.0.4" },
  ];

  let queryClient: QueryClient;

  beforeEach(() => {
    vi.clearAllMocks();
    queryClient = createTestQueryClient();
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/datacenters") {
        return Promise.resolve({ data: { items: [], nextCursor: null, hasNextPage: false } });
      }
      if (url === "/api/v1/servers") {
        return Promise.resolve({ data: mockServers });
      }
      return Promise.reject(new Error("Unknown URL"));
    });
  });

  const renderWithProvider = (ui: React.ReactElement) =>
    render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);

  const serverCombobox = () => screen.getByRole("combobox", { name: /Select Server/i });
  const serverOptions = () => within(screen.getByRole("listbox")).getAllByRole("option");

  const fillApplicationFields = () => {
    fireEvent.change(screen.getByPlaceholderText("e.g. FinOps Team"), { target: { value: "Team-A" } });
    fireEvent.change(screen.getByPlaceholderText("PAY-01"), { target: { value: "APP-09" } });
    fireEvent.change(screen.getByPlaceholderText("e.g. Payment Gateway"), { target: { value: "Server Choice App" } });
  };

  it("drops a chosen server as soon as another character is typed", async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
    renderWithProvider(<RegisterModal onClose={mockOnClose} defaultMode="app" />);
    const field = serverCombobox();

    fireEvent.change(field, { target: { value: "server-1" } });
    fireEvent.click(await screen.findByRole("option", { name: /server-1/ }));
    expect((field as HTMLInputElement).value).toBe("server-1");

    fireEvent.change(field, { target: { value: "server-1x" } });
    fillApplicationFields();
    fireEvent.click(screen.getByText("Deploy App"));

    const fieldError = await screen.findByRole("alert");
    expect(fieldError.textContent).toMatch(/server/i);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(apiClient.post).not.toHaveBeenCalled();
  });

  it("accepts a hostname typed by hand when only one server has it, ignoring case", async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
    renderWithProvider(<RegisterModal onClose={mockOnClose} defaultMode="app" />);
    const field = serverCombobox();

    fireEvent.change(field, { target: { value: "SERVER-1" } });
    await screen.findByRole("option", { name: /server-1/ });
    fillApplicationFields();
    fireEvent.click(screen.getByText("Deploy App"));

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith("/api/v1/applications", expect.objectContaining({
        deployment: expect.objectContaining({ serverId: "1" }),
      }));
    });
  });

  it("refuses a hostname typed by hand when two servers share it", async () => {
    renderWithProvider(<RegisterModal onClose={mockOnClose} defaultMode="app" />);
    const field = serverCombobox();

    fireEvent.change(field, { target: { value: "dup-host" } });
    await waitFor(() => {
      expect(serverOptions()).toHaveLength(2);
    });
    fillApplicationFields();
    fireEvent.click(screen.getByText("Deploy App"));

    const fieldError = await screen.findByRole("alert");
    expect(fieldError.textContent).toMatch(/server/i);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(apiClient.post).not.toHaveBeenCalled();
  });

  it("closes the server list with Escape and keeps the dialog open with the typed text", async () => {
    renderWithProvider(<RegisterModal onClose={mockOnClose} defaultMode="app" />);
    const field = serverCombobox();

    fireEvent.change(field, { target: { value: "10.0.0" } });
    await waitFor(() => {
      expect(screen.getByRole("listbox")).toBeDefined();
    });

    fireEvent.keyDown(field, { key: "Escape" });

    expect(screen.queryByRole("listbox")).toBeNull();
    expect((field as HTMLInputElement).value).toBe("10.0.0");
    expect(screen.getByText("Register New Entity")).toBeDefined();
  });

  it("does not submit the application on Enter when several servers match", async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
    renderWithProvider(<RegisterModal onClose={mockOnClose} defaultMode="app" />);
    const field = serverCombobox();

    fireEvent.change(field, { target: { value: "10.0.0" } });
    await waitFor(() => {
      expect(serverOptions()).toHaveLength(4);
    });
    fillApplicationFields();

    fireEvent.keyDown(field, { key: "Enter" });

    expect(apiClient.post).not.toHaveBeenCalled();
    expect((field as HTMLInputElement).value).toBe("10.0.0");
    expect(mockOnClose).not.toHaveBeenCalled();
  });

  it("says that the servers are loading, and that the load failed, instead of no match", async () => {
    let failServers: (reason: Error) => void = () => {};
    vi.mocked(apiClient.get).mockImplementation((url: string) => {
      if (url === "/api/v1/datacenters") {
        return Promise.resolve({ data: { items: [], nextCursor: null, hasNextPage: false } });
      }
      if (url === "/api/v1/servers") {
        return new Promise((_resolve, reject) => {
          failServers = reject;
        });
      }
      return Promise.reject(new Error("Unknown URL"));
    });
    renderWithProvider(<RegisterModal onClose={mockOnClose} defaultMode="app" />);
    const field = serverCombobox();

    fireEvent.change(field, { target: { value: "web" } });
    expect(screen.getByRole("status").textContent).toMatch(/loading/i);
    expect(screen.queryByText(/no match/i)).toBeNull();

    failServers(new Error("servers unavailable"));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toMatch(/could not load/i);
    });
    expect(screen.queryByText(/no match/i)).toBeNull();
  });

  // Follow-up review: the text shown in the field and the text the modal submits must be one
  // state, and typing after a choice must leave the typed text in the field.
  it("keeps the typed text in the field when another character is typed after a choice", async () => {
    renderWithProvider(<RegisterModal onClose={mockOnClose} defaultMode="app" />);
    const field = serverCombobox();

    fireEvent.change(field, { target: { value: "server-1" } });
    fireEvent.click(await screen.findByRole("option", { name: /server-1/ }));
    expect((field as HTMLInputElement).value).toBe("server-1");

    fireEvent.change(field, { target: { value: "server-1x" } });

    expect((field as HTMLInputElement).value).toBe("server-1x");
    expect(screen.getByText(/no match/i)).toBeDefined();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("shows the typed server text again after a tab change and back", async () => {
    renderWithProvider(<RegisterModal onClose={mockOnClose} defaultMode="app" />);
    const field = serverCombobox();

    fireEvent.change(field, { target: { value: "server-2" } });
    await screen.findByRole("option", { name: /server-2/ });

    fireEvent.click(screen.getByText("New Server"));
    fireEvent.click(screen.getByText("New Application"));

    expect((serverCombobox() as HTMLInputElement).value).toBe("server-2");
  });

  it("deploys to the server whose name the field shows after a tab change", async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
    renderWithProvider(<RegisterModal onClose={mockOnClose} defaultMode="app" />);
    const field = serverCombobox();

    fireEvent.change(field, { target: { value: "server-2" } });
    await screen.findByRole("option", { name: /server-2/ });
    fireEvent.click(screen.getByText("New Server"));
    fireEvent.click(screen.getByText("New Application"));
    expect((serverCombobox() as HTMLInputElement).value).toBe("server-2");

    fillApplicationFields();
    fireEvent.click(screen.getByText("Deploy App"));

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith("/api/v1/applications", expect.objectContaining({
        deployment: expect.objectContaining({ serverId: "2" }),
      }));
    });
  });

  it("sends the server whose name the field shows after choosing another one", async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
    renderWithProvider(<RegisterModal onClose={mockOnClose} defaultMode="app" />);
    const field = serverCombobox();

    fireEvent.change(field, { target: { value: "server-1" } });
    fireEvent.click(await screen.findByRole("option", { name: /server-1/ }));
    expect((field as HTMLInputElement).value).toBe("server-1");

    fireEvent.change(field, { target: { value: "server-2" } });
    expect((field as HTMLInputElement).value).toBe("server-2");

    fillApplicationFields();
    fireEvent.click(screen.getByText("Deploy App"));

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith("/api/v1/applications", expect.objectContaining({
        deployment: expect.objectContaining({ serverId: "2" }),
      }));
    });
  });

  it("sends no deployment when the server field is cleared", async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
    renderWithProvider(<RegisterModal onClose={mockOnClose} defaultMode="app" />);
    const field = serverCombobox();

    fireEvent.change(field, { target: { value: "server-1" } });
    fireEvent.click(await screen.findByRole("option", { name: /server-1/ }));
    fireEvent.change(field, { target: { value: "" } });
    expect((field as HTMLInputElement).value).toBe("");

    fillApplicationFields();
    fireEvent.click(screen.getByText("Deploy App"));

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalled();
    });
    const payload = vi.mocked(apiClient.post).mock.calls[0][1] as Record<string, unknown>;
    expect(payload).not.toHaveProperty("deployment");
  });
});
