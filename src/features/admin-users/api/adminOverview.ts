import apiClient from "@/shared/api/client";
import { API_ENDPOINTS } from "@/config/endpoints";

/**
 * The hand-written shape of the administrative overview, beside the other administration types.
 * The backend route is GET /api/v1/admin/overview.
 */
export type AdminOverviewFigures = {
  users: { total: number; administrators: number; locked: number };
  catalog: {
    datacenters: number;
    servers: number;
    applications: number;
    externalServices: number;
    dependencies: number;
  };
  ports: { total: number; monitored: number; up: number; down: number; unknown: number };
  generatedAt: string;
};

export const adminOverviewApi = {
  get: async (): Promise<AdminOverviewFigures> =>
    (await apiClient.get<AdminOverviewFigures>(API_ENDPOINTS.ADMIN.OVERVIEW)).data,
};
