import { API_ENDPOINTS } from "@/config/endpoints";
import apiClient from "@/shared/api/client";
import { unwrapList } from "@/shared/api/pagedList";
import type { ProbeStatusHistoryEntry } from "@/shared/api/probeHistoryTypes";
import type { ProbeSettingsInput, ProbeStatus } from "@/shared/api/probeStatusTypes";

/** Probe status of every port mapping the caller can read, and the settings change on one. */
export const ProbeStatusService = {
  async getStatuses(signal?: AbortSignal): Promise<ProbeStatus[]> {
    const response = await apiClient.get(API_ENDPOINTS.PROBE_STATUS.BASE, { signal });
    return unwrapList<ProbeStatus>(response.data);
  },

  /** The transitions the server kept for one port mapping, in the order it sent them. */
  async getHistory(
    portMappingId: string,
    signal?: AbortSignal,
  ): Promise<ProbeStatusHistoryEntry[]> {
    if (!portMappingId) throw new Error("A port mapping identifier is required.");

    const response = await apiClient.get(API_ENDPOINTS.PROBE_STATUS.HISTORY(portMappingId), {
      signal,
    });
    return unwrapList<ProbeStatusHistoryEntry>(response.data);
  },

  async updateSettings(portMappingId: string, input: ProbeSettingsInput): Promise<ProbeStatus> {
    if (!portMappingId) throw new Error("A port mapping identifier is required.");

    const httpPath = input.kind === "HTTP" ? input.httpPath?.trim() || null : null;
    if (input.kind === "HTTP" && httpPath !== null && !httpPath.startsWith("/")) {
      throw new Error("An HTTP path must start with a slash.");
    }
    if (httpPath !== null && httpPath.length > 500) {
      throw new Error("An HTTP path must be 500 characters or fewer.");
    }

    const response = await apiClient.put(API_ENDPOINTS.PROBE_STATUS.SETTINGS(portMappingId), {
      enabled: input.enabled,
      kind: input.kind,
      httpPath,
    });
    return response.data as ProbeStatus;
  },
};

/** The sentence the panel shows for a refused settings change. */
export function probeSettingsErrorMessage(status?: number): string {
  switch (status) {
    case 400:
      return "These probe settings are not valid.";
    case 403:
      return "You do not have permission to change probe settings on this port mapping.";
    case 404:
      return "This port mapping is no longer available.";
    default:
      return "The probe settings could not be saved.";
  }
}

/** The HTTP status of an axios failure, or undefined when the request never reached the API. */
export function probeErrorStatus(error: unknown): number | undefined {
  const response = (error as { response?: { status?: number } } | null)?.response;
  return typeof response?.status === "number" ? response.status : undefined;
}
