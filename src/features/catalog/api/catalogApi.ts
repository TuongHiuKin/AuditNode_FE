import apiClient from "@/shared/api/client";
import type { CatalogApplication, CatalogDatacenter, CatalogLabel, CatalogPage, CatalogServer, CatalogView } from "@/shared/catalog/types";

export type CatalogResource = "servers" | "applications" | "datacenters" | "labels";
export type { CatalogApplication, CatalogDatacenter, CatalogServer } from "@/shared/catalog/types";

export interface CatalogPageRequest {
  view: CatalogView;
  cursor?: string | null;
  limit?: number;
  ownerUserId?: string | null;
  labelIds?: string[];
  /** Stops the request in flight when a multi-page run is cancelled. */
  signal?: AbortSignal;
}

export type CatalogResourceType<T extends CatalogResource> =
  T extends "servers" ? CatalogServer :
  T extends "applications" ? CatalogApplication :
  T extends "datacenters" ? CatalogDatacenter : CatalogLabel;

/**
 * Serialises list parameters with repeated keys (`labelIds=a&labelIds=b`), which is the
 * shape ASP.NET Core binds for an array query parameter.
 */
export function serializeCatalogParams(params: Record<string, unknown>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null && item !== "") search.append(key, String(item));
      }
    } else {
      search.append(key, String(value));
    }
  }
  return search.toString();
}

export async function fetchCatalogPage<T extends CatalogResource>(resource: T, request: CatalogPageRequest) {
  const supportsLabelFilter = resource === "servers" || resource === "applications";
  const response = await apiClient.get<CatalogPage<CatalogResourceType<T>>>(`/api/v1/${resource}`, {
    params: {
      view: request.view,
      limit: request.limit ?? 25,
      cursor: request.cursor || undefined,
      ownerUserId: request.ownerUserId || undefined,
      ...(supportsLabelFilter ? {
        labelIds: request.labelIds && request.labelIds.length > 0 ? request.labelIds : undefined,
      } : {}),
    },
    paramsSerializer: serializeCatalogParams,
    catalogRequest: true,
    catalogView: request.view,
    signal: request.signal,
  });
  if (Array.isArray(response.data)) {
    return { items: response.data, nextCursor: null, hasNextPage: false };
  }
  return response.data;
}
