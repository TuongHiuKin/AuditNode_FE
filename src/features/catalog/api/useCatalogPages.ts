import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { catalogQueryKey, useCatalogAccess } from "@/shared/catalog/CatalogAccessContext";
import { registerSharedCatalogInvalidator } from "@/shared/catalog/catalogCache";
import { fetchCatalogPage, type CatalogResource } from "@/features/catalog/api/catalogApi";

/** The resources whose list endpoint accepts `labelIds`. */
function supportsLabelFilter(resource: CatalogResource) {
  return resource === "servers" || resource === "applications";
}

/**
 * Pages of one catalog resource. Servers and applications follow the catalog label filter;
 * a picker or palette that must stay unfiltered passes `ignoreLabelFilter`.
 */
export function useCatalogPages<T extends CatalogResource>(
  resource: T,
  options: { ignoreOwnerFilter?: boolean; ignoreLabelFilter?: boolean; enabled?: boolean } = {},
) {
  const access = useCatalogAccess();
  const queryClient = useQueryClient();
  const effectiveFilters = {
    ownerUserId: options.ignoreOwnerFilter ? null : access.filters.ownerUserId,
    labelIds: supportsLabelFilter(resource) && !options.ignoreLabelFilter ? (access.filters.labelIds ?? []) : [],
  };
  const key = catalogQueryKey(resource, access.principalId, access.view, effectiveFilters);
  const query = useInfiniteQuery({
    queryKey: key,
    enabled: (options.enabled ?? true) && (access.view === "mine" || access.sharedEnabled),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => fetchCatalogPage(resource, {
      view: access.view,
      cursor: pageParam,
      labelIds: effectiveFilters.labelIds,
      ownerUserId: effectiveFilters.ownerUserId,
    }),
    getNextPageParam: (page) => page.hasNextPage ? page.nextCursor : undefined,
  });

  useEffect(() => registerSharedCatalogInvalidator(() => {
    const sharedKey = ["catalog", access.principalId, resource, "shared"] as const;
    void queryClient.cancelQueries({ queryKey: sharedKey });
    queryClient.removeQueries({ queryKey: sharedKey });
  }), [access.principalId, queryClient, resource]);

  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  return { ...query, items };
}
