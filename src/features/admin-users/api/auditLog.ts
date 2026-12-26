import apiClient from "@/shared/api/client";
import { API_ENDPOINTS } from "@/config/endpoints";

/**
 * The hand-written shape of one audit log entry, beside the other administration types. The
 * backend route is GET /api/v1/admin/audit-log and answers newest first.
 */
export type AuditLogEntry = {
  id: string;
  at: string;
  actorUserId: string | null;
  actorUsername: string | null;
  action: string;
  targetUserId: string | null;
  targetUsername: string | null;
  details: Record<string, string> | null;
};

export type AuditLogQuery = {
  first: number;
  max: number;
  action?: string;
  user?: string;
};

export const auditLogApi = {
  list: async ({ first, max, action, user }: AuditLogQuery): Promise<AuditLogEntry[]> =>
    (
      await apiClient.get<AuditLogEntry[]>(API_ENDPOINTS.ADMIN.AUDIT_LOG, {
        params: { first, max, action: action || undefined, user: user || undefined },
      })
    ).data,
};
