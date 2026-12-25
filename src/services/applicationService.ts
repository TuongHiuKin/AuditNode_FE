import { API_ENDPOINTS } from "@/config/endpoints";
import apiClient from "@/shared/api/client";
import type {
  ApplicationResponse,
  CreateApplicationRequest,
  MigrateApplicationRequest,
  MoveDeploymentsRequest,
  MoveDeploymentsResult,
  UpdateApplicationRequest,
} from "@/shared/api/applicationTypes";
import { isNonEmptyIdentifier } from "@/shared/api/applicationTypes";

export const ApplicationService = {
  async getApplication(applicationId: string): Promise<ApplicationResponse> {
    requireIdentifier(applicationId, "application");
    const response = await apiClient.get(API_ENDPOINTS.APPLICATIONS.BY_ID(applicationId));
    return unwrapObject<ApplicationResponse>(response.data);
  },

  async createApplication(payload: CreateApplicationRequest): Promise<void> {
    if (payload.deployment) {
      requireIdentifier(payload.deployment.serverId, "deployment server");
    }
    await apiClient.post(API_ENDPOINTS.APPLICATIONS.BASE, payload);
  },

  async updateApplication(applicationId: string, payload: UpdateApplicationRequest): Promise<void> {
    requireIdentifier(applicationId, "application");
    const hasDeploymentChange = payload.portMappingId !== undefined
      || payload.serverId !== undefined
      || payload.portNumber !== undefined;
    if (hasDeploymentChange) {
      requireIdentifier(payload.portMappingId, "deployment");
      requireIdentifier(payload.serverId, "deployment server");
      if (!payload.portNumber || payload.portNumber < 1 || payload.portNumber > 65535) {
        throw new Error("A valid deployment port is required.");
      }
    }
    await apiClient.put(API_ENDPOINTS.APPLICATIONS.BY_ID(applicationId), payload);
  },

  async migrateDeployment(payload: MigrateApplicationRequest): Promise<void> {
    requireIdentifier(payload.portMappingId, "deployment");
    requireIdentifier(payload.serverId, "deployment server");
    if (payload.portNumber < 1 || payload.portNumber > 65535) {
      throw new Error("A valid deployment port is required.");
    }
    await apiClient.put(API_ENDPOINTS.APPLICATIONS.MIGRATE, payload);
  },

  /** Answers the conflicts of moving these deployments to the target server; changes nothing. */
  async previewMoveDeployments(payload: MoveDeploymentsRequest): Promise<MoveDeploymentsResult> {
    const response = await apiClient.post<MoveDeploymentsResult>(API_ENDPOINTS.APPLICATIONS.MOVE_PREVIEW, payload);
    return unwrapMoveResult(response.data);
  },

  /** Moves the deployments in one request; a conflict refuses the whole move with 409. */
  async moveDeployments(payload: MoveDeploymentsRequest): Promise<MoveDeploymentsResult> {
    const response = await apiClient.post<MoveDeploymentsResult>(API_ENDPOINTS.APPLICATIONS.MOVE, payload);
    return unwrapMoveResult(response.data);
  },
};

function unwrapMoveResult(payload: unknown): MoveDeploymentsResult {
  const value = isRecord(payload) && isRecord(payload.data) ? payload.data : payload;
  const items = isRecord(value) && Array.isArray(value.items)
    ? value.items as MoveDeploymentsResult["items"]
    : [];
  return { items };
}

function requireIdentifier(value: string | null | undefined, subject: string): asserts value is string {
  if (!isNonEmptyIdentifier(value)) throw new Error(`A non-empty ${subject} identifier is required.`);
}

function unwrapObject<T>(payload: unknown): T {
  const value = isRecord(payload) && isRecord(payload.data) ? payload.data : payload;
  return value as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
