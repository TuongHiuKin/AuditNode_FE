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

const capabilities = (canManageGrants: boolean) => ({
  canRead: true,
  canEditProperties: true,
  canCreate: true,
  canDelete: true,
  canChangeLabels: true,
  canChangeOwner: false,
  canManageGrants,
});

const access = (canManageGrants: boolean) => ({
  ownerUserId: "mock-owner",
  effectivePermission: "owner",
  sharedLabelIds: [],
  capabilities: capabilities(canManageGrants),
});

// The Owner label is readable but may not be shared by this user.
const ownerLabel = {
  ...access(false),
  id: "lbl-owner-1",
  key: "OWNER",
  value: "user-1",
  kind: "owner",
  isProtected: true,
};
const envProd = { ...access(true), id: "lbl-env-prod", key: "env", value: "prod", kind: "business", isProtected: false };
const tierProd = { ...access(true), id: "lbl-tier-prod", key: "tier", value: "prod", kind: "business", isProtected: false };

function mockLabelsApi() {
  vi.mocked(apiClient.get).mockImplementation(async (url: string, config?: unknown) => {
    const cursor = (config as { params?: { cursor?: string } } | undefined)?.params?.cursor;
    if (url === "/api/v1/labels") {
      if (cursor === "labels-page-2") {
        return { data: { items: [tierProd], nextCursor: null, hasNextPage: false } };
      }
      return { data: { items: [ownerLabel, envProd], nextCursor: "labels-page-2", hasNextPage: true } };
    }
    return { data: [] };
  });
}

function renderTopbar() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/inventory/servers"]}>
        <CatalogAccessProvider initialView="mine" principalId="user-1">
          <HeaderProvider>
            <Topbar />
          </HeaderProvider>
        </CatalogAccessProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openShareDialog(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name: "Share label" }));
  return screen.findByRole("dialog");
}

const labelOptions = (dialog: HTMLElement) =>
  within(within(dialog).getByLabelText("Label to share"))
    .getAllByRole("option")
    .map((option) => (option.textContent ?? "").replace(/\s+/g, " "));

describe("Share label dialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLabelsApi();
  });

  it("offers only the labels the user may share", async () => {
    renderTopbar();
    const dialog = await openShareDialog();

    await waitFor(() => expect(labelOptions(dialog).some((text) => /env:\s*prod/i.test(text))).toBe(true));
    expect(
      labelOptions(dialog).some((text) => /owner|user-1/i.test(text)),
      `a label without grant permission must not be offered: ${labelOptions(dialog).join(" | ")}`,
    ).toBe(false);
  });

  it("loads labels beyond the first page from inside the dialog", async () => {
    renderTopbar();
    const dialog = await openShareDialog();
    await waitFor(() => expect(labelOptions(dialog).length).toBeGreaterThan(0));

    fireEvent.click(await within(dialog).findByRole("button", { name: /load more/i }));

    await waitFor(() => {
      expect(
        labelOptions(dialog).some((text) => /tier:\s*prod/i.test(text)),
        `page 2 labels never reached the dialog: ${labelOptions(dialog).join(" | ")}`,
      ).toBe(true);
    });
  });

  it("shares the label chosen in the dialog", async () => {
    renderTopbar();
    const dialog = await openShareDialog();
    await waitFor(() => expect(labelOptions(dialog).length).toBeGreaterThan(0));
    fireEvent.click(await within(dialog).findByRole("button", { name: /load more/i }));
    await waitFor(() => expect(labelOptions(dialog).some((text) => /tier:\s*prod/i.test(text))).toBe(true));

    fireEvent.change(within(dialog).getByLabelText("Label to share"), { target: { value: "lbl-tier-prod" } });

    await waitFor(() => {
      expect(apiClient.get).toHaveBeenCalledWith("/api/v1/labels/lbl-tier-prod/grants", expect.anything());
    });
  });
});
