import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Topbar } from "@/app/components/Topbar";
import { HeaderProvider } from "@/app/hooks/useHeader";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";
import apiClient from "@/shared/api/client";

/**
 * Review point 7: "Load more filters" is gone from My catalog, where the removed select was its
 * only consumer; in Shared with me the same paging control loads more owners and says so. The
 * Share label button is always there beside it.
 */

vi.mock("@/shared/api/client", () => ({ default: { get: vi.fn() } }));

const manageableLabel = {
  id: "lbl-env-prod",
  key: "env",
  value: "prod",
  ownerUserId: "owner-a",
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

const secondOwnerLabel = { ...manageableLabel, id: "lbl-tier-prod", key: "tier", value: "prod", ownerUserId: "owner-b" };

function renderTopbar(view: "mine" | "shared") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/inventory/servers"]}>
        <CatalogAccessProvider
          initialView={view}
          initialFilters={{ ownerUserId: view === "shared" ? "owner-a" : null, labelIds: [] }}
          principalId="user-1"
        >
          <HeaderProvider>
            <Topbar />
          </HeaderProvider>
        </CatalogAccessProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Topbar catalog controls paging", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockImplementation(async (url: string, config?: unknown) => {
      if (url !== "/api/v1/labels") return { data: [] };
      const cursor = (config as { params?: { cursor?: string } } | undefined)?.params?.cursor;
      if (cursor === "labels-page-2") {
        return { data: { items: [secondOwnerLabel], nextCursor: null, hasNextPage: false } };
      }
      return { data: { items: [manageableLabel], nextCursor: "labels-page-2", hasNextPage: true } };
    });
  });

  it("hides the leftover Load more filters control in My catalog and keeps Share label", async () => {
    renderTopbar("mine");

    expect(await screen.findByRole("button", { name: "Share label" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more filters" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /load more/i }), "no paging control belongs in My catalog").not.toBeInTheDocument();
  });

  it("loads more owners in Shared with me and labels the control so", async () => {
    renderTopbar("shared");

    const share = await screen.findByRole("button", { name: "Share label" });
    expect(share).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more filters" })).not.toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "Load more owners" }));

    await waitFor(() => {
      const ownerSelect = screen.getByLabelText("Shared catalog owner");
      expect(within(ownerSelect).getByRole("option", { name: "owner-b" })).toBeInTheDocument();
    });
    const labelCalls = vi.mocked(apiClient.get).mock.calls.filter(([url]) => url === "/api/v1/labels");
    expect(labelCalls.some(([, config]) => (config as { params?: { cursor?: string } } | undefined)?.params?.cursor === "labels-page-2")).toBe(true);
    expect(screen.getByRole("button", { name: "Share label" })).toBeInTheDocument();
  });
});
