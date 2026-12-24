import { useCatalogPages } from "@/features/catalog/api/useCatalogPages";

/**
 * Custom hook to fetch servers, narrowed by the catalog label filter.
 */
export function useServers() {
  const query = useCatalogPages("servers");
  return { ...query, data: query.items };
}
