import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Topbar } from "@/app/components/Topbar";
import { HeaderProvider } from "@/app/hooks/useHeader";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";
import apiClient from "@/shared/api/client";

vi.mock("@/shared/api/client", () => ({
  default: { get: vi.fn() },
}));

const manageableLabel = {
  id: "label-scope-shared",
  key: "scope",
  value: "shared",
  ownerUserId: "mock-owner",
  kind: "business",
  isProtected: false,
  effectivePermission: "owner",
  sharedLabelIds: [],
  capabilities: {
    canRead: true,
    canEditProperties: true,
    canCreate: true,
    canDelete: true,
    canChangeLabels: true,
    canChangeOwner: false,
    canManageGrants: true,
  },
};

function renderTopbar(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <CatalogAccessProvider initialView="shared" principalId="user-1">
          <HeaderProvider>
            <Topbar />
          </HeaderProvider>
        </CatalogAccessProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const labelRequests = () =>
  vi.mocked(apiClient.get).mock.calls.filter(([url]) => url === "/api/v1/labels");

const expectCatalogControls = async () => {
  const header = await screen.findByRole("banner");
  // The label select is gone from the header; the one label filter lives above the table.
  expect(screen.queryByLabelText("Catalog label filter")).not.toBeInTheDocument();
  expect(screen.queryByRole("option", { name: /all labels/i })).not.toBeInTheDocument();
  expect(screen.getByLabelText("Shared catalog owner")).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Share label" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "My catalog" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Shared with me" })).toBeInTheDocument();
  expect(header).toContainElement(screen.getByRole("button", { name: "Share label" }));
};

describe("Topbar on a work page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { items: [manageableLabel], nextCursor: "next", hasNextPage: true },
    });
  });

  it("keeps the catalog controls and reads the labels", async () => {
    renderTopbar("/inventory/servers");

    await expectCatalogControls();
    expect(labelRequests()).toHaveLength(1);
  });

  it("opens the share dialog from the Share label button", async () => {
    vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
      if (url === "/api/v1/labels") {
        return { data: { items: [manageableLabel], nextCursor: null, hasNextPage: false } };
      }
      return { data: [] };
    });

    renderTopbar("/inventory/servers");
    fireEvent.click(await screen.findByRole("button", { name: "Share label" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Share a label" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Label to share")).toBeInTheDocument();
  });
});

describe("Topbar on an administration page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { items: [manageableLabel], nextCursor: "next", hasNextPage: true },
    });
  });

  it("shows no catalog controls and does not read the labels on /admin/users", async () => {
    renderTopbar("/admin/users");

    expect(await screen.findByRole("banner")).toBeInTheDocument();
    await waitFor(() => expect(apiClient.get).not.toHaveBeenCalledWith("/api/v1/labels", expect.anything()));

    expect(screen.queryByLabelText("Catalog label filter")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Shared catalog owner")).not.toBeInTheDocument();
    expect(screen.queryByText("Shared by")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share label" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "My catalog" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Shared with me" })).not.toBeInTheDocument();
    expect(labelRequests()).toHaveLength(0);
  });

  it("shows no catalog controls and does not read the labels on a user administration page", async () => {
    renderTopbar("/admin/users/user-7");

    expect(await screen.findByRole("banner")).toBeInTheDocument();
    await waitFor(() => expect(labelRequests()).toHaveLength(0));
    expect(screen.queryByLabelText("Catalog label filter")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share label" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "My catalog" })).not.toBeInTheDocument();
  });
});
