import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CatalogAccessProvider, catalogQueryKey, useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
import { registerSharedCatalogInvalidator } from "@/shared/catalog/catalogCache";
import type { CatalogFilters } from "@/shared/catalog/types";

// Two labels with the same value "prod" under different keys, as the API returns them.
const LABEL_ENV_PROD = "11111111-1111-4111-8111-111111111111";
const LABEL_TIER_PROD = "22222222-2222-4222-8222-222222222222";

/** Catalog filters carrying label ids, which FE-228 adds to `CatalogFilters`. */
type FiltersWithLabelIds = CatalogFilters & { labelIds: string[] };
const filters = (labelIds: string[]) => ({ ownerUserId: null, labelIds }) as FiltersWithLabelIds;

describe("CatalogAccessProvider", () => {
  it("defaults to Mine and does not enable Shared until selected", () => {
    let invalidations = 0;
    const unregister = registerSharedCatalogInvalidator(() => { invalidations += 1; });
    try {
      const { result } = renderHook(() => useCatalogAccess(), { wrapper: CatalogAccessProvider });

      expect(result.current.view).toBe("mine");
      expect(result.current.sharedEnabled).toBe(false);
      expect((result.current.filters as FiltersWithLabelIds).labelIds).toEqual([]);

      act(() => result.current.selectView("shared"));

      expect(result.current.view).toBe("shared");
      expect(result.current.sharedEnabled).toBe(true);
      expect(invalidations).toBe(1);
    } finally {
      unregister();
    }
  });

  it("uses distinct cache keys for Mine and Shared filters", () => {
    expect(catalogQueryKey("servers", "user-a", "mine", filters([])))
      .not.toEqual(catalogQueryKey("servers", "user-a", "shared", filters([])));
    expect(catalogQueryKey("servers", "user-a", "mine", filters([])))
      .not.toEqual(catalogQueryKey("servers", "user-b", "mine", filters([])));
  });

  it("carries the chosen label ids in the cache key, so two labels with the same value stay apart", () => {
    const unfiltered = catalogQueryKey("servers", "user-a", "mine", filters([]));
    const envProd = catalogQueryKey("servers", "user-a", "mine", filters([LABEL_ENV_PROD]));
    const tierProd = catalogQueryKey("servers", "user-a", "mine", filters([LABEL_TIER_PROD]));
    const both = catalogQueryKey("servers", "user-a", "mine", filters([LABEL_ENV_PROD, LABEL_TIER_PROD]));

    expect(envProd).not.toEqual(unfiltered);
    expect(envProd).not.toEqual(tierProd);
    expect(both).not.toEqual(envProd);
    expect(both).not.toEqual(tierProd);
    expect(JSON.stringify(both)).toContain(LABEL_ENV_PROD);
    expect(JSON.stringify(both)).toContain(LABEL_TIER_PROD);
    expect(catalogQueryKey("servers", "user-a", "mine", filters([LABEL_ENV_PROD]))).toEqual(envProd);
  });
});
