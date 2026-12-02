import type { AxiosInstance } from "axios";

/**
 * A page of rows as the API returns it. `nextCursor` is opaque and only meaningful to the server.
 */
interface PagedEnvelope<T> {
  items?: T[];
  nextCursor?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Rows from one response, whether it is a bare array, a `{ data }` wrapper, or a paged envelope. */
export function unwrapList<T>(payload: unknown): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (!isRecord(payload)) return [];

  if (Array.isArray(payload.items)) return payload.items as T[];
  if (Array.isArray(payload.data)) return payload.data as T[];

  // A single paged object nested under `data`.
  if (isRecord(payload.data) && Array.isArray(payload.data.items)) {
    return payload.data.items as T[];
  }

  return [];
}

function nextCursorOf(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  const holder = isRecord(payload.data) ? payload.data : payload;
  const cursor = (holder as PagedEnvelope<unknown>).nextCursor;
  return typeof cursor === "string" && cursor.length > 0 ? cursor : null;
}

/**
 * Reads every page of a list endpoint.
 *
 * The API pages with a default size of 25, so a single `GET` silently returns a quarter of a
 * modest catalog. Dropdowns fed from one page then look like the data is missing. This walks
 * `nextCursor` until the server stops returning one.
 *
 * A hard page cap bounds the work: a cursor loop that never terminates would hang the request
 * behind it, and 100 pages of 100 rows is already far beyond any real catalog.
 */
export async function fetchAllPages<T>(
  client: AxiosInstance,
  url: string,
  options: { limit?: number; params?: Record<string, unknown> | object; signal?: AbortSignal } = {},
): Promise<T[]> {
  const limit = options.limit ?? 100;
  const rows: T[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < 100; page += 1) {
    const response = await client.get(url, {
      params: { ...options.params, limit, ...(cursor ? { cursor } : {}) },
      signal: options.signal,
    });

    rows.push(...unwrapList<T>(response.data));
    cursor = nextCursorOf(response.data);
    if (!cursor) break;
  }

  return rows;
}
