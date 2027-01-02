import { fetchCatalogPage, type CatalogResourceType } from "@/features/catalog/api/catalogApi";
import type { CatalogPage, CatalogView } from "@/shared/catalog/types";

/** The largest page the catalog list route accepts (1..100). */
export const CATALOG_PAGE_LIMIT = 100;

/** Thrown when the run was stopped (Cancel, a changed filter, a tab change, leaving the page). */
export class ExportRunStopped extends Error {
  constructor() {
    super("The export run was stopped.");
    this.name = "ExportRunStopped";
  }
}

export interface CatalogWalkRequest {
  view: CatalogView;
  ownerUserId: string | null;
  labelIds: readonly string[];
  signal?: AbortSignal;
  limit?: number;
}

/**
 * Reads every page of a catalog list route with the filters it was given and returns the rows in
 * list order. A cursor that repeats, or a page that claims a next page without a cursor, throws
 * instead of looping forever; an aborted signal stops the walk between pages.
 */
export async function fetchAllCatalogRows<T extends "servers" | "applications" | "labels">(
  resource: T,
  request: CatalogWalkRequest,
): Promise<CatalogResourceType<T>[]> {
  const limit = request.limit ?? CATALOG_PAGE_LIMIT;
  const labelIds = [...request.labelIds];
  const rows: CatalogResourceType<T>[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | null = null;

  for (;;) {
    throwIfStopped(request.signal);
    const page: CatalogPage<CatalogResourceType<T>> = await fetchCatalogPage(resource, {
      view: request.view,
      cursor,
      limit,
      ownerUserId: request.ownerUserId,
      labelIds,
      signal: request.signal,
    });
    throwIfStopped(request.signal);
    rows.push(...page.items);
    if (!page.hasNextPage) return rows;

    const nextCursor: string | null = page.nextCursor;
    if (!nextCursor) throw new Error("The catalog list ended without a page cursor.");
    if (nextCursor === cursor || seenCursors.has(nextCursor)) {
      throw new Error("The catalog list repeated a page cursor.");
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
}

function throwIfStopped(signal?: AbortSignal) {
  if (signal?.aborted) throw new ExportRunStopped();
}
