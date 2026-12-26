import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { auditLogApi, type AuditLogQuery } from "@/features/admin-users/api/auditLog";

/**
 * The audit log is always read fresh: the query is stale at once and is fetched again on opening
 * the page and on every page or filter change, whatever the default of the QueryClient is. The
 * previous rows stay on screen while the next page loads, so the controls keep their focus.
 */
export function useAuditLog(query: AuditLogQuery) {
  return useQuery({
    queryKey: ["admin-audit-log", query.first, query.max, query.action ?? "", query.user ?? ""],
    queryFn: () => auditLogApi.list(query),
    staleTime: 0,
    refetchOnMount: "always",
    placeholderData: keepPreviousData,
  });
}
