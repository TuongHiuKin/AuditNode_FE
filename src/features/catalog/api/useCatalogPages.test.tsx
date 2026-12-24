import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogAccessProvider } from "@/shared/catalog/CatalogAccessContext";
import { invalidateSharedCatalog } from "@/shared/catalog/catalogCache";
import { fetchCatalogPage } from "@/features/catalog/api/catalogApi";
import { useCatalogPages } from "@/features/catalog/api/useCatalogPages";

vi.mock("@/features/catalog/api/catalogApi", () => ({ fetchCatalogPage: vi.fn() }));

// Two labels with the same value "prod" under different keys, as the API returns them.
const LABEL_ENV_PROD = "11111111-1111-4111-8111-111111111111";
const LABEL_TIER_PROD = "22222222-2222-4222-8222-222222222222";

function labelFilterWrapper(queryClient: QueryClient, labelIds: string[]) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <CatalogAccessProvider
        principalId="viewer"
        initialView="mine"
        initialFilters={{ ownerUserId: null, labelIds } as never}
      >
        {children}
      </CatalogAccessProvider>
    </QueryClientProvider>
  );
}

describe("useCatalogPages shared-cache security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchCatalogPage).mockResolvedValue({ items: [], nextCursor: null, hasNextPage: false });
  });

  it("removes retained Shared pages when access is invalidated", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <CatalogAccessProvider principalId="viewer" initialView="shared">
          {children}
        </CatalogAccessProvider>
      </QueryClientProvider>
    );
    const { result, unmount } = renderHook(() => useCatalogPages("servers"), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.getQueriesData({ queryKey: ["catalog", "viewer", "servers", "shared"] })).not.toHaveLength(0);

    act(() => invalidateSharedCatalog());

    await waitFor(() => expect(client.getQueriesData({ queryKey: ["catalog", "viewer", "servers", "shared"] })).toHaveLength(0));
    unmount();
  });
});

describe("useCatalogPages label filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchCatalogPage).mockResolvedValue({ items: [], nextCursor: null, hasNextPage: false });
  });

  it("requests the catalog with the chosen label ids and keys the cache by them", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = renderHook(
      () => useCatalogPages("servers"),
      { wrapper: labelFilterWrapper(client, [LABEL_ENV_PROD, LABEL_TIER_PROD]) },
    );

    await waitFor(() => expect(fetchCatalogPage).toHaveBeenCalled());
    expect(vi.mocked(fetchCatalogPage).mock.calls[0][1]).toEqual(expect.objectContaining({
      labelIds: [LABEL_ENV_PROD, LABEL_TIER_PROD],
    }));

    const keys = client.getQueryCache().findAll({ queryKey: ["catalog"] }).map((query) => JSON.stringify(query.queryKey));
    expect(
      keys.some((key) => key.includes(LABEL_ENV_PROD) && key.includes(LABEL_TIER_PROD)),
      `no cache key carries both label ids: ${keys.join(" | ")}`,
    ).toBe(true);
    unmount();
  });

  it("keeps the label ids on the next page request", async () => {
    vi.mocked(fetchCatalogPage)
      .mockResolvedValueOnce({ items: [{ id: "srv-1" }], nextCursor: "cursor-2", hasNextPage: true } as never)
      .mockResolvedValueOnce({ items: [{ id: "srv-2" }], nextCursor: null, hasNextPage: false } as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result, unmount } = renderHook(
      () => useCatalogPages("servers"),
      { wrapper: labelFilterWrapper(client, [LABEL_TIER_PROD]) },
    );

    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(async () => { await result.current.fetchNextPage(); });

    await waitFor(() => expect(fetchCatalogPage).toHaveBeenCalledTimes(2));
    expect(vi.mocked(fetchCatalogPage).mock.calls[1][1]).toEqual(expect.objectContaining({
      cursor: "cursor-2",
      labelIds: [LABEL_TIER_PROD],
    }));
    await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(["srv-1", "srv-2"]));
    unmount();
  });
});
