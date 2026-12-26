import { useQuery } from "@tanstack/react-query";
import { adminOverviewApi } from "@/features/admin-users/api/adminOverview";

/**
 * The figures of the installation are read fresh on every opening: the query is stale at once,
 * is fetched again when the page mounts and on Refresh, never polls and never reloads on a
 * window focus. The figures already on screen stay while a Refresh is in flight.
 */
export function useAdminOverview() {
  return useQuery({
    queryKey: ["admin-overview"],
    queryFn: adminOverviewApi.get,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
}
