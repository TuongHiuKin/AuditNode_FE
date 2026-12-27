import { useQuery } from "@tanstack/react-query";
import { auditLogApi } from "@/features/admin-users/api/auditLog";

/** How many administrative changes the Overview page shows under Recent changes. */
export const RECENT_CHANGES_COUNT = 5;

/**
 * The newest administrative changes for the Overview page: the same read as the Audit log page,
 * asked fresh on every opening and on Refresh, with no polling and no reload on a window focus.
 */
export function useRecentChanges(max = RECENT_CHANGES_COUNT) {
  return useQuery({
    queryKey: ["admin-audit-log", "recent", max],
    queryFn: () => auditLogApi.list({ first: 0, max }),
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
}
